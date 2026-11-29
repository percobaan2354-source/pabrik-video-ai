/* ===== SCRIPT UTAMA: buat_video.js (V45.0 — Zero-Hardcode VO-Driven NPC Engine) ===== */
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

const JUDUL = (process.env.INPUT_JUDUL || process.env.JUDUL || '').trim();
const BAHASA = (process.env.INPUT_BAHASA || process.env.BAHASA || 'Indonesia').trim();
const UKURAN = (process.env.INPUT_UKURAN || process.env.UKURAN || '9:16').trim();

if (!GEMINI_API_KEY) {
  console.error('ERROR: GEMINI_API_KEY belum diisi!');
  process.exit(1);
}
if (!JUDUL) {
  console.error('ERROR: INPUT_JUDUL masih kosong! Masukkan topik/judul saat menjalankan render.');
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

/* ===== TAHAP 1: PENULIS NASKAH VO ===== */
async function tulisNaskahVO(dim, ttsInfo) {
  const prompt = `Kamu adalah penulis naskah video animasi storytime bergaya Tekotok (narator VO utama bercerita, visual 100% berisi karakter-karakter NPC yang berakting & berdialog sesuai cerita).
Topik Video: "${JUDUL}"
Bahasa: ${BAHASA}

ATURAN PENULISAN:
1. Tulis "script": 10-13 kalimat narasi orang pertama ("gue" atau "aku" konsisten) yang sangat visual, spesifik lokasi & aksinya (misal di kamar tidur rebahan, di dalam mobil malam hari, di pinggir jalan depan gerobak nasi goreng, di dapur, di kelas, dll), lengkap dengan 2-4 dialog karakter lain di dalam tanda kutip ganda "...".
2. Tentukan "voiceProfile":
   - "gender": "male" atau "female"
   - "style": "energetic_comedy" | "chill_sarcastic" | "dramatic_tense"
   - "rate": kecepatan bicara Edge-TTS (misal "+6%", "+3%", "+0%")
   - "pitch": nada Edge-TTS (misal "+0Hz", "+2Hz", "-2Hz")
   - "bgmMood": "upbeat_comedy" | "tense_horror" | "warm_lofi" | "chaotic_fast"
3. Tentukan "outroPunchline": 1 kalimat penutup lucu maksimal 8 kata untuk layar TAMAT.

KELUARKAN HANYA JSON MURNI:
{
  "title": "${JUDUL.toUpperCase()}",
  "script": "Naskah lengkap...",
  "outroPunchline": "Kalimat penutup singkat.",
  "desc": "Deskripsi video singkat.",
  "tags": "#storytime #animasi #komedi #shorts",
  "voiceProfile": {
    "gender": "male",
    "style": "energetic_comedy",
    "rate": "+6%",
    "pitch": "+2Hz",
    "bgmMood": "upbeat_comedy"
  }
}`;

  const parsed = await panggilGeminiJSON(prompt, 'Tahap1-NaskahVO');
  if (!parsed || typeof parsed.script !== 'string' || parsed.script.trim().length < 30) {
    throw new Error('Naskah VO gagal dibuat.');
  }

  return {
    title: (parsed.title || JUDUL).toUpperCase().trim(),
    script: parsed.script.replace(/\s+/g, ' ').trim(),
    outroPunchline: (parsed.outroPunchline || 'Sekian cerita hari ini!').trim(),
    desc: (parsed.desc || JUDUL).trim(),
    tags: (parsed.tags || '#storytime #animasi').trim(),
    voiceProfile: Object.assign(
      { gender: 'male', style: 'energetic_comedy', rate: '+5%', pitch: '+0Hz', bgmMood: 'upbeat_comedy' },
      parsed.voiceProfile || {}
    ),
    width: dim.width,
    height: dim.height,
    lang: ttsInfo.langCode
  };
}

/* ===== TAHAP 2: SUTRADARA ANALISA NASKAH VO -> NPC-ONLY + BACKGROUND + POSE NYATA ===== */
async function analisaNaskahKeAdeganNPC(storyData) {
  const prompt = `Kamu adalah SUTRADARA ANIMASI 2D BERGAYA TEKOTOK.
Dalam sistem ini **TIDAK ADA KARAKTER UTAMA TETAP!**
Di dalam layar **HANYA ADA karakter-karakter NPC** yang muncul, berganti pakaian/rambut/peran, berpose nyata, dan berdialog **1000% NURUT PADA KATA-KATA NASKAH VO DI BAWAH INI**.

NASKAH VO LENGKAP YANG AKAN DIANALISA:
"""
${storyData.script}
"""

ATURAN MUTLAK (WAJIB DIPATUHI):
1. **ANALISA KATA PER KATA NASKAH VO:** Pecah naskah di atas menjadi potongan adegan pendek (4-10 kata per adegan) secara berurutan dari kata pertama sampai kata terakhir tanpa mengurangi/mengubah satu kata pun.
2. **100% NPC-ONLY (TIDAK ADA KARAKTER UTAMA):**
   - Setiap adegan berisi daftar \`"npcs"\` (1 sampai 3 NPC yang sedang diperankan di frasa VO tersebut).
   - Jika VO bercerita *"gue lagi tiduran di kamar tidur"*, buat NPC yang berperan sebagai si pencerita di adegan itu (misal \`"role": "storyteller_npc"\`, \`"label": ""\`) dengan pose \`"sleeping_bed"\` dan latar \`"bedroom"\`!
   - Jika VO memunculkan tokoh lain (misal *"teman gue bangun dari kursi belakang"*, *"abang nasi goreng"*, *"nyokap"*, *"kasir"*), munculkan NPC dengan penampilan, gender, dan aksesori yang 100% cocok dengan ucapan VO!
   - Jika kalimatnya dialog kutipan \`"..."\`, wajib set \`"isSpeaking": true\` pada NPC yang mengucapkan dialog tersebut agar mulutnya bergerak bicara dan kamera fokus ke dia.
3. **POSE TUBUH NYATA SESUAI VO (\`"pose"\`):**
   - \`"sleeping_bed"\`: karakter benar-benar berbaring di atas kasur dengan bantal, selimut, mata merem, dan animasi Zzz (WAJIB dipakai saat VO menyebut tidur / kasur / kamar tidur / bangun tidur!).
   - \`"driving_car"\`: karakter duduk di kursi pengemudi memegang setir mobil (WAJIB dipakai saat VO menyebut nyetir / di dalam mobil / kaca mobil!).
   - \`"sitting_chair"\`: karakter duduk di kursi/meja (kelas, kantor, kafe, kursi penumpang).
   - \`"running"\`: karakter berlari kencang dengan kaki & tangan mengayun.
   - \`"crying_knees"\`: karakter jongkok/lemas menangis atau frustrasi.
   - \`"standing"\`: karakter berdiri berinteraksi / menunjuk / memegang benda.
4. **BACKGROUND DINAMIS & PROPERTI LINGKUNGAN (\`"environment"\`):**
   Jangan gunakan template kaku! Rancang komposisi lingkungan visual yang langsung digambar canvas sesuai ucapan VO saat itu:
   - \`"setting"\`: deskripsi singkat tempat sesuai VO (misal \`"bedroom"\`, \`"car_interior_night"\`, \`"street_food_cart"\`, \`"kitchen"\`, \`"classroom"\`, \`"living_room"\`, \`"office"\`, \`"hospital"\`, \`"rainy_street"\`, \`"haunted_corridor"\`, \`"supermarket"\`, \`"bathroom"\`).
   - \`"skyTop"\` & \`"skyBottom"\`: warna hex gradasi suasana (malam gelap \`"#090d16"\`, siang cerah \`"#38bdf8"\`, kamar hangat \`"#312e81"\`, horor ungu \`"#2e1065"\`, dll).
   - \`"floorColor"\`: warna hex lantai/aspal/karpet.
   - \`"timeOfDay"\`: \`"day"\` | \`"night"\` | \`"indoor"\`
   - \`"weather"\`: \`"none"\` | \`"rain"\` | \`"fog_mist"\` | \`"stars"\` | \`"sparks"\`
   - \`"props"\`: array 1-4 objek lingkungan yang digambar langsung di background sesuai VO! Pilih dari:
     \`"bed_pillow"\`, \`"wardrobe"\`, \`"lamp_night"\`, \`"car_windshield_fog"\`, \`"steering_wheel"\`, \`"street_food_cart"\`, \`"wok_fire"\`, \`"fridge"\`, \`"stove"\`, \`"sink_water"\`, \`"sofa_tv"\`, \`"school_board"\`, \`"office_desk"\`, \`"hospital_bed"\`, \`"rain_puddle"\`, \`"ghost_orb"\`, \`"tree_street"\`
   - \`"roomSign"\`: teks papan/label lokasi singkat jika relevan (misal \`"KAMAR TIDUR"\`, \`"NASI GORENG"\`, atau \`""\`).
5. **BENDA DI TANGAN NPC (\`"heldItem"\`):**
   - Jika VO menyebut NPC memegang/mengelap/membawa benda fisik (lap kain, hp, wajan, sendok, gelas, es batu, payung, buku, dll), isi \`"heldItem": "emoji|NAMA BENDA"\` langsung di tangan NPC tersebut. TIDAK ADA KOTAK KARTU VISUAL MELAYANG!

KELUARKAN HANYA JSON MURNI:
{
  "scenes": [
    {
      "vo": "Gue lagi rebahan santai di kamar tidur",
      "camera": "medium",
      "transition": "cut",
      "environment": {
        "setting": "bedroom",
        "skyTop": "#1e1b4b",
        "skyBottom": "#0f172a",
        "floorColor": "#1e293b",
        "timeOfDay": "indoor",
        "weather": "none",
        "props": ["bed_pillow", "lamp_night", "wardrobe"],
        "roomSign": "KAMAR TIDUR"
      },
      "npcs": [
        {
          "label": "",
          "gender": "male",
          "hairStyle": "messy_short",
          "hairColor": "#1e1b18",
          "shirtColor": "#38bdf8",
          "pantsColor": "#1e293b",
          "accessories": [],
          "pose": "sleeping_bed",
          "expression": "eyes_closed_sleep",
          "handAction": "relaxed",
          "heldItem": "",
          "isSpeaking": false
        }
      ]
    }
  ]
}`;

  const result = await panggilGeminiJSON(prompt, 'Tahap2-SutradaraVO-NPC');
  if (!result || !Array.isArray(result.scenes) || result.scenes.length === 0) {
    throw new Error('Sutradara AI gagal menyusun adegan NPC dari VO.');
  }

  storyData.scenes = result.scenes.map((sc) => {
    const env = sc.environment || {};
    const npcs = Array.isArray(sc.npcs) ? sc.npcs.slice(0, 3) : [];
    return {
      vo: String(sc.vo || '').trim(),
      camera: String(sc.camera || 'wide'),
      transition: String(sc.transition || 'cut'),
      environment: {
        setting: String(env.setting || 'indoor'),
        skyTop: String(env.skyTop || '#1e293b'),
        skyBottom: String(env.skyBottom || '#090d16'),
        floorColor: String(env.floorColor || '#0f172a'),
        timeOfDay: String(env.timeOfDay || 'indoor'),
        weather: String(env.weather || 'none'),
        props: Array.isArray(env.props) ? env.props : [],
        roomSign: String(env.roomSign || '').toUpperCase()
      },
      npcs: npcs.map((n) => ({
        label: String(n.label || '').toUpperCase(),
        gender: n.gender === 'female' ? 'female' : 'male',
        hairStyle: String(n.hairStyle || (n.gender === 'female' ? 'ponytail' : 'side_part')),
        hairColor: String(n.hairColor || '#1e1b18'),
        shirtColor: String(n.shirtColor || '#38bdf8'),
        pantsColor: String(n.pantsColor || '#1e293b'),
        accessories: Array.isArray(n.accessories) ? n.accessories : [],
        pose: String(n.pose || 'standing'),
        expression: String(n.expression || 'talk_normal'),
        handAction: String(n.handAction || 'explain'),
        heldItem: String(n.heldItem || '').trim(),
        isSpeaking: Boolean(n.isSpeaking)
      }))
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
            stability: isEnergetic ? 0.38 : 0.55,
            similarity_boost: 0.78,
            style: isEnergetic ? 0.55 : 0.30,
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
  const fullVoText = `${cleanTitle}. ... ${joinedSceneVo}`;

  const vp = storyData.voiceProfile || {};
  const elOk = await buatAudioElevenLabs(fullVoText, vp, outPath);
  if (elOk && fs.existsSync(outPath) && fs.statSync(outPath).size > 1000) return;

  let chosenEdgeVoice = ttsInfo.edgeVoices[hashText(JUDUL) % ttsInfo.edgeVoices.length];
  if (ttsInfo.langCode === 'id-ID') {
    chosenEdgeVoice = (vp.gender === 'female') ? 'id-ID-GadisNeural' : 'id-ID-ArdiNeural';
  }
  const rate = /^[+-]?\d+%$/.test(vp.rate || '') ? vp.rate : '+5%';
  const pitch = /^[+-]?\d+Hz$/.test(vp.pitch || '') ? vp.pitch : '+0Hz';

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
    upbeat_comedy: { notes: [261.63, 329.63, 392.00], tempo: 1.20, lp: 1080 }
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

  const activeTr = (sfxEvents || []).slice(0, 24);
  if (activeTr.length > 0) {
    const inputs = [`-f lavfi -i "anullsrc=r=44100:cl=stereo:d=${totalLenSec}"`];
    const filters = [];
    activeTr.forEach((tr, idx) => {
      const delayMs = Math.max(0, Math.round(tr.t * 1000));
      if (tr.type === 'cekrek') {
        inputs.push(`-f lavfi -i "anoisesrc=color=white:duration=0.12:amplitude=0.7"`);
        filters.push(`[${idx + 1}:a]bandpass=f=2200:width_type=h:w=1500,afade=t=out:st=0.02:d=0.09,volume=0.9,adelay=${delayMs}|${delayMs}[s${idx}]`);
      } else if (tr.type === 'whoosh') {
        inputs.push(`-f lavfi -i "anoisesrc=color=pink:duration=0.22:amplitude=0.45"`);
        filters.push(`[${idx + 1}:a]bandpass=f=750:width_type=h:w=900,afade=t=out:st=0.08:d=0.14,volume=0.70,adelay=${delayMs}|${delayMs}[s${idx}]`);
      } else {
        inputs.push(`-f lavfi -i "sine=frequency=580:duration=0.06"`);
        filters.push(`[${idx + 1}:a]afade=t=out:st=0.01:d=0.05,volume=0.15,adelay=${delayMs}|${delayMs}[s${idx}]`);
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
    `🎬 STORYTIME NPC-ONLY V45.0 SELESAI!\n\n` +
    `📍 Judul: ${bersihkanMarkdown(data.title)}\n` +
    `🎭 Total Adegan VO: ${data.scenes.length} adegan (100% NPC & Background Dinamis)\n\n` +
    `📝 ${bersihkanMarkdown(data.desc)}\n` +
    `🏷️ ${bersihkanMarkdown(data.tags)}`;

  const form = new FormData();
  form.append('chat_id', TELEGRAM_CHAT_ID);
  form.append('caption', caption.slice(0, 1024));
  form.append('video', new Blob([fs.readFileSync(videoPath)], { type: 'video/mp4' }), 'storytime_npc_v45.mp4');

  const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendVideo`, { method: 'POST', body: form });
  const json = await res.json();
  if (!json.ok) throw new Error(`Telegram Error ${json.error_code}: ${json.description}`);
}

/* ===== PROSES UTAMA ===== */
(async () => {
  try {
    const dim = getDimensi(UKURAN);
    const ttsInfo = getBahasaConfig(BAHASA);

    await kirimPesanTelegram(`🔔 MEMASAK STORYTIME V45.0 (NPC-ONLY)\nTopik: ${JUDUL}\n1️⃣ Menulis naskah & menganalisa setiap adegan VO...`);

    console.log('1. Menulis naskah VO dari topik...');
    const storyData = await tulisNaskahVO(dim, ttsInfo);

    console.log('2. Menganalisa naskah VO kata-per-kata ke adegan NPC + Background + Pose nyata...');
    await analisaNaskahKeAdeganNPC(storyData);
    storyData.audioUrl = 'vo.mp3';

    console.log('3. Merekam audio Voice Over...');
    await buatAudioVO(storyData, 'vo.mp3', ttsInfo);

    console.log('4. Mengisi data hasil analisa VO ke template.html kosongan -> index.html...');
    let tpl = fs.readFileSync('template.html', 'utf8');
    const safeTitle = storyData.title.replace(/"/g, '&quot;');
    const safeJson = JSON.stringify(storyData).replace(/<\/script>/gi, '<\\/script>');
    tpl = tpl.replace('__TITLE__', () => safeTitle)
             .replace('__ASPECT__', () => dim.aspect)
             .replace('__STORY_DATA_JSON__', () => safeJson);
    fs.writeFileSync('index.html', tpl, 'utf8');

    console.log('5. Merender frame animasi V45.0...');
    const { server, port } = await mulaiServerLokal(process.cwd());
    const browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required']
    });
    const page = await browser.newPage({ viewport: { width: dim.width, height: dim.height }, deviceScaleFactor: 1 });
    await page.goto(`http://127.0.0.1:${port}/index.html?headless=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__V45_READY__ === true, { timeout: 90000 });

    const totalLenSec = await page.evaluate(() => window.__V45_TOTAL_DURATION__);
    const sfxEvents = await page.evaluate(() => window.__V45_SFX_EVENTS__ || []);
    const fps = 30;
    const totalFrames = Math.ceil(totalLenSec * fps);

    fs.rmSync('frames', { recursive: true, force: true });
    fs.mkdirSync('frames', { recursive: true });

    for (let f = 0; f < totalFrames; f++) {
      await page.evaluate((t) => window.__renderV45At(t), f / fps);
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

    console.log('7. Mengirim ke Telegram...');
    await kirimVideoTelegram('output_final.mp4', storyData);
    console.log('=== SELESAI 100%! ===');
  } catch (err) {
    console.error('ERROR:', err);
    await kirimPesanTelegram(`❌ GAGAL RENDER V45.0: ${err.message}`);
    process.exit(1);
  }
})();
