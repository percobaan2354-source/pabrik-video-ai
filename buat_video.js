/* ===== SCRIPT UTAMA: buat_video.js (Storytime Engine V43.0 — 100% VO-Driven Director, Beda Judul = Beda Visual/Adegan/NPC/Suara) ===== */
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

const JUDUL = (process.env.INPUT_JUDUL || process.env.JUDUL || 'Pengalaman Paling Absurd Hari Ini').trim();
const BAHASA = process.env.INPUT_BAHASA || process.env.BAHASA || 'Indonesia';
const UKURAN = process.env.INPUT_UKURAN || process.env.UKURAN || '16:9';

if (!GEMINI_API_KEY) {
  console.error('ERROR: GEMINI_API_KEY belum diisi di Secrets!');
  process.exit(1);
}

function getDimensi(ukuran) {
  const u = (ukuran || '16:9').trim();
  if (u === '9:16') return { width: 720, height: 1280, aspect: '9/16', isVertical: true };
  if (u === '1:1')  return { width: 1080, height: 1080, aspect: '1/1', isVertical: false };
  if (u === '4:5')  return { width: 1080, height: 1350, aspect: '4/5', isVertical: true };
  return { width: 1280, height: 720, aspect: '16/9', isVertical: false };
}

function getBahasaConfig(bahasa) {
  const b = (bahasa || 'indonesia').toLowerCase().trim();
  if (b.includes('inggris') || b.includes('english') || b === 'en') {
    return {
      langCode: 'en-US', gttsLang: 'en',
      edgeVoices: ['en-US-AndrewMultilingualNeural', 'en-US-BrianMultilingualNeural', 'en-US-GuyNeural', 'en-GB-RyanNeural']
    };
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
  return {
    langCode: 'id-ID', gttsLang: 'id',
    edgeVoices: ['id-ID-ArdiNeural', 'id-ID-GadisNeural']
  };
}

const tunggu = (ms) => new Promise(r => setTimeout(r, ms));

async function kirimPesanTelegram(pesan) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  try {
    await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text: pesan, parse_mode: 'Markdown' })
    });
  } catch (e) {
    console.error('Gagal kirim pesan Telegram:', e.message);
  }
}

function deteksiPrimeTimeHariIni() {
  const now = new Date();
  const jamWib = (now.getUTCHours() + 7) % 24;
  const hari = now.getDay();
  let targetJamRamai = 18;
  if (hari === 0 || hari === 6) targetJamRamai = 16;
  else if (hari === 5) targetJamRamai = 20;
  return { jamWib, targetJamRamai };
}

