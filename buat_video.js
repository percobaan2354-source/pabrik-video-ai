/* ===== FILE 1: buat_video.js (RUMAH KOSONG — 3D READY + ACCURATE ARTIFACT B-ROLL + MONETIZATION SAFE) ===== */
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
const PAUSE_BETWEEN_PARTS = 0.35;
let CURRENT_STAGE = 'Tahap 1 - Inisialisasi';

if (!GEMINI_API_KEY) {
  console.error('ERROR: GEMINI_API_KEY belum diisi di Secrets!');
  process.exit(1);
}

/* ===== TAHAP 1: TERIMA PERINTAH & JUDUL DARI TELEGRAM ===== */
function tahap1TerimaJudul() {
  CURRENT_STAGE = 'Tahap 1 - Terima Perintah';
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
  if (u === '16:9') return { width: 1280, height: 720, aspect: '16/9', imgRatio: '16:9', bgW: 1280, bgH: 720 };
  if (u === '1:1')  return { width: 1080, height: 1080, aspect: '1/1', imgRatio: '1:1', bgW: 1024, bgH: 1024 };
  if (u === '4:5')  return { width: 1080, height: 1350, aspect: '4/5', imgRatio: '3:4', bgW: 864, bgH: 1080 };
  return { width: 720, height: 1280, aspect: '9/16', imgRatio: '9:16', bgW: 720, bgH: 1280 };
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
  for (let i = 1; i <= 3; i++) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text: bersihkanMarkdown(pesan) })
      });
      if (res.ok) return;
    } catch (e) {}
    await tunggu(800 * i);
  }
}

