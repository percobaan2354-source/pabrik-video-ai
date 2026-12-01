/* ===== FILE 1: buat_video.js (RUMAH KOSONG — ORCHESTRATOR + AUTO IMAGE GEN & FALLBACK TERKUNCI NASKAH) ===== */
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
const PAUSE_BETWEEN_PARTS = 0.36;

if (!GEMINI_API_KEY) {
  console.error('ERROR: GEMINI_API_KEY belum diisi di Secrets!');
  process.exit(1);
}

/* ===== TAHAP 1: TERIMA PERINTAH & JUDUL DARI TELEGRAM ===== */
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
  if (u === '16:9') return { width: 1280, height: 720, aspect: '16/9', imgRatio: '16:9' };
  if (u === '1:1')  return { width: 1080, height: 1080, aspect: '1/1', imgRatio: '1:1' };
  if (u === '4:5')  return { width: 1080, height: 1350, aspect: '4/5', imgRatio: '3:4' };
  return { width: 720, height: 1280, aspect: '9/16', imgRatio: '9:16' };
}

function getBahasaConfig(bahasa) {
  const b = (bahasa || 'indonesia').toLowerCase().trim();
  if (b.includes('inggris') || b === 'english' || b === 'en') return { langCode: 'en-US', gttsLang: 'en', edgeVoice: 'en-US-AndrewMultilingualNeural' };
  if (b.includes('jepang') || b === 'japan' || b === 'ja') return { langCode: 'ja-JP', gttsLang: 'ja', edgeVoice: 'ja-JP-KeitaNeural' };
  if (b.includes('korea') || b === 'ko') return { langCode: 'ko-KR', gttsLang: 'ko', edgeVoice: 'ko-KR-InJoonNeural' };
  if (b.includes('arab') || b === 'ar') return { langCode: 'ar-SA', gttsLang: 'ar', edgeVoice: 'ar-SA-HamedNeural' };
  if (b.includes('malay') || b === 'ms') return { langCode: 'ms-MY', gttsLang: 'ms', edgeVoice: 'ms-MY-OsmanNeural' };
  return { langCode: 'id-ID', gttsLang: 'id', edgeVoice: 'id-ID-ArdiNeural' };
}

function cariFileKarakter() {
  for (const f of ['karakter.png', 'character.png', 'char.png', 'avatar.png', 'karakter.webp', 'character.webp']) {
    if (fs.existsSync(f) && fs.statSync(f).isFile()) return f;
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
  } catch (e) {}
}

