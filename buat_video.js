/* ===== SCRIPT UTAMA: buat_video.js (Pipeline 6 Tahap Utuh: Judul -> Naskah -> Keyword BG -> B-Roll & Stiker 3D -> VO Manusia Asli & Render) ===== */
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

/* ===== TAHAP 2: NULIS NASKAH DULU (DENGAN INTONASI & JEDA MANUSIA ASLI) ===== */
async function tahap2NulisNaskah(ttsInfo) {
  const prompt = `Kamu adalah penulis naskah storytelling viral yang gaya bicaranya SANGAT NATURAL seperti manusia asli mengobrol (bukan gaya baca berita kaku).
Judul yang diterima: "${JUDUL}"
Bahasa: ${BAHASA} (${ttsInfo.langCode})

Tulis naskah VO lengkap terbagi menjadi 10 bagian berurutan dari awal sampai akhir khusus membahas "${JUDUL}".
ATURAN INTONASI & GAYA BICARA MANUSIA ASLI:
- Gunakan bahasa lisan yang mengalir, hidup, dan ekspresif.
- Sisipkan tanda baca jeda alami (koma ',', elipsis '...', tanda tanya '?', tanda seru '!') di tempat narator mengambil napas atau memberi penekanan emosi.
- Panjang tiap bagian ideal 8-12 kata.
- Tandai 1-2 kata kunci di setiap bagian dengan *kata* untuk highlight karaoke.
- Tentukan "brollType": "small_broll" (B-Roll 3D kecil di atas + karakter setengah badan di bawah) atau "full_broll" (B-Roll 3D gede memenuhi panggung).

KELUARKAN HANYA JSON MURNI TANPA PENJELASAN:
{
  "videoTitle": "Judul video menarik",
  "videoDesc": "Deskripsi singkat 2 kalimat",
  "videoTags": "#edukasi #faktaunik #storytelling",
  "sources": ["Referensi Utama Topik", "Sumber Pendukung"],
  "parts": [
    {"part": 0, "role": "hook", "brollType": "small_broll", "vo": "Pernah dengar nggak, kenapa tempat ini disebut *paling misterius?*"},
    {"part": 1, "role": "story", "brollType": "full_broll", "vo": "Kalimat fakta awal dengan jeda alami... 8-12 kata."},
    {"part": 2, "role": "story", "brollType": "full_broll", "vo": "Kalimat penjelasan proses dengan intonasi hidup 8-12 kata."},
    {"part": 3, "role": "story", "brollType": "small_broll", "vo": "Nah, fakta mengejutkannya ternyata *bukan cuma itu!*"},
    {"part": 4, "role": "story", "brollType": "full_broll", "vo": "Kalimat bukti nyata 8-12 kata."},
    {"part": 5, "role": "story", "brollType": "full_broll", "vo": "Kalimat dampak atau perbandingan 8-12 kata."},
    {"part": 6, "role": "cta",   "brollType": "none",       "vo": "Mau bikin video bercerita keren *kayak gini?*"},
    {"part": 7, "role": "cta",   "brollType": "none",       "vo": "Cek *link di bio* buat tools pembuatnya!"},
    {"part": 8, "role": "moral", "brollType": "full_broll", "vo": "Kalimat pesan utama yang menyentuh 8-12 kata."},
    {"part": 9, "role": "outro", "brollType": "none",       "vo": "Kalau kamu sendiri, berani nggak datang *ke sana?*"}
  ]
}`;

  const hasil = await panggilGeminiJSON(prompt, 'Tahap 2 - Nulis Naskah');
  if (!hasil || !Array.isArray(hasil.parts) || hasil.parts.length < 8) {
    throw new Error('Naskah dari Tahap 2 tidak lengkap.');
  }
  return hasil;
}

