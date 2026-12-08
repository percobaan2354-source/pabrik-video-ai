const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const GEMINI_API_KEY   = (process.env.GEMINI_API_KEY || '').trim();
const TELEGRAM_TOKEN   = (process.env.TELEGRAM_TOKEN || '').trim();
const TELEGRAM_CHAT_ID = (process.env.TELEGRAM_CHAT_ID || '').trim();
const RAW_INPUT_URL    = (process.env.INPUT_URL || '').trim();
const RAW_INPUT_FONT   = (process.env.INPUT_FONT || '').trim();
const YOUTUBE_COOKIES  = (process.env.YOUTUBE_COOKIES || '').trim();
const RULES_IMAGE_URL  = (process.env.RULES_IMAGE_URL || '').trim();

// Konfigurasi katalog font yang terpasang di server Ubuntu
const KATALOG_FONT = {
  montserrat: { label: 'Montserrat (Viral Bold)', fontName: 'Montserrat', fontSize: 66, outline: 6, spacing: 1 },
  anton:      { label: 'Anton (Tegas Tinggi)',    fontName: 'Anton',      fontSize: 78, outline: 6, spacing: 2 },
  poppins:    { label: 'Poppins (Modern Clean)',  fontName: 'Poppins',    fontSize: 64, outline: 6, spacing: 1 },
  comic:      { label: 'Comic Neue (Santai)',     fontName: 'Comic Neue', fontSize: 68, outline: 6, spacing: 1 },
  roboto:     { label: 'Roboto (Podcast Tajam)',  fontName: 'Roboto',     fontSize: 66, outline: 6, spacing: 1 },
  dejavu:     { label: 'DejaVu Sans (Klasik)',    fontName: 'DejaVu Sans',fontSize: 64, outline: 6, spacing: 0 }
};

// Parsing input URL & Font (mendukung format "@bot /clip montserrat https://youtu.be/xxx", "https://youtu.be/xxx | anton", atau INPUT_FONT)
function parseInputUrlDanFont(rawUrl, rawFont) {
  let urlBersih = (rawUrl || '')
    .replace(/^@[a-zA-Z0-9_]+\s+/i, '')
    .replace(/^\/clip\s+/i, '')
    .trim();
  let fontTerpilih = (rawFont || '').toLowerCase();

  // Cek format "FONT https://youtu.be/xxx" (dari tombol switch_inline_query_current_chat)
  const matchDepan = urlBersih.match(/^([a-zA-Z]+)\s+(https?:\/\/.+)$/i);
  if (matchDepan && KATALOG_FONT[matchDepan[1].toLowerCase()]) {
    fontTerpilih = matchDepan[1].toLowerCase();
    urlBersih = matchDepan[2].trim();
  } else if (urlBersih.includes('|')) {
    const bagian = urlBersih.split('|').map(s => s.trim());
    urlBersih = bagian[0];
    if (bagian[1]) fontTerpilih = bagian[1].toLowerCase();
  } else {
    const matchBelakang = urlBersih.match(/\s+(?:font[:=]\s*)?([a-zA-Z]+)$/i);
    if (matchBelakang && KATALOG_FONT[matchBelakang[1].toLowerCase()]) {
      fontTerpilih = matchBelakang[1].toLowerCase();
      urlBersih = urlBersih.replace(matchBelakang[0], '').trim();
    }
  }

  // Pencocokan fleksibel (misal user ketik "montserrat bold" tetap masuk ke "montserrat")
  const kunciCocok = Object.keys(KATALOG_FONT).find(k => fontTerpilih.includes(k)) || 'montserrat';
  return {
    videoUrl: urlBersih,
    fontKey: kunciCocok,
    fontConfig: KATALOG_FONT[kunciCocok]
  };
}

async function kirimPesan(teks, replyMarkup = null, targetChatId = TELEGRAM_CHAT_ID) {
  if (!TELEGRAM_TOKEN || !targetChatId) return;
  try {
    const payload = {
      chat_id: targetChatId,
      text: teks.slice(0, 4000)
    };
    if (replyMarkup) payload.reply_markup = replyMarkup;

    await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  } catch (e) {
    console.log('Gagal kirim pesan:', e.message);
  }
}

async function kirimVideo(filePath, caption, targetChatId = TELEGRAM_CHAT_ID) {
  const url = `https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendVideo`;
  const form = new FormData();
  const blob = new Blob([fs.readFileSync(filePath)], { type: 'video/mp4' });
  form.append('chat_id', targetChatId);
  form.append('video', blob, path.basename(filePath));
  form.append('caption', caption.slice(0, 1000));
  form.append('supports_streaming', 'true');

  const res = await fetch(url, { method: 'POST', body: form });
  const json = await res.json();
  if (!json.ok) throw new Error('Gagal kirim video: ' + JSON.stringify(json));
}

// Helper untuk mendapatkan URL download file dari Telegram berdasarkan file_id
async function dapatkanUrlFileTelegram(fileId) {
  const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/getFile?file_id=${fileId}`);
  const json = await res.json();
  if (!json.ok || !json.result || !json.result.file_path) {
    throw new Error('Gagal mengambil info file dari Telegram (pastikan ukuran file video maksimal 20MB): ' + JSON.stringify(json));
  }
  return `https://api.telegram.org/file/bot${TELEGRAM_TOKEN}/${json.result.file_path}`;
}

async function unduhFileLangsung(fileUrl, outputPath) {
  const res = await fetch(fileUrl);
  if (!res.ok) throw new Error(`Gagal mengunduh file (${res.status} ${res.statusText})`);
  const arrayBuffer = await res.arrayBuffer();
  fs.writeFileSync(outputPath, Buffer.from(arrayBuffer));
}