let CACHED_MODEL_LIST = null;
async function getAvailableModels() {
  if (CACHED_MODEL_LIST) return CACHED_MODEL_LIST;
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${GEMINI_API_KEY}`);
    const json = await res.json();
    if (Array.isArray(json.models)) {
      CACHED_MODEL_LIST = json.models;
      return CACHED_MODEL_LIST;
    }
  } catch (e) {}
  return [];
}

async function panggilGeminiJSON(promptText, namaTahap) {
  let models = ['gemini-2.5-flash', 'gemini-3-flash-preview', 'gemini-2.0-flash', 'gemini-flash-latest'];
  const allModels = await getAvailableModels();
  if (allModels.length > 0) {
    const valid = allModels
      .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map(m => m.name.replace('models/', ''))
      .filter(n => /flash|pro/i.test(n) && !/embedding|vision|aqa|tts|image/i.test(n));
    if (valid.length > 0) models = [...new Set([...models, ...valid])];
  }

  for (let putaran = 1; putaran <= 3; putaran++) {
    for (const model of models) {
      try {
        console.log(`[${namaTahap}] Putaran ${putaran}: mencoba ${model}...`);
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(95000),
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
    await tunggu(2500);
  }
  throw new Error(`Gagal menjalankan ${namaTahap} dari Gemini API.`);
}

/* ===== TAHAP 2: TULIS NASKAH + PENGUNCIAN PROMPT GAMBAR PER KALIMAT ===== */
async function tahap2NulisNaskahTerkunci(ttsInfo) {
  const prompt = `Kamu adalah penulis naskah & art director film dokumenter sejarah sinematik.
Judul: "${JUDUL}"
Bahasa: ${BAHASA} (${ttsInfo.langCode})

Tugasmu adalah menyusun naskah VO 9 bagian yang saling menyambung khusus membahas "${JUDUL}", DAN menurunkan deskripsi visual nyata yang TERKUNCI PERSIS pada isi kalimat setiap bagian!

ATURAN NASKAH VO:
- Sisipkan tanda koma (',') dan elipsis ('...') secara alami agar intonasi narator santai, manusiawi, mengambil napas, dan sinkron.
- DILARANG memasukkan iklan/CTA "cek link di bio" atau promosi tools apa pun.
- Panjang tiap bagian 8-12 kata. Tandai maksimal 1 kata kunci terpenting per kalimat dengan *kata*.

ATURAN PENGUNCIAN VISUAL PER KALIMAT (WAJIB TERPAKU PADA ISI VO):
- Untuk SETIAP part (0 sampai 8), tulis:
  1. "bgPrompt" (Bahasa Inggris, detail tinggi): Deskripsi adegan lingkungan nyata yang persis menggambarkan apa yang diucapkan pada "vo" part tersebut! Wajib bergaya lukisan ilustrasi dokumenter sinematik semi-3D, pencahayaan dramatis hangat, bertekstur kaya, tanpa teks/tulisan.
  2. "brollPrompt" (Bahasa Inggris, detail tinggi): Deskripsi SATU objek/artefak/fenomena utama yang disebutkan dalam kalimat "vo" part tersebut, digambar utuh di tengah dengan latar belakang putih bersih solid ("isolated on pure solid white background #FFFFFF, no ground shadow, clean edges") agar mudah menyatu ke adegan.
  3. "brollBadge": Nama singkat objek/peristiwa utama dalam Bahasa ${BAHASA} (maksimal 3 kata).
  4. "envPreset": Pilih suasana alam & pencahayaan yang paling cocok dengan kalimat ("volcanic_eruption", "misty_mountain", "ancient_kingdom", "golden_valley", "stormy_sky", "night_stars").
  5. "envAtmosphere": Pilih efek partikel ("ember_ash", "golden_dust", "morning_mist", "night_fireflies").
  6. "sceneKey":
     * "char_talk": Karakter memandu cerita di bagian bawah dengan latar kejadian penuh.
     * "b1".."b6": Adegan menampilkan objek B-Roll utama yang menyatu dengan latar kejadian.
     * "bg_drama": Adegan peristiwa besar dengan karakter memandu di sisi bawah.
     * "end": Penutup natural yang menyambung alur cerita.
  7. "mood": ekspresi reaksi karakter ("dramatic", "ponder", "explain", "warm").
  8. "charSide": posisi horizontal karakter ("left", "center", "right") yang selalu bervariasi antar-part.
  9. "charScale": skala karakter (0.86 sampai 0.94).

KELUARKAN HANYA JSON MURNI:
{
  "videoTitle": "Judul video sejarah menarik & edukatif",
  "videoDesc": "Deskripsi singkat sejarah 2 kalimat",
  "videoTags": "#sejarah #faktasejarah #ceritasejarah #dokumenter #youtube",
  "sources": ["Catatan Sejarah Utama", "Arsip & Literatur Sejarah"],
  "coverBgPrompt": "Cinematic semi-3D historical documentary illustration representing ${JUDUL}, dramatic lighting, rich atmospheric depth, no text",
  "coverBrollPrompt": "Detailed iconic hero subject of ${JUDUL}, semi-3D painterly illustration, isolated on pure solid white background #FFFFFF, no text",
  "palette": {
    "skyTop": "#17253b",
    "skyMid": "#3b4f6b",
    "skyBot": "#9a6b4c",
    "accent": "#d97706",
    "accent2": "#f59e0b",
    "text": "#ffffff",
    "ambientTint": "rgba(217, 119, 6, 0.10)"
  },
  "tx": {
    "kicker": "DOKUMENTER SEJARAH",
    "t1": "BARIS SATU",
    "t2": "BARIS DUA",
    "watch": "TELUSURI JEJAK SEJARAHNYA",
    "src": "Arsip & Literatur Sejarah"
  },
  "parts": [
    {
      "part": 0,
      "sceneKey": "char_talk",
      "mood": "dramatic",
      "charSide": "left",
      "charScale": 0.92,
      "envPreset": "misty_mountain",
      "envAtmosphere": "golden_dust",
      "brollStart": 0.05,
      "brollEnd": 0.96,
      "vo": "Kalimat pembuka sejarah 8-12 kata...",
      "bgPrompt": "Cinematic semi-3D documentary background scene matching sentence 0, rich depth, atmospheric lighting, no text",
      "brollPrompt": "Detailed main subject mentioned in sentence 0, painterly semi-3D illustration, isolated on pure solid white background #FFFFFF, no text",
      "brollBadge": "OBJEK UTAMA"
    }
  ]
}`;

  const hasil = await panggilGeminiJSON(prompt, 'Tahap 2 - Naskah & Penguncian Visual per Kalimat');
  if (!hasil || !Array.isArray(hasil.parts) || hasil.parts.length < 7) {
    throw new Error('Naskah Tahap 2 tidak lengkap.');
  }
  return hasil;
}

/* ===== TAHAP 3 & 4: AUTO-DISCOVERY MODEL GAMBAR + GENERATE ASET PER KALIMAT ===== */
async function discoverImageModels() {
  const allModels = await getAvailableModels();
  const genContentImg = [];
  const predictImg = [];

  for (const m of allModels) {
    const shortName = m.name.replace('models/', '');
    const methods = m.supportedGenerationMethods || [];
    if (/image|imagen/i.test(shortName)) {
      if (methods.includes('generateContent')) genContentImg.push(shortName);
      if (methods.includes('predict')) predictImg.push(shortName);
    }
  }

  // Tambahkan kandidat standar terbaru jika list kosong
  const finalGen = [...new Set([...genContentImg, 'gemini-2.5-flash-image', 'gemini-2.0-flash-exp-image-generation', 'gemini-2.0-flash-preview-image-generation'])];
  const finalPred = [...new Set([...predictImg, 'imagen-3.0-generate-002', 'imagen-3.0-generate-001', 'imagen-3.0-fast-generate-001'])];
  console.log('[Tahap 3 & 4] Kandidat model gambar:', { finalGen, finalPred });
  return { finalGen, finalPred };
}

async function generateSingleAiImage(promptText, outPngPath, aspectRatio, imgModels) {
  const fullPrompt = `${promptText}, masterpiece historical documentary art, semi-3D painterly realism, rich natural textures, cinematic soft lighting, sharp focus, strictly NO text, NO letters, NO watermark`;

  // 1. Coba endpoint generateContent (Gemini Native Image)
  for (const model of imgModels.finalGen) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify({
          contents: [{ parts: [{ text: fullPrompt }] }],
          generationConfig: { responseModalities: ['IMAGE', 'TEXT'] }
        })
      });
      if (res.ok) {
        const json = await res.json();
        const parts = json?.candidates?.[0]?.content?.parts || [];
        const imgPart = parts.find(p => p.inlineData && p.inlineData.data);
        if (imgPart) {
          fs.writeFileSync(outPngPath, Buffer.from(imgPart.inlineData.data, 'base64'));
          if (fs.existsSync(outPngPath) && fs.statSync(outPngPath).size > 2000) {
            console.log(`  -> Berhasil generate gambar via ${model}`);
            return true;
          }
        }
      }
    } catch (e) {}
  }

  // 2. Coba endpoint predict (Imagen 3)
  for (const model of imgModels.finalPred) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:predict?key=${GEMINI_API_KEY}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify({
          instances: [{ prompt: fullPrompt }],
          parameters: { sampleCount: 1, aspectRatio }
        })
      });
      if (res.ok) {
        const json = await res.json();
        const b64 = json?.predictions?.[0]?.bytesBase64Encoded;
        if (b64) {
          fs.writeFileSync(outPngPath, Buffer.from(b64, 'base64'));
          if (fs.existsSync(outPngPath) && fs.statSync(outPngPath).size > 2000) {
            console.log(`  -> Berhasil generate gambar via ${model}`);
            return true;
          }
        }
      }
    } catch (e) {}
  }

  return false;
}

/* Fallback Cerdas Jika API Key Belum Mendukung Imagen/Native Image:
   Gemini melukis ilustrasi SVG dokumenter berlapis beresolusi tinggi yang dikunci pada setiap kalimat */
async function generateFallbackSvgIllustrations(naskah) {
  console.log('[Tahap 3 & 4] API Image PNG tidak aktif di key ini -> Mengaktifkan Pelukis Ilustrasi SVG Dokumenter Terkunci per Kalimat...');
  const partsSummary = naskah.parts.map((p, i) => `Part ${i}: VO="${p.vo}" | Scene="${p.bgPrompt}" | Subject="${p.brollPrompt}"`).join('\n');

  const prompt = `Kamu adalah ilustrator dokumenter sejarah digital.
Judul: "${JUDUL}"
Buatlah ilustrasi vektor SVG seni dokumenter yang KAYA DETAIL, BERLAPIS, BERCAYAHAYA SINEMATIK (pakai <defs><linearGradient>, <radialGradient>, siluet detail arsitektur/alam/artefak, pencahayaan dramatis, awan, kabut) untuk setiap bagian berikut:

${partsSummary}

ATURAN KETAT:
1. Untuk setiap part (0 sampai ${naskah.parts.length - 1}), hasilkan:
   - "bgSvg": kode <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 1280"> penuh yang melukis latar kejadian sesuai kalimat part tersebut (bukan sekadar kotak polos! Lukis langit gradien kaya warna, matahari/bulan/cahaya letusan, pegunungan/bangunan bertingkat, detail pepohonan/sungai/awan).
   - "brollSvg": kode <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 420"> dengan latar transparan yang melukis objek utama kalimat tersebut secara detail dengan efek cahaya & bayangan 3D.
2. DILARANG ada teks/huruf di dalam SVG.

KELUARKAN HANYA JSON MURNI:
{
  "items": [
    { "part": 0, "bgSvg": "<svg ...>...</svg>", "brollSvg": "<svg ...>...</svg>" }
  ]
}`;

  try {
    const res = await panggilGeminiJSON(prompt, 'Tahap 3 & 4 - Pelukis Ilustrasi Dokumenter Terkunci Naskah');
    const items = Array.isArray(res?.items) ? res.items : [];
    const out = [];
    for (let i = 0; i < naskah.parts.length; i++) {
      const it = items.find(x => Number(x.part) === i) || items[i] || {};
      const bgFile = `gen_assets/part_${i}_bg.svg`;
      const brollFile = `gen_assets/part_${i}_broll.svg`;
      let hasBg = false, hasBroll = false;
      if (it.bgSvg && String(it.bgSvg).includes('<svg')) {
        fs.writeFileSync(bgFile, String(it.bgSvg), 'utf8');
        hasBg = true;
      }
      if (it.brollSvg && String(it.brollSvg).includes('<svg')) {
        fs.writeFileSync(brollFile, String(it.brollSvg), 'utf8');
        hasBroll = true;
      }
      out.push({ bgUrl: hasBg ? bgFile : '', brollUrl: hasBroll ? brollFile : '' });
    }
    return out;
  } catch (e) {
    return [];
  }
}

async function tahap3Dan4GenerateAsetNaskah(naskah, dim) {
  fs.rmSync('gen_assets', { recursive: true, force: true });
  fs.mkdirSync('gen_assets', { recursive: true });

  const imgModels = await discoverImageModels();
  const coverBgFile = 'gen_assets/cover_bg.png';
  const coverBrollFile = 'gen_assets/cover_broll.png';

  console.log('[Tahap 3 & 4] Mencoba generate gambar AI utama...');
  const okCoverBg = await generateSingleAiImage(naskah.coverBgPrompt || `Historical documentary scene of ${JUDUL}`, coverBgFile, dim.imgRatio, imgModels);
  const okCoverBroll = await generateSingleAiImage(naskah.coverBrollPrompt || `Historical artifact of ${JUDUL}, isolated on pure solid white background #FFFFFF`, coverBrollFile, '1:1', imgModels);

  const sceneAssets = [];
  let anyPngSuccess = okCoverBg || okCoverBroll;

  // Jika cover berhasil, lanjut generate PNG untuk seluruh part
  if (anyPngSuccess) {
    let lastValidBg = okCoverBg ? coverBgFile : '';
    let lastValidBroll = okCoverBroll ? coverBrollFile : '';

    for (let i = 0; i < naskah.parts.length; i++) {
      const p = naskah.parts[i];
      const bgFile = `gen_assets/part_${i}_bg.png`;
      const brollFile = `gen_assets/part_${i}_broll.png`;

      console.log(`[Tahap 3 & 4] Generate PNG Part ${i + 1}/${naskah.parts.length} sesuai kalimat: "${p.vo}"`);
      const okBg = await generateSingleAiImage(p.bgPrompt || naskah.coverBgPrompt, bgFile, dim.imgRatio, imgModels);
      await tunggu(350);
      const okBroll = await generateSingleAiImage(p.brollPrompt || naskah.coverBrollPrompt, brollFile, '1:1', imgModels);
      await tunggu(350);

      if (okBg) lastValidBg = bgFile;
      if (okBroll) lastValidBroll = brollFile;

      sceneAssets.push({
        bgUrl: okBg ? bgFile : lastValidBg,
        brollUrl: okBroll ? brollFile : lastValidBroll
      });
    }

    if (!okCoverBg && lastValidBg) fs.copyFileSync(lastValidBg, coverBgFile);
    if (!okCoverBroll && lastValidBroll) fs.copyFileSync(lastValidBroll, coverBrollFile);

    return {
      coverBgUrl: fs.existsSync(coverBgFile) ? coverBgFile : lastValidBg,
      coverBrollUrl: fs.existsSync(coverBrollFile) ? coverBrollFile : lastValidBroll,
      sceneAssets
    };
  }

  // Fallback otomatis ke pelukis ilustrasi SVG dokumenter terkunci naskah
  const svgAssets = await generateFallbackSvgIllustrations(naskah);
  let lastBg = '', lastBroll = '';
  for (let i = 0; i < naskah.parts.length; i++) {
    const s = svgAssets[i] || {};
    if (s.bgUrl) lastBg = s.bgUrl;
    if (s.brollUrl) lastBroll = s.brollUrl;
    sceneAssets.push({
      bgUrl: s.bgUrl || lastBg,
      brollUrl: s.brollUrl || lastBroll
    });
  }

  return {
    coverBgUrl: (sceneAssets[0] && sceneAssets[0].bgUrl) || lastBg,
    coverBrollUrl: (sceneAssets[0] && sceneAssets[0].brollUrl) || lastBroll,
    sceneAssets
  };
}