let CACHED_MODEL_LIST = null;
async function getAvailableModels() {
  if (CACHED_MODEL_LIST) return CACHED_MODEL_LIST;
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${GEMINI_API_KEY}`, {
      signal: AbortSignal.timeout(15000)
    });
    const json = await res.json();
    if (Array.isArray(json.models)) {
      CACHED_MODEL_LIST = json.models;
      return CACHED_MODEL_LIST;
    }
  } catch (e) {}
  return [];
}

async function panggilGeminiJSON(promptText, namaTahap) {
  CURRENT_STAGE = namaTahap;
  let models = ['gemini-2.5-flash', 'gemini-3-flash-preview', 'gemini-2.0-flash', 'gemini-flash-latest'];
  const allModels = await getAvailableModels();
  if (allModels.length > 0) {
    const valid = allModels
      .filter(m => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map(m => m.name.replace('models/', ''))
      .filter(n => /flash|pro/i.test(n) && !/embedding|vision|aqa|tts|image/i.test(n));
    if (valid.length > 0) models = [...new Set([...models, ...valid])];
  }

  let lastErrMsg = 'Koneksi API Gemini terputus';
  for (let putaran = 1; putaran <= 3; putaran++) {
    for (const model of models) {
      try {
        console.log(`[${namaTahap}] Putaran ${putaran}: mencoba ${model}...`);
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(60000),
          body: JSON.stringify({ contents: [{ parts: [{ text: promptText }] }] })
        });
        const json = await res.json();
        if (json.candidates && json.candidates[0]) {
          let raw = json.candidates[0].content.parts[0].text.trim();
          const awal = raw.indexOf('{');
          const akhir = raw.lastIndexOf('}');
          if (awal !== -1 && akhir !== -1) raw = raw.slice(awal, akhir + 1);
          return JSON.parse(raw);
        } else if (json.error) {
          lastErrMsg = json.error.message || JSON.stringify(json.error);
        }
      } catch (err) {
        lastErrMsg = `${err.message}${err.cause ? ' (' + err.cause.message + ')' : ''}`;
      }
    }
    await tunggu(1500 * putaran);
  }
  throw new Error(`${namaTahap}: ${lastErrMsg}`);
}

/* ===== TAHAP 2: NASKAH DOKUMENTER ANTI-PASARAN + OBJEK B-ROLL MURNI + AJAKAN KOMEN ===== */
async function tahap2NulisNaskahTerkunci(ttsInfo) {
  const prompt = `Kamu adalah Senior Documentary Film Director, Historical Researcher, dan Storytelling Specialist.
Judul: "${JUDUL}"
Bahasa: ${BAHASA} (${ttsInfo.langCode})

Tugasmu merancang naskah dokumenter pendek 9 bagian yang mengalir manusiawi, akurat secara sejarah, ejaan Bahasa ${BAHASA} 100% baku tanpa typo, unik untuk topik ini (anti-template), dan memiliki ajakan komentar interaktif di bagian penutup!

ATURAN STORYTELLING & RETENTION (9 BAGIAN):
- Part 0-1 ("HOOK"): Langsung buka dengan fakta mengejutkan atau situasi krisis nyata tanpa basa-basi klise ("Tahukah kamu?").
- Part 2-4 ("FAKTA"): Kronologi peristiwa penting, lokasi, teknologi/benda, dan bukti sejarah yang terverifikasi.
- Part 5-6 ("ANALISIS"): Analisis sebab-akibat, titik balik, dan dampak luasnya terhadap sejarah/manusia.
- Part 7 ("REFLEKSI"): Kesimpulan bermakna & warisan sejarah yang menjawab rasa penasaran awal.
- Part 8 ("CLOSING" - WAJIB AJAKAN KOMEN): Ajakan santai & natural kepada penonton untuk menulis request topik sejarah berikutnya di kolom komentar—dengan aturan komentar dengan *like* terbanyak akan langsung dibuatkan videonya di episode selanjutnya! (Contoh: "Next bahas sejarah apa lagi nih? Tulis di *komentar*, like terbanyak langsung kita buatin!")
- Sisipkan tanda koma (',') dan elipsis ('...') secara alami agar intonasi narator hidup dan mengambil napas.
- Panjang tiap bagian 9-13 kata. Tandai maksimal 1 kata kunci terpenting per kalimat dengan *kata*.

ATURAN VISUAL, BACKGROUND UNIK & B-ROLL OBJEK MURNI:
- Untuk SETIAP part (0 sampai 8):
  1. **"chapterTag"**: "HOOK" (part 0-1), "FAKTA" (part 2-4), "ANALISIS" (part 5-6), "REFLEKSI" (part 7-8).
  2. **"eraStamp"**: Penanda kronologi & lokasi akurat dalam Bahasa ${BAHASA} (contoh: "1944 • PULAU LUBANG", "1883 • SELAT SUNDA"). Maksimal 24 karakter!
  3. **"bgPrompt"**: WAJIB BERBEDA TOTAL ANTAR-PART (komposisi, lokasi, waktu, pencahayaan berbeda di setiap part!). Deskripsikan lingkungan/suasana sejarah spesifik sesuai kalimat "vo" part tersebut (Bahasa Inggris, 18-28 kata, tanpa teks).
  4. **"useBroll"**: Set \`true\` pada **4 part** (misalnya part 1, 3, 5, 6) yang membahas objek, artefak, dokumen, senjata, peta, atau alat sejarah konkret; set \`false\` pada 5 part sisanya.
  5. **"brollPrompt"**: Jika \`useBroll: true\`, WAJIB deskripsikan **OBJEK / ARTEFAK / DOKUMEN / LOKASI** secara makro & detail (Bahasa Inggris, 18-26 kata). **DILARANG menyebut nama orang atau manusia di brollPrompt** agar AI tidak menggambar wajah potret nyasar! (Contoh benar: "antique Japanese Type 99 rifle resting on mossy jungle rock, dramatic museum lighting, macro photography"). Jika \`false\`, isi \`""\`.
  6. **"brollBadge"**: Jika \`useBroll: true\`, label singkat objek/bukti sejarah dalam Bahasa ${BAHASA} (2-3 kata); jika \`false\`, isi \`""\`.
  7. **"insightNote"**: HANYA pada **1 part** (misalnya part 4 saat \`useBroll: false\`), isi catatan analisis singkat dalam Bahasa ${BAHASA} (maksimal 68 karakter); di part lain isi \`""\`.
  8. **"transition"**: Variasikan antar-part: \`"zoom_punch"\`, \`"whip_left"\`, \`"flash_warm"\`, \`"dissolve"\`.
  9. **"envAtmosphere"**: ("ember_ash", "golden_dust", "morning_mist", "night_fireflies").
  10. **"sceneKey"**: ("char_talk", "b1".."b6", "bg_drama", dan "end" khusus part 8).
  11. **"mood"**: ("dramatic", "ponder", "explain", "warm").
  12. **"charSide"**: ("left", "center", "right") bervariasi secara dinamis antar-part.
  13. **"charScale"**: (0.86 sampai 0.96).

KELUARKAN HANYA JSON MURNI:
{
  "videoTitle": "Judul dokumenter sejarah menarik & akurat tanpa typo",
  "videoDesc": "Deskripsi edukatif sejarah 2 kalimat",
  "videoTags": "#sejarah #faktasejarah #ceritasejarah #dokumenter #edukasi",
  "pinnedComment": "Next bahas sejarah atau misteri apa lagi nih? Tulis request kalian di bawah — komentar yang paling banyak LIKE bakal langsung kita buatin videonya! 👇🔥",
  "sources": ["Referensi Sejarah/Buku Akademik 1", "Arsip & Catatan Sejarah 2"],
  "coverBgPrompt": "Dramatic wide establishing historical documentary painting of ${JUDUL}, golden hour cinematic lighting, rich atmospheric depth, ultra detailed, no text",
  "palette": {
    "accent": "#d97706",
    "accent2": "#f59e0b",
    "text": "#ffffff",
    "ambientTint": "rgba(217, 119, 6, 0.10)"
  },
  "tx": {
    "kicker": "ARSIP & ANALISIS SEJARAH",
    "t1": "BARIS SATU",
    "t2": "BARIS DUA",
    "watch": "TELUSURI FAKTA & JEJAK SEJARAHNYA",
    "src": "Referensi & Arsip Sejarah"
  },
  "parts": [
    {
      "part": 0,
      "chapterTag": "HOOK",
      "eraStamp": "TAHUN • LOKASI",
      "useBroll": false,
      "insightNote": "",
      "sceneKey": "char_talk",
      "mood": "dramatic",
      "charSide": "left",
      "charScale": 0.90,
      "transition": "zoom_punch",
      "envAtmosphere": "golden_dust",
      "brollStart": 0.05,
      "brollEnd": 0.96,
      "vo": "Kalimat pembuka sejarah 9-13 kata...",
      "bgPrompt": "Unique cinematic historical documentary painting matching sentence 0, rich depth, no text",
      "brollPrompt": "",
      "brollBadge": ""
    }
  ]
}`;

  const hasil = await panggilGeminiJSON(prompt, 'Tahap 2 - Naskah Dokumenter 3D & B-Roll');
  if (!hasil || !Array.isArray(hasil.parts) || hasil.parts.length < 7) {
    throw new Error('Naskah Tahap 2 tidak lengkap.');
  }
  return hasil;
}

