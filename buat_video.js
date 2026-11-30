/* ===== SCRIPT UTAMA: buat_video.js (Dynamic Scene, Backdrop, & 2-Visual B-Roll per VO) ===== */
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

/* ===== 1. BACA PERINTAH JUDUL ===== */
function bacaInput() {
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
    console.error('ERROR: Judul/topik kosong! Kirim perintah judul terlebih dahulu.');
    process.exit(1);
  }
  return { judul: teks, ukuran: ukuran || '9:16', bahasa };
}

const INPUT = bacaInput();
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

/* ===== 2. GENERATE NASKAH, LATAR BELAKANG, & 2 VISUAL B-ROLL SESUAI VO ===== */
function rapikanNaskah(data, dim, ttsInfo) {
  if (!data || typeof data !== 'object') throw new Error('Naskah dari Gemini bukan objek JSON yang valid.');
  if (!Array.isArray(data.lines) || data.lines.length < 4) throw new Error('Array "lines" tidak lengkap.');

  const layouts = ['dual_broll', 'split_compare', 'process_flow', 'diagram_callout', 'timeline_meter'];
  const anims = ['pulse', 'flow', 'rise', 'orbit', 'bounce'];
  const seed = Array.from(JUDUL).reduce((a, c) => a + c.charCodeAt(0), 0);

  data.lines = data.lines.map((l, idx) => {
    const sc = l[0] || 'b1';
    const mood = l[1] || 'n';
    const text = String(l[2] || '').trim();
    const fx = l[3] || '';
    let meta = (l[4] && typeof l[4] === 'object') ? l[4] : null;

    if (meta) {
      if (!meta.layout || !layouts.includes(meta.layout)) {
        meta.layout = layouts[(seed + idx * 3) % layouts.length];
      }
      if (!meta.anim || !anims.includes(meta.anim)) {
        meta.anim = anims[(seed + idx * 5) % anims.length];
      }
      if (!meta.mode) {
        meta.mode = (idx === 0 || idx === 3) ? 'pip_broll' : 'full_broll';
      }
      if (!meta.svg2 || !String(meta.svg2).includes('<svg')) {
        meta.svg2 = meta.svg || '';
      }
    }
    return [sc, mood, text, fx, meta];
  });

  data.tx = Object.assign({
    kicker: '',
    t1: '',
    t2: '',
    watch: '',
    ctaA: 'BIKIN VIDEO',
    ctaB: 'SEPERTI INI',
    ctaSub: 'Template otomatis siap pakai untuk konten viral',
    ctaBio: 'CEK LINK DI BIO',
    src: ''
  }, (data.tx && typeof data.tx === 'object') ? data.tx : {});

  if (typeof data.title !== 'string' || !data.title.trim()) data.title = JUDUL;
  if (typeof data.desc  !== 'string' || !data.desc.trim())  data.desc  = `${data.title} - tonton sampai habis!`;
  if (typeof data.tags  !== 'string' || !data.tags.trim())  data.tags  = '#edukasi #faktaunik #storytelling';
  if (!Array.isArray(data.src) || data.src.length === 0) data.src = [JUDUL, 'Referensi Terverifikasi'];

  if (dim.aspect === '9/16') {
    if (!data.title.toLowerCase().includes('#shorts')) data.title += ' #Shorts';
    if (!data.tags.toLowerCase().includes('#shorts')) data.tags += ' #Shorts';
  }

  data.visualTheme = Object.assign({
    sceneType: 'night_village',
    skyTop: '#070c1b',
    skyBottom: '#132247',
    celestial: 'moon',
    celestialColor: '#fef3c7',
    hillFar: '#15254b',
    hillNear: '#0f1b38',
    ground: '#091126',
    accent: '#38bdf8',
    accent2: '#facc15',
    text: '#ffffff'
  }, (data.visualTheme && typeof data.visualTheme === 'object') ? data.visualTheme : {});

  data.watermark = WATERMARK_HANDLE;
  data.lang      = ttsInfo.langCode;
  data.width     = dim.width;
  data.height    = dim.height;
  data.coverHold = COVER_HOLD_SEC;
  return data;
}