/* ===== VOICE OVER SANTAI & MENJIWAI — AUTO-LOCK 1 MESIN SUARA UNTUK SELURUH VIDEO ===== */
function getMediaDurationSec(filePath) {
  try {
    const out = execSync(`ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${filePath}"`, { encoding: 'utf8' }).trim();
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
    const blocks = fs.readFileSync(vttPath, 'utf8').split(/\r?\n\r?\n/);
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
    const scaleFactor = partDur / (lastEnd - firstStart);
    const normCues = cues.map(c => ({
      ss: Math.max(0, (c.ss - firstStart) * scaleFactor),
      se: Math.min(partDur, (c.se - firstStart) * scaleFactor)
    }));
    return tokens.map((_, w) => {
      const idx = Math.min(normCues.length - 1, Math.floor((w / tokens.length) * normCues.length));
      const c = normCues[idx];
      return [c.ss, Math.max(c.ss + 0.06, c.se)];
    });
  }

  const weights = tokens.map(tk => calcTokenWeight(tk));
  const totW = weights.reduce((a, b) => a + b, 0) || 1;
  let cur = 0;
  return tokens.map((_, idx) => {
    const wd = partDur * (weights[idx] / totW);
    const pair = [cur, cur + wd];
    cur += wd;
    return pair;
  });
}

