/* ===== SCRIPT UTAMA: buat_video.js (Pipeline 6 Tahap Utuh + Fokus Sejarah + BG Hidup + Subtitle Presisi + Transisi SFX & Backsound Rileks) ===== */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { execSync } = require('child_process');
const { chromium } = require('playwright');

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY || '';
const ELEVENLABS_VOICE_ID = process.env.ELEVENLABS_VOICE_ID || 'pNInz6obpgDQGcFmaJgB';
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_TOKEN || process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const WATERMARK_HANDLE = process.env.WATERMARK || '@rail.punyacerita';

const YT_CLIENT_ID = process.env.YT_CLIENT_ID || '';
const YT_CLIENT_SECRET = process.env.YT_CLIENT_SECRET || '';
const YT_REFRESH_TOKEN = process.env.YT_REFRESH_TOKEN || '';

const COVER_HOLD_SEC = 1.65;
const PAUSE_BETWEEN_PARTS = 0.16;

if (!GEMINI_API_KEY) {
  console.error('ERROR: GEMINI_API_KEY belum diisi di Secrets!');
  process.exit(1);
}

/* ===== TAHAP 1: TERIMA JUDUL ===== */
function tahap1TerimaJudul() {
  const dariArgv = process.argv.slice(2).join(' ');
  const dariEnv = process.env.INPUT_JUDUL || process.env.JUDUL || process.env.TOPIC || process.env.TEXT || process.env.PROMPT || '';
  let teks = (dariEnv || dariArgv || '').trim();
  teks = teks.replace(/^\/cut(?:@\w+)?\s*/i, '').trim();

  let ukuran = (process.env.INPUT_UKURAN || process.env.UKURAN || '').trim();
  const matchRasio = teks.match(/\b(9:16|16:9|1:1|4:5)\b/);
  if (matchRasio) {
    if (!ukuran) ukuran = matchRasio[1];
    teks = teks.replace(matchRasio[0], '').replace(/\s+/g, ' ').trim();
  }

  const bahasa = (process.env.INPUT_BAHASA || process.env.BAHASA || 'Indonesia').trim();
  if (!teks) {
    console.error('ERROR: Judul belum diterima!');
    process.exit(1);
  }
  return { judul: teks, ukuran: ukuran || '9:16', bahasa };
}

const INPUT = tahap1TerimaJudul();
const JUDUL = INPUT.judul;
const UKURAN = INPUT.ukuran;
const BAHASA = INPUT.bahasa;

function getDimensi(ukuran) {
  const u = (ukuran || '9:16').trim();
  if (u === '16:9') return { width: 1280, height: 720, aspect: '16/9', isVertical: false };
  if (u === '1:1')  return { width: 1080, height: 1080, aspect: '1/1', isVertical: false };
  if (u === '4:5')  return { width: 1080, height: 1350, aspect: '4/5', isVertical: true };
  return { width: 720, height: 1280, aspect: '9/16', isVertical: true };
}

function getBahasaConfig(bahasa) {
  const b = (bahasa || 'indonesia').toLowerCase().trim();
  if (b.includes('inggris') || b.includes('english') || b === 'en') {
    return { langCode: 'en-US', gttsLang: 'en', edgeVoice: 'en-US-AndrewMultilingualNeural' };
  }
  if (b.includes('jepang') || b.includes('japan') || b === 'ja') {
    return { langCode: 'ja-JP', gttsLang: 'ja', edgeVoice: 'ja-JP-KeitaNeural' };
  }
  if (b.includes('korea') || b === 'ko') {
    return { langCode: 'ko-KR', gttsLang: 'ko', edgeVoice: 'ko-KR-InJoonNeural' };
  }
  if (b.includes('arab') || b === 'ar') {
    return { langCode: 'ar-SA', gttsLang: 'ar', edgeVoice: 'ar-SA-HamedNeural' };
  }
  if (b.includes('malay') || b === 'ms') {
    return { langCode: 'ms-MY', gttsLang: 'ms', edgeVoice: 'ms-MY-OsmanNeural' };
  }
  return { langCode: 'id-ID', gttsLang: 'id', edgeVoice: 'id-ID-ArdiNeural' };
}

function cariFileKarakter() {
  const kandidat = ['karakter.png', 'character.png', 'char.png', 'avatar.png', 'karakter.webp', 'character.webp'];
  for (const f of kandidat) {
    if (fs.existsSync(f) && fs.statSync(f).isFile()) {
      console.log('Karakter terdeteksi:', f);
      return f;
    }
  }
  return '';
}

const tunggu = (ms) => new Promise(r => setTimeout(r, ms));
const bersihkanMarkdown = (str) => String(str || '').replace(/[_*`\[\]]/g, '');

async function kirimPesanTelegram(pesan) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  try {
    await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text: bersihkanMarkdown(pesan) })
    });
  } catch (e) {
    console.error('Gagal kirim pesan Telegram:', e.message);
  }
}

async function panggilGeminiJSON(promptText, namaTahap) {
  let models = ['gemini-3-flash-preview', 'gemini-flash-latest'];
  try {
    const listRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${GEMINI_API_KEY}`);
    const listJson = await listRes.json();
    if (Array.isArray(listJson.models)) {
      const valid = listJson.models
        .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
        .map(m => m.name.replace('models/', ''))
        .filter(n => /flash|pro/i.test(n) && !/embedding|vision|aqa|tts|image|2\.5/i.test(n));
      if (valid.length > 0) models = [...new Set([...models, ...valid])];
    }
  } catch (e) {}

  for (let putaran = 1; putaran <= 3; putaran++) {
    for (const model of models) {
      try {
        console.log(`[${namaTahap}] Putaran ${putaran}: mencoba ${model}...`);
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(80000),
          body: JSON.stringify({ contents: [{ parts: [{ text: promptText }] }] })
        });
        const json = await res.json();
        if (json.candidates && json.candidates[0]) {
          let raw = json.candidates[0].content.parts[0].text.trim();
          const awal = raw.indexOf('{');
          const akhir = raw.lastIndexOf('}');
          if (awal !== -1 && akhir !== -1) raw = raw.slice(awal, akhir + 1);
          return JSON.parse(raw);
        }
      } catch (err) {}
    }
    await tunggu(3000);
  }
  throw new Error(`Gagal menjalankan ${namaTahap} dari Gemini API.`);
}