function hashJudul(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/* ===== PANGGIL GEMINI DENGAN ROTASI MODEL OTOMATIS ===== */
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

/* ===== TAHAP 1: PENULIS NASKAH & PROFIL SUARA BERDASARKAN JUDUL ===== */
async function buatNaskahDanProfilSuara(dim, ttsInfo) {
  const prompt = `Kamu adalah penulis skrip animasi komedi storytime 2D profesional.
Tugasmu menulis NASKAH LENGKAP dan menentukan PROFIL SUARA NARATOR yang paling cocok dengan JUDUL video ini:
- Judul Video: "${JUDUL}"
- Bahasa: ${BAHASA}

ATURAN WAJIB (BEDA JUDUL = BEDA GAYA CERITA & BEDA SUARA VO):
1. Tulis "script": 10-14 kalimat cerita orang pertama ("gue" atau "saya" konsisten) yang kocak, spesifik sesuai JUDUL (jangan generik), punya alur: hook kuat -> kejadian absurd -> klimaks -> ending punchline.
2. Sertakan 2-4 dialog karakter lain (NPC) dengan tanda kutip ganda "..." yang relevan dengan judul (misal bos, dosen, kasir, hantu, pacar, ojol, ibu, dll).
3. Tentukan "voiceProfile" yang menyesuaikan nuansa JUDUL:
   - "gender": "male" atau "female" (pilih yang paling pas membawakan cerita berjudul "${JUDUL}")
   - "style": "energetic_comedy" | "chill_sarcastic" | "dramatic_tense" | "cheerful_story"
   - "rate": kecepatan bicara Edge-TTS, misal "+6%", "+2%", "-2%", "+10%"
   - "pitch": nada suara Edge-TTS, misal "+0Hz", "+4Hz", "-3Hz", "+6Hz"
   - "bgmMood": "upbeat_comedy" | "tense_horror" | "warm_lofi" | "chaotic_fast" | "dramatic_sad"
4. Tentukan "outroPunchline": 1 kalimat pendek kocak (maksimal 8 kata) untuk kartu TAMAT di akhir video.

KELUARKAN HANYA JSON MURNI:
{
  "title": "${JUDUL.toUpperCase()}",
  "script": "Naskah lengkap storytime dengan dialog kutip ganda...",
  "outroPunchline": "Kalimat punchline singkat untuk layar TAMAT.",
  "desc": "Deskripsi singkat 2 kalimat + ajakan komentar.",
  "tags": "#storytime #animasi #ceritalucu #komedi #shorts",
  "voiceProfile": {
    "gender": "male",
    "style": "energetic_comedy",
    "rate": "+6%",
    "pitch": "+2Hz",
    "bgmMood": "upbeat_comedy"
  }
}`;

  const parsed = await panggilGeminiJSON(prompt, 'Tahap1-Naskah&Suara');
  if (!parsed || typeof parsed.script !== 'string' || parsed.script.trim().length < 30) {
    throw new Error('Naskah dari Gemini tidak valid.');
  }

  return {
    title: (parsed.title || JUDUL).toUpperCase().trim(),
    script: parsed.script.replace(/\s+/g, ' ').trim(),
    outroPunchline: (parsed.outroPunchline || 'Sekian cerita hari ini, semoga mental tetap aman!').trim(),
    desc: (parsed.desc || `${JUDUL} - Animasi Storytime Komedi`).trim(),
    tags: (parsed.tags || '#storytime #animasi #ceritalucu').trim(),
    voiceProfile: Object.assign(
      { gender: 'male', style: 'energetic_comedy', rate: '+5%', pitch: '+0Hz', bgmMood: 'upbeat_comedy' },
      parsed.voiceProfile || {}
    ),
    width: dim.width,
    height: dim.height,
    lang: ttsInfo.langCode
  };
}

/* ===== TAHAP 2: SUTRADARA ADEGAN — SETELAH NASKAH JADI & TAU VO NGOMONG APA ===== */
async function sutradaraiAdeganDariNaskah(storyData) {
  const prompt = `Kamu adalah SUTRADARA ANIMASI 2D & SOUND DESIGNER.
Naskah VO SUDAH JADI dan kamu sekarang membaca kata per kata apa yang diucapkan Voice Over (VO).
Tugasmu membedah naskah ini kalimat demi kalimat menjadi adegan visual, NPC, properti gambar, ekspresi, transisi, dan efek suara yang 100% MENYESUAIKAN ISI VO & JUDUL "${storyData.title}".

NASKAH VO YANG AKAN DIUCAPKAN:
"""
${storyData.script}
"""

ATURAN KERAS SUTRADARA (WAJIB DIPATUHI):
1. Pecah naskah di atas menjadi array "scenes" secara BERURUTAN dari kalimat pertama sampai terakhir tanpa mengubah/menghilangkan kata dari naskah asli! Jika ada dialog dalam tanda kutip "...", pisahkan menjadi scene tersendiri dengan "speaker": "npc".
2. Untuk SETIAP scene, tentukan secara spesifik berdasarkan APA YANG SEDANG DIUCAPKAN VO di scene itu:
   - "vo": teks persis yang diucapkan VO di adegan ini.
   - "speaker": "andi" (tokoh utama bercerita) atau "npc" (karakter lain berbicara).
   - "npcCast": daftar objek NPC yang hadir di layar pada adegan ini (array kosong [] jika karakter utama sendirian!). Tiap NPC wajib punya:
     * "name": nama/peran sesuai VO (misal "Bos Galak", "Kasir Indomaret", "Dosen Killer", "Pacar", "Hantu Pocong", "Driver Ojol", "Ibu").
     * "role": "boss" | "teacher" | "cashier" | "ghost" | "friend" | "parent" | "partner" | "driver" | "doctor"
     * "hair": "side_part_soft" | "bowl_cut" | "messy_curl" | "ponytail_top" | "spiky_short"
     * "shirtColor": kode hex warna baju yang beda & kontras (misal "#ef4444", "#0ea5e9", "#10b981", "#8b5cf6", "#f97316", "#334155")
     * "pantsColor": kode hex celana (misal "#1e293b", "#374151", "#1e3a8a")
     * "acc": array aksesori sesuai peran VO: ["glasses"] / ["tie"] / ["apron"] / ["hat"] / ["hijab"] / ["ghost_sheet"] / []
     * "isSpeaking": true/false
   - "bgTheme": tema latar belakang yang paling sesuai dengan kalimat VO ini:
     "studio_warm" | "office_work" | "classroom_stage" | "cafe_hangout" | "night_street" | "haunted_hall" | "supermarket" | "hospital_room" | "bedroom_messy" | "rain_campus" | "chat_room" | "city_horizon"
   - "bgLabel": judul lokasi singkat 2-3 kata HURUF BESAR yang muncul di latar (misal "KANTOR LEMBUR", "KASIR MINIMARKET", "RUANG SIDANG", "JALAN MACET").
   - "propIcon": 1-2 emoji objek nyata yang sedang dibahas VO di kalimat ini (misal "☕💻", "💸😱", "📱💬", "👻🕯️", "🍔🍟", "📝😭", "🏍️🌧️", atau "" jika tidak ada).
   - "propLabel": keterangan singkat objek/kejadian yang sedang diomongin VO (maksimal 4 kata, misal "SALDO TINGGAL 5 RIBU", "CHAT CENTANG SATU").
   - "andiExpr": ekspresi tokoh utama sesuai emosi kalimat VO:
     "smug_talk" | "hype_eyes" | "happy_wave" | "side_eye" | "awkward_grin" | "deadpan" | "shock_deadpan" | "exhausted_panda" | "angry_shout" | "sweat_nervous" | "panic_wide" | "faint_dizzy"
   - "andiHand": gerakan tangan tokoh utama sesuai ucapan VO:
     "explain_one" | "open_palm" | "point_up" | "hand_chest" | "both_up" | "typing" | "fist_pump" | "chin_think" | "scratch_head" | "point_left" | "phone" | "mic_pass" | "crossed"
   - "npcExpr": ekspresi NPC ("smug_talk" | "angry_shout" | "deadpan" | "shock_deadpan" | "awkward_grin" | "ghost_smug" | "hype_eyes")
   - "npcHand": gerakan tangan NPC ("explain_one" | "point_left" | "crossed" | "both_up" | "phone" | "idle_relaxed" | "fist_pump")
   - "cameraShot": "wide" | "medium" | "closeup_andi" | "focus_npc"
   - "transition": jenis transisi masuk adegan ini ("cut" | "whoosh_left" | "zoom_punch" | "flash_white" | "shake_hit")
   - "comedyCue": deteksi momen komedi/dramatis di kalimat VO ini! Pilih salah satu:
     * "none" (narasi biasa)
     * "funny_laugh" (kalimat lucu/absurd -> muncul efek ketawa/ba-dum-tss & stiker komedi)
     * "shock_boom" (plot twist/kaget/tragis -> efek vine boom + layar getar)
     * "angry_slap" (emosi/marah/tampar/lempar -> efek slap + kilat merah)
     * "sad_violin" (sedih/nelangsa/miskin -> efek sedih)
     * "win_ding" (berhasil/senang/dapat hadiah -> efek ting!)
     * "wa_ping" (bahas chat/WA/HP -> efek notifikasi chat)

KELUARKAN HANYA JSON MURNI DENGAN FORMAT:
{
  "palette": {
    "accent": "#facc15",
    "npcAccent": "#38bdf8",
    "bgTop": "#1e293b",
    "bgBottom": "#090d16"
  },
  "scenes": [
    {
      "vo": "Kalimat pertama dari naskah...",
      "speaker": "andi",
      "npcCast": [],
      "bgTheme": "studio_warm",
      "bgLabel": "AWAL CERITA",
      "propIcon": "🤦‍♂️",
      "propLabel": "KEJADIAN ABSURD",
      "andiExpr": "hype_eyes",
      "andiHand": "explain_one",
      "npcExpr": "deadpan",
      "npcHand": "idle_relaxed",
      "cameraShot": "medium",
      "transition": "zoom_punch",
      "comedyCue": "funny_laugh"
    }
  ]
}`;

  const direction = await panggilGeminiJSON(prompt, 'Tahap2-SutradaraAdegan');
  if (!direction || !Array.isArray(direction.scenes) || direction.scenes.length === 0) {
    throw new Error('Sutradara AI gagal menyusun daftar adegan dari naskah.');
  }

  // Pastikan seluruh teks VO dari scene tetap merepresentasikan naskah utuh
  storyData.direction = {
    palette: Object.assign(
      { accent: '#facc15', npcAccent: '#38bdf8', bgTop: '#1e293b', bgBottom: '#090d16' },
      direction.palette || {}
    ),
    scenes: direction.scenes.map((sc, idx) => ({
      vo: String(sc.vo || '').trim(),
      speaker: sc.speaker === 'npc' ? 'npc' : 'andi',
      npcCast: Array.isArray(sc.npcCast) ? sc.npcCast.slice(0, 4) : [],
      bgTheme: String(sc.bgTheme || 'studio_warm'),
      bgLabel: String(sc.bgLabel || `ADEGAN ${idx + 1}`).toUpperCase(),
      propIcon: String(sc.propIcon || ''),
      propLabel: String(sc.propLabel || '').toUpperCase(),
      andiExpr: String(sc.andiExpr || 'smug_talk'),
      andiHand: String(sc.andiHand || 'explain_one'),
      npcExpr: String(sc.npcExpr || 'deadpan'),
      npcHand: String(sc.npcHand || 'idle_relaxed'),
      cameraShot: String(sc.cameraShot || 'wide'),
      transition: String(sc.transition || 'cut'),
      comedyCue: String(sc.comedyCue || 'none')
    })).filter(sc => sc.vo.length > 0)
  };

  return storyData;
}

/* ===== TAHAP 3: GENERATE VOICE OVER SESUAI PROFIL SUARA JUDUL ===== */
async function buatAudioElevenLabs(fullVoText, voiceProfile, outPath) {
  if (!ELEVENLABS_API_KEY) return false;

  // Pilih voice ID berbeda berdasarkan gender & style judul (atau pakai ELEVENLABS_VOICE_ID jika dikunci di secret)
  const voicePoolMale = ['pNInz6obpgDQGcFmaJgB', 'TxGEqnHWrfWFTfGW9XjX', 'VR6AewLTigWG4xSOukaG', 'ErXwobaYiN019PkySvjV'];
  const voicePoolFemale = ['21m00Tcm4TlvDq8ikWAM', 'AZnzlk1XvdvUeBnXmlld', 'EXAVITQu4vr4xnSDxMaL', 'MF3mGyEYCl7XYWbV9V6O'];
  const h = hashJudul(JUDUL);
  const autoVoice = (voiceProfile.gender === 'female')
    ? voicePoolFemale[h % voicePoolFemale.length]
    : voicePoolMale[h % voicePoolMale.length];
  const chosenVoiceId = ELEVENLABS_VOICE_ID || autoVoice;

  const isEnergetic = /energetic|chaotic|cheerful/.test(voiceProfile.style || '');
  const modelsToTry = ['eleven_multilingual_v2', 'eleven_flash_v2_5'];
  for (const modelId of modelsToTry) {
    try {
      const url = `https://api.elevenlabs.io/v1/text-to-speech/${chosenVoiceId}?output_format=mp3_44100_128`;
      const res = await fetch(url, {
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
        console.log(`VO ElevenLabs sukses (Voice: ${chosenVoiceId}, Style: ${voiceProfile.style}).`);
        return true;
      }
    } catch (_) {}
  }
  return false;
}

async function buatAudioVO(storyData, outPath, ttsInfo) {
  const cleanTitle = storyData.title.replace(/[#*"]/g, '').trim();
  // Gabungkan semua teks VO dari scenes hasil sutradara supaya 100% sinkron dengan adegan!
  const joinedSceneVo = storyData.direction.scenes.map(s => s.vo.replace(/[*]/g, '').trim()).join(' ');
  const fullVoText = `${cleanTitle}. ... ${joinedSceneVo}`;

  const vp = storyData.voiceProfile || {};
  const elOk = await buatAudioElevenLabs(fullVoText, vp, outPath);
  if (elOk && fs.existsSync(outPath) && fs.statSync(outPath).size > 1000) return;

  // Edge-TTS: pilih suara cowok/cewek + kecepatan & nada sesuai judul video!
  const h = hashJudul(JUDUL);
  let chosenEdgeVoice = ttsInfo.edgeVoices[h % ttsInfo.edgeVoices.length];
  if (ttsInfo.langCode === 'id-ID') {
    chosenEdgeVoice = (vp.gender === 'female') ? 'id-ID-GadisNeural' : 'id-ID-ArdiNeural';
  }
  const rate = /^[+-]?\d+%$/.test(vp.rate || '') ? vp.rate : '+5%';
  const pitch = /^[+-]?\d+Hz$/.test(vp.pitch || '') ? vp.pitch : '+0Hz';

  fs.writeFileSync('naskah_vo.txt', fullVoText, 'utf8');
  try {
    console.log(`Membuat VO Edge-TTS: voice=${chosenEdgeVoice}, rate=${rate}, pitch=${pitch}`);
    execSync(
      `edge-tts --voice "${chosenEdgeVoice}" --rate="${rate}" --pitch="${pitch}" --file naskah_vo.txt --write-media "${outPath}"`,
      { stdio: 'inherit' }
    );
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 1000) return;
  } catch (_) {}

  const pyCmd = `python3 -c "from gtts import gTTS; text=open('naskah_vo.txt').read(); gTTS(text=text, lang='${ttsInfo.gttsLang}').save('${outPath}')"`;
  execSync(pyCmd, { stdio: 'inherit' });
}

/* ===== TAHAP 4: MIXING AUDIO DINAMIS SESUAI MOOD JUDUL & COMEDY CUE NASKAH ===== */
function pilihBgmDariMood(bgmMood, seedNum) {
  const map = {
    tense_horror:  { notes: [146.83, 174.61, 220.00, 261.63], tempo: 0.85, lp: 760 },
    warm_lofi:     { notes: [246.94, 293.66, 369.99, 440.00], tempo: 0.92, lp: 880 },
    dramatic_sad:  { notes: [220.00, 261.63, 329.63, 392.00], tempo: 0.88, lp: 820 },
    chaotic_fast:  { notes: [329.63, 392.00, 493.88, 587.33], tempo: 1.45, lp: 1300 },
    upbeat_comedy: { notes: [261.63, 329.63, 392.00, 523.25], tempo: 1.20, lp: 1080 }
  };
  if (map[bgmMood]) return map[bgmMood];
  const keys = Object.keys(map);
  return map[keys[seedNum % keys.length]];
}

function mixAudioStorytime(voPath, sfxEvents, totalLenSec, seedNum, outWavPath, bgmMood) {
  const bgmTemp = 'bgm_temp.wav';
  const sfxTemp = 'sfx_temp.wav';

  const bgmSpec = pilihBgmDariMood(bgmMood, seedNum);
  const notes = bgmSpec.notes;
  const fA = notes[0].toFixed(2);
  const fB = notes[1].toFixed(2);
  const fC = notes[2].toFixed(2);
  const fBass = (notes[0] * 0.5).toFixed(2);
  const rate = bgmSpec.tempo.toFixed(2);

  execSync(
    `ffmpeg -y -f lavfi -i "sine=frequency=${fA}:duration=${totalLenSec}" ` +
    `-f lavfi -i "sine=frequency=${fB}:duration=${totalLenSec}" ` +
    `-f lavfi -i "sine=frequency=${fC}:duration=${totalLenSec}" ` +
    `-f lavfi -i "sine=frequency=${fBass}:duration=${totalLenSec}" ` +
    `-filter_complex "` +
    `[0:a]aeval='val(0)*max(0,sin(2*PI*${rate}*t))':c=same,volume=0.055[a0];` +
    `[1:a]aeval='val(0)*max(0,sin(2*PI*${rate}*t+2.1))':c=same,volume=0.048[a1];` +
    `[2:a]aeval='val(0)*max(0,sin(2*PI*${rate}*t+4.2))':c=same,volume=0.048[a2];` +
    `[3:a]volume=0.065[a3];` +
    `[a0][a1][a2][a3]amix=inputs=4:normalize=0,lowpass=f=${bgmSpec.lp},aecho=0.8:0.7:180:0.35[out]" ` +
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
      } else if (tr.type === 'shock_boom' || tr.type === 'vine_boom') {
        inputs.push(`-f lavfi -i "sine=frequency=62:duration=0.50"`);
        filters.push(`[${idx + 1}:a]afade=t=in:ss=0:d=0.01,afade=t=out:st=0.08:d=0.40,volume=0.62,adelay=${delayMs}|${delayMs}[s${idx}]`);
      } else if (tr.type === 'angry_slap' || tr.type === 'slap') {
        inputs.push(`-f lavfi -i "anoisesrc=color=pink:duration=0.18:amplitude=0.85"`);
        filters.push(`[${idx + 1}:a]bandpass=f=1150:width_type=h:w=1200,afade=t=out:st=0.02:d=0.14,volume=0.90,adelay=${delayMs}|${delayMs}[s${idx}]`);
      } else if (tr.type === 'funny_laugh') {
        // Ba-dum-tss komedi pendek
        inputs.push(`-f lavfi -i "sine=frequency=523.25:duration=0.22"`);
        filters.push(`[${idx + 1}:a]afade=t=in:ss=0:d=0.01,afade=t=out:st=0.05:d=0.16,volume=0.38,adelay=${delayMs}|${delayMs}[s${idx}]`);
      } else if (tr.type === 'win_ding' || tr.type === 'wa_ping') {
        inputs.push(`-f lavfi -i "sine=frequency=1046.5:duration=0.24"`);
        filters.push(`[${idx + 1}:a]afade=t=in:ss=0:d=0.01,afade=t=out:st=0.04:d=0.19,volume=0.35,adelay=${delayMs}|${delayMs}[s${idx}]`);
      } else if (tr.type === 'sad_violin') {
        inputs.push(`-f lavfi -i "sine=frequency=293.66:duration=0.55"`);
        filters.push(`[${idx + 1}:a]afade=t=in:ss=0:d=0.08,afade=t=out:st=0.20:d=0.34,volume=0.32,adelay=${delayMs}|${delayMs}[s${idx}]`);
      } else if (tr.type === 'whoosh') {
        inputs.push(`-f lavfi -i "anoisesrc=color=pink:duration=0.24:amplitude=0.45"`);
        filters.push(`[${idx + 1}:a]bandpass=f=750:width_type=h:w=900,afade=t=in:ss=0:d=0.05,afade=t=out:st=0.10:d=0.14,volume=0.70,adelay=${delayMs}|${delayMs}[s${idx}]`);
      } else {
        inputs.push(`-f lavfi -i "sine=frequency=580:duration=0.07"`);
        filters.push(`[${idx + 1}:a]afade=t=out:st=0.01:d=0.05,volume=0.16,adelay=${delayMs}|${delayMs}[s${idx}]`);
      }
    });
    const mixLabels = ['[0:a]', ...activeTr.map((_, i) => `[s${i}]`)].join('');
    filters.push(`${mixLabels}amix=inputs=${activeTr.length + 1}:normalize=0[sfxout]`);

    execSync(
      `ffmpeg -y ${inputs.join(' ')} -filter_complex "${filters.join(';')}" -map "[sfxout]" -ar 44100 -ac 2 "${sfxTemp}"`,
      { stdio: 'pipe' }
    );
  } else {
    execSync(`ffmpeg -y -f lavfi -i "anullsrc=r=44100:cl=stereo:d=${totalLenSec}" -ar 44100 -ac 2 "${sfxTemp}"`, { stdio: 'pipe' });
  }

  execSync(
    `ffmpeg -y -i "${voPath}" -i "${bgmTemp}" -i "${sfxTemp}" ` +
    `-filter_complex "[0:a]apad=whole_dur=${totalLenSec},volume=1.32[vo];[1:a]volume=0.82[bgm];[2:a]volume=1.10[sfx];[vo][bgm][sfx]amix=inputs=3:normalize=0,alimiter=limit=0.96[final]" ` +
    `-map "[final]" -t ${totalLenSec} -ar 44100 -ac 2 "${outWavPath}"`,
    { stdio: 'pipe' }
  );
}