async function rekamDenganElevenLabs(cleanText, outMp3) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${ELEVENLABS_VOICE_ID}?output_format=mp3_44100_128`, {
        method: 'POST',
        headers: { 'xi-api-key': ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(20000),
        body: JSON.stringify({
          text: cleanText,
          model_id: 'eleven_multilingual_v2',
          voice_settings: { stability: 0.36, similarity_boost: 0.82, style: 0.65, use_speaker_boost: true }
        })
      });
      if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length > 500) { fs.writeFileSync(outMp3, buf); return true; }
      } else {
        if (res.status === 401 || res.status === 403 || res.status === 429) return false;
      }
    } catch (e) {}
    await tunggu(800);
  }
  return false;
}

function rekamDenganEdgeTts(partTxt, outMp3, outVtt, edgeVoice) {
  try {
    execSync(`edge-tts --voice "${edgeVoice}" --rate="-11%" --pitch="-1Hz" --file "${partTxt}" --write-media "${outMp3}" --write-subtitles "${outVtt}"`, { stdio: 'pipe', timeout: 25000 });
    return fs.existsSync(outMp3) && fs.statSync(outMp3).size > 500;
  } catch (e) {
    return false;
  }
}

async function rekamDenganGoogleTtsKonsisten(cleanText, lang, outMp3, prefixId) {
  const chunks = [];
  let sisa = cleanText;
  while (sisa.length > 0) {
    if (sisa.length <= 180) { chunks.push(sisa); break; }
    let potong = sisa.lastIndexOf(' ', 180);
    if (potong < 50) potong = 180;
    chunks.push(sisa.slice(0, potong).trim());
    sisa = sisa.slice(potong).trim();
  }

  const chunkFiles = [];
  for (let c = 0; c < chunks.length; c++) {
    const cFile = path.join('vo_parts', `${prefixId}_c${c}.mp3`);
    let ok = false;
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const url = `https://translate.googleapis.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(chunks[c])}&tl=${encodeURIComponent(lang)}&client=tw-ob`;
        const res = await fetch(url, {
          headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
          signal: AbortSignal.timeout(15000)
        });
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length > 400) {
            fs.writeFileSync(cFile, buf);
            ok = true;
            break;
          }
        }
      } catch (e) {}
      await tunggu(800 * attempt);
    }
    if (!ok) return false;
    chunkFiles.push(cFile);
  }

  if (chunkFiles.length === 1) {
    fs.copyFileSync(chunkFiles[0], outMp3);
  } else {
    const listFile = path.join('vo_parts', `${prefixId}_list.txt`);
    fs.writeFileSync(listFile, chunkFiles.map(f => `file '${path.resolve(f)}'`).join('\n'), 'utf8');
    execSync(`ffmpeg -y -f concat -safe 0 -i "${listFile}" -c copy "${outMp3}"`, { stdio: 'pipe' });
  }
  return fs.existsSync(outMp3) && fs.statSync(outMp3).size > 400;
}