/* ===== TAHAP 2: NULIS NASKAH DULU (FOKUS CERITA SEJARAH + SELANG-SELING KARAKTER & FULL B-ROLL) ===== */
async function tahap2NulisNaskah(ttsInfo) {
  const prompt = `Kamu adalah sejarawan & penulis naskah YouTube Shorts storytelling sejarah yang gaya bicaranya SANGAT NATURAL seperti manusia asli bercerita.
Judul / Topik Sejarah yang diterima: "${JUDUL}"
Bahasa: ${BAHASA} (${ttsInfo.langCode})

Tulis naskah VO cerita sejarah yang lengkap, akurat secara historis, dan menarik, terbagi menjadi 9 bagian berurutan khusus membahas "${JUDUL}".
ATURAN WAJIB:
- FOKUS 100% CERITA SEJARAH: Bahas latar waktu, tokoh, peristiwa penting, fakta unik tersembunyi, dan warisan sejarah dari "${JUDUL}".
- DILARANG KERAS memasukkan iklan/CTA "cek link di bio" atau promosi tools apa pun!
- Gunakan selang-seling tampilan ("sceneMode"):
  * "char_talk": Karakter utama setengah badan tampil besar bercerita langsung ke penonton.
  * "full_broll": B-Roll HD Full Layar tampil penuh menggambarkan objek/peristiwa sejarah tersebut.
- Gunakan bahasa lisan alami seperti manusia asli bercerita, sisipkan tanda baca jeda napas (koma ',', tanda tanya '?', tanda seru '!').
- Panjang tiap bagian 8-12 kata.
- Tandai 1-2 kata penting di setiap bagian dengan *kata* untuk highlight kuning.

KELUARKAN HANYA JSON MURNI TANPA PENJELASAN:
{
  "videoTitle": "Judul video sejarah YouTube menarik",
  "videoDesc": "Deskripsi singkat sejarah 2 kalimat",
  "videoTags": "#sejarah #faktasejarah #ceritasejarah #edukasi #youtube",
  "sources": ["Catatan Sejarah Utama", "Arsip & Literatur Sejarah"],
  "parts": [
    {"part": 0, "role": "hook",  "sceneMode": "char_talk",  "vo": "Kalimat pembuka sejarah 8-12 kata yang langsung memancing rasa penasaran!"},
    {"part": 1, "role": "story", "sceneMode": "full_broll", "vo": "Kalimat latar tahun dan awal mula peristiwa sejarah 8-12 kata."},
    {"part": 2, "role": "story", "sceneMode": "full_broll", "vo": "Kalimat tokoh kunci atau benda bersejarah yang terlibat 8-12 kata."},
    {"part": 3, "role": "story", "sceneMode": "char_talk",  "vo": "Kalimat fakta mengejutkan di balik kisah sejarah ini 8-12 kata!"},
    {"part": 4, "role": "story", "sceneMode": "full_broll", "vo": "Kalimat titik balik atau puncak peristiwa bersejarah 8-12 kata."},
    {"part": 5, "role": "story", "sceneMode": "full_broll", "vo": "Kalimat dampak besar peristiwa itu bagi dunia 8-12 kata."},
    {"part": 6, "role": "story", "sceneMode": "char_talk",  "vo": "Kalimat sisi unik sejarah yang jarang diceritakan buku 8-12 kata."},
    {"part": 7, "role": "moral", "sceneMode": "full_broll", "vo": "Kalimat pelajaran berharga dari sejarah tersebut 8-12 kata."},
    {"part": 8, "role": "outro", "sceneMode": "outro",      "vo": "Pertanyaan penutup singkat seputar kisah sejarah ini untuk penonton?"}
  ]
}`;

  const hasil = await panggilGeminiJSON(prompt, 'Tahap 2 - Nulis Naskah Sejarah');
  if (!hasil || !Array.isArray(hasil.parts) || hasil.parts.length < 7) {
    throw new Error('Naskah dari Tahap 2 tidak lengkap.');
  }
  return hasil;
}

