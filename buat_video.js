/* ===== SCRIPT UTAMA: buat_video.js (V47.0 — Hand-Crafted Fluid NPC Engine + Loose Story Mode) ===== */
const fs = require('fs');
const path = require('path');
const http = require('http');
const { execSync } = require('child_process');
const { chromium } = require('playwright');

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const ELEVENLABS_API_KEY = process.env.ELEVENLABS_API_KEY || '';
const ELEVENLABS_VOICE_ID = process.env.ELEVENLABS_VOICE_ID || '';
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_TOKEN || process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;

if (!GEMINI_API_KEY) {
  console.error('ERROR: GEMINI_API_KEY belum diisi!');
  process.exit(1);
}

/* ===== 1. DETEKSI OTOMATIS PERINTAH /cut SEPERTI BIASA ===== */
function bacaPerintahOtomatis() {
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
  return { judul: teks, ukuran: ukuran || '9:16', bahasa };
}

const INPUT = bacaPerintahOtomatis();
const JUDUL = INPUT.judul;
const UKURAN = INPUT.ukuran;
const BAHASA = INPUT.bahasa;

if (!JUDUL) {
  console.error('ERROR: Perintah topik/judul tidak terbaca.');
  process.exit(1);
}

function getDimensi(ukuran) {
  const u = (ukuran || '9:16').trim();
  if (u === '9:16') return { width: 720, height: 1280, aspect: '9/16' };
  if (u === '1:1')  return { width: 1080, height: 1080, aspect: '1/1' };
  if (u === '4:5')  return { width: 1080, height: 1350, aspect: '4/5' };
  return { width: 1280, height: 720, aspect: '16/9' };
}