/* ===== SERVER LOKAL & TELEGRAM SENDER ===== */
function mulaiServerLokal(dir) {
  const mime = {
    '.html': 'text/html', '.js': 'application/javascript',
    '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.json': 'application/json'
  };
  const server = http.createServer((req, res) => {
    const cleanUrl = decodeURIComponent((req.url || '/').split('?')[0]);
    const filePath = path.join(dir, cleanUrl === '/' ? 'index.html' : cleanUrl);
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const stat = fs.statSync(filePath);
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Length': stat.size,
        'Content-Type': mime[ext] || 'application/octet-stream'
      });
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
  console.log('Mengirim hasil video Storytime V43.0 ke Telegram...');
  const totalScenes = (data.direction && data.direction.scenes) ? data.direction.scenes.length : 0;
  const caption = `🎬 *STORYTIME ENGINE V43.0 SELESAI!*\n\n📍 *Judul:*\n${data.title}\n\n🎭 *Total Adegan Unik Sesuai VO:* ${totalScenes} adegan\n🎙️ *Gaya Suara:* ${data.voiceProfile.gender} (${data.voiceProfile.style})\n\n📝 *Deskripsi:*\n${data.desc}\n\n🏷️ *Tags:*\n${data.tags}`;

  try {
    const form = new FormData();
    form.append('chat_id', TELEGRAM_CHAT_ID);
    form.append('caption', caption.slice(0, 1024));
    form.append('parse_mode', 'Markdown');
    form.append('video', new Blob([fs.readFileSync(videoPath)], { type: 'video/mp4' }), 'storytime_v43.mp4');

    const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendVideo`, { method: 'POST', body: form });
    const json = await res.json();
    if (!json.ok) console.error('Gagal kirim video Telegram:', json);
    else console.log('Sukses kirim video ke Telegram!');
  } catch (e) {
    console.error('Error kirim video Telegram:', e.message);
  }
}

/* ===== PROSES UTAMA ===== */
(async () => {
  try {
    const dim = getDimensi(UKURAN);
    const ttsInfo = getBahasaConfig(BAHASA);
    const { jamWib, targetJamRamai } = deteksiPrimeTimeHariIni();

    console.log(`=== MEMULAI PRODUKSI STORYTIME V43.0 (${UKURAN} | ${BAHASA} | ${dim.width}x${dim.height}) ===`);
    if (jamWib > targetJamRamai) {
      await kirimPesanTelegram(`⚠️ *STATUS: ANTREAN GESER*\n\nMemasak video pukul ${jamWib}:00 WIB (melewati jam ramai ${targetJamRamai}:00 WIB). Jadwal diproses otomatis!`);
    } else {
      await kirimPesanTelegram(`🔔 *MEMASAK STORYTIME V43.0*\n\nJudul: *${JUDUL}*\n1️⃣ Menulis naskah & menentukan karakter suara sesuai judul...`);
    }

    console.log('1. Menyusun naskah & profil suara sesuai judul...');
    const storyData = await buatNaskahDanProfilSuara(dim, ttsInfo);

    console.log('2. Sutradara AI menyusun adegan, NPC, lokasi, & efek komedi 100% sesuai isi VO...');
    await sutradaraiAdeganDariNaskah(storyData);
    storyData.audioUrl = 'vo.mp3';

    console.log(`   -> Tersusun ${storyData.direction.scenes.length} adegan unik dari ucapan VO.`);
    console.log('3. Merekam suara Voice Over sesuai profil judul...');
    await buatAudioVO(storyData, 'vo.mp3', ttsInfo);

    await kirimPesanTelegram(
      `✅ *Naskah, ${storyData.direction.scenes.length} Adegan Sutradara, & Suara VO (${storyData.voiceProfile.gender}) selesai!*\n` +
      `Sekarang merender animasi 2D 1:1 sesuai ucapan VO...`
    );

    console.log('4. Merakit index.html dari template.html (V43.0)...');
    let tpl = fs.readFileSync('template.html', 'utf8');
    const safeTitle = storyData.title.replace(/"/g, '&quot;');
    const safeJson = JSON.stringify(storyData).replace(/<\/script>/gi, '<\\/script>');

    tpl = tpl.replace('__TITLE__', () => safeTitle)
             .replace('__ASPECT__', () => dim.aspect)
             .replace('__STORY_DATA_JSON__', () => safeJson);

    fs.writeFileSync('index.html', tpl, 'utf8');

    console.log('5. Menjalankan Chromium Headless & merekam frame animasi V43.0...');
    const { server, port } = await mulaiServerLokal(process.cwd());
    const browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required']
    });
    const page = await browser.newPage({
      viewport: { width: dim.width, height: dim.height },
      deviceScaleFactor: 1
    });

    const pageErrors = [];
    page.on('pageerror', err => {
      pageErrors.push(err.message);
      console.error('Browser PageError:', err.message);
    });

    await page.goto(`http://127.0.0.1:${port}/index.html?headless=1`, { waitUntil: 'domcontentloaded' });

    try {
      await page.waitForFunction(() => window.__V43_READY__ === true, { timeout: 90000 });
    } catch (e) {
      try { await browser.close(); } catch (_) {}
      try { server.close(); } catch (_) {}
      if (pageErrors.length > 0) throw new Error('Template V43 error di browser: ' + pageErrors.slice(0, 3).join(' | '));
      throw e;
    }

    const totalLenSec = await page.evaluate(() => window.__V43_TOTAL_DURATION__);
    const sfxEvents = await page.evaluate(() => window.__V43_SFX_EVENTS__ || []);
    const fps = 30;
    const totalFrames = Math.ceil(totalLenSec * fps);

    console.log(`Total durasi: ${totalLenSec.toFixed(2)} detik (${totalFrames} frame pada ${fps}fps)...`);
    fs.rmSync('frames', { recursive: true, force: true });
    fs.mkdirSync('frames', { recursive: true });

    for (let f = 0; f < totalFrames; f++) {
      const tSec = f / fps;
      await page.evaluate((t) => window.__renderV43At(t), tSec);
      const framePath = path.join('frames', `f_${String(f).padStart(5, '0')}.jpg`);
      await page.screenshot({
        path: framePath,
        type: 'jpeg',
        quality: 94,
        clip: { x: 0, y: 0, width: dim.width, height: dim.height }
      });
      if (f % 150 === 0) console.log(`Render progress: ${f}/${totalFrames} frame...`);
    }

    await browser.close();
    server.close();

    console.log('6. Menggabungkan BGM + SFX Komedi + VO & merender MP4 final...');
    const seedNum = hashJudul(storyData.title);
    mixAudioStorytime('vo.mp3', sfxEvents, totalLenSec, seedNum, 'mixed_audio.wav', storyData.voiceProfile.bgmMood);

    execSync(
      `ffmpeg -y -framerate ${fps} -i frames/f_%05d.jpg -i mixed_audio.wav ` +
      `-vf "scale=${dim.width}:${dim.height}:flags=lanczos,setsar=1" ` +
      `-c:v libx264 -preset fast -crf 18 -pix_fmt yuv420p -c:a aac -b:a 192k -shortest output_final.mp4`,
      { stdio: 'inherit' }
    );

    console.log('7. Mengirim hasil video ke Telegram...');
    await kirimVideoTelegram('output_final.mp4', storyData);

    console.log('=== SEMUA PROSES STORYTIME V43.0 SELESAI 100%! ===');
  } catch (err) {
    console.error('TERJADI ERROR:', err);
    await kirimPesanTelegram(`❌ *GAGAL RENDER STORYTIME V43.0!*\n\nError: \`${err.message}\``);
    process.exit(1);
  }
})();