/* ===== TAHAP 3: DETEKSI KEYWORD JUDUL & GAMBAR BACKGROUND SEJARAH YANG RAME, HIDUP & SEIMBANG ===== */
async function tahap3GambarBackgroundPerAdegan(naskah, dim) {
  const kataJudul = JUDUL.split(/\s+/).filter(Boolean).join(', ');
  const daftarBagian = naskah.parts.map(p => `Bagian ${p.part} (${p.role}): "${p.vo}"`).join('\n');

  const prompt = `Kamu adalah Background Artist animasi sejarah 2D/3D modern dengan gaya visual CERAH, HIDUP, dan KAYA DETAIL LINGKUNGAN.
Judul Sejarah: "${JUDUL}"
Daftar Kata dalam Judul: [${kataJudul}]
Ukuran Kanvas: ${dim.width}x${dim.height} (viewBox wajib: '0 0 ${dim.width} ${dim.height}')

PROSEDUR WAJIB PENENTUAN BACKGROUND SEJARAH YANG "RAME" TAPI SEIMBANG:
1. Bedah kata-kata pada judul "${JUDUL}" ([${kataJudul}]) untuk menentukan latar tempat historis utamanya (contoh: Kerajaan/Nusantara -> panorama pegunungan hijau, candi/istana kuno berlapis, pepohonan tropis, awan berarak & langit cerah; Perang/Eropa -> benteng batu klasik, jembatan lengkung, bukit hijau & awan; Laut/Pelayaran -> pelabuhan kuno, kapal layar jauh di cakrawala, ombak & awan cerah; Mesir/Timur Tengah -> piramida, pilar kuil, bukit pasir keemasan & oasis).
2. WAJIB TERLIHAT HIDUP & BERLAPIS (TIDAK BOLEH SEPI / POLOS):
   - Setiap "bgSvg" WAJIB memiliki **16-22 elemen vektor tersusun rapi dalam 4 lapisan kedalaman**:
     * Lapisan 1: Langit cerah bergradasi hangat/biru segar + sinar matahari lembut.
     * Lapisan 2: Gugusan awan berlapis (3-4 awan lembut) + burung terbang kecil di kejauhan.
     * Lapisan 3: Pegunungan / bukit berlapis dua warna di cakrawala.
     * Lapisan 4: Siluet arsitektur bersejarah (candi, pilar, menara, gerbang, pepohonan, atau daratan) di bagian bawah-tengah dengan warna harmonis yang tidak bertabrakan dengan teks putih/kuning!
3. Terapkan latar tempat dari keyword judul tersebut pada semua bagian (Bagian 0 sampai Bagian ${naskah.parts.length - 1}) dengan variasi sudut pandang sesuai alur cerita VO tiap bagian.

Naskah per bagian:
${daftarBagian}

KELUARKAN HANYA JSON MURNI TANPA PENJELASAN:
{
  "detectedKeyword": "Keyword latar sejarah dari judul",
  "backgrounds": [
    {"part": 0, "bgSvg": "<svg viewBox='0 0 ${dim.width} ${dim.height}' xmlns='http://www.w3.org/2000/svg'>...</svg>"}
  ]
}`;

  const hasil = await panggilGeminiJSON(prompt, 'Tahap 3 - Keyword Judul & Background Hidup');
  if (hasil && hasil.detectedKeyword) {
    console.log('Keyword Background Sejarah dari Judul:', hasil.detectedKeyword);
  }
  const mapBg = new Map();
  if (hasil && Array.isArray(hasil.backgrounds)) {
    hasil.backgrounds.forEach(item => {
      if (typeof item.part === 'number' && item.bgSvg) mapBg.set(item.part, item.bgSvg);
    });
  }
  return mapBg;
}

/* ===== TAHAP 4: 2 SISTEM DETEKSI KATA NASKAH & KEYWORD + AMBIL ASET VEKTOR HD ASLI (PERTAHANKAN!) ===== */
const HD_ASSET_MAP = {
  tas: '1f392', ransel: '1f392', koper: '1f9f3', dompet: '1f45b', uang: '1f4b5', emas: '1fa99', harta: '1f48e', berlian: '1f48e',
  kunci: '1f511', gembok: '1f512', rahasia: '1f510', surat: '1f4dc', naskah: '1f4dc', prasasti: '1f4dc', dokumen: '1f4c4', buku: '1f4d6',
  peta: '1f5fa', kompas: '1f9ed', kaca: '1f50d', pembesar: '1f50d', mikroskop: '1f52c', teleskop: '1f52d', kamera: '1f4f8',
  foto: '1f5bc', lukisan: '1f5bc', seni: '1f3a8', kuas: '1f58c', mahkota: '1f451', raja: '1f451', ratu: '1f451', kerajaan: '1f3f0',
  pedang: '2694', perang: '2694', pertempuran: '2694', perisai: '1f6e1', prajurit: '1f6e1', piala: '1f3c6', medali: '1f3c5',
  jam: '23f3', waktu: '23f3', abad: '23f3', tahun: '23f3', sejarah: '1f3db', museum: '1f3db', candi: '1f3db', kuil: '1f3db',
  istana: '1f3f0', kastil: '1f3f0', benteng: '1f3f0', rumah: '1f3e0', kota: '1f3d9',
  gunung: '1f3d4', berapi: '1f30b', letusan: '1f30b', lava: '1f30b', laut: '1f30a', samudra: '1f30a', ombak: '1f30a', pulau: '1f3dd',
  nusantara: '1f3dd', hutan: '1f332', pohon: '1f333', bumi: '1f30d', dunia: '1f30d', global: '1f310', matahari: '2600', bulan: '1f319',
  bintang: '2b50', petir: '26a1', api: '1f525', air: '1f4a7', es: '1f9ca', salju: '2744', awan: '2601', pelangi: '1f308',
  otak: '1f9e0', jenius: '1f9e0', ide: '1f4a1', lampu: '1f4a1', mata: '1f441', senyum: '1f60a', wajah: '1f3ad', topeng: '1f3ad',
  jantung: '2764', hati: '2764', dna: '1f9ec', atom: '269b', kimia: '1f9ea', robot: '1f916', ai: '1f916', komputer: '1f4bb',
  hp: '1f4f1', sinyal: '1f4e1', roket: '1f680', pesawat: '2708', kapal: '1f6a2', pelayaran: '1f6a2', armada: '1f6a2', mobil: '1f697', kereta: '1f686',
  hiu: '1f988', paus: '1f40b', naga: '1f409', elang: '1f985', garuda: '1f985', singa: '1f981', kuda: '1f40e', serigala: '1f43a', dinosaurus: '1f996',
  misteri: '2753', tanya: '2753', bahaya: '26a0', peringatan: '26a0', target: '1f3af', fokus: '1f3af', grafik: '1f4c8', megafon: '1f4e2', viral: '1f525'
};