function bersihkanSubtitleVTT(vttText) {
  const lines = vttText.split('\n');
  const hasil = [];
  let waktuAktif = '';
  let teksSebelumnya = '';

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('WEBVTT') || line.startsWith('Kind:') || line.startsWith('Language:')) continue;
    if (line.includes('-->')) {
      waktuAktif = line.split('-->')[0].trim().split('.')[0];
      continue;
    }
    const bersih = line.replace(/<[^>]+>/g, '').trim();
    if (bersih && bersih !== teksSebelumnya) {
      hasil.push(`[${waktuAktif}] ${bersih}`);
      teksSebelumnya = bersih;
    }
  }
  return hasil.join('\n').slice(0, 28000);
}

function waktuKeDetik(ts) {
  const bersih = ts.trim().split(' ')[0].replace(',', '.');
  const bagian = bersih.split(':');
  if (bagian.length === 3) {
    return parseInt(bagian[0], 10) * 3600 + parseInt(bagian[1], 10) * 60 + parseFloat(bagian[2]);
  }
  if (bagian.length === 2) {
    return parseInt(bagian[0], 10) * 60 + parseFloat(bagian[1]);
  }
  return parseFloat(bagian[0]) || 0;
}

function detikKeAss(totalDetik) {
  const d = Math.max(0, totalDetik);
  const jam = Math.floor(d / 3600);
  const menit = Math.floor((d % 3600) / 60);
  const detik = Math.floor(d % 60);
  const centi = Math.round((d - Math.floor(d)) * 100);
  if (centi >= 100) {
    return detikKeAss(Math.floor(d) + 1);
  }
  return `${jam}:${String(menit).padStart(2, '0')}:${String(detik).padStart(2, '0')}.${String(centi).padStart(2, '0')}`;
}

function detikKeHHMMSS(totalDetik) {
  const d = Math.max(0, Math.floor(totalDetik));
  const jam = Math.floor(d / 3600);
  const menit = Math.floor((d % 3600) / 60);
  const detik = d % 60;
  return `${String(jam).padStart(2, '0')}:${String(menit).padStart(2, '0')}:${String(detik).padStart(2, '0')}`;
}

// FITUR BARU: Ekstrak dan pahami aturan campaign dari screenshot rules via Gemini Vision
async function ekstrakRulesDariGambar(imageUrl) {
  if (!imageUrl) return null;

  const imgRes = await fetch(imageUrl);
  const arrayBuffer = await imgRes.arrayBuffer();
  const base64Image = Buffer.from(arrayBuffer).toString('base64');
  const mimeType = imgRes.headers.get('content-type') || 'image/jpeg';

  const prompt = `Kamu adalah Quality Control (QC) Campaign Clipper yang sangat teliti.
Baca seluruh teks aturan (rules) pada gambar screenshot campaign ini.
Ekstrak semua syarat, larangan, ketentuan durasi, ketentuan audio/musik, teks/subtitle, watermark/logo, dan hashtag wajib menjadi JSON terstruktur.

ATURAN EKSTRAKSI:
- Jika durasi tidak disebutkan secara spesifik, gunakan default min_durasi_detik: 30 dan max_durasi_detik: 55.
- Jika musik/backsound dilarang (misal "no BGM", "suara asli saja", "original audio"), set "boleh_tambah_bgm": false. Jika tidak dilarang, set true.
- Jika teks atas/hook dilarang (misal "no text overlay", "clean video"), set "boleh_hook_banner": false. Jika tidak dilarang, set true.
- Jika subtitle dilarang, set "wajib_subtitle": false. Default true.

Keluarkan HANYA JSON murni dengan format berikut:
{
  "min_durasi_detik": 30,
  "max_durasi_detik": 55,
  "larangan_topik_atau_kata": ["daftar topik/kata/elemen yang dilarang, kosongkan jika tidak ada"],
  "wajib_topik_atau_kata": ["daftar poin/tema yang wajib dibahas, kosongkan jika tidak ada"],
  "boleh_tambah_bgm": true,
  "boleh_hook_banner": true,
  "wajib_subtitle": true,
  "hashtag_wajib": ["#contoh1"],
  "mention_wajib": ["@akun"],
  "ringkasan_rules_ketat": "Tulis ulang seluruh aturan penting dalam bentuk poin-poin tegas untuk editor dan QC video."
}`;

  const models = ['gemini-2.5-flash', 'gemini-2.5-flash-lite'];
  let errorTerakhir = '';

  for (const model of models) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{
              parts: [
                { inlineData: { mimeType, data: base64Image } },
                { text: prompt }
              ]
            }],
            generationConfig: { responseMimeType: 'application/json' }
          })
        }
      );
      const json = await res.json();
      if (json.candidates && json.candidates[0]) {
        let raw = json.candidates[0].content.parts[0].text.trim();
        const awal = raw.indexOf('{');
        const akhir = raw.lastIndexOf('}');
        if (awal !== -1 && akhir !== -1) raw = raw.slice(awal, akhir + 1);
        return JSON.parse(raw);
      } else {
        errorTerakhir = json.error ? json.error.message : JSON.stringify(json);
      }
    } catch (e) {
      errorTerakhir = e.message;
    }
  }
  throw new Error(`Gemini gagal membaca screenshot rules (${errorTerakhir})`);
}

// Upload audio ke Gemini File API (mendukung durasi video panjang hingga berjam-jam tanpa batas payload base64)
async function uploadKeGeminiFileAPI(filePath, mimeType) {
  const fileBuffer = fs.readFileSync(filePath);
  const numBytes = fileBuffer.length;

  const startRes = await fetch(
    `https://generativelanguage.googleapis.com/upload/v1beta/files?key=${GEMINI_API_KEY}`,
    {
      method: 'POST',
      headers: {
        'X-Goog-Upload-Protocol': 'resumable',
        'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(numBytes),
        'X-Goog-Upload-Header-Content-Type': mimeType,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ file: { display_name: path.basename(filePath) } })
    }
  );

  const uploadUrl = startRes.headers.get('x-goog-upload-url');
  if (!uploadUrl) {
    throw new Error('Gagal memulai upload audio ke Gemini File API');
  }

  const uploadRes = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      'Content-Length': String(numBytes),
      'X-Goog-Upload-Offset': '0',
      'X-Goog-Upload-Command': 'upload, finalize'
    },
    body: fileBuffer
  });

  const uploadJson = await uploadRes.json();
  if (!uploadJson.file || !uploadJson.file.uri) {
    throw new Error('Gagal mendapatkan URI file Gemini: ' + JSON.stringify(uploadJson));
  }
  return uploadJson.file.uri;
}

