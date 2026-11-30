/* ===== SCRIPT UTAMA: buat_video.js (Motion Graphic Storytelling 9:16 — Pixel Avatar & Geometric Infographics) ===== */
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
const WATERMARK_HANDLE = process.env.WATERMARK || '@rail.punyacerita';

if (!GEMINI_API_KEY) {
  console.error('ERROR: GEMINI_API_KEY belum diisi!');
  process.exit(1);
}

/* ===== 1. BACA PERINTAH /cut ===== */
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
  return { topic: teks, ukuran: ukuran || '9:16', bahasa };
}

const INPUT = bacaPerintahOtomatis();
const TOPIK = INPUT.topic;
const UKURAN = INPUT.ukuran;
const BAHASA = INPUT.bahasa;

if (!TOPIK) {
  console.error('ERROR: Perintah topik tidak terbaca.');
  process.exit(1);
}

function getDimensi(ukuran) {
  const u = (ukuran || '9:16').trim();
  if (u === '16:9') return { width: 1280, height: 720, aspect: '16/9' };
  if (u === '1:1')  return { width: 1080, height: 1080, aspect: '1/1' };
  if (u === '4:5')  return { width: 1080, height: 1350, aspect: '4/5' };
  return { width: 720, height: 1280, aspect: '9/16' };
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

/* ===== TAHAP 1: PENYUSUN STORYTELLING FAKTA/KISAH INSPIRATIF & INFOGRAPHIC SCENES ===== */
async function buatKontenStorytelling(dim, ttsInfo) {
  const prompt = [
    'Kamu adalah penulis skrip video pendek edukasi & storytelling viral bergaya infografis malam (seperti video kisah nyata / fakta unik / biografi luar biasa).',
    'Topik: "' + TOPIK + '"',
    'Bahasa: ' + BAHASA,
    '',
    'Buat struktur video lengkap berdurasi sekitar 40-50 detik dengan JSON murni:',
    '1. "intro":',
    '   - "topTag": label singkat 2 kata huruf kapital (misal "DEDIKASI LUAR BIASA", "FAKTA MENGEJUTKAN", "KISAH NYATA")',
    '   - "hookLine1": baris 1 judul hook besar maksimal 3 kata (misal "27 TAHUN")',
    '   - "hookLine2": baris 2 judul hook besar maksimal 3 kata (misal "BANGUN ISTANA?")',
    '   - "subPill": ajakan singkat 2-3 kata (misal "TONTON KEAJAIBANNYA")',
    '2. "scenes": array berisi tepat 6 adegan cerita berurutan. Setiap adegan punya:',
    '   - "badge": 1-2 kata kategori kuning (misal "LEGEND", "MATERIAL", "TRANSFORMASI", "OTAK JENIUS", "HANDMADE", "SOROTAN DUNIA", "MORAL")',
    '   - "headline": judul adegan 2-3 kata huruf kapital (misal "DEDIKASI TOTAL", "LIMBAH JADI KARYA")',
    '   - "graphic": pilih salah satu tipe ilustrasi geometris yang paling cocok: "monument" | "bricks" | "foundation" | "target_blueprint" | "craft_blocks" | "compass_star" | "gold_star"',
    '   - "showAvatar": boolean (true untuk adegan ke-1 dan ke-4 agar avatar muncul di bawah, false untuk adegan lainnya agar fokus ke infografis & pill)',
    '   - "pillText": kalimat ringkasan singkat 4-7 kata untuk kotak pill kuning (atau "" jika showAvatar true)',
    '   - "vo": narasi Voice Over 1 kalimat padat (10-15 kata) yang menceritakan kisah/fakta secara dramatis dan mengalir.',
    '3. "cta": kartu promo tengah sebelum penutup:',
    '   - "tag": "INFO KREATOR"',
    '   - "title": "BIKIN VIDEO SEPERTI INI"',
    '   - "subtitle": "Template otomatis siap pakai untuk konten viral"',
    '   - "button": "CEK LINK DI BIO"',
    '   - "vo": "Mau bikin video bercerita keren kayak gini? Cek link di bio untuk tools pembuatnya."',
    '4. "outro":',
    '   - "questionVo": 1 pertanyaan interaksi singkat untuk penonton (8-11 kata, misal "Apa rencana gila yang akan kamu wujudkan tahun ini?")',
    '   - "sourceTitle": judul kisah/referensi singkat (3-5 kata)',
    '   - "sourceSub": sumber referensi singkat (2-4 kata)',
    '5. "desc": deskripsi caption video singkat.',
    '6. "tags": hashtag relevan.',
    '',
    'KELUARKAN HANYA JSON MURNI TANPA PENJELASAN:',
    '{"intro":{"topTag":"DEDIKASI LUAR BIASA","hookLine1":"27 TAHUN","hookLine2":"BANGUN ISTANA?","subPill":"TONTON KEAJAIBANNYA"},"scenes":[{"badge":"LEGEND","headline":"DEDIKASI TOTAL","graphic":"monument","showAvatar":true,"pillText":"","vo":"Pria ini menghabiskan puluhan tahun membangun katedral megah sendirian tanpa bantuan."}],"cta":{"tag":"INFO KREATOR","title":"BIKIN VIDEO SEPERTI INI","subtitle":"Template otomatis siap pakai untuk konten viral","button":"CEK LINK DI BIO","vo":"Mau bikin video bercerita keren kayak gini? Cek link di bio untuk tools pembuatnya."},"outro":{"questionVo":"Apa rencana gila yang akan kamu wujudkan tahun ini?","sourceTitle":"Kisah Nyata Inspiratif","sourceSub":"Arsip Sejarah Dunia"},"desc":"Kisah luar biasa yang menginspirasi.","tags":"#kisahnyata #faktaunik #inspirasi #shorts"}'
  ].join('\n');

  const parsed = await panggilGeminiJSON(prompt, 'Tahap1-StorytellingInfographic');
  if (!parsed || !Array.isArray(parsed.scenes) || parsed.scenes.length === 0) {
    throw new Error('Gagal menyusun naskah storytelling.');
  }

  const intro = Object.assign(
    { topTag: 'KISAH LUAR BIASA', hookLine1: TOPIK.toUpperCase().slice(0, 14), hookLine2: 'FAKTA NYATA?', subPill: 'TONTON SAMPAI HABIS' },
    parsed.intro || {}
  );

  const scenes = parsed.scenes.slice(0, 7).map((sc, i) => ({
    badge: String(sc.badge || 'FAKTA').toUpperCase(),
    headline: String(sc.headline || 'KISAH NYATA').toUpperCase(),
    graphic: String(sc.graphic || 'monument'),
    showAvatar: sc.showAvatar !== undefined ? Boolean(sc.showAvatar) : (i === 0 || i === 3),
    pillText: String(sc.pillText || '').trim(),
    vo: String(sc.vo || '').trim()
  })).filter(s => s.vo.length > 0);

  const cta = Object.assign(
    {
      tag: 'INFO KREATOR',
      title: 'BIKIN VIDEO SEPERTI INI',
      subtitle: 'Template otomatis siap pakai untuk konten viral',
      button: 'CEK LINK DI BIO',
      vo: 'Mau bikin video bercerita keren kayak gini? Cek link di bio untuk tools pembuatnya.'
    },
    parsed.cta || {}
  );

  const outro = Object.assign(
    {
      questionVo: 'Apa pendapatmu tentang kisah luar biasa ini?',
      sourceTitle: TOPIK.slice(0, 32),
      sourceSub: 'Kisah Nyata'
    },
    parsed.outro || {}
  );

  return {
    title: (intro.hookLine1 + ' ' + intro.hookLine2).trim(),
    watermark: WATERMARK_HANDLE,
    intro,
    scenes,
    cta,
    outro,
    desc: String(parsed.desc || TOPIK).trim(),
    tags: String(parsed.tags || '#storytelling #faktaunik #shorts').trim(),
    width: dim.width,
    height: dim.height,
    lang: ttsInfo.langCode
  };
}

/* ===== TAHAP 2: GENERATE VOICE OVER ===== */
async function buatAudioElevenLabs(fullVoText, outPath) {
  if (!ELEVENLABS_API_KEY) return false;
  const malePool = ['pNInz6obpgDQGcFmaJgB', 'TxGEqnHWrfWFTfGW9XjX', 'VR6AewLTigWG4xSOukaG'];
  const chosenVoiceId = ELEVENLABS_VOICE_ID || malePool[hashText(TOPIK) % malePool.length];

  for (const modelId of ['eleven_multilingual_v2', 'eleven_flash_v2_5']) {
    try {
      const res = await fetch('https://api.elevenlabs.io/v1/text-to-speech/' + chosenVoiceId + '?output_format=mp3_44100_128', {
        method: 'POST',
        headers: { 'xi-api-key': ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(60000),
        body: JSON.stringify({
          text: fullVoText,
          model_id: modelId,
          voice_settings: { stability: 0.48, similarity_boost: 0.78, style: 0.45, use_speaker_boost: true }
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
  const parts = [
    storyData.intro.hookLine1 + ' ' + storyData.intro.hookLine2 + '!',
    ...storyData.scenes.map(s => s.vo),
    storyData.cta.vo,
    storyData.outro.questionVo
  ];
  const fullVoText = parts.map(p => p.replace(/[#*"]/g, '').trim()).filter(Boolean).join(' ... ');

  const elOk = await buatAudioElevenLabs(fullVoText, outPath);
  if (elOk && fs.existsSync(outPath) && fs.statSync(outPath).size > 1000) return;

  const chosenEdgeVoice = ttsInfo.langCode === 'id-ID' ? 'id-ID-ArdiNeural' : ttsInfo.edgeVoices[0];
  fs.writeFileSync('naskah_vo.txt', fullVoText, 'utf8');
  try {
    execSync('edge-tts --voice "' + chosenEdgeVoice + '" --rate="+5%" --pitch="+0Hz" --file naskah_vo.txt --write-media "' + outPath + '"', { stdio: 'inherit' });
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 1000) return;
  } catch (_) {}

  execSync('python3 -c "from gtts import gTTS; text=open(\'naskah_vo.txt\').read(); gTTS(text=text, lang=\'' + ttsInfo.gttsLang + '\').save(\'' + outPath + '\')"', { stdio: 'inherit' });
}

/* ===== TAHAP 3: AUDIO MIXING (BGM AMBIENT + WHOOSH SFX) ===== */
function mixAudioStorytelling(voPath, sfxEvents, totalLenSec, outWavPath) {
  const bgmTemp = 'bgm_temp.wav';
  const sfxTemp = 'sfx_temp.wav';

  execSync(
    'ffmpeg -y -f lavfi -i "sine=frequency=220.00:duration=' + totalLenSec + '" ' +
    '-f lavfi -i "sine=frequency=277.18:duration=' + totalLenSec + '" ' +
    '-f lavfi -i "sine=frequency=329.63:duration=' + totalLenSec + '" ' +
    '-f lavfi -i "sine=frequency=110.00:duration=' + totalLenSec + '" ' +
    '-filter_complex "[0:a]aeval=\'val(0)*max(0,sin(2*PI*0.75*t))\':c=same,volume=0.045[a0];' +
    '[1:a]aeval=\'val(0)*max(0,sin(2*PI*0.75*t+2.1))\':c=same,volume=0.04[a1];' +
    '[2:a]aeval=\'val(0)*max(0,sin(2*PI*0.75*t+4.2))\':c=same,volume=0.04[a2];' +
    '[3:a]volume=0.06[a3];[a0][a1][a2][a3]amix=inputs=4:normalize=0,lowpass=f=850,aecho=0.8:0.7:220:0.35[out]" ' +
    '-map "[out]" -ar 44100 -ac 2 "' + bgmTemp + '"',
    { stdio: 'pipe' }
  );

  const activeTr = (sfxEvents || []).slice(0, 24);
  if (activeTr.length > 0) {
    const inputs = ['-f lavfi -i "anullsrc=r=44100:cl=stereo:d=' + totalLenSec + '"'];
    const filters = [];
    activeTr.forEach((tr, idx) => {
      const delayMs = Math.max(0, Math.round(tr.t * 1000));
      inputs.push('-f lavfi -i "anoisesrc=color=pink:duration=0.14:amplitude=0.45"');
      filters.push('[' + (idx + 1) + ':a]bandpass=f=900:width_type=h:w=700,afade=t=in:st=0:d=0.03,afade=t=out:st=0.05:d=0.09,volume=0.55,adelay=' + delayMs + '|' + delayMs + '[s' + idx + ']');
    });
    const mixLabels = ['[0:a]', ...activeTr.map((_, i) => '[s' + i + ']')].join('');
    filters.push(mixLabels + 'amix=inputs=' + (activeTr.length + 1) + ':normalize=0[sfxout]');
    execSync('ffmpeg -y ' + inputs.join(' ') + ' -filter_complex "' + filters.join(';') + '" -map "[sfxout]" -ar 44100 -ac 2 "' + sfxTemp + '"', { stdio: 'pipe' });
  } else {
    execSync('ffmpeg -y -f lavfi -i "anullsrc=r=44100:cl=stereo:d=' + totalLenSec + '" -ar 44100 -ac 2 "' + sfxTemp + '"', { stdio: 'pipe' });
  }

  execSync(
    'ffmpeg -y -i "' + voPath + '" -i "' + bgmTemp + '" -i "' + sfxTemp + '" ' +
    '-filter_complex "[0:a]apad=whole_dur=' + totalLenSec + ',volume=1.35[vo];[1:a]volume=0.85[bgm];[2:a]volume=0.95[sfx];[vo][bgm][sfx]amix=inputs=3:normalize=0,alimiter=limit=0.96[final]" ' +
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
    '🎬 VIDEO STORYTELLING SELESAI!\n\n' +
    '📍 Judul: ' + bersihkanMarkdown(data.title) + '\n' +
    '📝 ' + bersihkanMarkdown(data.desc) + '\n' +
    '🏷️ ' + bersihkanMarkdown(data.tags);

  const form = new FormData();
  form.append('chat_id', TELEGRAM_CHAT_ID);
  form.append('caption', caption.slice(0, 1024));
  form.append('video', new Blob([fs.readFileSync(videoPath)], { type: 'video/mp4' }), 'storytelling_video.mp4');

  const res = await fetch('https://api.telegram.org/bot' + TELEGRAM_BOT_TOKEN + '/sendVideo', { method: 'POST', body: form });
  const json = await res.json();
  if (!json.ok) throw new Error('Telegram Error ' + json.error_code + ': ' + json.description);
}

/* ===== PROSES UTAMA ===== */
(async () => {
  try {
    const dim = getDimensi(UKURAN);
    const ttsInfo = getBahasaConfig(BAHASA);

    await kirimPesanTelegram('🔔 MEMPROSES VIDEO: ' + TOPIK + '\n1️⃣ Menyusun naskah storytelling & infografis...');

    console.log('1. Menyusun naskah storytelling & infografis...');
    const storyData = await buatKontenStorytelling(dim, ttsInfo);
    storyData.audioUrl = 'vo.mp3';

    console.log('2. Merekam audio Voice Over...');
    await buatAudioVO(storyData, 'vo.mp3', ttsInfo);

    console.log('3. Merakit index.html...');
    let tpl = fs.readFileSync('template.html', 'utf8');
    const safeTitle = storyData.title.replace(/"/g, '&quot;');
    const safeJson = JSON.stringify(storyData).replace(/<\/script>/gi, '<\\/script>');
    tpl = tpl.replace('__TITLE__', () => safeTitle)
             .replace('__ASPECT__', () => dim.aspect)
             .replace('__STORY_DATA_JSON__', () => safeJson);
    fs.writeFileSync('index.html', tpl, 'utf8');

    console.log('4. Merender animasi frame-by-frame (' + dim.width + 'x' + dim.height + ')...');
    const { server, port } = await mulaiServerLokal(process.cwd());
    const browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--autoplay-policy=no-user-gesture-required']
    });
    const page = await browser.newPage({ viewport: { width: dim.width, height: dim.height }, deviceScaleFactor: 1 });
    await page.goto('http://127.0.0.1:' + port + '/index.html?headless=1', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__SG_READY__ === true, { timeout: 90000 });

    const totalLenSec = await page.evaluate(() => window.__SG_TOTAL_DURATION__);
    const sfxEvents = await page.evaluate(() => window.__SG_SFX_EVENTS__ || []);
    const fps = 30;
    const totalFrames = Math.ceil(totalLenSec * fps);

    fs.rmSync('frames', { recursive: true, force: true });
    fs.mkdirSync('frames', { recursive: true });

    for (let f = 0; f < totalFrames; f++) {
      await page.evaluate((t) => window.__renderSGAt(t), f / fps);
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

    console.log('5. Menggabungkan audio & merender MP4 final...');
    mixAudioStorytelling('vo.mp3', sfxEvents, totalLenSec, 'mixed_audio.wav');
    execSync(
      'ffmpeg -y -framerate ' + fps + ' -i frames/f_%05d.jpg -i mixed_audio.wav ' +
      '-vf "scale=' + dim.width + ':' + dim.height + ':flags=lanczos,setsar=1" ' +
      '-c:v libx264 -preset fast -crf 18 -pix_fmt yuv420p -c:a aac -b:a 192k -shortest output_final.mp4',
      { stdio: 'inherit' }
    );

    console.log('6. Mengirim video ke Telegram...');
    await kirimVideoTelegram('output_final.mp4', storyData);
    console.log('=== SELESAI 100%! ===');
  } catch (err) {
    console.error('ERROR:', err);
    await kirimPesanTelegram('❌ GAGAL RENDER: ' + err.message);
    process.exit(1);
  }
})();