async function unduhAsetVektorHD(kataKunciRaw, unicodeFallback = '1f3db') {
  const kataBersih = String(kataKunciRaw || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  let code = '';

  for (const k of kataBersih) {
    if (HD_ASSET_MAP[k]) { code = HD_ASSET_MAP[k]; break; }
  }
  if (!code) {
    for (const k of kataBersih) {
      const foundKey = Object.keys(HD_ASSET_MAP).find(key => k.includes(key) || key.includes(k));
      if (foundKey) { code = HD_ASSET_MAP[foundKey]; break; }
    }
  }
  if (!code) code = unicodeFallback;

  const cdnUrls = [
    `https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/${code}.svg`,
    `https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/svg/${code}.svg`
  ];

  for (const u of cdnUrls) {
    try {
      const res = await fetch(u, { signal: AbortSignal.timeout(8000) });
      if (res.ok) {
        const svgText = await res.text();
        if (svgText.includes('<svg')) return svgText;
      }
    } catch (e) {}
  }
  return '';
}

async function tahap4BuatBrollDanSampul(naskah, dim) {
  const daftarBagian = naskah.parts.map(p =>
    `Bagian ${p.part} [mode: ${p.sceneMode}, role: ${p.role}]: "${p.vo}"`
  ).join('\n');

  const prompt = `Kamu adalah Visual Director & Semantic Asset Matcher untuk video sejarah HD.
Judul Sejarah: "${JUDUL}"

Naskah per bagian:
${daftarBagian}

TUGAS TAHAP 4 (SISTEM DETEKSI KATA NASKAH + KEYWORD TERDEKAT UNTUK B-ROLL HD & STIKER SAMPUL):
Untuk Sampul dan setiap bagian dengan mode "full_broll":
1. Baca kata-kata konkret yang diucapkan VO sejarah (contoh: "mahkota", "kerajaan", "pedang", "peta", "kapal", "gunung", "naskah", "jam pasir", "museum", "bumi", "kunci", "api", dll.).
2. Pilih nama benda konkret di "obj1Keyword" & "obj2Keyword" beserta kode hex Unicode emoji objek paling akurat di "unicode1" & "unicode2" (tanpa U+, huruf kecil, contoh: mahkota="1f451", istana/kerajaan="1f3f0", pedang="2694", gulungan naskah="1f4dc", peta dunia="1f5fa", kapal="1f6a2", kompas="1f9ed", museum/candi="1f3db", jam pasir="23f3", bumi="1f30d", gunung berapi="1f30b", perisai="1f6e1").

KELUARKAN HANYA JSON MURNI TANPA PENJELASAN:
{
  "palette": {"accent": "#38bdf8", "accent2": "#facc15", "text": "#ffffff"},
  "cover": {
    "kicker": "KISAH SEJARAH",
    "t1": "BARIS SATU",
    "t2": "BARIS DUA",
    "watch": "SIMAK SEJARAHNYA",
    "coverBgSvg": "<svg viewBox='0 0 ${dim.width} ${dim.height}' xmlns='http://www.w3.org/2000/svg'>...</svg>",
    "sticker1Keyword": "kata benda 1 judul",
    "sticker1Unicode": "1f451",
    "sticker2Keyword": "kata benda 2 judul",
    "sticker2Unicode": "1f4dc"
  },
  "srcLabel": "Sumber Sejarah",
  "brolls": [
    {
      "part": 1,
      "layout": "dual_broll",
      "anim": "pulse",
      "kicker": "BADGE 1-2 KATA",
      "title": "JUDUL ADEGAN",
      "sub": "Ringkasan 4-6 kata isi VO",
      "badge1": "Label Objek 1",
      "badge2": "Label Objek 2",
      "obj1Keyword": "kata objek 1 dari VO",
      "obj1Unicode": "1f3db",
      "obj2Keyword": "kata objek 2 dari VO",
      "obj2Unicode": "23f3"
    }
  ]
}`;

  const paket = await panggilGeminiJSON(prompt, 'Tahap 4 - Deteksi Kata & Keyword B-Roll HD');

  const cover = paket.cover || {};
  cover.sticker1 = await unduhAsetVektorHD(`${cover.sticker1Keyword || ''} ${JUDUL}`, cover.sticker1Unicode || '1f451');
  cover.sticker2 = await unduhAsetVektorHD(`${cover.sticker2Keyword || ''} ${JUDUL}`, cover.sticker2Unicode || '1f4dc');

  if (Array.isArray(paket.brolls)) {
    for (const br of paket.brolls) {
      const partObj = naskah.parts.find(p => p.part === br.part);
      const teksVo = partObj ? partObj.vo : '';
      br.svg1 = await unduhAsetVektorHD(`${br.obj1Keyword || ''} ${br.badge1 || ''} ${teksVo}`, br.obj1Unicode || '1f3db');
      br.svg2 = await unduhAsetVektorHD(`${br.obj2Keyword || ''} ${br.badge2 || ''} ${teksVo}`, br.obj2Unicode || '23f3');
    }
  }

  return paket;
}

/* ===== RAKIT SEMUA HASIL TAHAP 1-4 UNTUK TAHAP 5 RENDER ===== */
function rakitDataProduksi(naskah, mapBg, visualPaket, dim, ttsInfo) {
  const palette = Object.assign({ accent: '#38bdf8', accent2: '#facc15', text: '#ffffff' }, visualPaket.palette || {});
  const cover = visualPaket.cover || {};
  const mapBroll = new Map();

  if (Array.isArray(visualPaket.brolls)) {
    visualPaket.brolls.forEach(b => {
      if (typeof b.part === 'number') mapBroll.set(b.part, b);
    });
  }

  const cleanParts = naskah.parts.filter(p => (p.role || '').toLowerCase() !== 'cta');
  const transTypes = ['zoom_flash', 'slide_wipe', 'iris_pop', 'fade_glow'];

  const lines = cleanParts.map((p, idx) => {
    const role = p.role || 'story';
    const mode = p.sceneMode || (idx % 3 === 0 ? 'char_talk' : 'full_broll');
    const sc = role === 'outro' ? 'end' : (mode === 'char_talk' ? 'char_talk' : `b${idx}`);
    const trStyle = transTypes[idx % transTypes.length];
    const bgSvg = mapBg.get(p.part) || cover.coverBgSvg || '';
    const br = mapBroll.get(p.part) || null;

    let meta = null;
    if (br && mode === 'full_broll' && role !== 'outro') {
      meta = {
        brollType: 'full_broll',
        layout: br.layout || 'dual_broll',
        anim: br.anim || 'pulse',
        kicker: br.kicker || '',
        title: br.title || '',
        sub: br.sub || '',
        badge1: br.badge1 || '',
        badge2: br.badge2 || '',
        svg1: br.svg1 || '',
        svg2: br.svg2 || br.svg1 || ''
      };
    }

    return [sc, 'n', String(p.vo || '').trim(), trStyle, meta, bgSvg];
  });

  let title = String(naskah.videoTitle || JUDUL).trim();
  let tags = String(naskah.videoTags || '#sejarah #faktasejarah #ceritasejarah #youtube').trim();
  if (dim.aspect === '9/16') {
    if (!title.toLowerCase().includes('#shorts')) title += ' #Shorts';
    if (!tags.toLowerCase().includes('#shorts')) tags += ' #Shorts';
  }

  return {
    title,
    desc: String(naskah.videoDesc || title).trim(),
    tags,
    src: Array.isArray(naskah.sources) && naskah.sources.length ? naskah.sources : [JUDUL, 'Arsip & Literatur Sejarah'],
    palette,
    tx: {
      kicker: cover.kicker || 'KISAH SEJARAH',
      t1: cover.t1 || '',
      t2: cover.t2 || '',
      watch: cover.watch || 'SIMAK SEJARAHNYA',
      src: visualPaket.srcLabel || 'Sumber Sejarah'
    },
    coverBgSvg: cover.coverBgSvg || '',
    sticker1: cover.sticker1 || '',
    sticker2: cover.sticker2 || '',
    lines,
    watermark: WATERMARK_HANDLE,
    lang: ttsInfo.langCode,
    width: dim.width,
    height: dim.height,
    coverHold: COVER_HOLD_SEC
  };
}

/* ===== VOICE OVER PER-BAGIAN + KOREKSI OFFSET SILENCE UNTUK SUBTITLE 100% PRESISI ===== */
function getMediaDurationSec(filePath) {
  try {
    const out = execSync(
      `ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${filePath}"`,
      { encoding: 'utf8' }
    ).trim();
    const d = parseFloat(out);
    return Number.isFinite(d) && d > 0 ? d : 2.5;
  } catch (e) {
    return 2.5;
  }
}

function parseVttTime(ts) {
  const m = ts.trim().match(/(?:(\d+):)?(\d+):(\d+)[.,](\d+)/);
  if (!m) return 0;
  return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0) + Number((m[4] || '0').padEnd(3, '0').slice(0, 3)) / 1000;
}

