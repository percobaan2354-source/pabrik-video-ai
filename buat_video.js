/* ===== SCRIPT UTAMA: buat_video.js (V48.0 — 16:9 Default + Deteksi Judul + Alur Storytelling Tekotok) ===== */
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

/* ===== 1. DETEKSI OTOMATIS PERINTAH /cut + JUDUL + UKURAN (DEFAULT 16:9) ===== */
function bacaPerintahOtomatis() {
  const dariArgv = process.argv.slice(2).join(' ');
  const dariEnv = process.env.INPUT_JUDUL || process.env.JUDUL || process.env.TOPIC || process.env.TEXT || process.env.PROMPT || '';
  let teks = (dariEnv || dariArgv || '').trim();
  teks = teks.replace(/^\/cut(?:@\w+)?\s*/i, '').trim();

  // Deteksi rasio hanya jika eksplisit ditulis, jika tidak default 16:9 (1280x720)
  let ukuran = (process.env.INPUT_UKURAN || process.env.UKURAN || '').trim();
  const matchRasio = teks.match(/\b(9:16|16:9|1:1|4:5)\b/);
  if (matchRasio) {
    if (!ukuran) ukuran = matchRasio[1];
    teks = teks.replace(matchRasio[0], '').replace(/\s+/g, ' ').trim();
  }

  // Deteksi jika user menyertakan format "judul: ... | topik: ..." atau langsung judul
  let explicitTitle = '';
  const titleTagMatch = teks.match(/(?:judul|title)\s*[:=]\s*([^|\n]+)/i);
  if (titleTagMatch) {
    explicitTitle = titleTagMatch[1].trim();
    teks = teks.replace(titleTagMatch[0], '').replace(/^\|+|\|+$/g, '').trim() || explicitTitle;
  } else if (teks.split(/\s+/).length <= 7) {
    // Jika input singkat (<= 7 kata), langsung pakai sebagai judul video!
    explicitTitle = teks;
  }

  const bahasa = (process.env.INPUT_BAHASA || process.env.BAHASA || 'Indonesia').trim();
  return {
    rawPrompt: teks,
    explicitTitle,
    ukuran: ukuran || '16:9',
    bahasa
  };
}

const INPUT = bacaPerintahOtomatis();
const JUDUL = INPUT.rawPrompt;
const EXPLICIT_TITLE = INPUT.explicitTitle;
const UKURAN = INPUT.ukuran;
const BAHASA = INPUT.bahasa;

if (!JUDUL) {
  console.error('ERROR: Perintah topik/judul tidak terbaca.');
  process.exit(1);
}

