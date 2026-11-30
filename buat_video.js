/* ===== FILE 1: buat_video.js (RUMAH KOSONG — ORCHESTRATOR TAHAP 1-6 + GENERATOR KODE SECUKUPNYA) ===== */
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
const PAUSE_BETWEEN_PARTS = 0.34;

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
  if (u === '16:9') return { width: 1280, height: 720, aspect: '16/9' };
  if (u === '1:1')  return { width: 1080, height: 1080, aspect: '1/1' };
  if (u === '4:5')  return { width: 1080, height: 1350, aspect: '4/5' };
  return { width: 720, height: 1280, aspect: '9/16' };
}

function getBahasaConfig(bahasa) {
  const b = (bahasa || 'indonesia').toLowerCase().trim();
  if (b.includes('inggris') || b.includes('english') || b === 'en') return { langCode: 'en-US', gttsLang: 'en', edgeVoice: 'en-US-AndrewMultilingualNeural' };
  if (b.includes('jepang') || b.includes('japan') || b === 'ja') return { langCode: 'ja-JP', gttsLang: 'ja', edgeVoice: 'ja-JP-KeitaNeural' };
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
          signal: AbortSignal.timeout(85000),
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

/* ===== TAHAP 2: TULIS NASKAH STORYTELLING SANTAI & MENJIWAI ===== */
async function tahap2NulisNaskah(ttsInfo) {
  const prompt = `Kamu adalah pendongeng sejarah (storyteller) YouTube dengan pembawaan SANTAI, RILEKS, HANGAT, dan MENJIWAI seperti manusia asli bercerita.
Judul Sejarah: "${JUDUL}"
Bahasa: ${BAHASA} (${ttsInfo.langCode})

Tulis naskah VO cerita sejarah lengkap terbagi menjadi 9 bagian berurutan khusus membahas "${JUDUL}".
ATURAN GAYA BICARA:
- Sisipkan tanda koma (',') dan elipsis ('...') secara alami agar intonasi narator terdengar santai, mengambil napas, dan tidak terburu-buru.
- DILARANG memasukkan iklan/CTA "cek link di bio" atau promosi tools apa pun.
- Panjang tiap bagian 8-12 kata. Tandai 1-2 kata penting dengan *kata*.

ATURAN PENENTUAN VISUAL TIAP BAGIAN ("sceneMode"):
- "char_talk": Karakter utama berbicara santai ke penonton (untuk hook pembuka & refleksi).
- "full_broll": Gunakan HANYA jika kalimat VO menyebut 2 objek/benda fisik konkret yang bisa digambarkan jadi 2 kartu ikon HD.
- "bg_drama": Gunakan untuk semua kejadian/peristiwa besar atau aksi non-benda (seperti: gunung meletus, pertempuran/ledakan, kota runtuh, kerumunan protes, badai/tsunami, pasukan menyerbu) — pada mode ini kotak B-Roll ditiadakan dan kejadian itu langsung dianimasikan bergerak hidup seperti film di background!

KELUARKAN HANYA JSON MURNI:
{
  "videoTitle": "Judul video sejarah YouTube menarik",
  "videoDesc": "Deskripsi singkat sejarah 2 kalimat",
  "videoTags": "#sejarah #faktasejarah #ceritasejarah #storytelling #youtube",
  "sources": ["Catatan Sejarah Utama", "Arsip & Literatur Sejarah"],
  "parts": [
    {"part": 0, "role": "hook",  "sceneMode": "char_talk",  "vo": "Kalimat pembuka sejarah 8-12 kata..."},
    {"part": 1, "role": "story", "sceneMode": "full_broll", "vo": "Kalimat dengan 2 benda konkret 8-12 kata."},
    {"part": 2, "role": "story", "sceneMode": "bg_drama",   "vo": "Kalimat kejadian dramatis non-benda 8-12 kata."},
    {"part": 3, "role": "story", "sceneMode": "full_broll", "vo": "Kalimat dengan 2 benda konkret 8-12 kata."},
    {"part": 4, "role": "story", "sceneMode": "bg_drama",   "vo": "Kalimat kejadian puncak non-benda 8-12 kata."},
    {"part": 5, "role": "story", "sceneMode": "bg_drama",   "vo": "Kalimat perubahan besar non-benda 8-12 kata."},
    {"part": 6, "role": "story", "sceneMode": "full_broll", "vo": "Kalimat bukti peninggalan konkret 8-12 kata."},
    {"part": 7, "role": "moral", "sceneMode": "char_talk",  "vo": "Kalimat refleksi sejarah 8-12 kata."},
    {"part": 8, "role": "outro", "sceneMode": "outro",      "vo": "Pertanyaan penutup singkat untuk komentar penonton?"}
  ]
}`;

  const hasil = await panggilGeminiJSON(prompt, 'Tahap 2 - Tulis Naskah Storytelling');
  if (!hasil || !Array.isArray(hasil.parts) || hasil.parts.length < 7) {
    throw new Error('Naskah Tahap 2 tidak lengkap.');
  }
  return hasil;
}

/* ===== TAHAP 3 & 4: GENERATE KODE FILM BACKGROUND & ASET SECUKUPNYA SESUAI NASKAH VO ===== */
async function unduhIkonTwemoji(unicodeHex) {
  const clean = String(unicodeHex || '').toLowerCase().replace(/^u\+/, '').replace(/-fe0f/g, '').trim();
  if (!/^[0-9a-f]{4,5}$/.test(clean)) return '';
  for (const url of [
    `https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/svg/${clean}.svg`,
    `https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/svg/${clean}.svg`
  ]) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(7000) });
      if (res.ok) {
        const txt = await res.text();
        if (txt.includes('<svg')) return txt;
      }
    } catch (e) {}
  }
  return '';
}