// Hitung bobot kata berdasarkan panjang kata + jeda tanda baca (koma, titik, tanda tanya/seru)
function calcTokenWeight(tk) {
  const cl = tk.replace(/\*/g, '');
  const syl = Math.max(1, (cl.toLowerCase().replace(/ai|au|oi|ei/g, 'a').match(/[aiueo]/g) || []).length);
  let w = syl * 1.1 + cl.length * 0.25;
  if (/,/.test(cl)) w += 2.2;
  if (/[.!?]/.test(cl)) w += 3.0;
  return w;
}

function parseSinglePartVtt(tokens, vttPath, partDur) {
  const cues = [];
  if (fs.existsSync(vttPath)) {
    const rawVtt = fs.readFileSync(vttPath, 'utf8');
    const blocks = rawVtt.split(/\r?\n\r?\n/);
    for (const blk of blocks) {
      const lns = blk.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const timeLn = lns.find(s => s.includes('-->'));
      if (!timeLn) continue;
      const [tStartStr, tEndStr] = timeLn.split('-->');
      const sSec = parseVttTime(tStartStr);
      const eSec = parseVttTime(tEndStr);
      const txt = lns.slice(lns.indexOf(timeLn) + 1).join(' ').replace(/<[^>]+>/g, '').trim();
      if (!txt) continue;

      const subWords = txt.split(/\s+/).filter(Boolean);
      const totW = subWords.reduce((a, w) => a + calcTokenWeight(w), 0) || 1;
      let cur = sSec;
      const dur = Math.max(0.05, eSec - sSec);
      subWords.forEach(sw => {
        const wd = dur * (calcTokenWeight(sw) / totW);
        cues.push({ ss: cur, se: cur + wd });
        cur += wd;
      });
    }
  }

  // Normalisasi rentang cue VTT tepat ke [0 .. partDur] setelah keheningan awal/akhir dipangkas!
  if (cues.length > 0) {
    const firstStart = cues[0].ss;
    const lastEnd = Math.max(firstStart + 0.1, cues[cues.length - 1].se);
    const vttSpan = lastEnd - firstStart;
    const scaleFactor = partDur / vttSpan;

    const normCues = cues.map(c => ({
      ss: Math.max(0, (c.ss - firstStart) * scaleFactor),
      se: Math.min(partDur, (c.se - firstStart) * scaleFactor)
    }));

    const wordTimes = [];
    for (let w = 0; w < tokens.length; w++) {
      const idx = Math.min(normCues.length - 1, Math.floor((w / tokens.length) * normCues.length));
      const c = normCues[idx];
      wordTimes.push([c.ss, Math.max(c.ss + 0.06, c.se)]);
    }
    return wordTimes;
  }

  const weights = tokens.map(tk => calcTokenWeight(tk));
  const totW = weights.reduce((a, b) => a + b, 0) || 1;
  let cur = 0;
  return tokens.map((tk, idx) => {
    const wd = partDur * (weights[idx] / totW);
    const pair = [cur, cur + wd];
    cur += wd;
    return pair;
  });
}

