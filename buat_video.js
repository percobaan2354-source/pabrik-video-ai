/* ===== SCRIPT UTAMA: buat_video.js (Pipeline 6 Tahap: Judul -> Naskah -> BG per Adegan -> B-Roll Hidup -> Sampul & Render) ===== */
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
          signal: AbortSignal.timeout(75000),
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

/* ===== TAHAP 2: NULIS NASKAH DULU ===== */
async function tahap2NulisNaskah(ttsInfo) {
  const prompt = `Kamu adalah penulis naskah video edukasi & storytelling viral.
Judul yang diterima: "${JUDUL}"
Bahasa: ${BAHASA} (${ttsInfo.langCode})

Tulis naskah VO lengkap yang terbagi menjadi 10 bagian berurutan dari awal sampai akhir khusus membahas "${JUDUL}".
Setiap kalimat VO dibuat padat, berirama cepat, dan jernih (8-12 kata per kalimat) agar sangat nyaman dibaca subtitle karaoke.
Tentukan juga di setiap bagian apakah tampilannya "small_broll" (B-Roll kecil di atas + karakter besar berbicara di bawah) atau "full_broll" (B-Roll gede memenuhi panggung utama).
Tandai 1-2 kata kunci di setiap kalimat VO dengan tanda bintang *kata* untuk highlight karaoke.

KELUARKAN HANYA JSON MURNI TANPA PENJELASAN:
{
  "videoTitle": "Judul video menarik",
  "videoDesc": "Deskripsi singkat 2 kalimat",
  "videoTags": "#edukasi #faktaunik #storytelling",
  "sources": ["Referensi Utama Topik", "Sumber Pendukung"],
  "parts": [
    {"part": 0, "role": "hook", "brollType": "small_broll", "vo": "Kalimat hook pembuka 8-12 kata..."},
    {"part": 1, "role": "story", "brollType": "full_broll", "vo": "Kalimat fakta/awal mula 8-12 kata..."},
    {"part": 2, "role": "story", "brollType": "full_broll", "vo": "Kalimat penjelasan proses 8-12 kata..."},
    {"part": 3, "role": "story", "brollType": "small_broll", "vo": "Kalimat fakta mengejutkan 8-12 kata..."},
    {"part": 4, "role": "story", "brollType": "full_broll", "vo": "Kalimat bukti nyata 8-12 kata..."},
    {"part": 5, "role": "story", "brollType": "full_broll", "vo": "Kalimat dampak/perbandingan 8-12 kata..."},
    {"part": 6, "role": "cta",   "brollType": "none",       "vo": "Mau bikin video bercerita keren *kayak gini?*"},
    {"part": 7, "role": "cta",   "brollType": "none",       "vo": "Cek *link di bio* untuk tools pembuatnya."},
    {"part": 8, "role": "moral", "brollType": "full_broll", "vo": "Kalimat pesan utama/kesimpulan 8-12 kata..."},
    {"part": 9, "role": "outro", "brollType": "none",       "vo": "Pertanyaan penutup singkat untuk penonton?"}
  ]
}`;

  const hasil = await panggilGeminiJSON(prompt, 'Tahap 2 - Nulis Naskah');
  if (!hasil || !Array.isArray(hasil.parts) || hasil.parts.length < 8) {
    throw new Error('Naskah dari Tahap 2 tidak lengkap.');
  }
  return hasil;
}

/* ===== TAHAP 3: GAMBAR BACKGROUND PER ADEGAN SESUAI NASKAH PER BAGIANNYA ===== */
async function tahap3GambarBackgroundPerAdegan(naskah, dim) {
  const daftarBagian = naskah.parts.map(p => `Bagian ${p.part} (${p.role}): "${p.vo}"`).join('\n');

  const prompt = `Kamu adalah seniman latar belakang (Background Artist) animasi 2D/vektor berkelas.
Judul Video: "${JUDUL}"
Ukuran Kanvas: ${dim.width}x${dim.height} (viewBox wajib: '0 0 ${dim.width} ${dim.height}')

Berikut adalah naskah yang SUDAH DITULIS per bagian:
${daftarBagian}

TUGAS TAHAP 3:
Gambar 1 SVG latar belakang penuh ("bgSvg") untuk SETIAP bagian (Bagian 0 sampai Bagian ${naskah.parts.length - 1}).
ATURAN WAJIB:
- Setiap "bgSvg" HARUS menggambarkan lingkungan/suasana yang sedang diucapkan dalam VO bagian tersebut dengan minimal 10 elemen vektor berlapis (linearGradient langit/kedalaman warna kaya, siluet bukit/karang/bangunan/awan, berkas cahaya/sinar, dan detail atmosfer yang hidup — BUKAN layar hitam polos!).
- Gunakan palet warna atmosfer yang kaya (biru samudra dalam, ungu nebula, biru malam berbintang, atau cokelat hangat) dan jaga bagian bawah sedikit lebih gelap agar karakter dan subtitle di depannya tetap kontras dan tajam.

KELUARKAN HANYA JSON MURNI TANPA PENJELASAN:
{
  "backgrounds": [
    {"part": 0, "bgSvg": "<svg viewBox='0 0 ${dim.width} ${dim.height}' xmlns='http://www.w3.org/2000/svg'><defs><linearGradient id='g0' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#0a1931'/><stop offset='100%' stop-color='#182c4f'/></linearGradient></defs><rect width='${dim.width}' height='${dim.height}' fill='url(#g0)'/>...</svg>"}
  ]
}`;

  const hasil = await panggilGeminiJSON(prompt, 'Tahap 3 - Background per Adegan');
  const mapBg = new Map();
  if (hasil && Array.isArray(hasil.backgrounds)) {
    hasil.backgrounds.forEach(item => {
      if (typeof item.part === 'number' && item.bgSvg) mapBg.set(item.part, item.bgSvg);
    });
  }
  return mapBg;
}