async function buatNaskahJSON(dim, ttsInfo) {
  const prompt = `Kamu adalah sutradara animasi storytelling & ilustrator vektor SVG kelas dunia.
Buatkan paket produksi video lengkap berdasarkan judul perintah berikut:
- Judul Topik: "${JUDUL}"
- Bahasa: ${BAHASA} (${ttsInfo.langCode})
- Ukuran Kanvas: ${UKURAN} (${dim.width}x${dim.height})

ATURAN WAJIB (BEDA JUDUL = BEDA SEMUANYA, WAJIB IKUTI KATA VO):
1. "visualTheme" (Latar Belakang Menyesuaikan Judul & Suasana Cerita):
   - Pilih "sceneType" paling cocok dengan topik "${JUDUL}":
     "night_village" (kisah malam/inspirasi) | "prehistoric" (dinosaurus/evolusi/purba) | "ocean_deep" (laut/ikan/samudra) | "desert_ancient" (sejarah kuno/mesir/gurun) | "cyber_grid" (teknologi/AI/sains/angkasa) | "forest_nature" (alam/hewan/hutan)
   - Sesuaikan warna hex gelap kontras untuk "skyTop", "skyBottom", "hillFar", "hillNear", "ground", serta warna cerah untuk "accent" & "accent2".
   - "celestial": "moon" | "sun_glow" | "planet_ring" | "nebula" | "none"
2. "tx" (Layar Pembuka / Hook Sesuai Judul "${JUDUL}"):
   - "kicker": kategori singkat 2 kata huruf kapital (misal "TEKA-TEKI EVOLUSI", "MISTERI SAMUDRA")
   - "t1": baris 1 judul hook maksimal 3 kata huruf kapital
   - "t2": baris 2 judul hook maksimal 3 kata huruf kapital
   - "watch": ajakan singkat 2 kata (misal "TEMUKAN JAWABANNYA")
   - "ctaA": "BIKIN VIDEO"
   - "ctaB": "SEPERTI INI"
   - "ctaSub": "Template otomatis siap pakai untuk konten viral"
   - "ctaBio": "CEK LINK DI BIO"
   - "src": kategori sumber sesuai topik (misal "Fakta Sains", "Sejarah Dunia", "Kisah Nyata")
3. "coverSvg1" & "coverSvg2": 2 ikon SVG spesifik objek utama di judul "${JUDUL}" (viewBox='0 0 200 200').
4. "lines": tepat 10 baris naskah berurutan.
   SETIAP baris B-Roll WAJIB memiliki 2 VISUAL B-ROLL ("svg" DAN "svg2") yang menggambarkan PERSIS kata-kata yang sedang diucapkan dalam "vo" baris itu!
   - Baris 1 ["a", "d", "Kalimat hook pembuka...", "p", META] -> mode: "pip_broll" (karakter tampil full-body di bawah + 2 visual B-Roll di tengah)
   - Baris 2 ["b1", "n", "Kalimat fakta/sejarah awal...", "p", META] -> mode: "full_broll"
   - Baris 3 ["b2", "e", "Kalimat proses/perbandingan...", "p", META] -> mode: "full_broll"
   - Baris 4 ["a", "n", "Kalimat temuan/rahasia besar...", "", META] -> mode: "pip_broll" (karakter tampil full-body di bawah + 2 visual B-Roll di tengah)
   - Baris 5 ["b3", "d", "Kalimat bukti nyata / riset...", "p", META] -> mode: "full_broll"
   - Baris 6 ["b4", "e", "Kalimat kontras / fakta lanjutan...", "p", META] -> mode: "full_broll"
   - Baris 7 ["cta", "n", "Mau bikin video bercerita keren *kayak gini?*", "", null]
   - Baris 8 ["cta", "e", "Cek *link di bio* untuk tools pembuatnya.", "c", null]
   - Baris 9 ["b5", "d", "Kalimat pesan moral / kesimpulan...", "p", META] -> mode: "full_broll"
   - Baris 10 ["end", "s", "Pertanyaan penutup yang relevan dengan topik untuk penonton?", "", null]

   Struktur META setiap baris:
   {
     "mode": "pip_broll" atau "full_broll",
     "layout": "dual_broll" | "split_compare" | "process_flow" | "diagram_callout" | "timeline_meter",
     "anim": "pulse" | "flow" | "rise" | "orbit" | "bounce",
     "kicker": "LABEL 1-2 KATA SESUAI VO",
     "title": "JUDUL ADEGAN 2 KATA SESUAI VO",
     "sub": "Ringkasan 4-6 kata sesuai kalimat VO (kosongkan jika mode pip_broll)",
     "badge1": "Label visual 1 (1-2 kata sesuai objek svg)",
     "badge2": "Label visual 2 (1-2 kata sesuai objek svg2)",
     "meterPct": 80,
     "bgOverride": "opsional: night_village | prehistoric | ocean_deep | desert_ancient | cyber_grid | forest_nature jika suasana kalimat ini berubah",
     "svg": "<svg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'>...VISUAL 1 YANG MENGGAMBARKAN SUBJEK/OBJEK PERTAMA DI KALIMAT VO INI...</svg>",
     "svg2": "<svg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'>...VISUAL 2 YANG MENGGAMBARKAN OBJEK KEDUA / HASIL / BUKTI DI KALIMAT VO INI...</svg>"
   }
   Tandai 1-2 kata kunci per kalimat dengan tanda bintang *kata* agar ter-highlight.

KELUARKAN HANYA JSON MURNI TANPA PENJELASAN:
{
  "title": "Judul Video",
  "desc": "Deskripsi video singkat.",
  "tags": "#edukasi #faktaunik #storytelling",
  "src": ["Judul Riset / Topik", "Sumber Referensi"],
  "visualTheme": {
    "sceneType": "prehistoric",
    "skyTop": "#080d1e",
    "skyBottom": "#16284c",
    "celestial": "moon",
    "celestialColor": "#fef3c7",
    "hillFar": "#1b2e56",
    "hillNear": "#12203f",
    "ground": "#0a1226",
    "accent": "#38bdf8",
    "accent2": "#facc15",
    "text": "#ffffff"
  },
  "coverSvg1": "<svg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'><circle cx='100' cy='105' r='55' fill='#facc15'/><polygon points='150,100 180,110 150,120' fill='#f97316'/></svg>",
  "coverSvg2": "<svg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'><ellipse cx='95' cy='110' rx='60' ry='45' fill='#38bdf8'/><polygon points='150,105 185,112 150,122' fill='#facc15'/></svg>",
  "tx": {
    "kicker": "TEKA-TEKI EVOLUSI",
    "t1": "AYAM VS BEBEK",
    "t2": "SIAPA DULUAN?",
    "watch": "TEMUKAN JAWABANNYA",
    "ctaA": "BIKIN VIDEO",
    "ctaB": "SEPERTI INI",
    "ctaSub": "Template otomatis siap pakai untuk konten viral",
    "ctaBio": "CEK LINK DI BIO",
    "src": "Fakta Sains"
  },
  "lines": [
    ["a", "d", "Pernahkah *kamu* bertanya, antara *ayam* dan *bebek*, mana yang muncul duluan?", "p", {"mode":"pip_broll","layout":"dual_broll","anim":"bounce","kicker":"MISTERI","title":"TEKA TEKI","sub":"","badge1":"Ayam","badge2":"Bebek","meterPct":50,"svg":"<svg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'><circle cx='100' cy='105' r='55' fill='#facc15'/><polygon points='150,100 180,110 150,120' fill='#f97316'/></svg>","svg2":"<svg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'><ellipse cx='95' cy='110' rx='60' ry='45' fill='#38bdf8'/><polygon points='150,105 185,112 150,122' fill='#facc15'/></svg>"}],
    ["cta", "n", "Mau bikin video bercerita keren *kayak gini?*", "", null],
    ["cta", "e", "Cek *link di bio* untuk tools pembuatnya.", "c", null],
    ["end", "s", "Jadi, kamu *lebih* suka ayam goreng atau bebek bakar?", "", null]
  ]
}`;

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
        console.log(`Putaran ${putaran}: mencoba ${model}...`);
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(65000),
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] })
        });
        const json = await res.json();
        if (json.candidates && json.candidates[0]) {
          let raw = json.candidates[0].content.parts[0].text.trim();
          const awal = raw.indexOf('{');
          const akhir = raw.lastIndexOf('}');
          if (awal !== -1 && akhir !== -1) raw = raw.slice(awal, akhir + 1);
          const hasil = JSON.parse(raw);
          return rapikanNaskah(hasil, dim, ttsInfo);
        }
      } catch (err) {}
    }
    await tunggu(3000);
  }
  throw new Error('Gagal menghasilkan naskah dari Gemini API.');
}