/* ===== TAHAP 3: DETEKSI KEYWORD JUDUL & GAMBAR BACKGROUND PER ADEGAN ===== */
async function tahap3GambarBackgroundPerAdegan(naskah, dim) {
  const kataJudul = JUDUL.split(/\s+/).filter(Boolean).join(', ');
  const daftarBagian = naskah.parts.map(p => `Bagian ${p.part} (${p.role}): "${p.vo}"`).join('\n');

  const prompt = `Kamu adalah Background Artist animasi 2D/3D berkelas.
Judul Video: "${JUDUL}"
Daftar Kata dalam Judul: [${kataJudul}]
Ukuran Kanvas: ${dim.width}x${dim.height} (viewBox wajib: '0 0 ${dim.width} ${dim.height}')

PROSEDUR WAJIB PENENTUAN BACKGROUND DARI JUDUL:
1. Baca judul "${JUDUL}" dan periksa setiap kata di dalamnya ([${kataJudul}]).
2. Cari kata yang paling konkret/pasaran sebagai latar tempat utama (contoh: jika ada kata "Gunung" -> latar pegunungan megah & kabut/pohon pinus; jika "Laut/Hiu/Kapal" -> latar samudra/bawah laut; jika "Istana/Kerajaan" -> latar siluet istana & taman malam; jika "Otak/AI/Teknologi" -> latar ruang futuristik/jaringan cahaya; jika "Hutan/Desa" -> latar pepohonan & rumah desa malam).
3. Jika tidak ada kata tempat langsung di judul, pilih opsi kedua: lingkungan yang paling identik/mirip dengan makna keseluruhan judul "${JUDUL}".
4. Terapkan lingkungan utama dari keyword judul tersebut secara KONSISTEN pada semua bagian (Bagian 0 sampai Bagian ${naskah.parts.length - 1}), sambil menyesuaikan pencahayaan/suasana dengan kalimat VO di tiap bagian!

Naskah per bagian:
${daftarBagian}

ATURAN TEKNIS SVG BACKGROUND:
- Gunakan palet malam/atmosferik yang kaya & hidup (seperti biru malam berbintang dengan bulan purnama, siluet bukit/gunung berlapis, pepohonan/bangunan siluet di bagian bawah, dan cahaya ambient — BUKAN layar kosong atau garis abstrak aneh!).
- Pastikan tiap "bgSvg" memiliki minimal 12 elemen vektor (linearGradient langit, bulan/cahaya utama, bintang/partikel, 3 lapisan siluet landscape sesuai keyword judul).

KELUARKAN HANYA JSON MURNI TANPA PENJELASAN:
{
  "detectedKeyword": "Keyword tempat yang dipilih dari judul",
  "backgrounds": [
    {"part": 0, "bgSvg": "<svg viewBox='0 0 ${dim.width} ${dim.height}' xmlns='http://www.w3.org/2000/svg'>...</svg>"}
  ]
}`;

  const hasil = await panggilGeminiJSON(prompt, 'Tahap 3 - Keyword Judul & Background');
  if (hasil && hasil.detectedKeyword) {
    console.log('Keyword Background dari Judul:', hasil.detectedKeyword);
  }
  const mapBg = new Map();
  if (hasil && Array.isArray(hasil.backgrounds)) {
    hasil.backgrounds.forEach(item => {
      if (typeof item.part === 'number' && item.bgSvg) mapBg.set(item.part, item.bgSvg);
    });
  }
  return mapBg;
}