/* ===== TAHAP 3 & 4: GENERATE BACKGROUND UNIK TIAP ADEGAN + B-ROLL OBJEK ANTI-PORTRAIT ===== */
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
  return {
    finalGen: [...new Set([...genContentImg, 'gemini-2.5-flash-image', 'gemini-2.0-flash-exp-image-generation'])],
    finalPred: [...new Set([...predictImg, 'imagen-3.0-generate-002', 'imagen-3.0-fast-generate-001'])]
  };
}

async function generateWithPollinations(fullPrompt, outFilePath, imgW, imgH, seedNum) {
  const models = ['flux', 'turbo'];
  for (const m of models) {
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const curSeed = seedNum + attempt * 53 + (m === 'turbo' ? 1337 : 0);
        const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(fullPrompt)}?width=${imgW}&height=${imgH}&model=${m}&nologo=true&enhance=false&seed=${curSeed}`;
        const res = await fetch(url, {
          headers: {
            'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/12${attempt}.0.0.0 Safari/537.36`,
            'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
          },
          signal: AbortSignal.timeout(32000)
        });
        if (res.ok) {
          const ctype = res.headers.get('content-type') || '';
          if (ctype.includes('image')) {
            const buf = Buffer.from(await res.arrayBuffer());
            if (buf.length > 6500) {
              fs.writeFileSync(outFilePath, buf);
              return true;
            }
          }
        }
      } catch (e) {}
      await tunggu(1600 * attempt);
    }
  }
  return false;
}

