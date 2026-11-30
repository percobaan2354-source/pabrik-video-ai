/* ===== SCRIPT UTAMA: buat_video.js (Pipeline 6 Tahap Utuh + Routing B-Roll vs BG Dramatis + VO Santai Menjiwai + Transisi Jelas) ===== */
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

const COVER_HOLD_SEC = 1.75;
const PAUSE_BETWEEN_PARTS = 0.34; // Jeda napas santai antar kalimat agar narator menjiwai & tidak buru-buru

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

/* ===== TAHAP 2: NULIS NASKAH SEJARAH SANTAI, MENJIWAI & SMART ROUTING (B-ROLL vs BG DRAMATIS) ===== */
async function tahap2NulisNaskah(ttsInfo) {
  const prompt = `Kamu adalah pendongeng sejarah (storyteller) YouTube yang gaya bicaranya SANGAT SANTAI, RILEKS, HANGAT, dan MENJIWAI seperti manusia asli bercerita langsung di depan mikrofon (tidak kaku dan tidak terburu-buru).
Judul / Topik Sejarah: "${JUDUL}"
Bahasa: ${BAHASA} (${ttsInfo.langCode})

Tulis naskah VO cerita sejarah lengkap terbagi menjadi 9 bagian berurutan khusus membahas "${JUDUL}".
ATURAN GAYA BICARA MENJIWAI (PENTING!):
- Tulis seperti orang bercerita santai: sisipkan jeda retoris alami menggunakan tanda koma (',') dan elipsis ('...') di tempat narator mengambil napas atau memberi penekanan emosi!
- DILARANG KERAS memasukkan iklan/CTA "cek link di bio" atau promosi tools apa pun.
- Panjang tiap bagian 8-12 kata.
- Tandai 1-2 kata kunci di setiap bagian dengan *kata* untuk sorotan kuning.

ATURAN PEMILIHAN ADEGAN ("sceneMode" & "bgEffect"):
1. "char_talk": Karakter utama setengah badan berbicara santai ke penonton (untuk hook pembuka & refleksi).
2. "full_broll": Gunakan HANYA jika isi kalimat VO menyebut **benda/objek fisik konkret** yang jelas divisualkan dalam 2 kartu ikon (misalnya: kota, peta, catatan kuno, roti, mahkota, pedang, kapal, prasasti, koin, buku).
3. "bg_drama": Gunakan jika isi kalimat VO menceritakan **aksi kejadian alam / peristiwa dramatis besar** yang tidak pas kalau cuma ditaruh di kotak kecil — contoh: gunung meletus duarr, hujan abu/lava, banjir besar, pertempuran, runtuhnya bangunan, kota terkubur! Pada mode "bg_drama", kotak B-Roll ditiadakan dan kejadian dramatis itu langsung digambar bergerak penuh di BACKGROUND!
   - Jika memakai "bg_drama", tentukan "bgEffect": "eruption" (gunung meletus + lava + ledakan), "ash_storm" (awan panas / hujan abu / badai), "battle_fire" (kobaran api / perang / runtuh), atau "epic_sky" (cahaya epik / langit dramatis).

KELUARKAN HANYA JSON MURNI TANPA PENJELASAN:
{
  "videoTitle": "Judul video sejarah YouTube menarik",
  "videoDesc": "Deskripsi singkat sejarah 2 kalimat",
  "videoTags": "#sejarah #faktasejarah #ceritasejarah #storytelling #youtube",
  "sources": ["Catatan Sejarah Utama", "Arsip & Literatur Sejarah"],
  "parts": [
    {"part": 0, "role": "hook",  "sceneMode": "char_talk",  "bgEffect": "epic_sky",  "vo": "Bayangkan... sebuah kota megah, lenyap total hanya dalam satu malam!"},
    {"part": 1, "role": "story", "sceneMode": "full_broll", "bgEffect": "epic_sky",  "vo": "Tahun tujuh sembilan Masehi, Pompeii adalah pusat kemewahan Kekaisaran Romawi."},
    {"part": 2, "role": "story", "sceneMode": "bg_drama",   "bgEffect": "eruption",  "vo": "Mendadak... Gunung Vesuvius meledak hebat, dan menyemburkan lava membara!"},
    {"part": 3, "role": "story", "sceneMode": "char_talk",  "bgEffect": "ash_storm", "vo": "Hebatnya, catatan saksi mata Plinius Muda, menjadi bukti sejarah tunggal."},
    {"part": 4, "role": "story", "sceneMode": "bg_drama",   "bgEffect": "ash_storm", "vo": "Awan panas piroklastik menerjang cepat, membekukan seluruh kota dalam sekejap."},
    {"part": 5, "role": "story", "sceneMode": "full_broll", "bgEffect": "ash_storm", "vo": "Kota ini terkubur tanah tebal, selama ribuan tahun lamanya."},
    {"part": 6, "role": "story", "sceneMode": "full_broll", "bgEffect": "epic_sky",  "vo": "Arkeolog bahkan menemukan roti utuh, yang masih tersimpan di oven!"},
    {"part": 7, "role": "moral", "sceneMode": "char_talk",  "bgEffect": "epic_sky",  "vo": "Tragedi ini mengingatkan kita... betapa kecilnya manusia di hadapan alam."},
    {"part": 8, "role": "outro", "sceneMode": "outro",      "bgEffect": "epic_sky",  "vo": "Menurutmu... apakah masih ada kota kuno lain yang belum terungkap?"}
  ]
}`;

  const hasil = await panggilGeminiJSON(prompt, 'Tahap 2 - Nulis Naskah Sejarah & Smart Routing');
  if (!hasil || !Array.isArray(hasil.parts) || hasil.parts.length < 7) {
    throw new Error('Naskah dari Tahap 2 tidak lengkap.');
  }
  return hasil;
}