async function buatAudioPerBagianPresisi(lines, outPath, ttsInfo) {
  fs.rmSync('vo_parts', { recursive: true, force: true });
  fs.mkdirSync('vo_parts', { recursive: true });

  const concatList = [];
  const lineTimings = [];
  let cursorSec = 0;
  let lockedEngine = 'auto';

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

    if (lockedEngine === 'auto') {
      if (ELEVENLABS_API_KEY) {
        if (await rekamDenganElevenLabs(cleanText, partMp3)) {
          generated = true;
          lockedEngine = 'elevenlabs';
        }
      }
      if (!generated) {
        for (let attempt = 1; attempt <= 2; attempt++) {
          if (rekamDenganEdgeTts(partTxt, partMp3, partVtt, ttsInfo.edgeVoice)) {
            generated = true;
            lockedEngine = 'edge';
            break;
          }
          await tunggu(900);
        }
      }
      if (!generated) {
        if (await rekamDenganGoogleTtsKonsisten(cleanText, ttsInfo.gttsLang, partMp3, `p_${i}`)) {
          generated = true;
          lockedEngine = 'google';
        }
      }
    } else if (lockedEngine === 'elevenlabs') {
      generated = await rekamDenganElevenLabs(cleanText, partMp3);
    } else if (lockedEngine === 'edge') {
      for (let attempt = 1; attempt <= 5; attempt++) {
        if (rekamDenganEdgeTts(partTxt, partMp3, partVtt, ttsInfo.edgeVoice)) {
          generated = true;
          break;
        }
        await tunggu(1200 * attempt);
      }
    } else if (lockedEngine === 'google') {
      generated = await rekamDenganGoogleTtsKonsisten(cleanText, ttsInfo.gttsLang, partMp3, `p_${i}`);
    }

    if (!generated) {
      throw new Error(`Gagal merekam suara tunggal (${lockedEngine}) pada bagian ${i + 1}.`);
    }

    execSync(`ffmpeg -y -i "${partMp3}" -af "silenceremove=start_periods=1:start_duration=0:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_duration=0:start_threshold=-45dB,areverse" -ar 44100 -ac 2 "${partWav}"`, { stdio: 'pipe' });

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

    await tunggu(300);
  }

  fs.writeFileSync('vo_concat.txt', concatList.join('\n'), 'utf8');
  execSync(`ffmpeg -y -f concat -safe 0 -i vo_concat.txt -c:a libmp3lame -q:a 2 "${outPath}"`, { stdio: 'pipe' });
  return lineTimings;
}