async function generateSingleAiImage(promptText, outImgPath, aspectRatio, imgW, imgH, seedNum, imgModels, stateFlags, isArtifactBroll = false) {
  const antiPortrait = isArtifactBroll
    ? ', still life historical object macro shot, strictly NO human face, NO portrait, NO person'
    : '';
  const fullPrompt = `${promptText}${antiPortrait}, masterpiece historical documentary painting, semi-realistic digital illustration, rich natural textures, cinematic lighting, atmospheric depth, sharp focus, strictly NO text, NO letters, NO watermark`;

  if (stateFlags.geminiImageEnabled) {
    for (const model of imgModels.finalGen) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(22000),
          body: JSON.stringify({
            contents: [{ parts: [{ text: fullPrompt }] }],
            generationConfig: { responseModalities: ['IMAGE'] }
          })
        });
        if (res.ok) {
          const json = await res.json();
          const parts = json?.candidates?.[0]?.content?.parts || [];
          const imgPart = parts.find(p => p.inlineData && p.inlineData.data);
          if (imgPart) {
            fs.writeFileSync(outImgPath, Buffer.from(imgPart.inlineData.data, 'base64'));
            if (fs.existsSync(outImgPath) && fs.statSync(outImgPath).size > 3000) return true;
          }
        }
      } catch (e) {}
    }

    for (const model of imgModels.finalPred) {
      try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:predict?key=${GEMINI_API_KEY}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(22000),
          body: JSON.stringify({
            instances: [{ prompt: fullPrompt }],
            parameters: { sampleCount: 1, aspectRatio }
          })
        });
        if (res.ok) {
          const json = await res.json();
          const b64 = json?.predictions?.[0]?.bytesBase64Encoded;
          if (b64) {
            fs.writeFileSync(outImgPath, Buffer.from(b64, 'base64'));
            if (fs.existsSync(outImgPath) && fs.statSync(outImgPath).size > 3000) return true;
          }
        }
      } catch (e) {}
    }

    stateFlags.geminiImageEnabled = false;
    console.log('[Tahap 3 & 4] Beralih otomatis ke AI Image Engine Flux/Turbo...');
  }

  return await generateWithPollinations(fullPrompt, outImgPath, imgW, imgH, seedNum);
}

async function tahap3Dan4GenerateAsetNaskah(naskah, dim) {
  CURRENT_STAGE = 'Tahap 3 & 4 - Generate Background Unik & B-Roll';
  fs.rmSync('gen_assets', { recursive: true, force: true });
  fs.mkdirSync('gen_assets', { recursive: true });

  const imgModels = await discoverImageModels();
  const stateFlags = { geminiImageEnabled: true };
  const baseSeed = Math.floor(Math.random() * 80000) + 10000;

  const coverBgFile = 'gen_assets/cover_bg.jpg';
  console.log('[Tahap 3 & 4] Melukis Background Cover utama...');
  const okCoverBg = await generateSingleAiImage(
    naskah.coverBgPrompt || `Historical documentary painting of ${JUDUL}`,
    coverBgFile, dim.imgRatio, dim.bgW, dim.bgH, baseSeed, imgModels, stateFlags, false
  );
  await tunggu(1200);

  const validBgPool = [];
  const sceneAssets = [];
  const cameraAngles = [
    'dramatic low angle wide shot',
    'panoramic historical environment view',
    'atmospheric close perspective with warm candlelight',
    'high aerial bird-eye historical reconstruction',
    'moody silhouette against misty horizon',
    'detailed interior historical chamber scene',
    'dramatic chiaroscuro archival painting',
    'sweeping historical landscape at dusk',
    'symbolic warm sunrise over historic monument'
  ];

  for (let i = 0; i < naskah.parts.length; i++) {
    const p = naskah.parts[i];
    const isLast = i === naskah.parts.length - 1;
    const wantsBroll = Boolean(p.useBroll) && !isLast && String(p.brollPrompt || '').trim().length > 5;

    const bgFile = `gen_assets/part_${i}_bg.jpg`;
    const distinctBgPrompt = `${p.bgPrompt || JUDUL}, ${cameraAngles[i % cameraAngles.length]}, unique composition ${i + 1}`;
    console.log(`[Tahap 3 & 4] Part ${i + 1}/${naskah.parts.length} (${wantsBroll ? 'B-Roll + BG' : 'Unique BG'}): "${p.vo}"`);

    const okBg = await generateSingleAiImage(
      distinctBgPrompt,
      bgFile, dim.imgRatio, dim.bgW, dim.bgH, baseSeed + (i + 1) * 337, imgModels, stateFlags, false
    );
    if (okBg) validBgPool.push(bgFile);
    await tunggu(1400);

    let brollUrl = '';
    if (wantsBroll) {
      const brollFile = `gen_assets/part_${i}_broll.jpg`;
      let okBroll = await generateSingleAiImage(
        p.brollPrompt,
        brollFile, '4:3', 640, 480, baseSeed + (i + 1) * 337 + 89, imgModels, stateFlags, true
      );
      if (!okBroll) {
        okBroll = await generateWithPollinations(
          `Detailed historical artifact still-life illustration of ${p.brollPrompt}, museum lighting, NO human face, NO portrait, NO text`,
          brollFile, 640, 480, baseSeed + (i + 1) * 541
        );
      }
      if (okBroll) {
        brollUrl = brollFile;
        console.log(`  -> B-Roll berhasil dilukis: ${brollFile}`);
      }
      await tunggu(1400);
    }

    let resolvedBg = '';
    if (okBg) {
      resolvedBg = bgFile;
    } else if (validBgPool.length > 0) {
      resolvedBg = validBgPool[i % validBgPool.length];
    }

    sceneAssets.push({
      useBroll: Boolean(brollUrl),
      bgUrl: resolvedBg,
      brollUrl
    });
  }

  const finalCover = okCoverBg ? coverBgFile : (validBgPool[0] || '');
  return {
    coverBgUrl: finalCover,
    sceneAssets
  };
}