/* ===== TAHAP 4: BUAT STIKER SAMPUL 3D & B-ROLL 3D KECIL/GEDE PER BAGIAN ===== */
async function tahap4BuatBrollDanSampul(naskah, dim) {
  const daftarBagian = naskah.parts.map(p =>
    `Bagian ${p.part} [mode: ${p.brollType}, role: ${p.role}]: "${p.vo}"`
  ).join('\n');

  const prompt = `Kamu adalah 3D Vector Illustrator & Motion Graphic Director.
Judul Video: "${JUDUL}"
Ukuran Sampul: ${dim.width}x${dim.height}

Naskah per bagian:
${daftarBagian}

TUGAS TAHAP 4 (SEMUA STIKER SAMPUL & SEMUA B-ROLL WAJIB BERGAYA 3D BERBENTUK SEMPURNA!):
ATURAN WAJIB DESAIN OBJEK 3D DALAM SVG (viewBox='0 0 200 200'):
- DILARANG KERAS membuat ikon garis tipis atau bentuk gepeng 2D!
- Setiap objek (baik "sticker1", "sticker2", maupun semua "svg1" dan "svg2" di B-Roll) WAJIB tampak seperti **render objek 3D yang padat, bervolume, dan berbentuk sempurna** dengan cara:
  1. Menggunakan <defs> berisi <radialGradient> (titik cahaya 3D dari kiri atas ke bayangan gelap di kanan bawah) dan <linearGradient> untuk efek metalik/kaca/plastik 3D.
  2. Menggambar sisi depan, sisi samping/ketebalan (extrusion 3D), dasar pedestal/bayangan kontak di bawah objek, dan kilau cahaya putih (*glossy specular highlight*) di bagian atas objek.
  3. Menggambarkan objek nyata yang PERSIS diucapkan oleh VO pada bagian tersebut!

1. SAMPUL VIDEO ("cover") menyesuaikan judul "${JUDUL}":
   - "kicker": kategori 2 kata huruf kapital
   - "t1": baris 1 judul sampul maksimal 3 kata huruf kapital
   - "t2": baris 2 judul sampul maksimal 3 kata huruf kapital
   - "watch": ajakan pill 2-3 kata
   - "coverBgSvg": SVG latar sampul penuh (<svg viewBox='0 0 ${dim.width} ${dim.height}' xmlns='http://www.w3.org/2000/svg'>...</svg>) sesuai keyword judul "${JUDUL}".
   - "sticker1" & "sticker2": 2 stiker 3D (<svg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'>...</svg>) bervolume 3D sempurna mewakili 2 benda utama judul "${JUDUL}".
2. B-ROLL 3D KECIL & GEDE PER BAGIAN ("brolls"):
   Untuk setiap bagian dengan mode "small_broll" atau "full_broll":
   - Jika "small_broll": B-Roll 3D di atas + karakter setengah badan di bawah ("sub" = "").
   - Jika "full_broll": B-Roll 3D gede memenuhi panggung + "sub" (ringkasan 4-6 kata untuk kotak pill kuning).
   - "svg1" & "svg2": 2 objek 3D bervolume sempurna (<svg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'>...</svg>) yang sesuai dengan isi VO bagian tersebut.

KELUARKAN HANYA JSON MURNI TANPA PENJELASAN:
{
  "palette": {"accent": "#38bdf8", "accent2": "#facc15", "text": "#ffffff"},
  "cover": {
    "kicker": "KATEGORI TOPIK",
    "t1": "BARIS SATU",
    "t2": "BARIS DUA",
    "watch": "TONTON SAMPAI HABIS",
    "coverBgSvg": "<svg viewBox='0 0 ${dim.width} ${dim.height}' xmlns='http://www.w3.org/2000/svg'>...</svg>",
    "sticker1": "<svg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'>...</svg>",
    "sticker2": "<svg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'>...</svg>"
  },
  "cta": {
    "ctaA": "BIKIN VIDEO",
    "ctaB": "SEPERTI INI",
    "ctaSub": "Template otomatis siap pakai untuk konten viral",
    "ctaBio": "CEK LINK DI BIO",
    "srcLabel": "Sumber"
  },
  "brolls": [
    {
      "part": 0,
      "brollType": "small_broll",
      "layout": "dual_broll",
      "anim": "pulse",
      "kicker": "BADGE 1-2 KATA",
      "title": "JUDUL ADEGAN",
      "sub": "",
      "badge1": "Objek 3D 1",
      "badge2": "Objek 3D 2",
      "svg1": "<svg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'>...</svg>",
      "svg2": "<svg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'>...</svg>"
    }
  ]
}`;

  return await panggilGeminiJSON(prompt, 'Tahap 4 - Stiker 3D & B-Roll 3D');
}