/* ===== TAHAP 3: DETEKSI 2-CARA (KEYWORD JUDUL + AKSI VO) & GAMBAR BACKGROUND DRAMATIS HALUS ===== */
async function tahap3GambarBackgroundPerAdegan(naskah, dim) {
  const kataJudul = JUDUL.split(/\s+/).filter(Boolean).join(', ');
  const daftarBagian = naskah.parts.map(p =>
    `Bagian ${p.part} [mode: ${p.sceneMode}, efek: ${p.bgEffect || 'epic_sky'}]: "${p.vo}"`
  ).join('\n');

  const prompt = `Kamu adalah Senior Environment & Background Illustrator untuk animasi sejarah berkualitas tinggi.
Judul Sejarah: "${JUDUL}"
Keyword Judul: [${kataJudul}]
Ukuran Kanvas: ${dim.width}x${dim.height} (viewBox wajib: '0 0 ${dim.width} ${dim.height}')

SISTEM DETEKSI BACKGROUND 2-CARA:
- Cara 1 (Keyword Judul): Gunakan setting tempat dari judul "${JUDUL}" sebagai identitas latar utama.
- Cara 2 (Aksi/Peristiwa Kalimat VO): Jika pada suatu bagian VO menceritakan kejadian dramatis (misalnya "gunung meletus", "awan panas", "perang", "pelayaran badai"), GAMBAR KEJADIAN ITU SECARA UTUH & DRAMATIS DI BACKGROUND SVG-NYA!
  * Contoh jika "gunung meletus": gambar kerucut gunung berapi besar yang megah (bukan segitiga polos!), kawah terbuka lebar menyemburkan kolom asap vulkanik raksasa, lelehan lava oranye-merah menyala menuruni lereng, serta langit senja vulkanik dramatis!
  * Contoh jika latar normal/cerah: gambar arsitektur bersejarah detail (pilar batu marmer, kubah, bukit bertingkat, awan lembut berlapis, cahaya matahari keemasan) dengan gradasi warna halus dan enak dilihat (TIDAK kaku dan TIDAK burik).

Naskah per bagian:
${daftarBagian}

ATURAN TEKNIS SVG AGAR HALUS & TIDAK KAKU:
- Gunakan <defs> dengan <linearGradient> & <radialGradient> multi-stop yang lembut.
- Gunakan kurva halus (<path d="M... C... Q...">) untuk awan, asap, pegunungan, dan lava — JANGAN pakai segitiga/kotak kaku seadanya!
- Minimal 16 elemen SVG berlapis per adegan.

KELUARKAN HANYA JSON MURNI TANPA PENJELASAN:
{
  "detectedKeyword": "Keyword latar sejarah & aksi VO",
  "backgrounds": [
    {"part": 0, "bgSvg": "<svg viewBox='0 0 ${dim.width} ${dim.height}' xmlns='http://www.w3.org/2000/svg'>...</svg>"}
  ]
}`;

  const hasil = await panggilGeminiJSON(prompt, 'Tahap 3 - Background 2-Cara (Judul + Aksi VO)');
  if (hasil && hasil.detectedKeyword) {
    console.log('Keyword Background Terdeteksi:', hasil.detectedKeyword);
  }
  const mapBg = new Map();
  if (hasil && Array.isArray(hasil.backgrounds)) {
    hasil.backgrounds.forEach(item => {
      if (typeof item.part === 'number' && item.bgSvg) mapBg.set(item.part, item.bgSvg);
    });
  }
  return mapBg;
}