/* ===== TAHAP 4: BUAT B-ROLL KECIL & GEDE HIDUP + SAMPUL SESUAI JUDUL & NASKAH ===== */
async function tahap4BuatBrollDanSampul(naskah, dim) {
  const daftarBagian = naskah.parts.map(p =>
    `Bagian ${p.part} [mode: ${p.brollType}, role: ${p.role}]: "${p.vo}"`
  ).join('\n');

  const prompt = `Kamu adalah sutradara motion graphic & ilustrator vektor SVG kelas dunia.
Judul Video: "${JUDUL}"
Ukuran Sampul: ${dim.width}x${dim.height}

Naskah per bagian yang SUDAH ADA:
${daftarBagian}

TUGAS TAHAP 4:
1. SAMPUL VIDEO ("cover") yang 100% menyesuaikan judul "${JUDUL}" dan isi naskah:
   - "kicker": kategori 2 kata huruf kapital sesuai judul
   - "t1": baris 1 judul sampul maksimal 3 kata huruf kapital
   - "t2": baris 2 judul sampul maksimal 3 kata huruf kapital
   - "watch": ajakan pill kecil 2-3 kata
   - "coverBgSvg": SVG latar belakang sampul berlapis (<svg viewBox='0 0 ${dim.width} ${dim.height}' xmlns='http://www.w3.org/2000/svg'>...</svg>) dengan gradien kaya, siluet lingkungan topik, dan cahaya atmosfer.
   - "sticker1" & "sticker2": 2 stiker ilustrasi ikon SVG (<svg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'>...</svg>) warna cerah & tebal yang menggambarkan 2 objek utama judul "${JUDUL}".
   - "palette": {"accent": "#38bdf8", "accent2": "#facc15", "text": "#ffffff"} (warna cerah kontras).
2. B-ROLL KECIL & GEDE YANG HIDUP & KAYA DETAIL ("brolls"):
   Untuk setiap bagian yang memiliki mode "small_broll" atau "full_broll":
   - Jika "small_broll": buat ilustrasi B-Roll di area atas sementara karakter besar berbicara di bawah ("sub" dikosongkan "").
   - Jika "full_broll": buat ilustrasi B-Roll gede memenuhi panggung + isi "sub" (ringkasan 4-6 kata untuk kotak pill kuning).
   - WAJIB menyertakan 2 ilustrasi SVG ("svg1" & "svg2", viewBox='0 0 200 200') yang BUKAN garis tipis polos! Setiap SVG ("svg1" dan "svg2") WAJIB memiliki:
     * Minimal 10-14 bentuk vektor berwarna cerah & kontras (badan utama, gradasi/highlight terang, mata/detail mekanis, aura/partikel/gelombang energi di sekelilingnya, serta stroke tebal/warna solid agar terlihat seperti ilustrasi 2.5D yang hidup dan enak dilihat!).
     * Benar-benar menggambarkan objek/aksi yang diucapkan VO pada bagian tersebut.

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
      "badge1": "Objek 1",
      "badge2": "Objek 2",
      "svg1": "<svg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'>...</svg>",
      "svg2": "<svg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'>...</svg>"
    }
  ]
}`;

  return await panggilGeminiJSON(prompt, 'Tahap 4 - B-Roll Hidup & Sampul');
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

/* ===== VOICE OVER (ELEVENLABS -> EDGE-TTS -> GTTS) ===== */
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
      wordTimes.push([Number(ws.toFixed(3)), Number(Math.max(ws + 0.04, we).toFixed(3))]);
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
    if (i < lines.length - 1) fullText += '\n';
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
          voice_settings: { stability: 0.48, similarity_boost: 0.78, style: 0.35, use_speaker_boost: true }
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

  const teksBersih = lines.map(l => l[2].replace(/\*/g, '').trim()).join(' ... ');
  fs.writeFileSync('naskah_vo.txt', teksBersih, 'utf8');
  try {
    execSync(`edge-tts --voice "${ttsInfo.edgeVoice}" --rate="+4%" --file naskah_vo.txt --write-media "${outPath}"`, { stdio: 'inherit' });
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
    `-filter_complex "[0:a]adelay=${voDelayMs}|${voDelayMs},apad=whole_dur=${totalLenSec},volume=1.3[vo];[1:a]volume=0.9[bgm];[2:a]volume=1.0[sfx];[vo][bgm][sfx]amix=inputs=3:normalize=0,alimiter=limit=0.96[final]" ` +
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
      `✍️ Tahap 2 — Menulis naskah per bagian...`
    );

    console.log('=== TAHAP 2: Nulis naskah dulu ===');
    const naskah = await tahap2NulisNaskah(ttsInfo);

    console.log('=== TAHAP 3: Gambar background per adegan sesuai naskah ===');
    const mapBg = await tahap3GambarBackgroundPerAdegan(naskah, dim);

    console.log('=== TAHAP 4: Buat B-Roll kecil & gede hidup per bagian + Sampul ===');
    const visualPaket = await tahap4BuatBrollDanSampul(naskah, dim);

    const videoData = rakitDataProduksi(naskah, mapBg, visualPaket, dim, ttsInfo);

    console.log('=== TAHAP 5: Merekam suara VO & mengisi rumah kosong template.html ===');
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