async function buatAudioPerBagianPresisi(lines, outPath, ttsInfo) {
  fs.rmSync('vo_parts', { recursive: true, force: true });
  fs.mkdirSync('vo_parts', { recursive: true });

  const concatList = [];
  const lineTimings = [];
  let cursorSec = 0;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i][2];
    const cleanText = rawLine.replace(/\*/g, '').replace(/\s+/g, ' ').trim();
    const tokens = rawLine.split(/\s+/).filter(Boolean);
    const partMp3 = path.join('vo_parts', `p_${i}.mp3`);
    const partWav = path.join('vo_parts', `p_${i}.wav`);
    const partVtt = path.join('vo_parts', `p_${i}.vtt`);
    const partTxt = path.join('vo_parts', `p_${i}.txt`);
    fs.writeFileSync(partTxt, cleanText, 'utf8');

    let generated = false;

    if (ELEVENLABS_API_KEY) {
      try {
        const url = `https://api.elevenlabs.io/v1/text-to-speech/${ELEVENLABS_VOICE_ID}?output_format=mp3_44100_128`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'xi-api-key': ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(30000),
          body: JSON.stringify({
            text: cleanText,
            model_id: 'eleven_multilingual_v2',
            voice_settings: { stability: 0.42, similarity_boost: 0.80, style: 0.55, use_speaker_boost: true }
          })
        });
        if (res.ok) {
          fs.writeFileSync(partMp3, Buffer.from(await res.arrayBuffer()));
          generated = true;
        }
      } catch (e) {}
    }

    if (!generated) {
      try {
        execSync(
          `edge-tts --voice "${ttsInfo.edgeVoice}" --rate="-1%" --pitch="+1Hz" ` +
          `--file "${partTxt}" --write-media "${partMp3}" --write-subtitles "${partVtt}"`,
          { stdio: 'pipe' }
        );
        if (fs.existsSync(partMp3) && fs.statSync(partMp3).size > 500) generated = true;
      } catch (e) {}
    }

    if (!generated) {
      execSync(`python3 -c "from gtts import gTTS; text=open('${partTxt}').read(); gTTS(text=text, lang='${ttsInfo.gttsLang}').save('${partMp3}')"`, { stdio: 'pipe' });
    }

    execSync(
      `ffmpeg -y -i "${partMp3}" -af "silenceremove=start_periods=1:start_duration=0:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_duration=0:start_threshold=-45dB,areverse" -ar 44100 -ac 2 "${partWav}"`,
      { stdio: 'pipe' }
    );

    const partDur = getMediaDurationSec(partWav);
    const localWordTimes = parseSinglePartVtt(tokens, partVtt, partDur);

    const ss = Number(cursorSec.toFixed(3));
    const se = Number((cursorSec + partDur).toFixed(3));
    const wordTimes = localWordTimes.map(([ws, we]) => [
      Number((ss + Math.min(partDur, ws)).toFixed(3)),
      Number((ss + Math.min(partDur, Math.max(ws + 0.05, we))).toFixed(3))
    ]);

    lineTimings.push({ ss, se, wordTimes });
    concatList.push(`file '${path.resolve(partWav)}'`);
    cursorSec = se;

    if (i < lines.length - 1) {
      const gapWav = path.join('vo_parts', `gap_${i}.wav`);
      execSync(`ffmpeg -y -f lavfi -i "anullsrc=r=44100:cl=stereo:d=${PAUSE_BETWEEN_PARTS}" "${gapWav}"`, { stdio: 'pipe' });
      concatList.push(`file '${path.resolve(gapWav)}'`);
      cursorSec += PAUSE_BETWEEN_PARTS;
    }
  }

  fs.writeFileSync('vo_concat.txt', concatList.join('\n'), 'utf8');
  execSync(`ffmpeg -y -f concat -safe 0 -i vo_concat.txt -c:a libmp3lame -q:a 2 "${outPath}"`, { stdio: 'pipe' });
  console.log(`VO per bagian berhasil disinkronkan presisi (${lines.length} bagian, total ${cursorSec.toFixed(2)}s)!`);
  return lineTimings;
}

/* ===== BACKSOUND RILEKS BEBAS COPYRIGHT (WARM RHODES CHORD PROGRESSION) + SFX TRANSISI ===== */
function buatBacksoundRileks(totalLenSec, outBgmPath) {
  // Progresi akor rileks Cmaj7 -> Am7 -> Fmaj7 -> G6 (masing-masing 2 detik, berulang halus, 100% bebas copyright)
  const chords = [
    [261.63, 329.63, 392.00, 493.88], // Cmaj7
    [220.00, 261.63, 329.63, 392.00], // Am7
    [174.61, 220.00, 261.63, 329.63], // Fmaj7
    [196.00, 246.94, 293.66, 329.63]  // G6
  ];

  const barDur = 2.2;
  const numBars = Math.ceil(totalLenSec / barDur);
  const concatBars = [];
  fs.rmSync('bgm_bars', { recursive: true, force: true });
  fs.mkdirSync('bgm_bars', { recursive: true });

  for (let b = 0; b < 4; b++) {
    const ch = chords[b];
    const barFile = path.join('bgm_bars', `bar_${b}.wav`);
    // Gunakan gelombang segitiga lembut (aeval) + envelope fade-in/fade-out halus per ketukan seperti piano elektrik rileks
    execSync(
      `ffmpeg -y -f lavfi -i "aevalsrc='0.28*sin(2*PI*${ch[0]}*t)+0.06*sin(4*PI*${ch[0]}*t)':s=44100:d=${barDur}" ` +
      `-f lavfi -i "aevalsrc='0.24*sin(2*PI*${ch[1]}*t)+0.05*sin(4*PI*${ch[1]}*t)':s=44100:d=${barDur}" ` +
      `-f lavfi -i "aevalsrc='0.22*sin(2*PI*${ch[2]}*t)+0.04*sin(4*PI*${ch[2]}*t)':s=44100:d=${barDur}" ` +
      `-f lavfi -i "aevalsrc='0.20*sin(2*PI*${ch[3]}*t)':s=44100:d=${barDur}" ` +
      `-filter_complex "[0:a]afade=t=in:ss=0:d=0.18,afade=t=out:st=${barDur - 0.35}:d=0.35[n0];` +
      `[1:a]adelay=120|120,afade=t=in:ss=0.12:d=0.18,afade=t=out:st=${barDur - 0.35}:d=0.35[n1];` +
      `[2:a]adelay=240|240,afade=t=in:ss=0.24:d=0.18,afade=t=out:st=${barDur - 0.35}:d=0.35[n2];` +
      `[3:a]adelay=360|360,afade=t=in:ss=0.36:d=0.18,afade=t=out:st=${barDur - 0.35}:d=0.35[n3];` +
      `[n0][n1][n2][n3]amix=inputs=4:normalize=0,lowpass=f=1150,aecho=0.7:0.6:280:0.28,volume=0.22[out]" ` +
      `-map "[out]" -t ${barDur} -ar 44100 -ac 2 "${barFile}"`,
      { stdio: 'pipe' }
    );
  }

  for (let i = 0; i < numBars; i++) {
    concatBars.push(`file '${path.resolve(path.join('bgm_bars', `bar_${i % 4}.wav`))}'`);
  }
  fs.writeFileSync('bgm_concat.txt', concatBars.join('\n'), 'utf8');
  execSync(`ffmpeg -y -f concat -safe 0 -i bgm_concat.txt -t ${totalLenSec} -ar 44100 -ac 2 "${outBgmPath}"`, { stdio: 'pipe' });
}