function getDimensi(ukuran) {
  const u = (ukuran || '16:9').trim();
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
    await fetch('https://api.telegram.org/bot' + TELEGRAM_BOT_TOKEN + '/sendMessage', {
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
    const listRes = await fetch('https://generativelanguage.googleapis.com/v1beta/models?key=' + GEMINI_API_KEY);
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
        console.log('[' + tagProses + '] Putaran ' + putaran + ': mencoba ' + model + '...');
        const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent?key=' + GEMINI_API_KEY;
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
  throw new Error('Gagal menjalankan ' + tagProses + ' dari Gemini API.');
}

/* ===== TAHAP 1: PENULIS ALUR STORYTELLING KOMEDI REALISTIS (STYLE ALUR TEKOTOK) ===== */
async function tulisNaskahVO(dim, ttsInfo) {
  const instruksiJudul = EXPLICIT_TITLE
    ? 'Gunakan judul video PERSIS ini: "' + EXPLICIT_TITLE.toUpperCase() + '"'
    : 'Deteksi inti topik dari input user lalu buat "title" 3-6 kata yang singkat, padat, dan relatable (contoh gaya: "TEMPAT KERJA GAK BERES", "TEMEN PINJEM DUIT", "ANAK KOS AKHIR BULAN").';

  const prompt = [
    'Kamu adalah penulis naskah animasi komedi observasional Indonesia dengan alur bercerita seperti kreator storytime populer (santai, sarkas, relatable dengan kehidupan nyata).',
    'Input Topik: "' + JUDUL + '"',
    'Bahasa: ' + BAHASA,
    '',
    'ATURAN ALUR CERITA (SANGAT PENTING):',
    '1. ' + instruksiJudul,
    '2. STRUKTUR ALUR 4 BABAK YANG REALISTIS & RELATE (JANGAN LEBAY/FANTASI TERBANG KE AWAN!):',
    '   - Babak 1 (Hook & Analogi Kocak, 2-3 kalimat): Mulai dengan perumpamaan/analogi situasi sehari-hari (misal "Misal di sini ada 4 orang...", "Bayangin lu lagi posisi...", "Jadi ceritanya gini bang...").',
    '   - Babak 2 (Kejadian Nyata di Lokasi Sehari-hari, 3-4 kalimat): Ceritakan kejadian nyata di kantor, tongkrongan, warung, kosan, atau jalanan (misal ngerjain tugas sendirian sementara temen santai, atau ditagih mendadak).',
    '   - Babak 3 (Konflik & Dialog Ceplas-Ceplos, 3-4 kalimat): Masukkan 3-4 dialog karakter lain dalam tanda kutip ganda "..." dengan gaya bicara tongkrongan Indonesia yang natural ("bang", "lu", "gua", "lah kok gitu", "santuy aja").',
    '   - Babak 4 (Punchline Sarkas, 1-2 kalimat): Penutup menohok tapi kocak.',
    '3. Tentukan "voiceProfile": gender ("male" atau "female"), style ("chill_sarcastic" | "energetic_comedy"), rate ("+6%"), pitch ("+1Hz"), bgmMood ("upbeat_comedy" | "warm_lofi" | "chaotic_fast").',
    '4. Tentukan "outroPunchline": 1 kalimat penutup sarkas/lucu maksimal 7 kata.',
    '',
    'KELUARKAN HANYA JSON MURNI:',
    '{"title":"JUDUL VIDEO","script":"Naskah cerita lengkap...","outroPunchline":"Kalimat penutup.","desc":"Deskripsi video singkat.","tags":"#animasi #komedi #storytime","voiceProfile":{"gender":"male","style":"chill_sarcastic","rate":"+6%","pitch":"+1Hz","bgmMood":"upbeat_comedy"}}'
  ].join('\n');

  const parsed = await panggilGeminiJSON(prompt, 'Tahap1-AlurTekotok');
  if (!parsed || typeof parsed.script !== 'string' || parsed.script.trim().length < 30) {
    throw new Error('Naskah VO gagal dibuat.');
  }

  const finalTitle = EXPLICIT_TITLE ? EXPLICIT_TITLE.toUpperCase().trim() : (parsed.title || JUDUL).toUpperCase().trim();

  return {
    title: finalTitle,
    script: parsed.script.replace(/\s+/g, ' ').trim(),
    outroPunchline: (parsed.outroPunchline || 'Udah gitu doang, kelar!').trim(),
    desc: (parsed.desc || finalTitle).trim(),
    tags: (parsed.tags || '#animasi #komedi #storytime').trim(),
    voiceProfile: Object.assign(
      { gender: 'male', style: 'chill_sarcastic', rate: '+6%', pitch: '+1Hz', bgmMood: 'upbeat_comedy' },
      parsed.voiceProfile || {}
    ),
    width: dim.width,
    height: dim.height,
    lang: ttsInfo.langCode
  };
}

/* ===== TAHAP 2: SUTRADARA VISUAL ALUR TEKOTOK (ANALOGI DIAGRAM + WIDE/CLOSEUP + INTERAKSI MEJA) ===== */
async function analisaNaskahKeAdeganNPC(storyData) {
  const prompt = [
    'Kamu adalah SUTRADARA ANIMASI 2D BERGAYA STORYTIME KOMEDI (ALUR TEKOTOK).',
    'Baca NASKAH VO di bawah ini kata-per-kata sebelum render, lalu susun adegan NPC yang natural, ekspresif, dan punya dinamika kamera WIDE <-> CLOSEUP.',
    '',
    'JUDUL VIDEO: "' + storyData.title + '"',
    'NASKAH VO LENGKAP:',
    '"""',
    storyData.script,
    '"""',
    '',
    'ATURAN PENYUTRADARAAN VISUAL:',
    '1. INTRO ("introNpc"): 1 karakter NPC pembuka yang muncul di layar pastel judul dengan ekspresi deadpan/smug/excited.',
    '2. SETIAP ADEGAN WAJIB ADA 1-4 NPC ("npcs" TIDAK BOLEH KOSONG):',
    '   - Pecah naskah VO menjadi potongan pendek (5-10 kata per adegan) berurutan 100% dari awal sampai akhir.',
    '   - Variasikan jarak kamera ("camera") secara bergantian agar tidak membosankan:',
    '     * "wide": menampilkan seluruh ruangan/meja dan 2-4 NPC sekaligus.',
    '     * "closeup": punch-in zoom dekat ke 1 NPC yang sedang ngomong/kaget/kesal.',
    '     * "diagram": adegan perumpamaan/analogi (latar polos bersih dengan beberapa NPC berjejer, bisa pakai panah merah & lingkaran sorotan!).',
    '3. ELEMEN VISUAL ANALOGI KHAS STORYTIME ("visualCue"):',
    '   - "none" | "red_arrow_npc0" | "red_arrow_npc1" | "circle_group" | "vs_split"',
    '   - Setiap NPC juga bisa punya "headBadge" singkat di atas kepalanya jika VO menyebut angka/peran (misal "1", "0", "BEBAN", "BOS", atau "").',
    '4. POSE & INTERAKSI NYATA ("pose" & "handAction"):',
    '   - "pose": "sitting_desk" (duduk di kursi menghadap meja kerja/makan) | "standing" | "sitting_chair" | "sleeping_bed" | "running"',
    '   - "deskProp": benda di atas meja jika pose "sitting_desk": "laptop" | "coffee_mug" | "food_plate" | "cash_counter" | "none"',
    '   - "expression": "deadpan" (tatapan datar sarkas khas komedi) | "talk_normal" | "angry" | "shock" | "smug" | "confused" | "happy" | "panic"',
    '   - "handAction": "typing" | "explain" | "point_side" | "point_up" | "both_up" | "facepalm" | "hold_item" | "relaxed"',
    '   - "fx": "none" | "sweat_drop" | "anger_vein" | "question_marks" | "shock_lines" | "smoke_puff"',
    '   - "heldItem": benda yang dipegang tangan NPC jika disebut VO (misal "📷|KAMERA", "💵|DUIT", "☕|KOPI", "📄|BERKAS", atau "").',
    '5. LATAR RUANGAN ("environment"):',
    '   - "skyTop" & "skyBottom": warna hex latar (gunakan warna pastel/ruangan yang enak dilihat seperti "#cbd5e1" ke "#94a3b8", "#dbeafe" ke "#bfdbfe", "#fef3c7" ke "#fde68a", "#1e293b" ke "#0f172a").',
    '   - "floorColor": warna hex lantai.',
    '   - "props": array objek latar yang relevan ("office_room", "cafe_table", "water_dispenser", "whiteboard", "bed_pillow", "street_lamp", "street_food_cart").',
    '   - "cartSign": nama dagangan HANYA jika memakai "street_food_cart" (atau "").',
    '',
    'KELUARKAN HANYA JSON MURNI:',
    '{"introNpc":{"gender":"male","hairStyle":"messy_short","hairColor":"#1e1b18","shirtColor":"#22c55e","pantsColor":"#1e293b","expression":"smug","handAction":"both_up"},"scenes":[{"vo":"Misal di sini ada empat orang di satu tim...","camera":"diagram","visualCue":"circle_group","environment":{"skyTop":"#bfdbfe","skyBottom":"#93c5fd","floorColor":"#64748b","props":[],"cartSign":""},"npcs":[{"label":"","headBadge":"1","gender":"male","hairStyle":"spiky","hairColor":"#1e1b18","shirtColor":"#22c55e","pantsColor":"#1e293b","pose":"standing","deskProp":"none","expression":"deadpan","handAction":"explain","fx":"none","heldItem":"","isSpeaking":true},{"label":"","headBadge":"1","gender":"male","hairStyle":"side_part","hairColor":"#1e1b18","shirtColor":"#f97316","pantsColor":"#1e293b","pose":"standing","deskProp":"none","expression":"deadpan","handAction":"relaxed","fx":"none","heldItem":"","isSpeaking":false}]}]}'
  ].join('\n');

  const result = await panggilGeminiJSON(prompt, 'Tahap2-SutradaraAlurTekotok');
  if (!result || !Array.isArray(result.scenes) || result.scenes.length === 0) {
    throw new Error('Gagal menyusun adegan visual dari naskah VO.');
  }

  const palette = ['#22c55e', '#3b82f6', '#f97316', '#a855f7', '#eab308'];
  const normalizeNpc = (n, idx = 0) => ({
    label: String(n.label || '').toUpperCase(),
    headBadge: String(n.headBadge || '').toUpperCase(),
    gender: n.gender === 'female' ? 'female' : 'male',
    hairStyle: String(n.hairStyle || (n.gender === 'female' ? 'ponytail' : (idx % 2 === 0 ? 'messy_short' : 'side_part'))),
    hairColor: String(n.hairColor || '#1e1b18'),
    shirtColor: String(n.shirtColor || palette[idx % palette.length]),
    pantsColor: String(n.pantsColor || '#1e293b'),
    pose: String(n.pose || 'standing'),
    deskProp: String(n.deskProp || 'none'),
    expression: String(n.expression || 'deadpan'),
    handAction: String(n.handAction || 'explain'),
    fx: String(n.fx || 'none'),
    heldItem: String(n.heldItem || '').trim(),
    isSpeaking: Boolean(n.isSpeaking)
  });

  storyData.introNpc = normalizeNpc(result.introNpc || { shirtColor: '#22c55e', expression: 'smug', handAction: 'both_up' }, 0);

  let lastValidNpcs = [normalizeNpc({ shirtColor: '#22c55e', expression: 'deadpan', handAction: 'explain', isSpeaking: true }, 0)];

  storyData.scenes = result.scenes.map((sc) => {
    const env = sc.environment || {};
    let npcs = Array.isArray(sc.npcs) ? sc.npcs.slice(0, 4).map((n, i) => normalizeNpc(n, i)) : [];
    if (npcs.length === 0) {
      npcs = lastValidNpcs.map(prev => Object.assign({}, prev, { expression: 'deadpan', handAction: 'explain' }));
    } else {
      lastValidNpcs = npcs;
    }

    return {
      vo: String(sc.vo || '').trim(),
      camera: String(sc.camera || 'wide'),
      visualCue: String(sc.visualCue || 'none'),
      environment: {
        skyTop: String(env.skyTop || '#cbd5e1'),
        skyBottom: String(env.skyBottom || '#94a3b8'),
        floorColor: String(env.floorColor || '#475569'),
        props: Array.isArray(env.props) ? env.props : [],
        cartSign: String(env.cartSign || '').toUpperCase()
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
      const res = await fetch('https://api.elevenlabs.io/v1/text-to-speech/' + chosenVoiceId + '?output_format=mp3_44100_128', {
        method: 'POST',
        headers: { 'xi-api-key': ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(60000),
        body: JSON.stringify({
          text: fullVoText,
          model_id: modelId,
          voice_settings: {
            stability: isEnergetic ? 0.38 : 0.55,
            similarity_boost: 0.78,
            style: isEnergetic ? 0.55 : 0.35,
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
  const fullVoText = cleanTitle + '. ... ' + joinedSceneVo;

  const vp = storyData.voiceProfile || {};
  const elOk = await buatAudioElevenLabs(fullVoText, vp, outPath);
  if (elOk && fs.existsSync(outPath) && fs.statSync(outPath).size > 1000) return;

  let chosenEdgeVoice = ttsInfo.edgeVoices[hashText(JUDUL) % ttsInfo.edgeVoices.length];
  if (ttsInfo.langCode === 'id-ID') {
    chosenEdgeVoice = (vp.gender === 'female') ? 'id-ID-GadisNeural' : 'id-ID-ArdiNeural';
  }
  const rate = /^[+-]?\d+%$/.test(vp.rate || '') ? vp.rate : '+6%';
  const pitch = /^[+-]?\d+Hz$/.test(vp.pitch || '') ? vp.pitch : '+1Hz';

  fs.writeFileSync('naskah_vo.txt', fullVoText, 'utf8');
  try {
    execSync('edge-tts --voice "' + chosenEdgeVoice + '" --rate="' + rate + '" --pitch="' + pitch + '" --file naskah_vo.txt --write-media "' + outPath + '"', { stdio: 'inherit' });
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 1000) return;
  } catch (_) {}

  execSync('python3 -c "from gtts import gTTS; text=open(\'naskah_vo.txt\').read(); gTTS(text=text, lang=\'' + ttsInfo.gttsLang + '\').save(\'' + outPath + '\')"', { stdio: 'inherit' });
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
    'ffmpeg -y -f lavfi -i "sine=frequency=' + fA + ':duration=' + totalLenSec + '" ' +
    '-f lavfi -i "sine=frequency=' + fB + ':duration=' + totalLenSec + '" ' +
    '-f lavfi -i "sine=frequency=' + fC + ':duration=' + totalLenSec + '" ' +
    '-f lavfi -i "sine=frequency=' + fBass + ':duration=' + totalLenSec + '" ' +
    '-filter_complex "[0:a]aeval=\'val(0)*max(0,sin(2*PI*' + rate + '*t))\':c=same,volume=0.045[a0];' +
    '[1:a]aeval=\'val(0)*max(0,sin(2*PI*' + rate + '*t+2.1))\':c=same,volume=0.04[a1];' +
    '[2:a]aeval=\'val(0)*max(0,sin(2*PI*' + rate + '*t+4.2))\':c=same,volume=0.04[a2];' +
    '[3:a]volume=0.055[a3];[a0][a1][a2][a3]amix=inputs=4:normalize=0,lowpass=f=' + spec.lp + ',aecho=0.8:0.7:180:0.35[out]" ' +
    '-map "[out]" -ar 44100 -ac 2 "' + bgmTemp + '"',
    { stdio: 'pipe' }
  );

  const activeTr = (sfxEvents || []).slice(0, 26);
  if (activeTr.length > 0) {
    const inputs = ['-f lavfi -i "anullsrc=r=44100:cl=stereo:d=' + totalLenSec + '"'];
    const filters = [];
    activeTr.forEach((tr, idx) => {
      const delayMs = Math.max(0, Math.round(tr.t * 1000));
      if (tr.type === 'cekrek') {
        inputs.push('-f lavfi -i "anoisesrc=color=white:duration=0.12:amplitude=0.7"');
        filters.push('[' + (idx + 1) + ':a]bandpass=f=2200:width_type=h:w=1500,afade=t=out:st=0.02:d=0.09,volume=0.9,adelay=' + delayMs + '|' + delayMs + '[s' + idx + ']');
      } else {
        inputs.push('-f lavfi -i "sine=frequency=620:duration=0.05"');
        filters.push('[' + (idx + 1) + ':a]afade=t=out:st=0.01:d=0.04,volume=0.14,adelay=' + delayMs + '|' + delayMs + '[s' + idx + ']');
      }
    });
    const mixLabels = ['[0:a]', ...activeTr.map((_, i) => '[s' + i + ']')].join('');
    filters.push(mixLabels + 'amix=inputs=' + (activeTr.length + 1) + ':normalize=0[sfxout]');
    execSync('ffmpeg -y ' + inputs.join(' ') + ' -filter_complex "' + filters.join(';') + '" -map "[sfxout]" -ar 44100 -ac 2 "' + sfxTemp + '"', { stdio: 'pipe' });
  } else {
    execSync('ffmpeg -y -f lavfi -i "anullsrc=r=44100:cl=stereo:d=' + totalLenSec + '" -ar 44100 -ac 2 "' + sfxTemp + '"', { stdio: 'pipe' });
  }

  execSync(
    'ffmpeg -y -i "' + voPath + '" -i "' + bgmTemp + '" -i "' + sfxTemp + '" ' +
    '-filter_complex "[0:a]apad=whole_dur=' + totalLenSec + ',volume=1.35[vo];[1:a]volume=0.80[bgm];[2:a]volume=1.05[sfx];[vo][bgm][sfx]amix=inputs=3:normalize=0,alimiter=limit=0.96[final]" ' +
    '-map "[final]" -t ' + totalLenSec + ' -ar 44100 -ac 2 "' + outWavPath + '"',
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
    '🎬 STORYTIME V48.0 SELESAI!\n\n' +
    '📍 Judul: ' + bersihkanMarkdown(data.title) + '\n' +
    '📐 Ukuran: ' + data.width + 'x' + data.height + ' (' + UKURAN + ')\n\n' +
    '📝 ' + bersihkanMarkdown(data.desc) + '\n' +
    '🏷️ ' + bersihkanMarkdown(data.tags);

  const form = new FormData();
  form.append('chat_id', TELEGRAM_CHAT_ID);
  form.append('caption', caption.slice(0, 1024));
  form.append('video', new Blob([fs.readFileSync(videoPath)], { type: 'video/mp4' }), 'storytime_v48.mp4');

  const res = await fetch('https://api.telegram.org/bot' + TELEGRAM_BOT_TOKEN + '/sendVideo', { method: 'POST', body: form });
  const json = await res.json();
  if (!json.ok) throw new Error('Telegram Error ' + json.error_code + ': ' + json.description);
}

/* ===== PROSES UTAMA ===== */
(async () => {
  try {
    const dim = getDimensi(UKURAN);
    const ttsInfo = getBahasaConfig(BAHASA);

    await kirimPesanTelegram('🔔 MEMASAK VIDEO (' + UKURAN + '): ' + JUDUL + '\n1️⃣ Mendeteksi judul & menyusun alur cerita...');

    console.log('1. Deteksi judul & menyusun alur storytelling...');
    const storyData = await tulisNaskahVO(dim, ttsInfo);

    console.log('2. Menganalisa naskah VO -> Koreografi NPC, Diagram Analogi, Meja & Kamera...');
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

    console.log('5. Merender animasi V48.0 (' + dim.width + 'x' + dim.height + ')...');
    const { server, port } = await mulaiServerLokal(process.cwd());
    const browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required']
    });
    const page = await browser.newPage({ viewport: { width: dim.width, height: dim.height }, deviceScaleFactor: 1 });
    await page.goto('http://127.0.0.1:' + port + '/index.html?headless=1', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__V48_READY__ === true, { timeout: 90000 });

    const totalLenSec = await page.evaluate(() => window.__V48_TOTAL_DURATION__);
    const sfxEvents = await page.evaluate(() => window.__V48_SFX_EVENTS__ || []);
    const fps = 30;
    const totalFrames = Math.ceil(totalLenSec * fps);

    fs.rmSync('frames', { recursive: true, force: true });
    fs.mkdirSync('frames', { recursive: true });

    for (let f = 0; f < totalFrames; f++) {
      await page.evaluate((t) => window.__renderV48At(t), f / fps);
      await page.screenshot({
        path: path.join('frames', 'f_' + String(f).padStart(5, '0') + '.jpg'),
        type: 'jpeg',
        quality: 94,
        clip: { x: 0, y: 0, width: dim.width, height: dim.height }
      });
      if (f % 150 === 0) console.log('Render progress: ' + f + '/' + totalFrames + ' frame...');
    }

    await browser.close();
    server.close();

    console.log('6. Menggabungkan audio & merender MP4 final...');
    mixAudioStorytime('vo.mp3', sfxEvents, totalLenSec, 'mixed_audio.wav', storyData.voiceProfile.bgmMood);
    execSync(
      'ffmpeg -y -framerate ' + fps + ' -i frames/f_%05d.jpg -i mixed_audio.wav ' +
      '-vf "scale=' + dim.width + ':' + dim.height + ':flags=lanczos,setsar=1" ' +
      '-c:v libx264 -preset fast -crf 18 -pix_fmt yuv420p -c:a aac -b:a 192k -shortest output_final.mp4',
      { stdio: 'inherit' }
    );

    console.log('7. Mengirim video ke Telegram...');
    await kirimVideoTelegram('output_final.mp4', storyData);
    console.log('=== SELESAI 100%! ===');
  } catch (err) {
    console.error('ERROR:', err);
    await kirimPesanTelegram('❌ GAGAL RENDER: ' + err.message);
    process.exit(1);
  }
})();
