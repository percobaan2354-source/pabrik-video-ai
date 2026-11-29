/* ===== SCRIPT UTAMA: buat_video.js (Storytime Engine V42.0 — Full Otomatis Telegram) ===== */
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
  if (b.includes('inggris') || b.includes('english') || b === 'en') return { langCode: 'en-US', gttsLang: 'en', edgeVoice: 'en-US-AndrewMultilingualNeural' };
  if (b.includes('jepang') || b.includes('japan') || b === 'ja') return { langCode: 'ja-JP', gttsLang: 'ja', edgeVoice: 'ja-JP-KeitaNeural' };
  if (b.includes('korea') || b === 'ko') return { langCode: 'ko-KR', gttsLang: 'ko', edgeVoice: 'ko-KR-InJoonNeural' };
  if (b.includes('malay') || b === 'ms') return { langCode: 'ms-MY', gttsLang: 'ms', edgeVoice: 'ms-MY-OsmanNeural' };
  return { langCode: 'id-ID', gttsLang: 'id', edgeVoice: 'id-ID-ArdiNeural' };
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

/* ===== 1. GENERATE NASKAH STORYTIME V42.0 VIA GEMINI ===== */
async function buatNaskahStorytime(dim, ttsInfo) {
  const prompt = `Kamu adalah penulis naskah animasi komedi storytime 2D bergaya relatable Indonesia (seperti animasi storytime YouTube).
Buatkan data cerita lengkap dalam format JSON MURNI (tanpa markdown/teks pembuka) untuk judul:
- Judul: "${JUDUL}"
- Bahasa: ${BAHASA}

ATURAN NASKAH STORYTIME ENGINE V42.0 (WAJIB DIPATUHI):
1. Buat naskah cerita utuh dalam 1 paragraf mengalir ("script") berisi 10-14 kalimat pendek/sedang (total sekitar 110-155 kata, durasi baca ±35-50 detik).
2. Gunakan gaya bahasa bercerita orang pertama ("gue" atau "saya" secara konsisten) yang kocak, ekspresif, penuh hiperbola komedi, dan punya alur: pembuka hook -> konflik absurd -> klimaks -> ending punchline.
3. WAJIB sertakan 2 sampai 4 dialog karakter lain (NPC) menggunakan tanda kutip ganda "..." agar mesin animasi otomatis memunculkan karakter lawan bicara dan mengganti pembicara! Contoh: Teman saya malah bilang, "Santai aja bro, kita nyumbang doa dari rumah."
4. Gunakan tanda baca ekspresif (titik, koma, tanda seru !, tanda tanya ?) karena mesin menggunakan tanda baca untuk memicu gerakan kamera, ekspresi marah/kaget/pusing/pingsan, dan efek suara.
5. Buat "outroPunchline": 1 kalimat pendek kocak (maksimal 8 kata) untuk ditampilkan di layar kamera "TAMAT" di akhir video.
6. Buat "customProps": array berisi 1-3 ide adegan latar khusus dari ceritamu (opsional, untuk info metadata).

KELUARKAN HANYA JSON DENGAN STRUKTUR INI:
{
  "title": "${JUDUL.toUpperCase()}",
  "script": "Naskah lengkap storytime dengan dialog kutip ganda...",
  "outroPunchline": "Kalimat punchline singkat untuk layar TAMAT.",
  "desc": "Deskripsi singkat video 2 kalimat + ajakan komentar.",
  "tags": "#storytime #animasi #ceritalucu #komedi #shorts"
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
  } catch (_) {}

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
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed.script === 'string' && parsed.script.trim().length > 30) {
            return {
              title: (parsed.title || JUDUL).toUpperCase().trim(),
              script: parsed.script.replace(/\s+/g, ' ').trim(),
              outroPunchline: (parsed.outroPunchline || 'Sekian cerita hari ini, semoga mental tetap aman!').trim(),
              desc: (parsed.desc || `${JUDUL} - Animasi Storytime Komedi`).trim(),
              tags: (parsed.tags || '#storytime #animasi #ceritalucu').trim(),
              width: dim.width,
              height: dim.height,
              lang: ttsInfo.langCode
            };
          }
        }
      } catch (_) {}
    }
    await tunggu(3000);
  }
  throw new Error('Gagal menghasilkan naskah storytime dari Gemini API.');
}

/* ===== 2. GENERATE VOICE OVER (JUDUL + NASKAH UTUH) ===== */
async function buatAudioElevenLabs(fullVoText, outPath) {
  if (!ELEVENLABS_API_KEY) return false;
  const modelsToTry = ['eleven_multilingual_v2', 'eleven_flash_v2_5'];
  for (const modelId of modelsToTry) {
    try {
      const url = `https://api.elevenlabs.io/v1/text-to-speech/${ELEVENLABS_VOICE_ID}?output_format=mp3_44100_128`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'xi-api-key': ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(60000),
        body: JSON.stringify({
          text: fullVoText,
          model_id: modelId,
          voice_settings: { stability: 0.45, similarity_boost: 0.78, style: 0.45, use_speaker_boost: true }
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
  // VO membacakan Judul diikuti jeda singkat lalu Naskah (sinkron dengan voReadsTitle = true di V42.0)
  const cleanTitle = storyData.title.replace(/[#*"]/g, '').trim();
  const cleanScript = storyData.script.replace(/[*]/g, '').trim();
  const fullVoText = `${cleanTitle}. ... ${cleanScript}`;

  const elOk = await buatAudioElevenLabs(fullVoText, outPath);
  if (elOk && fs.existsSync(outPath) && fs.statSync(outPath).size > 1000) {
    console.log('VO berhasil dibuat via ElevenLabs.');
    return;
  }

  fs.writeFileSync('naskah_vo.txt', fullVoText, 'utf8');
  try {
    execSync(`edge-tts --voice "${ttsInfo.edgeVoice}" --rate="+5%" --file naskah_vo.txt --write-media "${outPath}"`, { stdio: 'inherit' });
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 1000) {
      console.log('VO berhasil dibuat via Edge-TTS.');
      return;
    }
  } catch (_) {}

  const pyCmd = `python3 -c "from gtts import gTTS; text=open('naskah_vo.txt').read(); gTTS(text=text, lang='${ttsInfo.gttsLang}').save('${outPath}')"`;
  execSync(pyCmd, { stdio: 'inherit' });
  console.log('VO berhasil dibuat via gTTS.');
}

/* ===== 3. MIXING AUDIO (VO + BGM LO-FI + SFX KOMEDI V42.0) ===== */
function pilihBgmSkalaDariJudul(judul, seedNum) {
  const q = (judul || '').toLowerCase();
  if (/horor|hantu|setan|kuburan|angker|pocong|kuntilanak|misteri/.test(q)) {
    return { notes: [146.83, 174.61, 220.00, 261.63], tempo: 0.85, lp: 780 };
  }
  if (/cinta|gebetan|pacar|mantan|galau|baper|rindu/.test(q)) {
    return { notes: [246.94, 293.66, 369.99, 440.00], tempo: 0.92, lp: 880 };
  }
  const pool = [
    { notes: [261.63, 329.63, 392.00, 493.88], tempo: 1.15, lp: 980 },
    { notes: [293.66, 369.99, 440.00, 554.37], tempo: 1.25, lp: 1100 }
  ];
  return pool[seedNum % pool.length];
}

function mixAudioStorytime(voPath, sfxEvents, totalLenSec, seedNum, outWavPath, judulVideo) {
  const bgmTemp = 'bgm_temp.wav';
  const sfxTemp = 'sfx_temp.wav';

  const bgmSpec = pilihBgmSkalaDariJudul(judulVideo, seedNum);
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

  const activeTr = (sfxEvents || []).slice(0, 18);
  if (activeTr.length > 0) {
    const inputs = [`-f lavfi -i "anullsrc=r=44100:cl=stereo:d=${totalLenSec}"`];
    const filters = [];
    activeTr.forEach((tr, idx) => {
      const delayMs = Math.max(0, Math.round(tr.t * 1000));
      if (tr.type === 'cekrek') {
        inputs.push(`-f lavfi -i "anoisesrc=color=white:duration=0.12:amplitude=0.7"`);
        filters.push(`[${idx + 1}:a]bandpass=f=2200:width_type=h:w=1500,afade=t=out:st=0.02:d=0.09,volume=0.9,adelay=${delayMs}|${delayMs}[s${idx}]`);
      } else if (tr.type === 'vine_boom') {
        inputs.push(`-f lavfi -i "sine=frequency=65:duration=0.45"`);
        filters.push(`[${idx + 1}:a]afade=t=in:ss=0:d=0.01,afade=t=out:st=0.08:d=0.35,volume=0.55,adelay=${delayMs}|${delayMs}[s${idx}]`);
      } else if (tr.type === 'slap') {
        inputs.push(`-f lavfi -i "anoisesrc=color=pink:duration=0.16:amplitude=0.8"`);
        filters.push(`[${idx + 1}:a]bandpass=f=1100:width_type=h:w=1200,afade=t=out:st=0.02:d=0.12,volume=0.85,adelay=${delayMs}|${delayMs}[s${idx}]`);
      } else {
        inputs.push(`-f lavfi -i "sine=frequency=580:duration=0.07"`);
        filters.push(`[${idx + 1}:a]afade=t=out:st=0.01:d=0.05,volume=0.18,adelay=${delayMs}|${delayMs}[s${idx}]`);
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
    `-filter_complex "[0:a]apad=whole_dur=${totalLenSec},volume=1.30[vo];[1:a]volume=0.85[bgm];[2:a]volume=1.05[sfx];[vo][bgm][sfx]amix=inputs=3:normalize=0,alimiter=limit=0.96[final]" ` +
    `-map "[final]" -t ${totalLenSec} -ar 44100 -ac 2 "${outWavPath}"`,
    { stdio: 'pipe' }
  );
}

/* ===== 4. SERVER LOKAL & TELEGRAM SENDER ===== */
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
  console.log('Mengirim hasil video Storytime V42.0 ke Telegram...');
  const caption = `🎬 *STORYTIME ENGINE V42.0 SELESAI!*\n\n📍 *Judul:*\n${data.title}\n\n📝 *Deskripsi:*\n${data.desc}\n\n🏷️ *Tags:*\n${data.tags}`;

  try {
    const form = new FormData();
    form.append('chat_id', TELEGRAM_CHAT_ID);
    form.append('caption', caption.slice(0, 1024));
    form.append('parse_mode', 'Markdown');
    form.append('video', new Blob([fs.readFileSync(videoPath)], { type: 'video/mp4' }), 'storytime_v42.mp4');

    const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendVideo`, { method: 'POST', body: form });
    const json = await res.json();
    if (!json.ok) console.error('Gagal kirim video Telegram:', json);
    else console.log('Sukses kirim video ke Telegram!');
  } catch (e) {
    console.error('Error kirim video Telegram:', e.message);
  }
}

/* ===== 5. PROSES UTAMA ===== */
(async () => {
  try {
    const dim = getDimensi(UKURAN);
    const ttsInfo = getBahasaConfig(BAHASA);
    const { jamWib, targetJamRamai } = deteksiPrimeTimeHariIni();

    console.log(`=== MEMULAI PRODUKSI STORYTIME V42.0 (${UKURAN} | ${BAHASA} | ${dim.width}x${dim.height}) ===`);
    if (jamWib > targetJamRamai) {
      await kirimPesanTelegram(`⚠️ *STATUS: ANTREAN GESER*\n\nKamu membuat video storytime pukul ${jamWib}:00 WIB (melewati jam ramai ${targetJamRamai}:00 WIB).\nSistem memproses video dan menjadwalkan ke slot prime time berikutnya!`);
    } else {
      await kirimPesanTelegram(`🔔 *MEMASAK STORYTIME V42.0*\n\nJudul: *${JUDUL}*\nMerakit naskah komedi & menyiapkan karakter...`);
    }

    console.log('1. Menyusun naskah komedi storytime via Gemini...');
    const storyData = await buatNaskahStorytime(dim, ttsInfo);
    storyData.audioUrl = 'vo.mp3';

    console.log('2. Membuat suara Voice Over (Judul + Naskah)...');
    await buatAudioVO(storyData, 'vo.mp3', ttsInfo);

    await kirimPesanTelegram(`✅ *Naskah & VO selesai!* Sekarang melakukan Word-Level Forced Alignment 1:1 & merender animasi 2D...`);

    console.log('3. Merakit index.html dari template.html (V42.0)...');
    let tpl = fs.readFileSync('template.html', 'utf8');
    const safeTitle = storyData.title.replace(/"/g, '&quot;');
    const safeJson = JSON.stringify(storyData).replace(/<\/script>/gi, '<\\/script>');

    tpl = tpl.replace('__TITLE__', () => safeTitle)
             .replace('__ASPECT__', () => dim.aspect)
             .replace('__STORY_DATA_JSON__', () => safeJson);

    fs.writeFileSync('index.html', tpl, 'utf8');

    console.log('4. Menjalankan Chromium Headless & merekam frame animasi V42.0...');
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
      await page.waitForFunction(() => window.__V42_READY__ === true, { timeout: 90000 });
    } catch (e) {
      try { await browser.close(); } catch (_) {}
      try { server.close(); } catch (_) {}
      if (pageErrors.length > 0) throw new Error('Template V42 error di browser: ' + pageErrors.slice(0, 3).join(' | '));
      throw e;
    }

    const totalLenSec = await page.evaluate(() => window.__V42_TOTAL_DURATION__);
    const sfxEvents = await page.evaluate(() => window.__V42_SFX_EVENTS__ || []);
    const fps = 30;
    const totalFrames = Math.ceil(totalLenSec * fps);

    console.log(`Total durasi: ${totalLenSec.toFixed(2)} detik (${totalFrames} frame pada ${fps}fps)...`);
    fs.rmSync('frames', { recursive: true, force: true });
    fs.mkdirSync('frames', { recursive: true });

    for (let f = 0; f < totalFrames; f++) {
      const tSec = f / fps;
      await page.evaluate((t) => window.__renderV42At(t), tSec);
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

    console.log('5. Menggabungkan BGM + SFX Komedi + VO & merender MP4 final...');
    const seedNum = Array.from(storyData.title).reduce((a, c) => a + c.charCodeAt(0), 0);
    mixAudioStorytime('vo.mp3', sfxEvents, totalLenSec, seedNum, 'mixed_audio.wav', storyData.title);

    execSync(
      `ffmpeg -y -framerate ${fps} -i frames/f_%05d.jpg -i mixed_audio.wav ` +
      `-vf "scale=${dim.width}:${dim.height}:flags=lanczos,setsar=1" ` +
      `-c:v libx264 -preset fast -crf 18 -pix_fmt yuv420p -c:a aac -b:a 192k -shortest output_final.mp4`,
      { stdio: 'inherit' }
    );

    console.log('6. Mengirim hasil video ke Telegram...');
    await kirimVideoTelegram('output_final.mp4', storyData);

    console.log('=== SEMUA PROSES STORYTIME V42.0 SELESAI 100%! ===');
  } catch (err) {
    console.error('TERJADI ERROR:', err);
    await kirimPesanTelegram(`❌ *GAGAL RENDER STORYTIME V42.0!*\n\nError: \`${err.message}\``);
    process.exit(1);
  }
})();