// Cari momen viral langsung dengan mendengarkan suara/VO video + patuh 100% pada rules campaign
async function cariMomenViralDariAudio(audioPath, durasiVideoDetik, rules = null) {
  if (!GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY kosong! Periksa GitHub Secrets / Env.');
  }

  const fileUri = await uploadKeGeminiFileAPI(audioPath, 'audio/mp3');
  const batasAkhirStr = detikKeHHMMSS(durasiVideoDetik);

  const minDur = rules && rules.min_durasi_detik ? rules.min_durasi_detik : 30;
  const maxDur = rules && rules.max_durasi_detik ? rules.max_durasi_detik : 55;

  const blokRules = rules ? `
ATURAN CAMPAIGN WAJIB (HARUS DIPATUHI 100%, JANGAN SAMPAI MELANGGAR):
- Durasi segmen WAJIB antara ${minDur} sampai ${maxDur} detik.
- DILARANG KERAS memilih segmen yang mengandung topik/kata terlarang: ${(rules.larangan_topik_atau_kata || []).join(', ') || 'tidak ada'}.
- PRIORITASKAN segmen yang membahas poin wajib: ${(rules.wajib_topik_atau_kata || []).join(', ') || 'momen terbaik'}.
- Instruksi ketat campaign: ${rules.ringkasan_rules_ketat || '-'}
- Pada "caption_sosmed", WAJIB sertakan hashtag: ${(rules.hashtag_wajib || []).join(' ')} dan mention: ${(rules.mention_wajib || []).join(' ')}.
` : '';

  const prompt = `Kamu adalah editor video viral TikTok/Shorts profesional sekaligus Quality Control Campaign.
Dengarkan rekaman suara/VO video berdurasi total ${batasAkhirStr} (${Math.floor(durasiVideoDetik)} detik) ini dari awal sampai akhir.
Pilih SATU momen pembicaraan paling menarik, emosional, lucu, berbobot, atau bikin penasaran dengan durasi antara ${minDur} sampai ${maxDur} detik yang 100% AMAN dan PATUH terhadap aturan campaign.
${blokRules}
ATURAN KETAT:
- "start" dan "end" wajib format "HH:MM:SS" sesuai posisi waktu nyata pada audio ini (tidak boleh melebihi ${batasAkhirStr}).
- Pastikan selisih waktu end dikurangi start adalah ${minDur} sampai ${maxDur} detik, dan dimulai tepat saat awal kalimat (bukan terpotong di tengah kata).
- "hook_banner" adalah teks pancingan singkat maksimal 6 kata HURUF KAPITAL untuk dipasang di bagian atas video pada 3.5 detik pertama (pastikan tidak melanggar rules).
- "caption_sosmed" adalah deskripsi singkat memancing komentar + hashtag viral yang relevan + seluruh hashtag & mention wajib campaign.
- "status_kepatuhan_rules" jelaskan singkat bukti bahwa segmen ini sudah lolos semua aturan campaign.
- Keluarkan HANYA JSON murni tanpa teks tambahan:
{
  "start": "00:01:15",
  "end": "00:01:58",
  "judul": "Judul Hook Viral #Shorts",
  "hook_banner": "KENAPA GAJI GURU KALAH SAMA ARTIS?",
  "alasan": "Alasan singkat kenapa momen ini berpotensi viral",
  "status_kepatuhan_rules": "Durasi sesuai, tidak mengandung kata terlarang, dan hashtag wajib terpasang",
  "caption_sosmed": "Setuju gak sama pendapat ini? Tulis di kolom komentar! 👇 #edukasi #fakta #motivasi #podcast #fyp"
}`;

  const models = ['gemini-2.5-flash', 'gemini-2.5-flash-lite'];
  let errorTerakhir = '';

  for (const model of models) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{
              parts: [
                { fileData: { mimeType: 'audio/mp3', fileUri } },
                { text: prompt }
              ]
            }],
            generationConfig: { responseMimeType: 'application/json' }
          })
        }
      );
      const json = await res.json();
      if (json.candidates && json.candidates[0]) {
        let raw = json.candidates[0].content.parts[0].text.trim();
        const awal = raw.indexOf('{');
        const akhir = raw.lastIndexOf('}');
        if (awal !== -1 && akhir !== -1) raw = raw.slice(awal, akhir + 1);
        return JSON.parse(raw);
      } else {
        errorTerakhir = json.error ? json.error.message : JSON.stringify(json);
        console.log(`Respon API ${model}:`, errorTerakhir);
      }
    } catch (e) {
      errorTerakhir = e.message;
      console.log(`Gagal model ${model}:`, e.message);
    }
  }
  throw new Error(`Gemini gagal menganalisis audio video (${errorTerakhir})`);
}

// Deteksi rentang waktu saat suara manusia benar-benar aktif menggunakan FFmpeg silencedetect
function deteksiRentangSuaraAktif(audioPath, durasiClip) {
  try {
    const log = execSync(
      `ffmpeg -i "${audioPath}" -af "silencedetect=noise=-32dB:d=0.22" -f null - 2>&1`,
      { encoding: 'utf8' }
    );
    const silences = [];
    let curStart = null;
    for (const line of log.split('\n')) {
      const mStart = line.match(/silence_start:\s*([\d.]+)/);
      if (mStart) curStart = parseFloat(mStart[1]);
      const mEnd = line.match(/silence_end:\s*([\d.]+)/);
      if (mEnd && curStart !== null) {
        silences.push({ start: curStart, end: parseFloat(mEnd[1]) });
        curStart = null;
      }
    }
    if (curStart !== null) {
      silences.push({ start: curStart, end: durasiClip });
    }

    const speechSegments = [];
    let cursor = 0;
    for (const s of silences) {
      if (s.start > cursor + 0.05) {
        speechSegments.push({ start: cursor, end: s.start });
      }
      cursor = Math.max(cursor, s.end);
    }
    if (durasiClip > cursor + 0.05) {
      speechSegments.push({ start: cursor, end: durasiClip });
    }
    return speechSegments;
  } catch (e) {
    console.log('Silencedetect dilewati:', e.message);
    return [];
  }
}