/* ===== BACKSOUND DOKUMENTER RILEKS + SFX TRANSISI HALUS ===== */
function mixAudioWithBgmAndSfx(voPath, sceneTimes, totalLenSec, outWavPath) {
  const bgmTemp = 'bgm_temp.wav';
  const sfxTemp = 'sfx_temp.wav';
  const chords = [
    [220.00, 261.63, 329.63, 392.00],
    [174.61, 220.00, 261.63, 329.63],
    [196.00, 246.94, 293.66, 349.23],
    [164.81, 196.00, 246.94, 329.63]
  ];
  const barDur = 2.6;
  const numBars = Math.ceil(totalLenSec / barDur);
  fs.rmSync('bgm_bars', { recursive: true, force: true });
  fs.mkdirSync('bgm_bars', { recursive: true });

  for (let b = 0; b < 4; b++) {
    const ch = chords[b];
    const barFile = path.join('bgm_bars', `bar_${b}.wav`);
    execSync(
      `ffmpeg -y -f lavfi -i "aevalsrc='0.26*sin(2*PI*${ch[0]}*t)':s=44100:d=${barDur}" ` +
      `-f lavfi -i "aevalsrc='0.22*sin(2*PI*${ch[1]}*t)':s=44100:d=${barDur}" ` +
      `-f lavfi -i "aevalsrc='0.20*sin(2*PI*${ch[2]}*t)':s=44100:d=${barDur}" ` +
      `-f lavfi -i "aevalsrc='0.18*sin(2*PI*${ch[3]}*t)':s=44100:d=${barDur}" ` +
      `-filter_complex "[0:a]afade=t=in:ss=0:d=0.25,afade=t=out:st=${barDur - 0.4}:d=0.4[n0];` +
      `[1:a]adelay=160|160,afade=t=in:ss=0.16:d=0.25,afade=t=out:st=${barDur - 0.4}:d=0.4[n1];` +
      `[2:a]adelay=320|320,afade=t=in:ss=0.32:d=0.25,afade=t=out:st=${barDur - 0.4}:d=0.4[n2];` +
      `[3:a]adelay=480|480,afade=t=in:ss=0.48:d=0.25,afade=t=out:st=${barDur - 0.4}:d=0.4[n3];` +
      `[n0][n1][n2][n3]amix=inputs=4:normalize=0,lowpass=f=980,aecho=0.75:0.65:340:0.32,volume=0.20[out]" ` +
      `-map "[out]" -t ${barDur} -ar 44100 -ac 2 "${barFile}"`,
      { stdio: 'pipe' }
    );
  }
  const concatBars = Array.from({ length: numBars }, (_, i) => `file '${path.resolve(path.join('bgm_bars', `bar_${i % 4}.wav`))}'`);
  fs.writeFileSync('bgm_concat.txt', concatBars.join('\n'), 'utf8');
  execSync(`ffmpeg -y -f concat -safe 0 -i bgm_concat.txt -t ${totalLenSec} -ar 44100 -ac 2 "${bgmTemp}"`, { stdio: 'pipe' });

  const activeTr = (sceneTimes || []).filter(st => st.t0 > 0.1).slice(0, 18);
  if (activeTr.length > 0) {
    const inputs = [`-f lavfi -i "anullsrc=r=44100:cl=stereo:d=${totalLenSec}"`];
    const filters = [];
    activeTr.forEach((tr, idx) => {
      const delayMs = Math.max(0, Math.round(tr.t0 * 1000));
      inputs.push(`-f lavfi -i "anoisesrc=color=pink:duration=0.36:amplitude=0.36"`);
      const nIdx = idx + 1;
      filters.push(
        `[${nIdx}:a]bandpass=f=520:width_type=h:w=460,afade=t=in:ss=0:d=0.10,afade=t=out:st=0.16:d=0.20,volume=0.52,adelay=${delayMs}|${delayMs}[s${idx}]`
      );
    });
    filters.push(`${['[0:a]', ...activeTr.map((_, i) => `[s${i}]`)].join('')}amix=inputs=${activeTr.length + 1}:normalize=0[sfxout]`);
    execSync(`ffmpeg -y ${inputs.join(' ')} -filter_complex "${filters.join(';')}" -map "[sfxout]" -ar 44100 -ac 2 "${sfxTemp}"`, { stdio: 'pipe' });
  } else {
    execSync(`ffmpeg -y -f lavfi -i "anullsrc=r=44100:cl=stereo:d=${totalLenSec}" -ar 44100 -ac 2 "${sfxTemp}"`, { stdio: 'pipe' });
  }

  const voDelayMs = Math.round(COVER_HOLD_SEC * 1000);
  execSync(
    `ffmpeg -y -i "${voPath}" -i "${bgmTemp}" -i "${sfxTemp}" ` +
    `-filter_complex "[0:a]adelay=${voDelayMs}|${voDelayMs},apad=whole_dur=${totalLenSec},volume=1.38[vo];[1:a]volume=0.92[bgm];[2:a]volume=0.82[sfx];[vo][bgm][sfx]amix=inputs=3:normalize=0,alimiter=limit=0.96[final]" ` +
    `-map "[final]" -t ${totalLenSec} -ar 44100 -ac 2 "${outWavPath}"`,
    { stdio: 'pipe' }
  );
}