/* ===== VOICE OVER SANTAI & MENJIWAI ===== */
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
    await tunggu(600);
  }
  return false;
}

function rekamDenganEdgeTts(partTxt, outMp3, outVtt, edgeVoice) {
  try {
    execSync(`edge-tts --voice "${edgeVoice}" --rate="-11%" --pitch="-1Hz" --file "${partTxt}" --write-media "${outMp3}" --write-subtitles "${outVtt}"`, { stdio: 'pipe', timeout: 22000 });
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
      await tunggu(600 * attempt);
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
  CURRENT_STAGE = 'Tahap 4B - Rekam Suara Narator';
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
          await tunggu(700);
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
        await tunggu(900 * attempt);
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

    await tunggu(200);
  }

  fs.writeFileSync('vo_concat.txt', concatList.join('\n'), 'utf8');
  execSync(`ffmpeg -y -f concat -safe 0 -i vo_concat.txt -c:a libmp3lame -q:a 2 "${outPath}"`, { stdio: 'pipe' });
  return lineTimings;
}

/* ===== BACKSOUND DOKUMENTER + SFX SINEMATIK BERLAPIS DI SETIAP TRANSISI ===== */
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
      `[n0][n1][n2][n3]amix=inputs=4:normalize=0,lowpass=f=980,aecho=0.75:0.65:340:0.32,volume=0.18[out]" ` +
      `-map "[out]" -t ${barDur} -ar 44100 -ac 2 "${barFile}"`,
      { stdio: 'pipe' }
    );
  }
  const concatBars = Array.from({ length: numBars }, (_, i) => `file '${path.resolve(path.join('bgm_bars', `bar_${i % 4}.wav`))}'`);
  fs.writeFileSync('bgm_concat.txt', concatBars.join('\n'), 'utf8');
  execSync(`ffmpeg -y -f concat -safe 0 -i bgm_concat.txt -t ${totalLenSec} -ar 44100 -ac 2 "${bgmTemp}"`, { stdio: 'pipe' });

  fs.rmSync('sfx_bank', { recursive: true, force: true });
  fs.mkdirSync('sfx_bank', { recursive: true });
  const sfxBoom = path.join('sfx_bank', 'boom.wav');
  const sfxWhoosh = path.join('sfx_bank', 'whoosh.wav');
  const sfxFlash = path.join('sfx_bank', 'flash.wav');

  execSync(`ffmpeg -y -f lavfi -i "aevalsrc='0.75*sin(2*PI*(95-55*t)*t)*exp(-4.2*t)':s=44100:d=0.65" -ar 44100 -ac 2 "${sfxBoom}"`, { stdio: 'pipe' });
  execSync(`ffmpeg -y -f lavfi -i "anoisesrc=color=pink:duration=0.42:amplitude=0.55" -af "bandpass=f=680:width_type=h:w=540,afade=t=in:ss=0:d=0.12,afade=t=out:st=0.18:d=0.24" -ar 44100 -ac 2 "${sfxWhoosh}"`, { stdio: 'pipe' });
  execSync(`ffmpeg -y -f lavfi -i "aevalsrc='0.45*sin(2*PI*520*t)*exp(-9*t)+0.35*sin(2*PI*180*t)*exp(-6*t)':s=44100:d=0.38" -ar 44100 -ac 2 "${sfxFlash}"`, { stdio: 'pipe' });

  const trEvents = [{ t0: 0.04, fx: 'zoom_punch' }, ...(sceneTimes || []).filter(st => st.t0 > 0.1)].slice(0, 18);
  if (trEvents.length > 0) {
    const inputs = [`-f lavfi -i "anullsrc=r=44100:cl=stereo:d=${totalLenSec}"`];
    const filters = [];
    trEvents.forEach((tr, idx) => {
      const delayMs = Math.max(0, Math.round(tr.t0 * 1000));
      const fxType = String(tr.fx || 'dissolve');
      const srcFile = fxType === 'zoom_punch' ? sfxBoom : (fxType === 'flash_warm' ? sfxFlash : sfxWhoosh);
      const gain = fxType === 'zoom_punch' ? 0.62 : 0.56;
      inputs.push(`-i "${srcFile}"`);
      const nIdx = idx + 1;
      filters.push(`[${nIdx}:a]volume=${gain},adelay=${delayMs}|${delayMs}[s${idx}]`);
    });
    filters.push(`${['[0:a]', ...trEvents.map((_, i) => `[s${i}]`)].join('')}amix=inputs=${trEvents.length + 1}:normalize=0[sfxout]`);
    execSync(`ffmpeg -y ${inputs.join(' ')} -filter_complex "${filters.join(';')}" -map "[sfxout]" -ar 44100 -ac 2 "${sfxTemp}"`, { stdio: 'pipe' });
  } else {
    execSync(`ffmpeg -y -f lavfi -i "anullsrc=r=44100:cl=stereo:d=${totalLenSec}" -ar 44100 -ac 2 "${sfxTemp}"`, { stdio: 'pipe' });
  }

  const voDelayMs = Math.round(COVER_HOLD_SEC * 1000);
  execSync(
    `ffmpeg -y -i "${voPath}" -i "${bgmTemp}" -i "${sfxTemp}" ` +
    `-filter_complex "[0:a]adelay=${voDelayMs}|${voDelayMs},apad=whole_dur=${totalLenSec},volume=1.40[vo];[1:a]volume=0.88[bgm];[2:a]volume=0.95[sfx];[vo][bgm][sfx]amix=inputs=3:normalize=0,alimiter=limit=0.96[final]" ` +
    `-map "[final]" -t ${totalLenSec} -ar 44100 -ac 2 "${outWavPath}"`,
    { stdio: 'pipe' }
  );
}