// Transkripsikan 1 potongan pendek audio (maks 10 detik) dengan sistem RETRY 3x anti-bolong
async function transkripSatuChunkAudio(chunkPath, durasiChunk, offsetDetik) {
  const audioBase64 = fs.readFileSync(chunkPath).toString('base64');
  const prompt = `Dengarkan potongan audio pendek berdurasi ${durasiChunk.toFixed(2)} detik ini dengan sangat teliti.
Tugasmu adalah mentranskripsikan SETIAP KATA yang diucapkan manusia dari detik 0.00 sampai detik ${durasiChunk.toFixed(2)} (JANGAN melewatkan kata di awal maupun di ujung akhir audio!).

ATURAN KETAT:
- Tulis 1 objek per 1 KATA yang diucapkan ("kata", "start", "end").
- "start" adalah detik tepat ketika suku kata pertama dari kata itu mulai terdengar di bibir pembicara (bukan terlambat setelah kata selesai).
- "end" adalah detik tepat ketika kata itu selesai diucapkan.
- Sesuaikan dengan intonasi pembicara: jika cepat, durasi per kata 0.14 - 0.32 detik; jika lambat/menekan intonasi, 0.35 - 0.85 detik.
- Jangan berhenti sebelum detik ${durasiChunk.toFixed(2)} jika masih ada suara bicara sampai ujung!
- Keluarkan HANYA JSON array murni:
[
  {"kata": "contoh", "start": 0.12, "end": 0.45}
]`;

  const models = ['gemini-2.5-flash', 'gemini-2.5-flash-lite'];

  for (let attempt = 1; attempt <= 3; attempt++) {
    for (const model of models) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{
                parts: [
                  { inlineData: { mimeType: 'audio/mp3', data: audioBase64 } },
                  { text: prompt }
                ]
              }],
              generationConfig: { responseMimeType: 'application/json' }
            })
          }
        );
        const json = await res.json();
        if (json.candidates && json.candidates[0]) {
          let raw = json.candidates[0].content.parts[0].text.trim();
          const awal = raw.indexOf('[');
          const akhir = raw.lastIndexOf(']');
          if (awal !== -1 && akhir !== -1) raw = raw.slice(awal, akhir + 1);
          const parsed = JSON.parse(raw);

          if (Array.isArray(parsed) && parsed.length > 0) {
            const hasilKata = [];
            for (const x of parsed) {
              if (!x || !x.kata || typeof x.start !== 'number' || typeof x.end !== 'number') continue;
              const sLocal = Math.max(0, Math.min(durasiChunk, x.start));
              const eLocal = Math.max(sLocal + 0.06, Math.min(durasiChunk, x.end));
              const subKata = String(x.kata).trim().split(/\s+/).filter(Boolean);

              if (subKata.length === 1) {
                hasilKata.push({
                  kata: subKata[0],
                  start: offsetDetik + sLocal,
                  end: offsetDetik + eLocal
                });
              } else if (subKata.length > 1) {
                const totalHuruf = subKata.reduce((acc, w) => acc + w.length, 0) || 1;
                let kursor = sLocal;
                for (const w of subKata) {
                  const dur = (w.length / totalHuruf) * (eLocal - sLocal);
                  hasilKata.push({
                    kata: w,
                    start: offsetDetik + kursor,
                    end: offsetDetik + kursor + dur
                  });
                  kursor += dur;
                }
              }
            }
            if (hasilKata.length > 0) return hasilKata;
          }
        } else {
          console.log(`Putaran ${attempt} chunk offset ${offsetDetik}s (${model}) respon:`, JSON.stringify(json.error || json));
        }
      } catch (e) {
        console.log(`Putaran ${attempt} gagal chunk offset ${offsetDetik}s (${model}):`, e.message);
      }
    }
    await new Promise(r => setTimeout(r, 2000));
  }
  return [];
}

// Pecah audio klip menjadi segmen 10 detik agar transkripsi hingga ujung video 100% lengkap & presisi
async function transkripKataDariAudio(audioPath, durasiClip) {
  const ukuranChunk = 10;
  const semuaKata = [];

  for (let offset = 0; offset < durasiClip - 0.1; offset += ukuranChunk) {
    const durasiSegmen = Math.min(ukuranChunk, durasiClip - offset);
    const chunkFile = `chunk_${Math.floor(offset)}.mp3`;

    execSync(
      `ffmpeg -y -ss ${offset.toFixed(3)} -t ${durasiSegmen.toFixed(3)} -i "${audioPath}" -vn -ac 1 -ar 16000 -b:a 64k "${chunkFile}"`,
      { stdio: 'inherit' }
    );

    const kataChunk = await transkripSatuChunkAudio(chunkFile, durasiSegmen, offset);
    semuaKata.push(...kataChunk);

    try { fs.unlinkSync(chunkFile); } catch (_) {}
    await new Promise(r => setTimeout(r, 1000));
  }

  // Kalibrasi dengan envelope suara asli (silencedetect) agar subtitle tidak muncul di saat hening
  const speechSegments = deteksiRentangSuaraAktif(audioPath, durasiClip);
  if (speechSegments.length > 0 && semuaKata.length > 0) {
    for (const item of semuaKata) {
      const segmenCocok = speechSegments.find(seg => seg.start > item.start && seg.start - item.start < 0.30 && seg.end > item.start + 0.08);
      if (segmenCocok) {
        item.start = segmenCocok.start;
        if (item.end <= item.start) item.end = Math.min(durasiClip, item.start + 0.14);
      }
    }
  }

  return semuaKata;
}