function mixAudioWithBgmAndSfx(voPath, sceneTimes, totalLenSec, outWavPath) {
  const bgmTemp = 'bgm_temp.wav';
  const sfxTemp = 'sfx_temp.wav';

  buatBacksoundRileks(totalLenSec, bgmTemp);

  // SFX transisi whoosh lembut + bell chime halus di setiap pergantian adegan
  const activeTr = (sceneTimes || []).filter(st => st.t0 > 0.1).slice(0, 18);
  if (activeTr.length > 0) {
    const inputs = [`-f lavfi -i "anullsrc=r=44100:cl=stereo:d=${totalLenSec}"`];
    const filters = [];
    activeTr.forEach((tr, idx) => {
      const delayMs = Math.max(0, Math.round(tr.t0 * 1000));
      // Kombinasi soft air-whoosh + warm harmonic chime pada tiap transisi
      inputs.push(`-f lavfi -i "anoisesrc=color=pink:duration=0.26:amplitude=0.38"`);
      inputs.push(`-f lavfi -i "sine=frequency=587.33:duration=0.28"`);
      const nIdx = idx * 2 + 1;
      const cIdx = idx * 2 + 2;
      filters.push(
        `[${nIdx}:a]bandpass=f=760:width_type=h:w=650,afade=t=in:ss=0:d=0.06,afade=t=out:st=0.10:d=0.16,volume=0.58[w${idx}];` +
        `[${cIdx}:a]afade=t=in:ss=0:d=0.02,afade=t=out:st=0.06:d=0.22,volume=0.07[c${idx}];` +
        `[w${idx}][c${idx}]amix=inputs=2:normalize=0,adelay=${delayMs}|${delayMs}[s${idx}]`
      );
    });
    const mixLabels = ['[0:a]', ...activeTr.map((_, i) => `[s${i}]`)].join('');
    filters.push(`${mixLabels}amix=inputs=${activeTr.length + 1}:normalize=0[sfxout]`);
    execSync(`ffmpeg -y ${inputs.join(' ')} -filter_complex "${filters.join(';')}" -map "[sfxout]" -ar 44100 -ac 2 "${sfxTemp}"`, { stdio: 'pipe' });
  } else {
    execSync(`ffmpeg -y -f lavfi -i "anullsrc=r=44100:cl=stereo:d=${totalLenSec}" -ar 44100 -ac 2 "${sfxTemp}"`, { stdio: 'pipe' });
  }

  const voDelayMs = Math.round(COVER_HOLD_SEC * 1000);
  execSync(
    `ffmpeg -y -i "${voPath}" -i "${bgmTemp}" -i "${sfxTemp}" ` +
    `-filter_complex "[0:a]adelay=${voDelayMs}|${voDelayMs},apad=whole_dur=${totalLenSec},volume=1.35[vo];[1:a]volume=0.95[bgm];[2:a]volume=1.0[sfx];[vo][bgm][sfx]amix=inputs=3:normalize=0,alimiter=limit=0.96[final]" ` +
    `-map "[final]" -t ${totalLenSec} -ar 44100 -ac 2 "${outWavPath}"`,
    { stdio: 'pipe' }
  );
}