/* ===== RAKIT SEMUA HASIL TAHAP 1-4 UNTUK TAHAP 5 RENDER ===== */
function rakitDataProduksi(naskah, mapBg, visualPaket, dim, ttsInfo) {
  const palette = Object.assign({ accent: '#38bdf8', accent2: '#facc15', text: '#ffffff' }, visualPaket.palette || {});
  const cover = visualPaket.cover || {};
  const cta = visualPaket.cta || {};
  const mapBroll = new Map();

  if (Array.isArray(visualPaket.brolls)) {
    visualPaket.brolls.forEach(b => {
      if (typeof b.part === 'number') mapBroll.set(b.part, b);
    });
  }

  const lines = naskah.parts.map((p, idx) => {
    const role = p.role || 'story';
    const sc = role === 'cta' ? 'cta' : (role === 'outro' ? 'end' : (p.brollType === 'small_broll' ? 'a' : `b${idx}`));
    const fx = role === 'cta' && idx === 7 ? 'c' : (role === 'outro' ? '' : 'p');
    const bgSvg = mapBg.get(p.part) || cover.coverBgSvg || '';
    const br = mapBroll.get(p.part) || null;

    let meta = null;
    if (br && p.brollType !== 'none') {
      meta = {
        brollType: p.brollType === 'small_broll' ? 'small_broll' : 'full_broll',
        layout: br.layout || 'dual_broll',
        anim: br.anim || 'pulse',
        kicker: br.kicker || '',
        title: br.title || '',
        sub: p.brollType === 'small_broll' ? '' : (br.sub || ''),
        badge1: br.badge1 || '',
        badge2: br.badge2 || '',
        svg1: br.svg1 || '',
        svg2: br.svg2 || br.svg1 || ''
      };
    }

    return [sc, 'n', String(p.vo || '').trim(), fx, meta, bgSvg];
  });

  let title = String(naskah.videoTitle || JUDUL).trim();
  let tags = String(naskah.videoTags || '#edukasi #faktaunik #storytelling').trim();
  if (dim.aspect === '9/16') {
    if (!title.toLowerCase().includes('#shorts')) title += ' #Shorts';
    if (!tags.toLowerCase().includes('#shorts')) tags += ' #Shorts';
  }

  return {
    title,
    desc: String(naskah.videoDesc || title).trim(),
    tags,
    src: Array.isArray(naskah.sources) && naskah.sources.length ? naskah.sources : [JUDUL, 'Referensi Terverifikasi'],
    palette,
    tx: {
      kicker: cover.kicker || '',
      t1: cover.t1 || '',
      t2: cover.t2 || '',
      watch: cover.watch || '',
      ctaA: cta.ctaA || 'BIKIN VIDEO',
      ctaB: cta.ctaB || 'SEPERTI INI',
      ctaSub: cta.ctaSub || 'Template otomatis siap pakai untuk konten viral',
      ctaBio: cta.ctaBio || 'CEK LINK DI BIO',
      src: cta.srcLabel || 'Sumber'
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

/* ===== VOICE OVER INTONASI MANUSIA ASLI (ELEVENLABS -> EDGE-TTS -> GTTS) ===== */
function parseElevenLabsAlignment(lineRanges, alignment) {
  if (!alignment || !Array.isArray(alignment.characters) || !Array.isArray(alignment.character_start_times_seconds)) return null;
  const chars = alignment.characters;
  const starts = alignment.character_start_times_seconds;
  const ends = alignment.character_end_times_seconds || starts;
  const joinedAlign = chars.join('');

  const lineTimings = [];
  let searchCursor = 0;

  for (let idx = 0; idx < lineRanges.length; idx++) {
    const lr = lineRanges[idx];
    const cleanLine = lr.cleanText;
    let foundIdx = joinedAlign.indexOf(cleanLine, searchCursor);
    if (foundIdx === -1) foundIdx = lr.startChar;

    const endCharIdx = Math.min(chars.length - 1, foundIdx + cleanLine.length - 1);
    const ss = starts[foundIdx] ?? (idx > 0 ? lineTimings[idx - 1].se + 0.05 : 0);
    const se = ends[endCharIdx] ?? (ss + 1.5);
    searchCursor = Math.min(chars.length, foundIdx + cleanLine.length);

    const words = lr.words;
    const wordTimes = [];
    let wCursor = foundIdx;
    for (let w = 0; w < words.length; w++) {
      const wClean = words[w];
      let wPos = joinedAlign.indexOf(wClean, wCursor);
      if (wPos === -1 || wPos > endCharIdx + 2) wPos = Math.min(endCharIdx, wCursor);
      const wEndPos = Math.min(endCharIdx, wPos + Math.max(0, wClean.length - 1));
      const ws = starts[wPos] ?? ss;
      const we = ends[wEndPos] ?? se;
      wordTimes.push([Number(ws.toFixed(3)), Number(Math.max(ws + 0.06, we).toFixed(3))]);
      wCursor = Math.min(chars.length, wPos + wClean.length);
    }

    lineTimings.push({
      ss: Number(ss.toFixed(3)),
      se: Number(Math.max(ss + 0.25, se).toFixed(3)),
      wordTimes
    });
  }
  return lineTimings;
}

async function buatAudioElevenLabs(lines, outPath) {
  if (!ELEVENLABS_API_KEY) return null;

  const lineRanges = [];
  let fullText = '';
  for (let i = 0; i < lines.length; i++) {
    const clean = lines[i][2].replace(/\*/g, '').replace(/\s+/g, ' ').trim();
    const words = clean.split(' ').filter(Boolean);
    const startChar = fullText.length;
    fullText += clean;
    const endChar = fullText.length;
    lineRanges.push({ cleanText: clean, words, startChar, endChar });
    if (i < lines.length - 1) fullText += ' ... ';
  }

  for (const modelId of ['eleven_multilingual_v2', 'eleven_flash_v2_5']) {
    try {
      const url = `https://api.elevenlabs.io/v1/text-to-speech/${ELEVENLABS_VOICE_ID}/with-timestamps?output_format=mp3_44100_128`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'xi-api-key': ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(60000),
        body: JSON.stringify({
          text: fullText,
          model_id: modelId,
          // Intonasi ekspresif seperti manusia asli bercerita
          voice_settings: { stability: 0.40, similarity_boost: 0.80, style: 0.58, use_speaker_boost: true }
        })
      });
      if (!res.ok) continue;
      const json = await res.json();
      if (!json.audio_base64) continue;

      fs.writeFileSync(outPath, Buffer.from(json.audio_base64, 'base64'));
      const alignment = json.normalized_alignment || json.alignment;
      return parseElevenLabsAlignment(lineRanges, alignment);
    } catch (err) {}
  }
  return null;
}

async function buatAudioTTS(lines, outPath, ttsInfo) {
  const elTimings = await buatAudioElevenLabs(lines, outPath);
  if (elTimings && fs.existsSync(outPath) && fs.statSync(outPath).size > 1000) return elTimings;

  // Format naskah berjeda alami agar edge-tts membacanya dengan intonasi manusia bercerita (tidak terburu-buru)
  const teksBersih = lines.map(l => {
    let s = l[2].replace(/\*/g, '').trim();
    if (!/[.!?]$/.test(s)) s += '.';
    return s;
  }).join('\n\n');
  fs.writeFileSync('naskah_vo.txt', teksBersih, 'utf8');

  try {
    execSync(`edge-tts --voice "${ttsInfo.edgeVoice}" --rate="-3%" --pitch="+1Hz" --file naskah_vo.txt --write-media "${outPath}"`, { stdio: 'inherit' });
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 1000) return null;
  } catch (e) {}

  execSync(`python3 -c "from gtts import gTTS; text=open('naskah_vo.txt').read(); gTTS(text=text, lang='${ttsInfo.gttsLang}').save('${outPath}')"`, { stdio: 'inherit' });
  return null;
}