function tulisFileASS(daftarKata, assPath, durasiClip, fontCfg, hookText = '', wajibSub = true) {
  const headerAss = `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: ViralSub,${fontCfg.fontName},${fontCfg.fontSize},&H00FFFFFF,&H0000FFFF,&H00000000,&H80000000,-1,0,0,0,100,100,${fontCfg.spacing},0,1,${fontCfg.outline},2,2,80,80,340,1
Style: HookBanner,Montserrat,54,&H00FFFFFF,&H0000FFFF,&H00000000,&HE0101010,-1,0,0,0,100,100,1,0,3,16,0,8,70,70,220,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const events = [];

  // Tambahkan Hook Banner di bagian atas layar selama 3.5 detik pertama (jika diizinkan rules)
  if (hookText) {
    const hookClean = hookText.replace(/[\r\n]+/g, ' ').trim().toUpperCase();
    const durasiHook = Math.min(3.5, durasiClip);
    events.push(`Dialogue: 1,0:00:00.00,${detikKeAss(durasiHook)},HookBanner,,0,0,0,,{\\fad(120,280)}${hookClean}`);
  }

  if (wajibSub) {
    if (!daftarKata || daftarKata.length === 0) {
      throw new Error('Tidak ada suara/VO manusia yang terdeteksi di segmen video ini.');
    }

    const kataRapi = [...daftarKata]
      .sort((a, b) => a.start - b.start)
      .map(k => ({
        kata: k.kata,
        start: Math.max(0, k.start - 0.04),
        end: Math.min(durasiClip, Math.max(k.start + 0.05, k.end - 0.02))
      }));

    for (let i = 0; i < kataRapi.length - 1; i++) {
      if (kataRapi[i + 1].start < kataRapi[i].end) {
        kataRapi[i].end = Math.max(kataRapi[i].start + 0.02, kataRapi[i + 1].start);
      }
    }

    const grupBaris = [];
    let tampung = [];

    for (let i = 0; i < kataRapi.length; i++) {
      const item = kataRapi[i];
      const jedaAntarKata = tampung.length > 0 ? item.start - tampung[tampung.length - 1].end : 0;
      const teksSementara = [...tampung.map(x => x.kata), item.kata].join(' ');

      if (tampung.length > 0 && (jedaAntarKata > 0.35 || tampung.length >= 4 || teksSementara.length > 22)) {
        grupBaris.push(tampung);
        tampung = [];
      }
      tampung.push(item);
    }
    if (tampung.length > 0) grupBaris.push(tampung);

    const rawSubEvents = [];

    grupBaris.forEach((grup, idxBaris) => {
      const akhirKataTerakhir = grup[grup.length - 1].end;
      const batasAkhirBaris = idxBaris < grupBaris.length - 1
        ? Math.min(grupBaris[idxBaris + 1][0].start, akhirKataTerakhir + 0.12)
        : Math.min(durasiClip, akhirKataTerakhir + 0.25);

      grup.forEach((kataAktifObj, idxKataAktif) => {
        const wStart = kataAktifObj.start;
        const wEnd = idxKataAktif < grup.length - 1
          ? grup[idxKataAktif + 1].start
          : batasAkhirBaris;

        if (wEnd <= wStart + 0.015) return;

        const teksBarisBerjalan = grup.map((obj, i) => {
          if (i === idxKataAktif) {
            return `{\\c&H0000FFFF&}${obj.kata}{\\c&H00FFFFFF&}`;
          }
          return obj.kata;
        }).join(' ');

        const animasi = idxKataAktif === 0
          ? `{\\fscx86\\fscy86\\t(0,65,\\fscx103\\fscy103)\\t(65,120,\\fscx100\\fscy100)}`
          : '';

        rawSubEvents.push({
          start: wStart,
          end: wEnd,
          text: `${animasi}${teksBarisBerjalan}`
        });
      });
    });

    rawSubEvents.sort((a, b) => a.start - b.start);

    for (let i = 0; i < rawSubEvents.length; i++) {
      const cur = rawSubEvents[i];
      if (i < rawSubEvents.length - 1 && cur.end > rawSubEvents[i + 1].start) {
        cur.end = rawSubEvents[i + 1].start;
      }
      if (cur.end - cur.start < 0.02) continue;
      events.push(`Dialogue: 0,${detikKeAss(cur.start)},${detikKeAss(cur.end)},ViralSub,,0,0,0,,${cur.text}`);
    }
  }

  fs.writeFileSync(assPath, headerAss + events.join('\n') + '\n', 'utf8');
}

function unduhVideoDenganFallback(url) {
  let cleanUrl = url.trim();
  if (cleanUrl.includes('youtu.be/')) {
    cleanUrl = cleanUrl.split('?')[0];
  }

  if (YOUTUBE_COOKIES) {
    fs.writeFileSync('cookies.txt', YOUTUBE_COOKIES, 'utf8');
  }

  const strategi = [];
  if (YOUTUBE_COOKIES) {
    strategi.push(`--cookies cookies.txt --extractor-args "youtube:player_client=web,mweb"`);
    strategi.push(`--impersonate chrome --cookies cookies.txt`);
    strategi.push(`--js-runtimes node --remote-components ejs:github --cookies cookies.txt --extractor-args "youtube:player_client=tv_embedded,web_safari"`);
  }
  strategi.push(`--extractor-args "youtube:player_client=android,tv_embedded"`);
  strategi.push(`--impersonate chrome`);
  strategi.push(`--js-runtimes node --remote-components ejs:github`);

  const formatOpt = `-f "bestvideo[height<=1080]+bestaudio/best[height<=1080]/best" --merge-output-format mp4`;

  let errorTerakhir = '';
  for (let i = 0; i < strategi.length; i++) {
    try {
      console.log(`Mencoba unduh video (strategi ${i + 1}/${strategi.length})...`);
      execSync(
        `yt-dlp ${strategi[i]} --no-check-certificates --geo-bypass ${formatOpt} -o "sumber.mp4" "${cleanUrl}"`,
        { stdio: 'inherit' }
      );
      if (fs.existsSync('sumber.mp4')) return;
    } catch (e) {
      errorTerakhir = e.message;
      console.log(`Strategi ${i + 1} gagal:`, e.message);
    }
  }
  throw new Error(`Gagal mengunduh video dari YouTube (${errorTerakhir})`);
}

// ============================================================================
// PIPELINE UTAMA PEMROSESAN KLIP (MENDUKUNG LINK URL MAUPUN FILE VIDEO TELEGRAM)
// ============================================================================
async function jalankanProsesClip({
  videoUrl = '',
  telegramVideoUrl = '',
  rulesImageUrl = '',
  fontKey = 'montserrat',
  fontConfig = KATALOG_FONT.montserrat,
  targetChatId = TELEGRAM_CHAT_ID
}) {
  if (!videoUrl && !telegramVideoUrl) throw new Error('Link video atau file video kosong!');

  await kirimPesan(
    `✂️ AI Clipper mulai bekerja!\n📌 Sumber: ${telegramVideoUrl ? 'File Video Telegram' : videoUrl}\n📋 Screenshot Rules: ${rulesImageUrl ? 'Terdeteksi ✅' : 'Default (Tanpa Rules)'}\n🔤 Font Subtitle: ${fontConfig.label}\n\n1/4 Membaca rules & menyiapkan video...`,
    null,
    targetChatId
  );

  // Tahap 0: Baca & ekstrak rules campaign dari screenshot (jika dikirim)
  let rules = null;
  if (rulesImageUrl) {
    rules = await ekstrakRulesDariGambar(rulesImageUrl);
    await kirimPesan(
      `📋 RULES CAMPAIGN TERDETEKSI:\n` +
      `• Durasi Klip: ${rules.min_durasi_detik} - ${rules.max_durasi_detik} detik\n` +
      `• Backsound: ${rules.boleh_tambah_bgm ? 'Diizinkan' : 'Dilarang (Audio Asli)'}\n` +
      `• Hook Banner: ${rules.boleh_hook_banner ? 'Diizinkan' : 'Dilarang'}\n` +
      `• Subtitle: ${rules.wajib_subtitle ? 'Aktif' : 'Nonaktif'}\n` +
      `• Hashtag Wajib: ${(rules.hashtag_wajib || []).join(' ') || '-'}\n` +
      `• Larangan: ${(rules.larangan_topik_atau_kata || []).join(', ') || '-'}`,
      null,
      targetChatId
    );
  }

  // Bersihkan file sementara sisa eksekusi sebelumnya jika ada
  for (const f of ['sumber.mp4', 'audio_full.mp3', 'clip_mentah.mp4', 'audio_klip.mp3', 'sub_klip.ass', 'clip_jadi.mp4']) {
    try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {}
  }

  // Tahap 1: Siapkan sumber.mp4 (dari file Telegram langsung atau yt-dlp)
  if (telegramVideoUrl) {
    await unduhFileLangsung(telegramVideoUrl, 'sumber.mp4');
  } else {
    unduhVideoDenganFallback(videoUrl);
  }

  // Cek durasi total video menggunakan ffprobe
  const durasiStr = execSync(`ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 sumber.mp4`).toString().trim();
  const durasiTotal = parseFloat(durasiStr) || 60;

  // Ekstrak audio seluruh video dalam format ringan (16kHz mono 32kbps) untuk didengarkan Gemini AI
  execSync(`ffmpeg -y -i sumber.mp4 -vn -ac 1 -ar 16000 -b:a 32k audio_full.mp3`, { stdio: 'inherit' });

  await kirimPesan('2/4 Gemini AI sedang mendengarkan suara video & mencari momen viral yang 100% patuh rules...', null, targetChatId);
  const momen = await cariMomenViralDariAudio('audio_full.mp3', durasiTotal, rules);

  // Validasi agar rentang waktu tidak melebihi durasi video & patuh durasi rules
  const minDur = rules && rules.min_durasi_detik ? rules.min_durasi_detik : 15;
  let startClip = waktuKeDetik(momen.start);
  let endClip = waktuKeDetik(momen.end);
  if (endClip > durasiTotal) endClip = durasiTotal;
  if (endClip - startClip < minDur) {
    startClip = Math.max(0, endClip - Math.min(durasiTotal, minDur + 5));
  }
  const startFmt = detikKeHHMMSS(startClip);
  const endFmt = detikKeHHMMSS(endClip);

  const bolehBanner = rules ? rules.boleh_hook_banner !== false : true;
  const bolehBgm    = rules ? rules.boleh_tambah_bgm !== false : true;
  const wajibSub    = rules ? rules.wajib_subtitle !== false : true;

  const hookBanner = bolehBanner
    ? (momen.hook_banner || momen.judul || '').replace(/#Shorts/gi, '').trim()
    : '';

  await kirimPesan(
    `🔥 Momen lolos QC Rules!\n⏱️ ${startFmt} - ${endFmt}\n📌 ${momen.judul}\n✅ Kepatuhan: ${momen.status_kepatuhan_rules || 'Sesuai aturan'}\n\n3/4 Memotong video 9:16, dynamic zoom & merender sesuai rules...`,
    null,
    targetChatId
  );

  // Potong video ke format 9:16 (1080x1920)
  execSync(`ffmpeg -y -ss ${startFmt} -to ${endFmt} -i sumber.mp4 -vf "crop=ih*9/16:ih,scale=1080:1920" -c:v libx264 -preset veryfast -crf 22 -c:a aac -b:a 128k clip_mentah.mp4`, { stdio: 'inherit' });

  // Ukur durasi aktual tepat dari clip_mentah.mp4 agar sinkron 100% sampai frame terakhir
  const durasiClipAktualStr = execSync(`ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 clip_mentah.mp4`).toString().trim();
  const durasiClip = parseFloat(durasiClipAktualStr) || Math.max(1, endClip - startClip);

  // Ekstrak audio khusus potongan klip ini jika perlu transkripsi subtitle
  let daftarKataPresisi = [];
  if (wajibSub) {
    execSync(`ffmpeg -y -i clip_mentah.mp4 -vn -ac 1 -ar 16000 -b:a 64k audio_klip.mp3`, { stdio: 'inherit' });
    daftarKataPresisi = await transkripKataDariAudio('audio_klip.mp3', durasiClip);
  }

  // Tulis file .ass (Hook Banner & Subtitle menyesuaikan aturan campaign)
  const adaOverlayAss = Boolean(hookBanner) || wajibSub;
  if (adaOverlayAss) {
    tulisFileASS(daftarKataPresisi, 'sub_klip.ass', durasiClip, fontConfig, hookBanner, wajibSub);
  }

  // Render final: Dynamic Zoom-In + Overlay ASS (jika aktif) + Backsound Ambient (jika diizinkan rules)
  const zoomFilter = adaOverlayAss
    ? "zoompan=z='1+0.06*max(0,sin(2*PI*in_time/9))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1080x1920:fps=30,ass=sub_klip.ass"
    : "zoompan=z='1+0.06*max(0,sin(2*PI*in_time/9))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=1080x1920:fps=30";

  if (bolehBgm) {
    const bgmSynth = `aevalsrc='0.018*sin(2*PI*130.81*t)+0.014*sin(2*PI*196.00*t)+0.011*sin(2*PI*246.94*t)+0.009*sin(2*PI*293.66*t)':s=44100:d=${durasiClip.toFixed(2)}`;
    execSync(
      `ffmpeg -y -i clip_mentah.mp4 -f lavfi -i "${bgmSynth}" -filter_complex "[0:v]${zoomFilter}[v];[1:a]lowpass=f=420,afade=t=in:st=0:d=1.5,afade=t=out:st=${Math.max(0, durasiClip - 1.5).toFixed(2)}:d=1.5[bgm];[0:a][bgm]amix=inputs=2:duration=first:dropout_transition=2:weights='1 0.35'[a]" -map "[v]" -map "[a]" -c:v libx264 -preset veryfast -crf 22 -c:a aac -b:a 128k -movflags +faststart clip_jadi.mp4`,
      { stdio: 'inherit' }
    );
  } else {
    execSync(
      `ffmpeg -y -i clip_mentah.mp4 -vf "${zoomFilter}" -c:v libx264 -preset veryfast -crf 22 -c:a aac -b:a 128k -movflags +faststart clip_jadi.mp4`,
      { stdio: 'inherit' }
    );
  }

  // Pastikan hashtag wajib & mention wajib dari rules ikut menempel di caption akhir
  let captionSosmed = momen.caption_sosmed || `${momen.judul} #shorts #fyp #podcast #edukasi #viral`;
  if (rules) {
    for (const tag of (rules.hashtag_wajib || [])) {
      if (tag && !captionSosmed.toLowerCase().includes(tag.toLowerCase())) {
        captionSosmed += ` ${tag}`;
      }
    }
    for (const mention of (rules.mention_wajib || [])) {
      if (mention && !captionSosmed.toLowerCase().includes(mention.toLowerCase())) {
        captionSosmed += ` ${mention}`;
      }
    }
  }

  const caption = `✂️ KLIP VIRAL SIAP (4/4)!\n\n📌 ${momen.judul}\n⏱️ Segmen: ${startFmt} - ${endFmt}\n🔤 Font: ${fontConfig.label}\n💡 Alasan: ${momen.alasan}\n\n📋 CAPTION & HASHTAG SIAP COPAS:\n${captionSosmed}`;
  await kirimVideo('clip_jadi.mp4', caption, targetChatId);

  // Kirim tombol pilihan font yang langsung masuk ke kolom ketik chat (tidak langsung terkirim)
  await kirimPesan('🎨 Pilih font untuk klip berikutnya (pencet tombolnya, nanti otomatis masuk ke kolom ketik—kamu tinggal tempel link YouTube-nya atau kirim file video + ss rules):', {
    inline_keyboard: [
      [
        { text: '✂️ Clip + Montserrat', switch_inline_query_current_chat: '/clip montserrat ' },
        { text: '💥 Clip + Anton',      switch_inline_query_current_chat: '/clip anton ' }
      ],
      [
        { text: '✨ Clip + Poppins',    switch_inline_query_current_chat: '/clip poppins ' },
        { text: '😄 Clip + Comic Neue', switch_inline_query_current_chat: '/clip comic ' }
      ],
      [
        { text: '🎙️ Clip + Roboto',     switch_inline_query_current_chat: '/clip roboto ' },
        { text: '🎬 Clip + DejaVu',     switch_inline_query_current_chat: '/clip dejavu ' }
      ]
    ]
  }, targetChatId);
  console.log('Selesai! Klip berhasil dikirim.');
}