/* ===== SERVER LOKAL, TELEGRAM, YOUTUBE & AUTO PINNED COMMENT ===== */
function mulaiServerLokal(dir) {
  const mime = { '.html': 'text/html', '.js': 'application/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };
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
  CURRENT_STAGE = 'Tahap 6 - Kirim Video ke Telegram';
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  const caption =
    `🎬 VIDEO DOKUMENTER 3D SELESAI!\n\n` +
    `📍 Judul: ${bersihkanMarkdown(data.title)}\n` +
    `📝 ${bersihkanMarkdown(data.desc)}\n` +
    `🏷️ ${bersihkanMarkdown(data.tags)}\n\n` +
    `📌 Pinned Comment (Siap Sematkan):\n"${bersihkanMarkdown(data.pinnedComment)}"`;

  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      console.log(`[Tahap 6] Mengirim video ke Telegram (percobaan ${attempt}/4)...`);
      const form = new FormData();
      form.append('chat_id', TELEGRAM_CHAT_ID);
      form.append('caption', caption.slice(0, 1024));
      form.append('video', new Blob([fs.readFileSync(videoPath)], { type: 'video/mp4' }), 'video_sejarah_3d.mp4');

      const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendVideo`, {
        method: 'POST',
        signal: AbortSignal.timeout(90000),
        body: form
      });
      if (res.ok) {
        console.log('[Tahap 6] Video berhasil terkirim ke Telegram!');
        return;
      }
    } catch (e) {
      console.warn(`[Tahap 6] Gagal kirim Telegram percobaan ${attempt}: ${e.message}`);
    }
    await tunggu(2000 * attempt);
  }
  await kirimPesanTelegram(`⚠️ Video selesai dirender (${bersihkanMarkdown(data.title)}), namun koneksi ke Telegram terputus saat mengunggah file.`);
}

async function postPinnedCommentYouTube(accessToken, videoId, commentText) {
  try {
    const res = await fetch('https://www.googleapis.com/youtube/v3/commentThreads?part=snippet', {
      method: 'POST',
      signal: AbortSignal.timeout(25000),
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        snippet: {
          videoId,
          topLevelComment: {
            snippet: { textOriginal: commentText }
          }
        }
      })
    });
    return res.ok;
  } catch (e) {
    return false;
  }
}

async function uploadKeYouTube(videoPath, data) {
  CURRENT_STAGE = 'Tahap 6 - Upload ke YouTube';
  if (!YT_CLIENT_ID || !YT_CLIENT_SECRET || !YT_REFRESH_TOKEN) return;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        signal: AbortSignal.timeout(25000),
        body: new URLSearchParams({ client_id: YT_CLIENT_ID, client_secret: YT_CLIENT_SECRET, refresh_token: YT_REFRESH_TOKEN, grant_type: 'refresh_token' })
      });
      const tokenData = await tokenRes.json();
      if (!tokenData.access_token) return;

      const fileSize = fs.statSync(videoPath).size;
      const initRes = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
        method: 'POST',
        signal: AbortSignal.timeout(30000),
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

      const upRes = await fetch(uploadUrl, {
        method: 'PUT',
        signal: AbortSignal.timeout(120000),
        headers: { 'Content-Length': fileSize, 'Content-Type': 'video/mp4' },
        body: fs.readFileSync(videoPath)
      });
      const upData = await upRes.json();
      if (upData.id) {
        const commented = await postPinnedCommentYouTube(tokenData.access_token, upData.id, data.pinnedComment);
        const notePin = commented
          ? `\n💬 Komentar otomatis berhasil diposting (tinggal klik Pin di YT Studio):\n"${bersihkanMarkdown(data.pinnedComment)}"`
          : `\n📌 Copy teks ini untuk Pinned Comment:\n"${bersihkanMarkdown(data.pinnedComment)}"`;
        await kirimPesanTelegram(`✅ BERHASIL UPLOAD KE YOUTUBE!\nhttps://youtu.be/${upData.id}${notePin}`);
        return;
      }
    } catch (err) {
      console.warn(`[YouTube] Percobaan ${attempt} gagal: ${err.message}`);
    }
    await tunggu(2000 * attempt);
  }
}