async function tahap3Dan4BangkitkanKodeAdeganSecukupnya(naskah, dim) {
  const daftarNaskah = naskah.parts.map(p =>
    `Part ${p.part} [mode: ${p.sceneMode}]: "${p.vo}"`
  ).join('\n');

  const prompt = `Kamu adalah Director of Photography & Canvas 2D Animator khusus untuk 1 video sejarah ini saja.
Judul Video: "${JUDUL}"
Ukuran Kanvas: ${dim.width}x${dim.height}

PRINSIP UTAMA:
Jangan masukkan kode atau aset yang tidak dipakai! Bangkitkan HANYA kode latar dan aset B-Roll yang benar-benar sesuai dengan isi kalimat VO di bawah ini:
${daftarNaskah}

ATURAN WAJIB UNTUK BACKGROUND SEPERTI FILM ("bgCanvasCode"):
DILARANG membuat background polos atau hanya 1 lingkaran! Untuk SETIAP Part (dan cover), tulis kode JavaScript Canvas 2D murni (15-35 baris, menggunakan variabel ctx, W, H, tm, dt) yang menggambar ADENGAN FILM LENGKAP BERLAPIS & BERGERAK NYATA sesuai kejadian non-benda di kalimat VO:
- Contoh 1 (Gunung meletus / ledakan): gambar langit gelap berasap dengan gradasi merah-oranye, siluet gunung berapi besar di tengah bawah, puncak kawah membara, kilatan ledakan ("duar") yang membesar seiring waktu dt (menggunakan Math.min(1, dt/1.2)), bola lava pijar melompat ke udara membentuk parabola, gelombang kejut (shockwave ring) melebar, gumpalan asap tebal mengepul naik, serta efek getaran layar (ctx.translate) saat ledakan terjadi!
- Contoh 2 (Pertempuran / pasukan menyerbu / kota jatuh): gambar langit malam merah membara, siluet gedung/benteng kota yang hancur berasap di cakrawala, kilatan meriam/bom menyala di kejauhan, sorot lampu pencarian (searchlight) bergerak menyapu langit, hujan percikan api & abu beterbangan tertiup angin, serta siluet pasukan/pesawat melintas!
- Contoh 3 (Lautan / badai / samudera): gambar langit badai berlapis awan bergerak, ombak laut bertumpuk-tumpuk yang bergelombang naik-turun menggunakan Math.sin(tm*3 + x), kilat petir menyambar sesekali, dan siluet kapal bergoyang di atas ombak!
- Contoh 4 (Damai / refleksi / outro): gambar langit senja/malam sinematik dengan cahaya aurora/sinar matahari menembus awan, siluet monumen/kota tenang, dan partikel cahaya emas melayang perlahan.

TUGASMU:
1. Untuk Sampul ("cover"):
   - "kicker": label atas sampul (misal: "KISAH SEJARAH")
   - "t1", "t2": judul besar 2 baris (maks 2-3 kata per baris)
   - "watch": teks tombol ajakan tonton
   - "coverCanvasCode": kode JS Canvas 2D (15-25 baris, memakai ctx, W, H, tm, dt) yang menggambar latar sampul sinematik bergerak sesuai "${JUDUL}".
   - "st1Label", "st1Unicode", "st2Label", "st2Unicode": 2 ikon Twemoji yang cocok dengan judul.
2. Untuk SETIAP Part (0 sampai ${naskah.parts.length - 1}):
   - Buat "bgCanvasCode": kode JS Canvas 2D (15-35 baris, memakai ctx, W, H, tm, dt) yang menggambarkan **kejadian nyata kalimat VO pada part tersebut** secara hidup seperti adegan film! Pastikan sintaks JS valid 100% dan tidak error saat dijalankan.
   - Jika part tersebut memakai mode "full_broll": isi "broll" dengan 2 objek fisik konkret yang BENAR-BENAR disebut di VO part itu ("obj1Label", "obj1Unicode", "obj2Label", "obj2Unicode", "kicker", "title", "sub"). Pastikan "obj1Label" dan "obj2Label" 100% cocok dengan "obj1Unicode" dan "obj2Unicode" dan tidak kembar! Jika bukan "full_broll", isi "broll": null.

KELUARKAN HANYA JSON MURNI:
{
  "palette": {"accent": "#38bdf8", "accent2": "#facc15", "text": "#ffffff"},
  "srcLabel": "Sumber Sejarah",
  "cover": {
    "kicker": "KISAH SEJARAH",
    "t1": "BARIS SATU",
    "t2": "BARIS DUA",
    "watch": "SIMAK SEJARAHNYA",
    "coverCanvasCode": "const g=ctx.createLinearGradient(0,0,0,H);g.addColorStop(0,'#0f172a');g.addColorStop(1,'#7f1d1d');ctx.fillStyle=g;ctx.fillRect(0,0,W,H);",
    "st1Label": "OBJEK 1",
    "st1Unicode": "1f3db",
    "st2Label": "OBJEK 2",
    "st2Unicode": "1f4dc"
  },
  "scenes": [
    {
      "part": 0,
      "bgCanvasCode": "const g=ctx.createLinearGradient(0,0,0,H);g.addColorStop(0,'#090d16');g.addColorStop(1,'#1e293b');ctx.fillStyle=g;ctx.fillRect(0,0,W,H);",
      "broll": null
    }
  ]
}`;

  const hasil = await panggilGeminiJSON(prompt, 'Tahap 3 & 4 - Generate Kode Film Background & Aset Secukupnya');

  const cover = hasil.cover || {};
  cover.sticker1 = await unduhIkonTwemoji(cover.st1Unicode);
  cover.sticker2 = await unduhIkonTwemoji(cover.st2Unicode);

  const usedUnicodes = new Set();
  if (Array.isArray(hasil.scenes)) {
    for (const sc of hasil.scenes) {
      if (sc && sc.broll) {
        let u1 = String(sc.broll.obj1Unicode || '1f4dc').toLowerCase();
        let u2 = String(sc.broll.obj2Unicode || '1f3db').toLowerCase();
        if (usedUnicodes.has(u1)) u1 = '1f5fa';
        usedUnicodes.add(u1);
        if (usedUnicodes.has(u2) || u2 === u1) u2 = '23f3';
        usedUnicodes.add(u2);

        sc.broll.svg1 = await unduhIkonTwemoji(u1);
        sc.broll.svg2 = await unduhIkonTwemoji(u2);
      }
    }
  }

  return hasil;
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
        const errTxt = await res.text().catch(() => '');
        console.warn(`[ElevenLabs] HTTP ${res.status}: ${errTxt.slice(0, 120)}`);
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

  // 'auto' akan menguji mesin suara di bagian 1 lalu MENGUNCI 1 mesin suara tersebut untuk seluruh 9 bagian!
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
      // 1. Jika ada ELEVENLABS_API_KEY, uji dulu di bagian 1. Jika valid -> kunci ke ElevenLabs untuk semua bagian.
      if (ELEVENLABS_API_KEY) {
        if (await rekamDenganElevenLabs(cleanText, partMp3)) {
          generated = true;
          lockedEngine = 'elevenlabs';
          console.log('[VO] Mesin suara dikunci ke ElevenLabs untuk seluruh video.');
        } else {
          console.warn('[VO] ElevenLabs gagal/kuota habis di bagian 1, beralih ke suara tunggal cadangan...');
        }
      }

      // 2. Jika belum berhasil, uji Edge-TTS. Jika berhasil -> kunci ke Edge-TTS untuk semua bagian.
      if (!generated) {
        for (let attempt = 1; attempt <= 2; attempt++) {
          if (rekamDenganEdgeTts(partTxt, partMp3, partVtt, ttsInfo.edgeVoice)) {
            generated = true;
            lockedEngine = 'edge';
            console.log(`[VO] Mesin suara dikunci ke Edge-TTS (${ttsInfo.edgeVoice}) untuk seluruh video.`);
            break;
          }
          await tunggu(900);
        }
      }

      // 3. Jika Edge-TTS juga diblokir IP server, kunci seluruh video ke 1 suara Google TTS (tl=id) dari awal sampai akhir!
      if (!generated) {
        console.warn(`[VO] Mengunci seluruh video ke 1 suara Google TTS (${ttsInfo.gttsLang})...`);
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

/* ===== BACKSOUND RILEKS + SFX TRANSISI ===== */
function mixAudioWithBgmAndSfx(voPath, sceneTimes, totalLenSec, outWavPath) {
  const bgmTemp = 'bgm_temp.wav';
  const sfxTemp = 'sfx_temp.wav';
  const chords = [
    [261.63, 329.63, 392.00, 493.88],
    [220.00, 261.63, 329.63, 392.00],
    [174.61, 220.00, 261.63, 329.63],
    [196.00, 246.94, 293.66, 329.63]
  ];
  const barDur = 2.4;
  const numBars = Math.ceil(totalLenSec / barDur);
  fs.rmSync('bgm_bars', { recursive: true, force: true });
  fs.mkdirSync('bgm_bars', { recursive: true });

  for (let b = 0; b < 4; b++) {
    const ch = chords[b];
    const barFile = path.join('bgm_bars', `bar_${b}.wav`);
    execSync(
      `ffmpeg -y -f lavfi -i "aevalsrc='0.28*sin(2*PI*${ch[0]}*t)':s=44100:d=${barDur}" ` +
      `-f lavfi -i "aevalsrc='0.24*sin(2*PI*${ch[1]}*t)':s=44100:d=${barDur}" ` +
      `-f lavfi -i "aevalsrc='0.22*sin(2*PI*${ch[2]}*t)':s=44100:d=${barDur}" ` +
      `-f lavfi -i "aevalsrc='0.20*sin(2*PI*${ch[3]}*t)':s=44100:d=${barDur}" ` +
      `-filter_complex "[0:a]afade=t=in:ss=0:d=0.2,afade=t=out:st=${barDur - 0.35}:d=0.35[n0];` +
      `[1:a]adelay=140|140,afade=t=in:ss=0.14:d=0.2,afade=t=out:st=${barDur - 0.35}:d=0.35[n1];` +
      `[2:a]adelay=280|280,afade=t=in:ss=0.28:d=0.2,afade=t=out:st=${barDur - 0.35}:d=0.35[n2];` +
      `[3:a]adelay=420|420,afade=t=in:ss=0.42:d=0.2,afade=t=out:st=${barDur - 0.35}:d=0.35[n3];` +
      `[n0][n1][n2][n3]amix=inputs=4:normalize=0,lowpass=f=1100,aecho=0.7:0.6:300:0.3,volume=0.22[out]" ` +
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
      inputs.push(`-f lavfi -i "anoisesrc=color=pink:duration=0.32:amplitude=0.48"`);
      inputs.push(`-f lavfi -i "sine=frequency=523.25:duration=0.32"`);
      const nIdx = idx * 2 + 1, cIdx = idx * 2 + 2;
      filters.push(
        `[${nIdx}:a]bandpass=f=680:width_type=h:w=620,afade=t=in:ss=0:d=0.07,afade=t=out:st=0.14:d=0.18,volume=0.72[w${idx}];` +
        `[${cIdx}:a]afade=t=in:ss=0:d=0.02,afade=t=out:st=0.08:d=0.24,volume=0.09[c${idx}];` +
        `[w${idx}][c${idx}]amix=inputs=2:normalize=0,adelay=${delayMs}|${delayMs}[s${idx}]`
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
    `-filter_complex "[0:a]adelay=${voDelayMs}|${voDelayMs},apad=whole_dur=${totalLenSec},volume=1.35[vo];[1:a]volume=0.95[bgm];[2:a]volume=1.0[sfx];[vo][bgm][sfx]amix=inputs=3:normalize=0,alimiter=limit=0.96[final]" ` +
    `-map "[final]" -t ${totalLenSec} -ar 44100 -ac 2 "${outWavPath}"`,
    { stdio: 'pipe' }
  );
}

/* ===== SERVER LOKAL, TELEGRAM & YOUTUBE ===== */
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
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) return;
  const caption = `🎬 VIDEO SEJARAH SELESAI DIRENDER!\n\n📍 Judul: ${bersihkanMarkdown(data.title)}\n📝 ${bersihkanMarkdown(data.desc)}\n🏷️ ${bersihkanMarkdown(data.tags)}`;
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

    await kirimPesanTelegram(`🔔 TAHAP 1 — Perintah diterima: ${JUDUL}\n✍️ Tahap 2-4 — Merakit naskah & adegan film khusus sesuai isi VO...`);

    const naskah = await tahap2NulisNaskah(ttsInfo);
    const paketAdegan = await tahap3Dan4BangkitkanKodeAdeganSecukupnya(naskah, dim);

    const mapScene = new Map();
    if (Array.isArray(paketAdegan.scenes)) {
      paketAdegan.scenes.forEach(s => { if (typeof s.part === 'number') mapScene.set(s.part, s); });
    }

    const cleanParts = naskah.parts.filter(p => (p.role || '').toLowerCase() !== 'cta');
    const transTypes = ['curtain_wipe', 'iris_zoom', 'flash_slide', 'curtain_wipe'];
    const cover = paketAdegan.cover || {};

    const lines = cleanParts.map((p, idx) => {
      const role = p.role || 'story';
      const mode = role === 'outro' ? 'outro' : (p.sceneMode || 'char_talk');
      const sc = role === 'outro' ? 'end' : (mode === 'char_talk' ? 'char_talk' : (mode === 'bg_drama' ? 'bg_drama' : `b${idx}`));
      const gen = mapScene.get(p.part) || {};
      const br = (mode === 'full_broll' && gen.broll) ? gen.broll : null;

      return [
        sc,
        'n',
        String(p.vo || '').trim(),
        transTypes[idx % transTypes.length],
        {
          brollType: br ? 'full_broll' : '',
          bgCanvasCode: gen.bgCanvasCode || cover.coverCanvasCode || '',
          kicker: br ? (br.kicker || '') : '',
          title: br ? (br.title || '') : '',
          sub: br ? (br.sub || '') : '',
          badge1: br ? (br.obj1Label || '') : '',
          badge2: br ? (br.obj2Label || '') : '',
          svg1: br ? (br.svg1 || '') : '',
          svg2: br ? (br.svg2 || '') : ''
        }
      ];
    });

    let title = String(naskah.videoTitle || JUDUL).trim();
    let tags = String(naskah.videoTags || '#sejarah #faktasejarah #ceritasejarah #youtube').trim();
    if (dim.aspect === '9/16') {
      if (!title.toLowerCase().includes('#shorts')) title += ' #Shorts';
      if (!tags.toLowerCase().includes('#shorts')) tags += ' #Shorts';
    }

    const videoData = {
      title,
      desc: String(naskah.videoDesc || title).trim(),
      tags,
      src: Array.isArray(naskah.sources) && naskah.sources.length ? naskah.sources : [JUDUL, 'Arsip Sejarah'],
      palette: Object.assign({ accent: '#38bdf8', accent2: '#facc15', text: '#ffffff' }, paketAdegan.palette || {}),
      tx: {
        kicker: cover.kicker || 'KISAH SEJARAH',
        t1: cover.t1 || '',
        t2: cover.t2 || '',
        watch: cover.watch || 'SIMAK SEJARAHNYA',
        src: paketAdegan.srcLabel || 'Sumber Sejarah'
      },
      coverCanvasCode: cover.coverCanvasCode || '',
      sticker1: cover.sticker1 || '',
      sticker2: cover.sticker2 || '',
      lines,
      watermark: WATERMARK_HANDLE,
      width: dim.width,
      height: dim.height,
      coverHold: COVER_HOLD_SEC,
      audioUrl: 'vo.mp3',
      charUrl: cariFileKarakter()
    };

    videoData.lineTimings = await buatAudioPerBagianPresisi(videoData.lines, 'vo.mp3', ttsInfo);

    // Tulis file job terpisah (rumah kosong template.html tetap utuh & bersih!)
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