function getBahasaConfig(bahasa) {
  const b = (bahasa || 'indonesia').toLowerCase().trim();
  if (b.includes('inggris') || b.includes('english') || b === 'en') {
    return { langCode: 'en-US', gttsLang: 'en', edgeVoices: ['en-US-AndrewMultilingualNeural', 'en-US-BrianMultilingualNeural'] };
  }
  if (b.includes('jepang') || b.includes('japan') || b === 'ja') {
    return { langCode: 'ja-JP', gttsLang: 'ja', edgeVoices: ['ja-JP-KeitaNeural', 'ja-JP-NanamiNeural'] };
  }
  if (b.includes('korea') || b === 'ko') {
    return { langCode: 'ko-KR', gttsLang: 'ko', edgeVoices: ['ko-KR-InJoonNeural', 'ko-KR-SunHiNeural'] };
  }
  if (b.includes('malay') || b === 'ms') {
    return { langCode: 'ms-MY', gttsLang: 'ms', edgeVoices: ['ms-MY-OsmanNeural', 'ms-MY-YasminNeural'] };
  }
  return { langCode: 'id-ID', gttsLang: 'id', edgeVoices: ['id-ID-ArdiNeural', 'id-ID-GadisNeural'] };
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

function hashText(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

async function panggilGeminiJSON(promptText, tagProses = 'Gemini') {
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
  } catch (_) {}

  for (let putaran = 1; putaran <= 3; putaran++) {
    for (const model of models) {
      try {
        console.log(`[${tagProses}] Putaran ${putaran}: mencoba ${model}...`);
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.timeout(65000),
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
      } catch (_) {}
    }
    await tunggu(3000);
  }
  throw new Error(`Gagal menjalankan ${tagProses} dari Gemini API.`);
}

/* ===== TAHAP 1: PENULIS NASKAH KOMEDI (TIDAK TERPAKU JUDUL!) ===== */
async function tulisNaskahVO(dim, ttsInfo) {
  const prompt = `Kamu adalah kreator animasi komedi Indonesia bergaya Tekotok / animasi manual YouTube & TikTok yang santai, absurd, dan relatable.
Pemantik ide awal: "${JUDUL}"
Bahasa: ${BAHASA}

ATURAN PENULISAN (SANGAT PENTING!):
1. **JANGAN TERPAKU PADA JUDUL:** Jadikan pemantik di atas hanya sebagai titik awal kejadian kocak! Biarkan ceritanya mengalir bebas ke situasi absurd, salah paham antar karakter, drama receh, atau plot twist komedi (JANGAN jadi video penjelasan ensiklopedia kaku tentang judul!).
2. **GAYA BAHASA NGOBROL NYATA:** Tulis "script" 10-13 kalimat pendek seperti teman lagi curhat tongkrongan (pakai "gue", "lo", "anjir", "eh tau-tau", dll — natural, bukan bahasa buku!), wajib berisi 3-5 dialog karakter lain di dalam tanda kutip ganda "...".
3. **VISUAL & AKSI JELAS:** Setiap kalimat harus menggambarkan orang/NPC sedang melakukan sesuatu (misal lagi rebahan, lari, panik, nyetir, jajan, ngomel, melongo).
4. Tentukan "hookTitle": judul pendek maksimal 5 kata yang catchy untuk layar pembuka (boleh beda/lebih santai dari input mentah).
5. Tentukan "voiceProfile":
   - "gender": "male" atau "female"
   - "style": "energetic_comedy" | "chill_sarcastic" | "chaotic_fast"
   - "rate": "+7%"
   - "pitch": "+2Hz"
   - "bgmMood": "upbeat_comedy" | "chaotic_fast" | "warm_lofi"
6. Tentukan "outroPunchline": 1 kalimat penutup komedi maksimal 8 kata untuk layar TAMAT.

KELUARKAN HANYA JSON MURNI:
{
  "title": "JUDUL SINGKAT CATCHY",
  "script": "Naskah cerita komedi lengkap...",
  "outroPunchline": "Kalimat penutup lucu.",
  "desc": "Deskripsi video singkat.",
  "tags": "#animasi #komedi #storytime #shorts",
  "voiceProfile": {
    "gender": "male",
    "style": "energetic_comedy",
    "rate": "+7%",
    "pitch": "+2Hz",
    "bgmMood": "upbeat_comedy"
  }
}`;

  const parsed = await panggilGeminiJSON(prompt, 'Tahap1-NaskahKomedi');
  if (!parsed || typeof parsed.script !== 'string' || parsed.script.trim().length < 30) {
    throw new Error('Naskah VO gagal dibuat.');
  }

  return {
    title: (parsed.title || JUDUL).toUpperCase().trim(),
    script: parsed.script.replace(/\s+/g, ' ').trim(),
    outroPunchline: (parsed.outroPunchline || 'Udah gitu doang, bubar!').trim(),
    desc: (parsed.desc || JUDUL).trim(),
    tags: (parsed.tags || '#animasi #komedi').trim(),
    voiceProfile: Object.assign(
      { gender: 'male', style: 'energetic_comedy', rate: '+7%', pitch: '+2Hz', bgmMood: 'upbeat_comedy' },
      parsed.voiceProfile || {}
    ),
    width: dim.width,
    height: dim.height,
    lang: ttsInfo.langCode
  };
}

/* ===== TAHAP 2: SUTRADARA ANIMASI MANUAL (INTRO NPC + FLUID ACTING + BACKGROUND DINAMIS) ===== */
async function analisaNaskahKeAdeganNPC(storyData) {
  const prompt = `Kamu adalah SUTRADARA ANIMASI 2D MANUAL BERGAYA TEKOTOK.
Tugasmu: Ubah NASKAH VO di bawah ini menjadi koreografi akting **100% NPC** yang hidup, ekspresif, dinamis, dan tidak kaku sama sekali!

JUDUL PEMBUKA: "${storyData.title}"
NASKAH VO LENGKAP:
"""
${storyData.script}
"""

ATURAN MUTLAK:
1. **INTRO WAJIB HIDUP DENGAN 2 NPC (\`"introNpcs"\`):**
   - Buat 2 karakter NPC yang langsung berakting di layar pembuka (satu heboh menunjuk judul/berbicara, satu lagi bereaksi kaget/cengengesan/panik sesuai cerita).
2. **SETIAP ADEGAN WAJIB ADA 1-3 NPC (\`"npcs"\` TIDAK PERNAH BOLEH KOSONG `[]`):**
   - Pecah naskah VO menjadi potongan pendek (4-9 kata per adegan) secara berurutan 100% dari awal sampai akhir tanpa mengubah satu kata pun.
   - Setiap potongan VO wajib punya karakter NPC yang sedang berakting, berekspresi, atau berdialog.
3. **VARIASI POSE & AKSI TANGAN BIAR TIDAK KAKU:**
   - \`"pose"\`: \`"standing"\` | \`"sitting_chair"\` | \`"driving_car"\` | \`"sleeping_bed"\` | \`"running"\`
   - \`"expression"\`: \`"talk_normal"\` | \`"happy"\` | \`"shock"\` | \`"panic"\` | \`"angry"\` | \`"smug"\` | \`"confused"\` | \`"deadpan"\` | \`"eyes_closed_sleep"\`
   - \`"handAction"\`: \`"explain"\` | \`"point_up"\` | \`"point_side"\` | \`"both_up"\` | \`"facepalm"\` | \`"wipe_glass"\` | \`"knock_door"\` | \`"hold_item"\` | \`"relaxed"\`
   - \`"camera"\`: \`"wide"\` | \`"medium"\` | \`"closeup"\` | \`"dramatic_zoom"\`
   - \`"fx"\`: \`"none"\` | \`"sweat_drop"\` | \`"anger_vein"\` | \`"question_marks"\` | \`"shock_lines"\` | \`"sparkle"\` (efek komik anime/Tekotok di dekat kepala NPC!)
4. **BACKGROUND & PROPERTI (\`"environment"\`) HARUS SESUAI VO:**
   - \`"skyTop"\` & \`"skyBottom"\`: warna hex suasana.
   - \`"floorColor"\`: warna hex lantai.
   - \`"timeOfDay"\`: \`"day"\` | \`"night"\` | \`"indoor"\`
   - \`"weather"\`: \`"none"\` | \`"rain"\` | \`"stars"\`
   - \`"props"\`: array objek latar yang relevan:
     \`"bed_pillow"\`, \`"wardrobe"\`, \`"lamp_night"\`, \`"car_windshield_fog"\`, \`"car_windshield_clear"\`, \`"street_food_cart"\`, \`"wok_fire"\`, \`"fridge"\`, \`"school_board"\`, \`"office_desk"\`, \`"sofa_tv"\`, \`"street_lamp"\`
   - \`"cartSign"\`: HANYA diisi jika memakai \`"street_food_cart"\`! Tulis dagangan sesuai VO (misal \`"SATE MADURA"\`, \`"NASI GORENG"\`, \`"BAKSO"\`, atau \`""\`).
   - \`"roomSign"\`: label lokasi singkat 1-2 kata jika perlu (atau \`""\`).
5. **BENDA DI TANGAN NPC (\`"heldItem"\`):**
   - Jika VO menyebut benda di tangan (misal \`"🍢|SATE"\`, \`"📱|HP"\`, \`"☕|KOPI"\`, \`"🧻|TISU"\`), isi di \`"heldItem"\`.

KELUARKAN HANYA JSON MURNI:
{
  "introNpcs": [
    {
      "label": "",
      "gender": "male",
      "hairStyle": "spiky",
      "hairColor": "#1e1b18",
      "shirtColor": "#ef4444",
      "pantsColor": "#1e293b",
      "pose": "standing",
      "expression": "shock",
      "handAction": "point_up",
      "fx": "shock_lines",
      "heldItem": "",
      "isSpeaking": true
    },
    {
      "label": "",
      "gender": "male",
      "hairStyle": "messy_short",
      "hairColor": "#1e1b18",
      "shirtColor": "#38bdf8",
      "pantsColor": "#1e293b",
      "pose": "standing",
      "expression": "smug",
      "handAction": "both_up",
      "fx": "sparkle",
      "heldItem": "",
      "isSpeaking": false
    }
  ],
  "scenes": [
    {
      "vo": "Contoh kalimat pertama dari naskah VO...",
      "camera": "medium",
      "environment": {
        "skyTop": "#090d16",
        "skyBottom": "#1e1b4b",
        "floorColor": "#111827",
        "timeOfDay": "night",
        "weather": "stars",
        "props": ["street_lamp"],
        "cartSign": "",
        "roomSign": ""
      },
      "npcs": [
        {
          "label": "",
          "gender": "male",
          "hairStyle": "spiky",
          "hairColor": "#1e1b18",
          "shirtColor": "#ef4444",
          "pantsColor": "#1e293b",
          "pose": "standing",
          "expression": "talk_normal",
          "handAction": "explain",
          "fx": "none",
          "heldItem": "",
          "isSpeaking": true
        }
      ]
    }
  ]
}`;

  const result = await panggilGeminiJSON(prompt, 'Tahap2-KoreografiNPC-V47');
  if (!result || !Array.isArray(result.scenes) || result.scenes.length === 0) {
    throw new Error('Gagal menyusun koreografi adegan NPC.');
  }

  const normalizeNpc = (n, idx = 0) => ({
    label: String(n.label || '').toUpperCase(),
    gender: n.gender === 'female' ? 'female' : 'male',
    hairStyle: String(n.hairStyle || (n.gender === 'female' ? 'ponytail' : (idx % 2 === 0 ? 'spiky' : 'messy_short'))),
    hairColor: String(n.hairColor || '#1e1b18'),
    shirtColor: String(n.shirtColor || (idx % 2 === 0 ? '#ef4444' : '#38bdf8')),
    pantsColor: String(n.pantsColor || '#1e293b'),
    pose: String(n.pose || 'standing'),
    expression: String(n.expression || 'talk_normal'),
    handAction: String(n.handAction || 'explain'),
    fx: String(n.fx || 'none'),
    heldItem: String(n.heldItem || '').trim(),
    isSpeaking: Boolean(n.isSpeaking)
  });

  const rawIntro = Array.isArray(result.introNpcs) && result.introNpcs.length > 0
    ? result.introNpcs.slice(0, 2)
    : [
        { gender: 'male', hairStyle: 'spiky', shirtColor: '#ef4444', expression: 'shock', handAction: 'point_up', fx: 'shock_lines', isSpeaking: true },
        { gender: 'male', hairStyle: 'messy_short', shirtColor: '#38bdf8', expression: 'smug', handAction: 'both_up', fx: 'sparkle', isSpeaking: false }
      ];

  storyData.introNpcs = rawIntro.map((n, i) => normalizeNpc(n, i));

  let lastValidNpcs = [normalizeNpc({ gender: 'male', shirtColor: '#ef4444', expression: 'talk_normal', handAction: 'explain', isSpeaking: true }, 0)];

  storyData.scenes = result.scenes.map((sc) => {
    const env = sc.environment || {};
    let npcs = Array.isArray(sc.npcs) ? sc.npcs.slice(0, 3).map((n, i) => normalizeNpc(n, i)) : [];
    if (npcs.length === 0) {
      npcs = lastValidNpcs.map(prev => Object.assign({}, prev, { expression: 'confused', handAction: 'point_up', fx: 'question_marks' }));
    } else {
      lastValidNpcs = npcs;
    }

    return {
      vo: String(sc.vo || '').trim(),
      camera: String(sc.camera || 'wide'),
      environment: {
        skyTop: String(env.skyTop || '#1e293b'),
        skyBottom: String(env.skyBottom || '#090d16'),
        floorColor: String(env.floorColor || '#0f172a'),
        timeOfDay: String(env.timeOfDay || 'indoor'),
        weather: String(env.weather || 'none'),
        props: Array.isArray(env.props) ? env.props : [],
        cartSign: String(env.cartSign || '').toUpperCase(),
        roomSign: String(env.roomSign || '').toUpperCase()
      },
      npcs
    };
  }).filter(sc => sc.vo.length > 0);

  return storyData;
}

/* ===== TAHAP 3: GENERATE VOICE OVER ===== */
async function buatAudioElevenLabs(fullVoText, voiceProfile, outPath) {
  if (!ELEVENLABS_API_KEY) return false;
  const malePool = ['pNInz6obpgDQGcFmaJgB', 'TxGEqnHWrfWFTfGW9XjX', 'VR6AewLTigWG4xSOukaG'];
  const femalePool = ['21m00Tcm4TlvDq8ikWAM', 'AZnzlk1XvdvUeBnXmlld', 'EXAVITQu4vr4xnSDxMaL'];
  const h = hashText(JUDUL);
  const autoVoice = (voiceProfile.gender === 'female') ? femalePool[h % femalePool.length] : malePool[h % malePool.length];
  const chosenVoiceId = ELEVENLABS_VOICE_ID || autoVoice;
  const isEnergetic = /energetic|chaotic/.test(voiceProfile.style || '');

  for (const modelId of ['eleven_multilingual_v2', 'eleven_flash_v2_5']) {
    try {
      const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${chosenVoiceId}?output_format=mp3_44100_128`, {
        method: 'POST',
        headers: { 'xi-api-key': ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(60000),
        body: JSON.stringify({
          text: fullVoText,
          model_id: modelId,
          voice_settings: {
            stability: isEnergetic ? 0.35 : 0.52,
            similarity_boost: 0.78,
            style: isEnergetic ? 0.60 : 0.35,
            use_speaker_boost: true
          }
        })
      });
      if (!res.ok) continue;
      const arrBuf = await res.arrayBuffer();
      if (arrBuf.byteLength > 1000) {
        fs.writeFileSync(outPath, Buffer.from(arrBuf));
        return true;
      }
    } catch (_) {}
  }
  return false;
}

async function buatAudioVO(storyData, outPath, ttsInfo) {
  const cleanTitle = storyData.title.replace(/[#*"]/g, '').trim();
  const joinedSceneVo = storyData.scenes.map(s => s.vo.replace(/[*]/g, '').trim()).join(' ');
  const fullVoText = `${cleanTitle}! ... ${joinedSceneVo}`;

  const vp = storyData.voiceProfile || {};
  const elOk = await buatAudioElevenLabs(fullVoText, vp, outPath);
  if (elOk && fs.existsSync(outPath) && fs.statSync(outPath).size > 1000) return;

  let chosenEdgeVoice = ttsInfo.edgeVoices[hashText(JUDUL) % ttsInfo.edgeVoices.length];
  if (ttsInfo.langCode === 'id-ID') {
    chosenEdgeVoice = (vp.gender === 'female') ? 'id-ID-GadisNeural' : 'id-ID-ArdiNeural';
  }
  const rate = /^[+-]?\d+%$/.test(vp.rate || '') ? vp.rate : '+7%';
  const pitch = /^[+-]?\d+Hz$/.test(vp.pitch || '') ? vp.pitch : '+2Hz';

  fs.writeFileSync('naskah_vo.txt', fullVoText, 'utf8');
  try {
    execSync(`edge-tts --voice "${chosenEdgeVoice}" --rate="${rate}" --pitch="${pitch}" --file naskah_vo.txt --write-media "${outPath}"`, { stdio: 'inherit' });
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 1000) return;
  } catch (_) {}

  execSync(`python3 -c "from gtts import gTTS; text=open('naskah_vo.txt').read(); gTTS(text=text, lang='${ttsInfo.gttsLang}').save('${outPath}')"`, { stdio: 'inherit' });
}

/* ===== TAHAP 4: AUDIO MIXING ===== */
function mixAudioStorytime(voPath, sfxEvents, totalLenSec, outWavPath, bgmMood) {
  const bgmTemp = 'bgm_temp.wav';
  const sfxTemp = 'sfx_temp.wav';
  const moodMap = {
    tense_horror:  { notes: [146.83, 174.61, 220.00], tempo: 0.85, lp: 760 },
    warm_lofi:     { notes: [246.94, 293.66, 369.99], tempo: 0.92, lp: 880 },
    chaotic_fast:  { notes: [329.63, 392.00, 493.88], tempo: 1.45, lp: 1300 },
    upbeat_comedy: { notes: [261.63, 329.63, 392.00], tempo: 1.25, lp: 1120 }
  };
  const spec = moodMap[bgmMood] || moodMap.upbeat_comedy;
  const [fA, fB, fC] = spec.notes.map(n => n.toFixed(2));
  const fBass = (spec.notes[0] * 0.5).toFixed(2);
  const rate = spec.tempo.toFixed(2);

  execSync(
    `ffmpeg -y -f lavfi -i "sine=frequency=${fA}:duration=${totalLenSec}" ` +
    `-f lavfi -i "sine=frequency=${fB}:duration=${totalLenSec}" ` +
    `-f lavfi -i "sine=frequency=${fC}:duration=${totalLenSec}" ` +
    `-f lavfi -i "sine=frequency=${fBass}:duration=${totalLenSec}" ` +
    `-filter_complex "[0:a]aeval='val(0)*max(0,sin(2*PI*${rate}*t))':c=same,volume=0.05[a0];` +
    `[1:a]aeval='val(0)*max(0,sin(2*PI*${rate}*t+2.1))':c=same,volume=0.045[a1];` +
    `[2:a]aeval='val(0)*max(0,sin(2*PI*${rate}*t+4.2))':c=same,volume=0.045[a2];` +
    `[3:a]volume=0.06[a3];[a0][a1][a2][a3]amix=inputs=4:normalize=0,lowpass=f=${spec.lp},aecho=0.8:0.7:180:0.35[out]" ` +
    `-map "[out]" -ar 44100 -ac 2 "${bgmTemp}"`,
    { stdio: 'pipe' }
  );

  const activeTr = (sfxEvents || []).slice(0, 26);
  if (activeTr.length > 0) {
    const inputs = [`-f lavfi -i "anullsrc=r=44100:cl=stereo:d=${totalLenSec}"`];
    const filters = [];
    activeTr.forEach((tr, idx) => {
      const delayMs = Math.max(0, Math.round(tr.t * 1000));
      if (tr.type === 'cekrek') {
        inputs.push(`-f lavfi -i "anoisesrc=color=white:duration=0.12:amplitude=0.7"`);
        filters.push(`[${idx + 1}:a]bandpass=f=2200:width_type=h:w=1500,afade=t=out:st=0.02:d=0.09,volume=0.9,adelay=${delayMs}|${delayMs}[s${idx}]`);
      } else {
        inputs.push(`-f lavfi -i "sine=frequency=640:duration=0.055"`);
        filters.push(`[${idx + 1}:a]afade=t=out:st=0.01:d=0.045,volume=0.16,adelay=${delayMs}|${delayMs}[s${idx}]`);
      }
    });
    const mixLabels = ['[0:a]', ...activeTr.map((_, i) => `[s${i}]`)].join('');
    filters.push(`${mixLabels}amix=inputs=${activeTr.length + 1}:normalize=0[sfxout]`);
    execSync(`ffmpeg -y ${inputs.join(' ')} -filter_complex "${filters.join(';')}" -map "[sfxout]" -ar 44100 -ac 2 "${sfxTemp}"`, { stdio: 'pipe' });
  } else {
    execSync(`ffmpeg -y -f lavfi -i "anullsrc=r=44100:cl=stereo:d=${totalLenSec}" -ar 44100 -ac 2 "${sfxTemp}"`, { stdio: 'pipe' });
  }

  execSync(
    `ffmpeg -y -i "${voPath}" -i "${bgmTemp}" -i "${sfxTemp}" ` +
    `-filter_complex "[0:a]apad=whole_dur=${totalLenSec},volume=1.35[vo];[1:a]volume=0.80[bgm];[2:a]volume=1.05[sfx];[vo][bgm][sfx]amix=inputs=3:normalize=0,alimiter=limit=0.96[final]" ` +
    `-map "[final]" -t ${totalLenSec} -ar 44100 -ac 2 "${outWavPath}"`,
    { stdio: 'pipe' }
  );
}

/* ===== SERVER LOKAL & TELEGRAM ===== */
function mulaiServerLokal(dir) {
  const mime = { '.html': 'text/html', '.js': 'application/javascript', '.mp3': 'audio/mpeg', '.wav': 'audio/wav' };
  const server = http.createServer((req, res) => {
    const cleanUrl = decodeURIComponent((req.url || '/').split('?')[0]);
    const filePath = path.join(dir, cleanUrl === '/' ? 'index.html' : cleanUrl);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const stat = fs.statSync(filePath);
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Length': stat.size, 'Content-Type': mime[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    } else {
      res.writeHead(404);
      res.end('Not Found');
    }
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })));
}