/* ===== AUDIO MIXING (BGM + SFX + VO) ===== */
function mixAudioWithBgmAndSfx(voPath, sceneTimes, totalLenSec, outWavPath) {
  const bgmTemp = 'bgm_temp.wav';
  const sfxTemp = 'sfx_temp.wav';

  const seed = Array.from(JUDUL).reduce((a, c) => a + c.charCodeAt(0), 0);
  const scales = [
    [220.00, 261.63, 329.63],
    [196.00, 246.94, 293.66],
    [246.94, 293.66, 369.99],
    [174.61, 220.00, 261.63]
  ];
  const sc = scales[seed % scales.length];

  execSync(
    `ffmpeg -y -f lavfi -i "sine=frequency=${sc[0]}:duration=${totalLenSec}" ` +
    `-f lavfi -i "sine=frequency=${sc[1]}:duration=${totalLenSec}" ` +
    `-f lavfi -i "sine=frequency=${sc[2]}:duration=${totalLenSec}" ` +
    `-f lavfi -i "sine=frequency=${(sc[0] * 0.5).toFixed(2)}:duration=${totalLenSec}" ` +
    `-filter_complex "[0:a]aeval='val(0)*max(0,sin(2*PI*0.85*t))':c=same,volume=0.055[a0];` +
    `[1:a]aeval='val(0)*max(0,sin(2*PI*0.85*t+2.1))':c=same,volume=0.048[a1];` +
    `[2:a]aeval='val(0)*max(0,sin(2*PI*0.85*t+4.2))':c=same,volume=0.048[a2];` +
    `[3:a]volume=0.065[a3];[a0][a1][a2][a3]amix=inputs=4:normalize=0,lowpass=f=880,aecho=0.8:0.7:200:0.35[out]" ` +
    `-map "[out]" -ar 44100 -ac 2 "${bgmTemp}"`,
    { stdio: 'pipe' }
  );

  const activeTr = (sceneTimes || []).filter(st => st.t0 > 0.1).slice(0, 16);
  if (activeTr.length > 0) {
    const inputs = [`-f lavfi -i "anullsrc=r=44100:cl=stereo:d=${totalLenSec}"`];
    const filters = [];
    activeTr.forEach((tr, idx) => {
      const delayMs = Math.max(0, Math.round(tr.t0 * 1000));
      inputs.push(`-f lavfi -i "anoisesrc=color=pink:duration=0.22:amplitude=0.45"`);
      filters.push(`[${idx + 1}:a]bandpass=f=820:width_type=h:w=800,afade=t=in:ss=0:d=0.05,afade=t=out:st=0.09:d=0.13,volume=0.65,adelay=${delayMs}|${delayMs}[s${idx}]`);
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
    `-filter_complex "[0:a]adelay=${voDelayMs}|${voDelayMs},apad=whole_dur=${totalLenSec},volume=1.32[vo];[1:a]volume=0.88[bgm];[2:a]volume=1.0[sfx];[vo][bgm][sfx]amix=inputs=3:normalize=0,alimiter=limit=0.96[final]" ` +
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
  const caption = `🎬 VIDEO SELESAI DIRENDER!\n\n📍 Judul: ${bersihkanMarkdown(data.title)}\n📝 ${bersihkanMarkdown(data.desc)}\n🏷️ ${bersihkanMarkdown(data.tags)}`;

  const form = new FormData();
  form.append('chat_id', TELEGRAM_CHAT_ID);
  form.append('caption', caption.slice(0, 1024));
  form.append('video', new Blob([fs.readFileSync(videoPath)], { type: 'video/mp4' }), 'video_cerita.mp4');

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
      `🔔 TAHAP 1 — Judul diterima: ${JUDUL}\n` +
      `✍️ Tahap 2 — Menulis naskah intonasi alami...`
    );

    console.log('=== TAHAP 2: Nulis naskah dulu ===');
    const naskah = await tahap2NulisNaskah(ttsInfo);

    console.log('=== TAHAP 3: Deteksi keyword judul & gambar background per adegan ===');
    const mapBg = await tahap3GambarBackgroundPerAdegan(naskah, dim);

    console.log('=== TAHAP 4: Buat stiker sampul 3D & B-Roll 3D kecil/gede per bagian ===');
    const visualPaket = await tahap4BuatBrollDanSampul(naskah, dim);

    const videoData = rakitDataProduksi(naskah, mapBg, visualPaket, dim, ttsInfo);

    console.log('=== TAHAP 5: Merekam suara VO manusia asli & merender video ===');
    const exactTimings = await buatAudioTTS(videoData.lines, 'vo.mp3', ttsInfo);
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