/* ===== 3. VOICE OVER (ELEVENLABS -> EDGE-TTS -> GTTS) ===== */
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

/* ===== 4. AUDIO MIXING (BGM DINAMIS SESUAI JUDUL + SFX + VO) ===== */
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

/* ===== 5. SERVER LOKAL, TELEGRAM & YOUTUBE ===== */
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

/* ===== 6. PROSES UTAMA ===== */
(async () => {
  try {
    const dim = getDimensi(UKURAN);
    const ttsInfo = getBahasaConfig(BAHASA);

    await kirimPesanTelegram(`🔔 MEMPROSES VIDEO: ${JUDUL}\n1️⃣ Menyusun naskah, latar & 2 visual B-Roll sesuai kata VO...`);

    console.log('1. Menyusun naskah & 2 visual B-Roll sesuai VO...');
    const videoData = await buatNaskahJSON(dim, ttsInfo);

    console.log('2. Membuat suara Voice Over...');
    const exactTimings = await buatAudioTTS(videoData.lines, 'vo.mp3', ttsInfo);
    if (exactTimings) videoData.lineTimings = exactTimings;

    videoData.audioUrl = 'vo.mp3';
    const charFile = cariFileKarakter();
    if (charFile) videoData.charUrl = charFile;

    console.log('3. Mengisi rumah kosong template.html menjadi index.html...');
    let tpl = fs.readFileSync('template.html', 'utf8');
    const safeTitle = videoData.title.replace(/"/g, '&quot;');
    const safeJson = JSON.stringify(videoData).replace(/<\/script>/gi, '<\\/script>');

    tpl = tpl.replace('__TITLE__', () => safeTitle)
             .replace('__ASPECT__', () => dim.aspect)
             .replace('__VIDEO_DATA_JSON__', () => safeJson);
    fs.writeFileSync('index.html', tpl, 'utf8');

    console.log('4. Merender frame video HD...');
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

    console.log('5. Menggabungkan audio & merender MP4 final...');
    mixAudioWithBgmAndSfx('vo.mp3', sceneTimes, totalLenSec, 'mixed_audio.wav');
    execSync(
      `ffmpeg -y -framerate ${fps} -i frames/f_%05d.jpg -i mixed_audio.wav ` +
      `-vf "scale=${dim.width}:${dim.height}:flags=lanczos,setsar=1" ` +
      `-c:v libx264 -preset fast -crf 19 -pix_fmt yuv420p -c:a aac -b:a 192k -shortest output_final.mp4`,
      { stdio: 'inherit' }
    );

    console.log('6. Mengirim hasil video ke Telegram & YouTube...');
    await kirimVideoTelegram('output_final.mp4', videoData);
    await uploadKeYouTube('output_final.mp4', videoData);

    console.log('=== SELESAI 100%! ===');
  } catch (err) {
    console.error('TERJADI ERROR:', err);
    await kirimPesanTelegram(`❌ GAGAL RENDER VIDEO!\nError: ${err.message}`);
    process.exit(1);
  }
})();