async function kirimVideoTelegram(videoPath, data) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  const caption =
    `🎬 STORYTIME ANIMASI V47.0 SELESAI!\n\n` +
    `📍 Judul: ${bersihkanMarkdown(data.title)}\n` +
    `🎭 Intro NPC + ${data.scenes.length} Adegan Komedi\n\n` +
    `📝 ${bersihkanMarkdown(data.desc)}\n` +
    `🏷️ ${bersihkanMarkdown(data.tags)}`;

  const form = new FormData();
  form.append('chat_id', TELEGRAM_CHAT_ID);
  form.append('caption', caption.slice(0, 1024));
  form.append('video', new Blob([fs.readFileSync(videoPath)], { type: 'video/mp4' }), 'storytime_v47.mp4');

  const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendVideo`, { method: 'POST', body: form });
  const json = await res.json();
  if (!json.ok) throw new Error(`Telegram Error ${json.error_code}: ${json.description}`);
}

/* ===== PROSES UTAMA ===== */
(async () => {
  try {
    const dim = getDimensi(UKURAN);
    const ttsInfo = getBahasaConfig(BAHASA);

    await kirimPesanTelegram(`🔔 MEMPROSES PERINTAH: ${JUDUL}\n1️⃣ Menyusun cerita komedi & koreografi NPC (termasuk Intro)...`);

    console.log('1. Menyusun naskah komedi (tidak terpaku judul)...');
    const storyData = await tulisNaskahVO(dim, ttsInfo);

    console.log('2. Menyusun koreografi animasi manual NPC + Intro + Background...');
    await analisaNaskahKeAdeganNPC(storyData);
    storyData.audioUrl = 'vo.mp3';

    console.log('3. Merekam audio Voice Over...');
    await buatAudioVO(storyData, 'vo.mp3', ttsInfo);

    console.log('4. Merakit index.html...');
    let tpl = fs.readFileSync('template.html', 'utf8');
    const safeTitle = storyData.title.replace(/"/g, '&quot;');
    const safeJson = JSON.stringify(storyData).replace(/<\/script>/gi, '<\\/script>');
    tpl = tpl.replace('__TITLE__', () => safeTitle)
             .replace('__ASPECT__', () => dim.aspect)
             .replace('__STORY_DATA_JSON__', () => safeJson);
    fs.writeFileSync('index.html', tpl, 'utf8');

    console.log('5. Merender animasi V47.0...');
    const { server, port } = await mulaiServerLokal(process.cwd());
    const browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required']
    });
    const page = await browser.newPage({ viewport: { width: dim.width, height: dim.height }, deviceScaleFactor: 1 });
    await page.goto(`http://127.0.0.1:${port}/index.html?headless=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__V47_READY__ === true, { timeout: 90000 });

    const totalLenSec = await page.evaluate(() => window.__V47_TOTAL_DURATION__);
    const sfxEvents = await page.evaluate(() => window.__V47_SFX_EVENTS__ || []);
    const fps = 30;
    const totalFrames = Math.ceil(totalLenSec * fps);

    fs.rmSync('frames', { recursive: true, force: true });
    fs.mkdirSync('frames', { recursive: true });

    for (let f = 0; f < totalFrames; f++) {
      await page.evaluate((t) => window.__renderV47At(t), f / fps);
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

    console.log('6. Menggabungkan audio & merender MP4 final...');
    mixAudioStorytime('vo.mp3', sfxEvents, totalLenSec, 'mixed_audio.wav', storyData.voiceProfile.bgmMood);
    execSync(
      `ffmpeg -y -framerate ${fps} -i frames/f_%05d.jpg -i mixed_audio.wav ` +
      `-vf "scale=${dim.width}:${dim.height}:flags=lanczos,setsar=1" ` +
      `-c:v libx264 -preset fast -crf 18 -pix_fmt yuv420p -c:a aac -b:a 192k -shortest output_final.mp4`,
      { stdio: 'inherit' }
    );

    console.log('7. Mengirim video ke Telegram...');
    await kirimVideoTelegram('output_final.mp4', storyData);
    console.log('=== SELESAI 100%! ===');
  } catch (err) {
    console.error('ERROR:', err);
    await kirimPesanTelegram(`❌ GAGAL RENDER: ${err.message}`);
    process.exit(1);
  }
})();