// ============================================================================
// DETEKTOR TELEGRAM (MENANGKAP VIDEO + SCREENSHOT RULES DALAM 1 ALUR CHAT)
// ============================================================================
async function jalankanListenerTelegram() {
  if (!TELEGRAM_TOKEN) throw new Error('TELEGRAM_TOKEN kosong!');
  console.log('🤖 Mode Listener Telegram aktif! Menunggu kiriman Video & Screenshot Rules...');

  // Penyimpanan sementara sesi per chat_id: { videoUrl, telegramVideoUrl, rulesImageUrl, fontKey, fontConfig, timer }
  const sesiChat = new Map();
  let lastUpdateId = 0;

  while (true) {
    try {
      const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/getUpdates?offset=${lastUpdateId + 1}&timeout=30`);
      const data = await res.json();

      if (data.ok && Array.isArray(data.result)) {
        for (const update of data.result) {
          lastUpdateId = update.update_id;
          const msg = update.message;
          if (!msg || !msg.chat) continue;

          const chatId = String(msg.chat.id);
          // Jika TELEGRAM_CHAT_ID di-set di env, batasi hanya untuk chat milikmu sendiri demi keamanan
          if (TELEGRAM_CHAT_ID && chatId !== TELEGRAM_CHAT_ID) continue;

          const teks = (msg.text || msg.caption || '').trim();

          // Perintah reset antrean jika salah kirim
          if (teks.toLowerCase() === '/reset') {
            if (sesiChat.has(chatId) && sesiChat.get(chatId).timer) {
              clearTimeout(sesiChat.get(chatId).timer);
            }
            sesiChat.delete(chatId);
            await kirimPesan('🔄 Sesi di-reset. Silakan kirim ulang Video & Screenshot Rules campaign.', null, chatId);
            continue;
          }

          if (!sesiChat.has(chatId)) {
            sesiChat.set(chatId, {
              videoUrl: '',
              telegramVideoUrl: '',
              rulesImageUrl: '',
              fontKey: 'montserrat',
              fontConfig: KATALOG_FONT.montserrat,
              sedangProses: false
            });
          }

          const sesi = sesiChat.get(chatId);
          if (sesi.sedangProses) {
            await kirimPesan('⏳ Sabar bos, klip sebelumnya masih diproses...', null, chatId);
            continue;
          }

          // 1. Cek apakah pesan mengandung pilihan font atau link video YouTube
          if (teks) {
            const parsed = parseInputUrlDanFont(teks, '');
            if (parsed.fontKey) {
              sesi.fontKey = parsed.fontKey;
              sesi.fontConfig = parsed.fontConfig;
            }
            if (parsed.videoUrl && /^https?:\/\//i.test(parsed.videoUrl)) {
              sesi.videoUrl = parsed.videoUrl;
              sesi.telegramVideoUrl = '';
            }
          }

          // 2. Deteksi kiriman FILE VIDEO langsung di Telegram
          if (msg.video || (msg.document && msg.document.mime_type && msg.document.mime_type.startsWith('video/'))) {
            const fileObj = msg.video || msg.document;
            try {
              sesi.telegramVideoUrl = await dapatkanUrlFileTelegram(fileObj.file_id);
              sesi.videoUrl = '';
            } catch (e) {
              await kirimPesan(`⚠️ ${e.message}\n💡 Tips: Jika video lebih dari 20MB, kirim link YouTube-nya saja.`, null, chatId);
              continue;
            }
          }

          // 3. Deteksi kiriman SCREENSHOT RULES (Foto / Gambar Dokumen)
          if (msg.photo && msg.photo.length > 0) {
            // Ambil resolusi terbesar (elemen terakhir pada array photo)
            const fotoTerbesar = msg.photo[msg.photo.length - 1];
            sesi.rulesImageUrl = await dapatkanUrlFileTelegram(fotoTerbesar.file_id);
          } else if (msg.document && msg.document.mime_type && msg.document.mime_type.startsWith('image/')) {
            sesi.rulesImageUrl = await dapatkanUrlFileTelegram(msg.document.file_id);
          }

          const punyaVideo = Boolean(sesi.videoUrl || sesi.telegramVideoUrl);
          const punyaRules = Boolean(sesi.rulesImageUrl);

          // Jika SUDAH ADA Video DAN Screenshot Rules -> Langsung ACC & Eksekusi!
          if (punyaVideo && punyaRules) {
            sesi.sedangProses = true;
            await kirimPesan('✅ Video & Screenshot Rules diterima lengkap! Langsung ACC dan gas proses...', null, chatId);

            try {
              await jalankanProsesClip({
                videoUrl: sesi.videoUrl,
                telegramVideoUrl: sesi.telegramVideoUrl,
                rulesImageUrl: sesi.rulesImageUrl,
                fontKey: sesi.fontKey,
                fontConfig: sesi.fontConfig,
                targetChatId: chatId
              });
            } catch (err) {
              console.error(err);
              await kirimPesan('⚠️ AI Clipper gagal: ' + err.message, null, chatId);
            } finally {
              sesiChat.delete(chatId);
            }
          } else if (punyaVideo && !punyaRules) {
            await kirimPesan('🎥 Video/Link sudah masuk!\n📸 Sekarang kirim **Screenshot Rules Campaign**-nya (atau ketik `/tanparules` jika mau langsung gas tanpa rules).', null, chatId);
          } else if (!punyaVideo && punyaRules) {
            await kirimPesan('📸 Screenshot Rules campaign sudah masuk!\n🎥 Sekarang kirim **File Video** (maks 20MB) atau **Link YouTube** yang mau di-clipper.', null, chatId);
          } else if (teks.toLowerCase() === '/tanparules' && punyaVideo) {
            sesi.sedangProses = true;
            try {
              await jalankanProsesClip({
                videoUrl: sesi.videoUrl,
                telegramVideoUrl: sesi.telegramVideoUrl,
                rulesImageUrl: '',
                fontKey: sesi.fontKey,
                fontConfig: sesi.fontConfig,
                targetChatId: chatId
              });
            } catch (err) {
              console.error(err);
              await kirimPesan('⚠️ AI Clipper gagal: ' + err.message, null, chatId);
            } finally {
              sesiChat.delete(chatId);
            }
          }
        }
      }
    } catch (e) {
      console.log('Polling Telegram error:', e.message);
      await new Promise(r => setTimeout(r, 3000));
    }
  }
}

// ============================================================================
// ENTRYPOINT: OTOMATIS PILIH MODE GITHUB ACTIONS ATAU LISTENER TELEGRAM
// ============================================================================
async function main() {
  // Jika INPUT_URL diisi (dipicu dari GitHub Actions workflow_dispatch), jalankan sekali lalu selesai
  if (RAW_INPUT_URL) {
    const { videoUrl, fontKey, fontConfig } = parseInputUrlDanFont(RAW_INPUT_URL, RAW_INPUT_FONT);
    await jalankanProsesClip({
      videoUrl,
      rulesImageUrl: RULES_IMAGE_URL,
      fontKey,
      fontConfig,
      targetChatId: TELEGRAM_CHAT_ID
    });
    return;
  }

  // Jika INPUT_URL kosong, jalankan mode Bot Telegram aktif (menunggu kiriman Video + SS Rules)
  await jalankanListenerTelegram();
}

main().catch(async err => {
  console.error(err);
  await kirimPesan('⚠️ AI Clipper gagal: ' + err.message);
  process.exit(1);
});