/* ===== EKSEKUSI UTAMA TAHAP 1 -> 2 -> 3 & 4 -> 5 -> 6 ===== */
(async () => {
  try {
    const dim = getDimensi(UKURAN);
    const ttsInfo = getBahasaConfig(BAHASA);

    await kirimPesanTelegram(`🔔 TAHAP 1 — Perintah diterima: ${JUDUL}\n🎬 Tahap 2-4 — Menyusun riset dokumenter & menyiapkan aset 3D sinematik...`);

    const naskah = await tahap2NulisNaskahTerkunci(ttsInfo);
    const assets = await tahap3Dan4GenerateAsetNaskah(naskah, dim);

    const trCycle = ['zoom_punch', 'whip_left', 'flash_warm', 'dissolve'];
    const lines = naskah.parts.map((p, idx) => {
      const aObj = assets.sceneAssets[idx] || {};
      const hasBroll = Boolean(aObj.useBroll && aObj.brollUrl);
      const scKey = p.sceneKey || (idx === naskah.parts.length - 1 ? 'end' : (hasBroll ? `b${(idx % 6) + 1}` : 'char_talk'));
      const fallbackChap = idx <= 1 ? 'HOOK' : (idx <= 4 ? 'FAKTA' : (idx <= 6 ? 'ANALISIS' : 'REFLEKSI'));
      const trType = p.transition || trCycle[idx % trCycle.length];
      const meta = {
        chapterTag: String(p.chapterTag || fallbackChap).trim().toUpperCase(),
        eraStamp: String(p.eraStamp || '').trim(),
        insightNote: String(p.insightNote || '').trim(),
        useBroll: hasBroll,
        bgImgUrl: aObj.bgUrl || '',
        brollImgUrl: hasBroll ? aObj.brollUrl : '',
        brollBadge: hasBroll ? (p.brollBadge || '') : '',
        envAtmosphere: p.envAtmosphere || 'golden_dust',
        brollStart: Number(p.brollStart) || 0.05,
        brollEnd: Number(p.brollEnd) || 0.96,
        mood: p.mood || 'explain',
        charSide: p.charSide || (idx % 3 === 0 ? 'left' : (idx % 3 === 1 ? 'right' : 'center')),
        charScale: Number(p.charScale) || 0.90
      };
      return [scKey, 'n', String(p.vo || '').trim(), trType, meta];
    });

    let title = String(naskah.videoTitle || JUDUL).trim();
    let tags = String(naskah.videoTags || '#sejarah #faktasejarah #ceritasejarah #dokumenter #youtube').trim();
    if (dim.aspect === '9/16') {
      if (!title.toLowerCase().includes('#shorts')) title += ' #Shorts';
      if (!tags.toLowerCase().includes('#shorts')) tags += ' #Shorts';
    }

    const defaultPin = `Next bahas sejarah atau misteri apa lagi nih? Tulis request kalian di bawah — komentar yang paling banyak LIKE bakal langsung kita buatin videonya! 👇🔥`;

    const videoData = {
      title,
      desc: String(naskah.videoDesc || title).trim(),
      tags,
      pinnedComment: String(naskah.pinnedComment || defaultPin).trim(),
      src: Array.isArray(naskah.sources) && naskah.sources.length ? naskah.sources : [JUDUL, 'Arsip Sejarah'],
      palette: Object.assign({ accent: '#d97706', accent2: '#f59e0b', text: '#ffffff', ambientTint: 'rgba(217, 119, 6, 0.10)' }, naskah.palette || {}),
      tx: Object.assign({ kicker: 'ARSIP & ANALISIS SEJARAH', t1: '', t2: '', watch: 'TELUSURI FAKTA & JEJAK SEJARAHNYA', src: 'Referensi & Arsip Sejarah' }, naskah.tx || {}),
      coverBgUrl: assets.coverBgUrl || '',
      lines,
      watermark: WATERMARK_HANDLE,
      width: dim.width,
      height: dim.height,
      coverHold: COVER_HOLD_SEC,
      audioUrl: 'vo.mp3',
      charUrl: cariFileKarakter()
    };

    videoData.lineTimings = await buatAudioPerBagianPresisi(videoData.lines, 'vo.mp3', ttsInfo);

    CURRENT_STAGE = 'Tahap 5 - Render Video 3D MP4';
    const jobJs = `window.VIDEO_JOB = ${JSON.stringify(videoData).replace(/<\/script>/gi, '<\\/script>')};\n`;
    fs.writeFileSync('scene_bundle.js', jobJs, 'utf8');

    const tpl = fs.readFileSync('template.html', 'utf8')
      .replace('__TITLE__', () => videoData.title.replace(/"/g, '&quot;'))
      .replace('__ASPECT__', () => dim.aspect);
    fs.writeFileSync('render_job.html', tpl, 'utf8');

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
        quality: 88,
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

    await kirimVideoTelegram('output_final.mp4', videoData);
    await uploadKeYouTube('output_final.mp4', videoData);

    console.log('=== TAHAP 1-6 SELESAI 100%! ===');
  } catch (err) {
    console.error(`TERJADI ERROR PADA [${CURRENT_STAGE}]:`, err);
    const detailCause = err.cause ? ` (${err.cause.message || err.cause})` : '';
    await kirimPesanTelegram(`❌ GAGAL RENDER VIDEO!\nTahap: ${CURRENT_STAGE}\nError: ${err.message}${detailCause}`);
    process.exit(1);
  }
})();