/* ===== TAHAP 4: SUPER UPGRADE B-ROLL (2 SISTEM DETEKSI + LABEL TERKUNCI 1:1 DENGAN IKON) ===== */
// Setiap entri punya kode Unicode HD + Label Kanonik Indonesia agar label di bawah kartu TIDAK PERNAH MELESET dari gambarnya!
const HD_ASSET_CATALOG = [
  { keys: ['kota', 'bangunan', 'gedung', 'pompeii', 'romawi', 'perkotaan'], code: '1f3db', label: 'KOTA KUNO' },
  { keys: ['arsitektur', 'modern', 'metropolis', 'pencakar'], code: '1f3d9', label: 'KOTA MEGAH' },
  { keys: ['istana', 'kerajaan', 'kastil', 'benteng', 'dinasti'], code: '1f3f0', label: 'KERAJAAN' },
  { keys: ['peta', 'wilayah', 'kekaisaran', 'empire', 'daerah'], code: '1f5fa', label: 'PETA WILAYAH' },
  { keys: ['bumi', 'dunia', 'global', 'planet', 'alam'], code: '1f30d', label: 'BUMI & ALAM' },
  { keys: ['gunung', 'vesuvius', 'krakatau', 'merapi', 'vulkanik'], code: '1f30b', label: 'GUNUNG BERAPI' },
  { keys: ['puncak', 'pegunungan', 'bukit', 'lembah'], code: '1f3d4', label: 'PEGUNUNGAN' },
  { keys: ['api', 'lava', 'panas', 'kebakaran', 'bara'], code: '1f525', label: 'API & LAVA' },
  { keys: ['roti', 'makanan', 'gandum', 'oven', 'hidangan'], code: '1f35e', label: 'ROTI KUNO' },
  { keys: ['catatan', 'naskah', 'surat', 'gulungan', 'prasasti', 'plinius'], code: '1f4dc', label: 'NASKAH KUNO' },
  { keys: ['buku', 'sejarah', 'literatur', 'kitab', 'catatan'], code: '1f4d6', label: 'BUKU SEJARAH' },
  { keys: ['arkeolog', 'penelitian', 'bukti', 'temuan', 'kaca', 'pembesar'], code: '1f50d', label: 'PENELITIAN' },
  { keys: ['jam', 'waktu', 'abad', 'tahun', 'ribuan', 'masa'], code: '23f3', label: 'WAKTU & ABAD' },
  { keys: ['mahkota', 'raja', 'ratu', 'kaisar', 'penguasa'], code: '1f451', label: 'MAHKOTA RAJA' },
  { keys: ['pedang', 'perang', 'pertempuran', 'senjata', 'pasukan'], code: '2694', label: 'PERTEMPURAN' },
  { keys: ['perisai', 'pertahanan', 'pelindung', 'prajurit'], code: '1f6e1', label: 'PERISAI' },
  { keys: ['kapal', 'pelayaran', 'armada', 'laut', 'samudra'], code: '1f6a2', label: 'KAPAL LAYAR' },
  { keys: ['kompas', 'navigasi', 'penjelajah', 'arah'], code: '1f9ed', label: 'KOMPAS' },
  { keys: ['harta', 'emas', 'koin', 'kemewahan', 'kekayaan', 'berlian'], code: '1f48e', label: 'HARTA KUNO' },
  { keys: ['uang', 'ekonomi', 'perdagangan', 'pasar'], code: '1fa99', label: 'KOIN EMAS' },
  { keys: ['lukisan', 'seni', 'patung', 'galeri', 'museum'], code: '1f5bc', label: 'KARYA SENI' },
  { keys: ['tas', 'ransel', 'koper', 'bekal'], code: '1f392', label: 'TAS BEKAL' },
  { keys: ['kunci', 'rahasia', 'misteri', 'terungkap'], code: '1f511', label: 'KUNCI MISTERI' },
  { keys: ['otak', 'jenius', 'ilmuwan', 'pemikiran', 'strategi'], code: '1f9e0', label: 'PEMIKIRAN' },
  { keys: ['lampu', 'ide', 'penemuan', 'inovasi'], code: '1f4a1', label: 'PENEMUAN' },
  { keys: ['tengkorak', 'fosil', 'kerangka', 'purba'], code: '1f480', label: 'FOSIL PURBA' },
  { keys: ['tanah', 'terkubur', 'lapisan', 'penggalian', 'situs'], code: '1f3dd', label: 'SITUS PURBA' }
];