/* ===== SERVER LOKAL, TELEGRAM & YOUTUBE ===== */
function mulaiServerLokal(dir) {
  const mime = { '.html': 'text/html', '.js': 'application/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };
  const server = http.createServer((req, res) => {
    const cleanUrl = decodeURIComponent((req.url || '/').split('?')[0]);
    const filePath = path.join(dir, cleanUrl === '/' ? 'render_job.html' : cleanUrl);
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
  const caption = `🎬 VIDEO DOKUMENTER SEJARAH SELESAI!\n\n📍 Judul: ${bersihkanMarkdown(data.title)}\n📝 ${bersihkanMarkdown(data.desc)}\n🏷️ ${bersihkanMarkdown(data.tags)}`;
  const form = new FormData();
  form.append('chat_id', TELEGRAM_CHAT_ID);
  form.append('caption', caption.slice(0, 1024));
  form.append('video', new Blob([fs.readFileSync(videoPath)], { type: 'video/mp4' }), 'video_sejarah.mp4');
  await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendVideo`, { method: 'POST', body: form });
}

async function uploadKeYouTube(videoPath, data) {
  if (!YT_CLIENT_ID || !YT_CLIENT_SECRET || !YT_REFRESH_TOKEN) return;
  try {
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: YT_CLIENT_ID, client_secret: YT_CLIENT_SECRET, refresh_token: YT_REFRESH_TOKEN, grant_type: 'refresh_token' })
    });
    const tokenData = await tokenRes.json();
    if (!tokenData.access_token) return;

    const fileSize = fs.statSync(videoPath).size;
    const initRes = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${tokenData.access_token}`,
        'Content-Type': 'application/json',
        'X-Upload-Content-Length': fileSize,
        'X-Upload-Content-Type': 'video/mp4'
      },
      body: JSON.stringify({
        snippet: { title: data.title.slice(0, 100), description: `${data.desc}\n\n${data.tags}`, tags: data.tags.replace(/#/g, '').split(/\s+/).filter(Boolean), categoryId: '27' },
        status: { privacyStatus: 'public', selfDeclaredMadeForKids: false }
      })
    });
    const uploadUrl = initRes.headers.get('location');
    if (!uploadUrl) return;

    const upRes = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Length': fileSize, 'Content-Type': 'video/mp4' }, body: fs.readFileSync(videoPath) });
    const upData = await upRes.json();
    if (upData.id) await kirimPesanTelegram(`✅ BERHASIL UPLOAD KE YOUTUBE!\nhttps://youtu.be/${upData.id}`);
  } catch (err) {}
}

/* ===== EKSEKUSI UTAMA TAHAP 1 -> 2 -> 3 & 4 -> 5 -> 6 ===== */
(async () => {
  try {
    const dim = getDimensi(UKURAN);
    const ttsInfo = getBahasaConfig(BAHASA);

    await kirimPesanTelegram(`🔔 TAHAP 1 — Perintah diterima: ${JUDUL}\n🎬 Tahap 2-4 — Menyusun naskah & melukis ilustrasi dokumenter per kalimat...`);

    const naskah = await tahap2NulisNaskahTerkunci(ttsInfo);
    const assets = await tahap3Dan4GenerateAsetNaskah(naskah, dim);

    const lines = naskah.parts.map((p, idx) => {
      const scKey = p.sceneKey || (idx === naskah.parts.length - 1 ? 'end' : `b${(idx % 6) + 1}`);
      const aObj = assets.sceneAssets[idx] || {};
      const meta = {
        bgImgUrl: aObj.bgUrl || assets.coverBgUrl || '',
        brollImgUrl: aObj.brollUrl || assets.coverBrollUrl || '',
        brollBadge: p.brollBadge || '',
        envPreset: p.envPreset || 'misty_mountain',
        envAtmosphere: p.envAtmosphere || 'golden_dust',
        brollStart: Number(p.brollStart) || 0.05,
        brollEnd: Number(p.brollEnd) || 0.96,
        mood: p.mood || 'explain',
        charSide: p.charSide || 'center',
        charScale: Number(p.charScale) || 0.90
      };
      return [scKey, 'n', String(p.vo || '').trim(), p.transition || 'dissolve', meta];
    });

    let title = String(naskah.videoTitle || JUDUL).trim();
    let tags = String(naskah.videoTags || '#sejarah #faktasejarah #ceritasejarah #dokumenter #youtube').trim();
    if (dim.aspect === '9/16') {
      if (!title.toLowerCase().includes('#shorts')) title += ' #Shorts';
      if (!tags.toLowerCase().includes('#shorts')) tags += ' #Shorts';
    }

    const videoData = {
      title,
      desc: String(naskah.videoDesc || title).trim(),
      tags,
      src: Array.isArray(naskah.sources) && naskah.sources.length ? naskah.sources : [JUDUL, 'Arsip Sejarah'],
      palette: Object.assign({
        skyTop: '#17253b',
        skyMid: '#3b4f6b',
        skyBot: '#9a6b4c',
        accent: '#d97706',
        accent2: '#f59e0b',
        text: '#ffffff',
        ambientTint: 'rgba(217, 119, 6, 0.10)'
      }, naskah.palette || {}),
      tx: Object.assign({ kicker: 'DOKUMENTER SEJARAH', t1: '', t2: '', watch: 'TELUSURI JEJAK SEJARAHNYA', src: 'Arsip & Literatur Sejarah' }, naskah.tx || {}),
      coverBgUrl: assets.coverBgUrl || '',
      coverBrollUrl: assets.coverBrollUrl || '',
      lines,
      watermark: WATERMARK_HANDLE,
      width: dim.width,
      height: dim.height,
      coverHold: COVER_HOLD_SEC,
      audioUrl: 'vo.mp3',
      charUrl: cariFileKarakter()
    };

    videoData.lineTimings = await buatAudioPerBagianPresisi(videoData.lines, 'vo.mp3', ttsInfo);

    const jobJs = `window.VIDEO_JOB = ${JSON.stringify(videoData).replace(/<\/script>/gi, '<\\/script>')};\n`;
    fs.writeFileSync('scene_bundle.js', jobJs, 'utf8');

    const tpl = fs.readFileSync('template.html', 'utf8')
      .replace('__TITLE__', () => videoData.title.replace(/"/g, '&quot;'))
      .replace('__ASPECT__', () => dim.aspect);
    fs.writeFileSync('render_job.html', tpl, 'utf8');

    // Tahap 5: Render Video
    const { server, port } = await mulaiServerLokal(process.cwd());
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] });
    const page = await browser.newPage({ viewport: { width: dim.width, height: dim.height }, deviceScaleFactor: 1 });

    await page.goto(`http://127.0.0.1:${port}/render_job.html`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__ASSETS_READY === true, { timeout: 60000 });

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
        quality: 95,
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
      `-c:v libx264 -preset fast -crf 18 -pix_fmt yuv420p -c:a aac -b:a 192k -shortest output_final.mp4`,
      { stdio: 'inherit' }
    );

    // Tahap 6: Kirim Telegram & Upload YouTube
    await kirimVideoTelegram('output_final.mp4', videoData);
    await uploadKeYouTube('output_final.mp4', videoData);

    console.log('=== TAHAP 1-6 SELESAI 100%! ===');
  } catch (err) {
    console.error('TERJADI ERROR:', err);
    await kirimPesanTelegram(`❌ GAGAL RENDER VIDEO!\nError: ${err.message}`);
    process.exit(1);
  }
})();