/* ===== SERVER LOKAL, TELEGRAM & YOUTUBE ===== */
function mulaiServerLokal(dir) {
  const mime = { '.html': 'text/html', '.js': 'application/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.json': 'application/json' };
  const server = http.createServer((req, res) => {
    const cleanUrl = decodeURIComponent((req.url || '/').split('?')[0]);
    const filePath = path.join(dir, cleanUrl === '/' ? 'index.html' : cleanUrl);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      res.writeHead(200, { 'Content-Type': mime[path.extname(filePath)] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    } else {
      res.writeHead(404); res.end('Not Found');
    }
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

async function kirimVideoTelegram(videoPath, data) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  const caption = `🎬 VIDEO SEJARAH SELESAI DIRENDER!\n\n📍 Judul: ${bersihkanMarkdown(data.title)}\n📝 ${bersihkanMarkdown(data.desc)}\n🏷️ ${bersihkanMarkdown(data.tags)}`;

  const form = new FormData();
  form.append('chat_id', TELEGRAM_CHAT_ID);
  form.append('caption', caption.slice(0, 1024));
  form.append('video', new Blob([fs.readFileSync(videoPath)], { type: 'video/mp4' }), 'video_sejarah.mp4');

  const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendVideo`, { method: 'POST', body: form });
  const json = await res.json();
  if (!json.ok) console.error('Gagal kirim video Telegram:', json);
}

async function uploadKeYouTube(videoPath, data) {
  if (!YT_CLIENT_ID || !YT_CLIENT_SECRET || !YT_REFRESH_TOKEN) return;
  try {
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: YT_CLIENT_ID,
        client_secret: YT_CLIENT_SECRET,
        refresh_token: YT_REFRESH_TOKEN,
        grant_type: 'refresh_token'
      })
    });
    const tokenData = await tokenRes.json();
    if (!tokenData.access_token) return;

    const metadata = {
      snippet: {
        title: data.title.slice(0, 100),
        description: `${data.desc}\n\n${data.tags}`,
        tags: data.tags.replace(/#/g, '').split(/\s+/).filter(Boolean),
        categoryId: '27'
      },
      status: { privacyStatus: 'public', selfDeclaredMadeForKids: false }
    };

    const fileSize = fs.statSync(videoPath).size;
    const initRes = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${tokenData.access_token}`,
        'Content-Type': 'application/json',
        'X-Upload-Content-Length': fileSize,
        'X-Upload-Content-Type': 'video/mp4'
      },
      body: JSON.stringify(metadata)
    });

    const uploadUrl = initRes.headers.get('location');
    if (!uploadUrl) return;

    const upRes = await fetch(uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Length': fileSize, 'Content-Type': 'video/mp4' },
      body: fs.readFileSync(videoPath)
    });
    const upData = await upRes.json();
    if (upData.id) {
      await kirimPesanTelegram(`✅ BERHASIL UPLOAD KE YOUTUBE!\nhttps://youtu.be/${upData.id}`);
    }
  } catch (err) {
    console.error('Error upload YouTube:', err.message);
  }
}

/* ===== EKSEKUSI UTAMA TAHAP 1 -> 2 -> 3 -> 4 -> 5 & 6 ===== */
(async () => {
  try {
    const dim = getDimensi(UKURAN);
    const ttsInfo = getBahasaConfig(BAHASA);

    await kirimPesanTelegram(
      `🔔 TAHAP 1 — Judul Sejarah diterima: ${JUDUL}\n` +
      `✍️ Tahap 2 — Menulis naskah cerita sejarah...`
    );

    console.log('=== TAHAP 2: Nulis naskah cerita sejarah dulu ===');
    const naskah = await tahap2NulisNaskah(ttsInfo);

    console.log('=== TAHAP 3: Deteksi keyword judul & gambar background sejarah hidup per adegan ===');
    const mapBg = await tahap3GambarBackgroundPerAdegan(naskah, dim);

    console.log('=== TAHAP 4: Deteksi kata naskah/keyword & ambil aset B-Roll HD ===');
    const visualPaket = await tahap4BuatBrollDanSampul(naskah, dim);

    const videoData = rakitDataProduksi(naskah, mapBg, visualPaket, dim, ttsInfo);

    console.log('=== TAHAP 5: Merekam suara VO per bagian & sinkronisasi subtitle presisi ===');
    const exactTimings = await buatAudioPerBagianPresisi(videoData.lines, 'vo.mp3', ttsInfo);
    if (exactTimings) videoData.lineTimings = exactTimings;

    videoData.audioUrl = 'vo.mp3';
    const charFile = cariFileKarakter();
    if (charFile) videoData.charUrl = charFile;

    let tpl = fs.readFileSync('template.html', 'utf8');
    const safeTitle = videoData.title.replace(/"/g, '&quot;');
    const safeJson = JSON.stringify(videoData).replace(/<\/script>/gi, '<\\/script>');

    tpl = tpl.replace('__TITLE__', () => safeTitle)
             .replace('__ASPECT__', () => dim.aspect)
             .replace('__VIDEO_DATA_JSON__', () => safeJson);
    fs.writeFileSync('index.html', tpl, 'utf8');

    const { server, port } = await mulaiServerLokal(process.cwd());
    const browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
    });
    const page = await browser.newPage({
      viewport: { width: dim.width, height: dim.height },
      deviceScaleFactor: 1
    });

    await page.goto(`http://127.0.0.1:${port}/index.html?autorender=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__ASSETS_READY === true, { timeout: 45000 });

    const totalLenSec = await page.evaluate(() => window.__VIDEO_LEN);
    const sceneTimes = await page.evaluate(() => window.__SCENE_TIMES || []);
    const fps = 30;
    const totalFrames = Math.ceil(totalLenSec * fps);

    fs.rmSync('frames', { recursive: true, force: true });
    fs.mkdirSync('frames', { recursive: true });

    for (let f = 0; f < totalFrames; f++) {
      await page.evaluate((t) => window.__renderFrameAt(t), f / fps);
      await page.screenshot({
        path: path.join('frames', `f_${String(f).padStart(5, '0')}.jpg`),
        type: 'jpeg',
        quality: 94,
        clip: { x: 0, y: 0, width: dim.width, height: dim.height }
      });
      if (f % 150 === 0) console.log(`Render progress: ${f}/${totalFrames} frame...`);
    }

    await browser.close();
    server.close();

    mixAudioWithBgmAndSfx('vo.mp3', sceneTimes, totalLenSec, 'mixed_audio.wav');
    execSync(
      `ffmpeg -y -framerate ${fps} -i frames/f_%05d.jpg -i mixed_audio.wav ` +
      `-vf "scale=${dim.width}:${dim.height}:flags=lanczos,setsar=1" ` +
      `-c:v libx264 -preset fast -crf 19 -pix_fmt yuv420p -c:a aac -b:a 192k -shortest output_final.mp4`,
      { stdio: 'inherit' }
    );

    await kirimVideoTelegram('output_final.mp4', videoData);
    await uploadKeYouTube('output_final.mp4', videoData);

    console.log('=== SELESAI 100%! ===');
  } catch (err) {
    console.error('TERJADI ERROR:', err);
    await kirimPesanTelegram(`❌ GAGAL RENDER VIDEO!\nError: ${err.message}`);
    process.exit(1);
  }
})();