const UNICODE_TO_LABEL = new Map(HD_ASSET_CATALOG.map(item => [item.code, item.label]));

async function cariDanUnduhAsetHD(kataNaskah, keywordCadangan, unicodeHint, fallbackIdx = 0) {
  const gabung = `${kataNaskah || ''} ${keywordCadangan || ''}`
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  let chosen = null;

  // Cara 1: Deteksi langsung dari kata konkret dalam kalimat VO
  for (const token of gabung) {
    const exact = HD_ASSET_CATALOG.find(item => item.keys.includes(token));
    if (exact) { chosen = exact; break; }
  }

  // Cara 2: Deteksi keyword terdekat / kemiripan kata
  if (!chosen) {
    for (const token of gabung) {
      if (token.length < 3) continue;
      const partial = HD_ASSET_CATALOG.find(item =>
        item.keys.some(k => token.includes(k) || k.includes(token))
      );
      if (partial) { chosen = partial; break; }
    }
  }

  // Cara 3: Gunakan unicodeHint dari Gemini jika valid di katalog
  if (!chosen && unicodeHint) {
    const cleanCode = String(unicodeHint).toLowerCase().replace(/^u\+/, '').trim();
    const byCode = HD_ASSET_CATALOG.find(item => item.code === cleanCode);
    if (byCode) chosen = byCode;
    else if (/^[0-9a-f]{4,5}$/.test(cleanCode)) {
      chosen = { code: cleanCode, label: UNICODE_TO_LABEL.get(cleanCode) || (keywordCadangan || 'ARTEFAK').toUpperCase().slice(0, 16) };
    }
  }

  if (!chosen) {
    chosen = HD_ASSET_CATALOG[fallbackIdx % HD_ASSET_CATALOG.length];
  }

  const cdnUrls = [
    `https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/${chosen.code}.svg`,
    `https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/svg/${chosen.code}.svg`
  ];

  for (const u of cdnUrls) {
    try {
      const res = await fetch(u, { signal: AbortSignal.timeout(8000) });
      if (res.ok) {
        const svgText = await res.text();
        if (svgText.includes('<svg')) {
          return { svg: svgText, label: chosen.label, code: chosen.code };
        }
      }
    } catch (e) {}
  }
  return { svg: '', label: chosen.label, code: chosen.code };
}

async function tahap4BuatBrollDanSampul(naskah, dim) {
  const brollParts = naskah.parts.filter(p => p.sceneMode === 'full_broll');
  const daftarBagian = brollParts.map(p =>
    `Bagian ${p.part}: "${p.vo}"`
  ).join('\n');

  const prompt = `Kamu adalah Visual Director untuk video sejarah HD.
Judul Sejarah: "${JUDUL}"

Daftar bagian yang memakai B-Roll Objek Konkret ("full_broll"):
${daftarBagian}

TUGAS TAHAP 4:
1. Untuk Sampul ("cover"): tentukan "kicker", "t1", "t2", "watch", "coverBgSvg" (latar sampul sejarah indah & hidup), serta 2 kata benda utama judul ("sticker1Word", "sticker1Unicode", "sticker2Word", "sticker2Unicode").
2. Untuk setiap bagian "full_broll" di atas:
   - Ekstrak 2 benda konkret yang BENAR-BENAR ada di kalimat VO bagian tersebut ("obj1Word" & "obj2Word") beserta kode Unicode Twemoji yang cocok ("obj1Unicode" & "obj2Unicode", contoh: kota="1f3db", peta="1f5fa", roti="1f35e", catatan/naskah="1f4dc", jam="23f3", kaca pembesar="1f50d", mahkota="1f451", pedang="2694", kapal="1f6a2", harta="1f48e", tanah/situs="1f3dd").
   - Tulis "sub": ringkasan 4-6 kata yang persis sesuai kalimat VO bagian tersebut.

KELUARKAN HANYA JSON MURNI TANPA PENJELASAN:
{
  "palette": {"accent": "#38bdf8", "accent2": "#facc15", "text": "#ffffff"},
  "cover": {
    "kicker": "KISAH SEJARAH",
    "t1": "BARIS SATU",
    "t2": "BARIS DUA",
    "watch": "SIMAK SEJARAHNYA",
    "coverBgSvg": "<svg viewBox='0 0 ${dim.width} ${dim.height}' xmlns='http://www.w3.org/2000/svg'>...</svg>",
    "sticker1Word": "benda 1 judul",
    "sticker1Unicode": "1f30b",
    "sticker2Word": "benda 2 judul",
    "sticker2Unicode": "1f3db"
  },
  "srcLabel": "Sumber Sejarah",
  "brolls": [
    {
      "part": 1,
      "layout": "dual_broll",
      "anim": "pulse",
      "kicker": "BADGE 1-2 KATA",
      "title": "JUDUL SINGKAT",
      "sub": "Ringkasan 4-6 kata isi VO",
      "obj1Word": "benda 1 dari VO",
      "obj1Unicode": "1f3db",
      "obj2Word": "benda 2 dari VO",
      "obj2Unicode": "1f5fa"
    }
  ]
}`;

  const paket = await panggilGeminiJSON(prompt, 'Tahap 4 - Super Upgrade B-Roll & Sinkronisasi Label');

  const cover = paket.cover || {};
  const st1 = await cariDanUnduhAsetHD(cover.sticker1Word, JUDUL, cover.sticker1Unicode, 0);
  const st2 = await cariDanUnduhAsetHD(cover.sticker2Word, JUDUL, cover.sticker2Unicode, 3);
  cover.sticker1 = st1.svg;
  cover.sticker2 = st2.svg;

  if (Array.isArray(paket.brolls)) {
    for (let i = 0; i < paket.brolls.length; i++) {
      const br = paket.brolls[i];
      const partObj = naskah.parts.find(p => p.part === br.part);
      const teksVo = partObj ? partObj.vo : '';

      const asset1 = await cariDanUnduhAsetHD(br.obj1Word, teksVo, br.obj1Unicode, i * 2);
      // Pastikan asset2 berbeda dari asset1 agar 2 kartu tampil variatif
      const teksSisa = teksVo.replace(new RegExp(br.obj1Word || '___', 'gi'), '');
      let asset2 = await cariDanUnduhAsetHD(br.obj2Word, teksSisa, br.obj2Unicode, i * 2 + 1);
      if (asset2.code === asset1.code) {
        asset2 = await cariDanUnduhAsetHD(br.obj2Word, '', br.obj2Unicode, i * 2 + 4);
      }

      br.svg1 = asset1.svg;
      br.svg2 = asset2.svg;
      // Kunci label langsung dari aset yang terpasang sehingga 100% cocok dengan gambarnya!
      br.badge1 = asset1.label;
      br.badge2 = asset2.label;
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
  const transTypes = ['curtain_wipe', 'iris_zoom', 'flash_slide', 'curtain_wipe'];

  const lines = cleanParts.map((p, idx) => {
    const role = p.role || 'story';
    let mode = p.sceneMode || 'char_talk';
    if (role === 'outro') mode = 'outro';

    const sc = role === 'outro' ? 'end' : (mode === 'char_talk' ? 'char_talk' : (mode === 'bg_drama' ? 'bg_drama' : `b${idx}`));
    const trStyle = transTypes[idx % transTypes.length];
    const bgSvg = mapBg.get(p.part) || cover.coverBgSvg || '';
    const br = mapBroll.get(p.part) || null;

    let meta = {
      bgEffect: p.bgEffect || 'epic_sky'
    };

    if (br && mode === 'full_broll') {
      meta = {
        brollType: 'full_broll',
        bgEffect: p.bgEffect || 'epic_sky',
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

/* ===== VOICE OVER SANTAI & MENJIWAI PER-BAGIAN + WORD-SYNC PRESISI ===== */
function getMediaDurationSec(filePath) {
  try {
    const out = execSync(
      `ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${filePath}"`,
      { encoding: 'utf8' }
    ).trim();
    const d = parseFloat(out);
    return Number.isFinite(d) && d > 0 ? d : 2.8;
  } catch (e) {
    return 2.8;
  }
}

function parseVttTime(ts) {
  const m = ts.trim().match(/(?:(\d+):)?(\d+):(\d+)[.,](\d+)/);
  if (!m) return 0;
  return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0) + Number((m[4] || '0').padEnd(3, '0').slice(0, 3)) / 1000;
}

function calcTokenWeight(tk) {
  const cl = tk.replace(/\*/g, '');
  const syl = Math.max(1, (cl.toLowerCase().replace(/ai|au|oi|ei/g, 'a').match(/[aiueo]/g) || []).length);
  let w = syl * 1.15 + cl.length * 0.22;
  if (/,/.test(cl)) w += 2.6;
  if (/\.\.\./.test(cl)) w += 3.4;
  else if (/[.!?]/.test(cl)) w += 3.0;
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
            voice_settings: { stability: 0.36, similarity_boost: 0.82, style: 0.65, use_speaker_boost: true }
          })
        });
        if (res.ok) {
          fs.writeFileSync(partMp3, Buffer.from(await res.arrayBuffer()));
          generated = true;
        }
      } catch (e) {}
    }

    // Tempo santai & menjiwai (--rate="-11%" dan pitch hangat "-1Hz")
    if (!generated) {
      try {
        execSync(
          `edge-tts --voice "${ttsInfo.edgeVoice}" --rate="-11%" --pitch="-1Hz" ` +
          `--file "${partTxt}" --write-media "${partMp3}" --write-subtitles "${partVtt}"`,
          { stdio: 'pipe' }
        );
        if (fs.existsSync(partMp3) && fs.statSync(partMp3).size > 500) generated = true;
      } catch (e) {}
    }

    if (!generated) {
      execSync(`python3 -c "from gtts import gTTS; text=open('${partTxt}').read(); gTTS(text=text, lang='${ttsInfo.gttsLang}', slow=False).save('${partMp3}')"`, { stdio: 'pipe' });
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
  console.log(`VO santai & menjiwai berhasil disinkronkan (${lines.length} bagian, total ${cursorSec.toFixed(2)}s)!`);
  return lineTimings;
}

/* ===== BACKSOUND RILEKS BEBAS COPYRIGHT + SFX TRANSISI JELAS ===== */
function buatBacksoundRileks(totalLenSec, outBgmPath) {
  const chords = [
    [261.63, 329.63, 392.00, 493.88], // Cmaj7
    [220.00, 261.63, 329.63, 392.00], // Am7
    [174.61, 220.00, 261.63, 329.63], // Fmaj7
    [196.00, 246.94, 293.66, 329.63]  // G6
  ];

  const barDur = 2.4;
  const numBars = Math.ceil(totalLenSec / barDur);
  const concatBars = [];
  fs.rmSync('bgm_bars', { recursive: true, force: true });
  fs.mkdirSync('bgm_bars', { recursive: true });

  for (let b = 0; b < 4; b++) {
    const ch = chords[b];
    const barFile = path.join('bgm_bars', `bar_${b}.wav`);
    execSync(
      `ffmpeg -y -f lavfi -i "aevalsrc='0.28*sin(2*PI*${ch[0]}*t)+0.06*sin(4*PI*${ch[0]}*t)':s=44100:d=${barDur}" ` +
      `-f lavfi -i "aevalsrc='0.24*sin(2*PI*${ch[1]}*t)+0.05*sin(4*PI*${ch[1]}*t)':s=44100:d=${barDur}" ` +
      `-f lavfi -i "aevalsrc='0.22*sin(2*PI*${ch[2]}*t)+0.04*sin(4*PI*${ch[2]}*t)':s=44100:d=${barDur}" ` +
      `-f lavfi -i "aevalsrc='0.20*sin(2*PI*${ch[3]}*t)':s=44100:d=${barDur}" ` +
      `-filter_complex "[0:a]afade=t=in:ss=0:d=0.20,afade=t=out:st=${barDur - 0.38}:d=0.38[n0];` +
      `[1:a]adelay=140|140,afade=t=in:ss=0.14:d=0.20,afade=t=out:st=${barDur - 0.38}:d=0.38[n1];` +
      `[2:a]adelay=280|280,afade=t=in:ss=0.28:d=0.20,afade=t=out:st=${barDur - 0.38}:d=0.38[n2];` +
      `[3:a]adelay=420|420,afade=t=in:ss=0.42:d=0.20,afade=t=out:st=${barDur - 0.38}:d=0.38[n3];` +
      `[n0][n1][n2][n3]amix=inputs=4:normalize=0,lowpass=f=1100,aecho=0.7:0.6:300:0.30,volume=0.22[out]" ` +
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

  const activeTr = (sceneTimes || []).filter(st => st.t0 > 0.1).slice(0, 18);
  if (activeTr.length > 0) {
    const inputs = [`-f lavfi -i "anullsrc=r=44100:cl=stereo:d=${totalLenSec}"`];
    const filters = [];
    activeTr.forEach((tr, idx) => {
      const delayMs = Math.max(0, Math.round(tr.t0 * 1000));
      inputs.push(`-f lavfi -i "anoisesrc=color=pink:duration=0.32:amplitude=0.48"`);
      inputs.push(`-f lavfi -i "sine=frequency=523.25:duration=0.32"`);
      const nIdx = idx * 2 + 1;
      const cIdx = idx * 2 + 2;
      filters.push(
        `[${nIdx}:a]bandpass=f=680:width_type=h:w=620,afade=t=in:ss=0:d=0.07,afade=t=out:st=0.14:d=0.18,volume=0.72[w${idx}];` +
        `[${cIdx}:a]afade=t=in:ss=0:d=0.02,afade=t=out:st=0.08:d=0.24,volume=0.09[c${idx}];` +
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
      `✍️ Tahap 2 — Menulis naskah storytelling santai & menjiwai...`
    );

    console.log('=== TAHAP 2: Nulis naskah sejarah & routing B-Roll vs BG Dramatis ===');
    const naskah = await tahap2NulisNaskah(ttsInfo);

    console.log('=== TAHAP 3: Deteksi 2-cara background (Keyword Judul + Aksi Dramatis VO) ===');
    const mapBg = await tahap3GambarBackgroundPerAdegan(naskah, dim);

    console.log('=== TAHAP 4: Super upgrade B-Roll HD & sinkronisasi label 1:1 ===');
    const visualPaket = await tahap4BuatBrollDanSampul(naskah, dim);

    const videoData = rakitDataProduksi(naskah, mapBg, visualPaket, dim, ttsInfo);

    console.log('=== TAHAP 5: Merekam suara VO santai & sinkronisasi subtitle presisi ===');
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
