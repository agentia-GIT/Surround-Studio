'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, net } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const E = require('./engine');
const { probe } = require('./probe');
const HW = require('./hw');

// ---------- Localisation de FFmpeg : dossier "codec" à côté de l'exe, sinon variables d'env / PATH ----------
function findBin(name) {
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  const candidates = [];
  if (app.isPackaged) {
    candidates.push(path.join(path.dirname(process.execPath), 'codec', exe));
    candidates.push(path.join(process.resourcesPath, '..', 'codec', exe));
  } else {
    candidates.push(path.join(__dirname, 'codec', exe));
  }
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return process.env[name.toUpperCase()] || name;
}
const FFMPEG = () => findBin('ffmpeg');
const FFPROBE = () => findBin('ffprobe');

let win;
let currentJob = null;

// ---------- Puissance de traitement (réglage utilisateur, conservé entre les lancements) ----------
let hwInfoP = null; let power = null; let ffGlobalThreads = false;
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() { try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch (e) { return {}; } }
function saveSettings() { try { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify({ power })); } catch (e) { /* ignore */ } }
const getHw = () => { if (!hwInfoP) hwInfoP = HW.detect(app); return hwInfoP; };
let hwSync = null;   // copie synchrone du matériel une fois détecté
function currentProfile() {
  const hw = hwSync || { cpu: { threads: os.cpus().length || 1 }, totalMem: os.totalmem() };
  return HW.profile(power == null ? 75 : power, hw, os.freemem());
}
// Les options -filter_threads / -filter_complex_threads ne sont injectées que si cette version de FFmpeg les accepte
function probeThreadOptions() {
  try {
    const p = spawn(FFMPEG(), ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc', '-t', '0.01', '-filter_threads', '2', '-filter_complex_threads', '2', '-f', 'null', '-'], { windowsHide: true });
    p.on('error', () => { ffGlobalThreads = false; });
    p.on('close', (c) => { ffGlobalThreads = c === 0; });
  } catch (e) { ffGlobalThreads = false; }
}
/** Ajoute les options de threads (selon la puissance) avant la première entrée. */
function tuneArgs(args) {
  const i = args.indexOf('-i'); if (i < 0) return args;
  const n = String(currentProfile().threads);
  const pre = ['-threads', n];
  if (ffGlobalThreads) pre.unshift('-filter_threads', n, '-filter_complex_threads', n);
  const out = args.slice(); out.splice(i, 0, ...pre); return out;
}
function setPrio(p) { try { if (p && p.pid) os.setPriority(p.pid, HW.PRIORITY[currentProfile().priority]); } catch (e) { /* ignore */ } }
const spawnFF = (args, opts = {}) => { const a = tuneArgs(args); if (process.env.SS_DEBUG) console.log('FF', a.slice(0, 12).join(' ')); const p = spawn(FFMPEG(), a, { windowsHide: true, ...opts }); setPrio(p); return p; };

function createWindow() {
  win = new BrowserWindow({
    width: 1480, height: 940, minWidth: 1180, minHeight: 760, backgroundColor: '#0b0d12', show: true,
    title: 'Surround Studio', autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0b0d12', symbolColor: '#aab1c5', height: 44 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.on('did-fail-load', (_e, code, desc) => dialog.showErrorBox('Surround Studio', `Chargement de l’interface impossible (${code} ${desc}).`));
  win.webContents.on('render-process-gone', (_e, d) => dialog.showErrorBox('Surround Studio', `Le processus d’interface s’est arrêté (${d.reason}).`));
}

// Une seule instance : un second lancement ramène la fenêtre existante au premier plan
if (!app.requestSingleInstanceLock()) { app.exit(0); } else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    const s = loadSettings(); if (typeof s.power === 'number') power = s.power;
    createWindow(); probeThreadOptions();
    getHw().then((h) => { hwSync = h; if (power == null) power = HW.recommended(h); });
  });
}
process.on('uncaughtException', (e) => { try { dialog.showErrorBox('Surround Studio', String(e && e.stack || e)); } catch (x) { /* ignore */ } });
// Fermeture : on arrête tous les processus FFmpeg puis on quitte réellement (aucun processus résiduel)
app.on('window-all-closed', () => {
  [currentJob, outWaveProc, ...demuxProcs].forEach((p) => { try { if (p) p.kill(); } catch (e) { /* ignore */ } });
  app.exit(0);
});

const send = (ch, payload) => { if (win && !win.isDestroyed()) win.webContents.send(ch, payload); };

// ---------- Utilitaires ----------
function runCollect(bin, args, onLine, opts = {}) {
  return new Promise((resolve, reject) => {
    const ff = bin === FFMPEG();
    const p = ff ? spawnFF(args) : spawn(bin, args, { windowsHide: true });
    let err = '';
    let buf = '';
    p.stdout.on('data', (d) => {
      if (!onLine) return;
      buf += d;
      const lines = buf.split(/\r?\n/); buf = lines.pop();
      lines.forEach(onLine);
    });
    p.stderr.on('data', (d) => { err += d; if (err.length > 400000) err = err.slice(-200000); });
    p.on('error', reject);
    p.on('close', (code, sig) => resolve({ code, sig, err }));
    if (opts.job) currentJob = p;
  });
}

function progressParser(totalSec, cb) {
  return (line) => {
    const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
    if (m && totalSec > 0) cb(Math.min(1, Number(m[1]) / 1e6 / totalSec));
  };
}

// ---------- IPC ----------
ipcMain.handle('app:info', async () => {
  let ok = true; let version = '';
  try {
    const r = await runCollect(FFMPEG(), ['-version']);
    version = (/ffmpeg version (\S+)/.exec(r.err) || [])[1] || '';
    const enc = await new Promise((res) => {
      const p = spawn(FFMPEG(), ['-hide_banner', '-encoders'], { windowsHide: true }); let o = '';
      p.stdout.on('data', (d) => { o += d; }); p.on('close', () => res(o)); p.on('error', () => res(''));
    });
    ok = /\bac3\b/.test(enc) && /\bdca\b/.test(enc) && /\btruehd\b/.test(enc);
  } catch (e) { ok = false; }
  return { build: buildNumber(), ffmpeg: FFMPEG(), ok, version, engine: JSON.parse(JSON.stringify({ formats: E.FORMATS, layouts: E.LAYOUTS, loudness: E.LOUDNESS_TARGETS, downmix: E.DOWNMIX_PRESETS })) };
});

ipcMain.handle('dialog:open', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Ouvrir une vidéo', properties: ['openFile'],
    filters: [{ name: 'Vidéo', extensions: ['mkv', 'mp4', 'mov', 'avi', 'ts', 'm2ts', 'webm', 'wmv', 'flv', 'mpg', 'mpeg', 'm4v'] },
      { name: 'Tous les fichiers', extensions: ['*'] }],
  });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('dialog:save', async (_e, suggested) => {
  const r = await dialog.showSaveDialog(win, { title: 'Fichier MKV final', defaultPath: suggested, filters: [{ name: 'Matroska', extensions: ['mkv'] }] });
  return r.canceled ? null : r.filePath;
});

ipcMain.handle('media:probe', async (_e, file) => {
  const p = await probe(FFPROBE(), file);
  return { ...p, fileUrl: pathToFileURL(file).href, name: path.basename(file) };
});

ipcMain.handle('shell:reveal', (_e, file) => shell.showItemInFolder(file));

// ---------- Pics de forme d'onde (min/max par colonne) ----------
function makePeaks(ch, totalFrames, buckets) {
  const per = Math.max(1, Math.ceil(totalFrames / buckets));
  const mn = []; const mx = [];
  for (let c = 0; c < ch; c++) { mn.push(new Float32Array(buckets + 2)); mx.push(new Float32Array(buckets + 2)); }
  let frame = 0; let carry = Buffer.alloc(0);
  return {
    push(chunk) {
      const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const fsz = 2 * ch; const n = Math.floor(buf.length / fsz);
      for (let i = 0; i < n; i++) {
        const b = Math.min(buckets, Math.floor(frame / per));
        for (let c = 0; c < ch; c++) {
          const v = buf.readInt16LE(i * fsz + c * 2) / 32768;
          if (v < mn[c][b]) mn[c][b] = v;
          if (v > mx[c][b]) mx[c][b] = v;
        }
        frame++;
      }
      carry = buf.subarray(n * fsz);
    },
    result() {
      const B = Math.min(buckets, Math.ceil(frame / per)) || 1;
      return { channels: ch, buckets: B, min: mn.map((a) => Array.from(a.subarray(0, B))), max: mx.map((a) => Array.from(a.subarray(0, B))) };
    },
  };
}
const bucketsFor = (duration) => Math.min(24000, Math.max(2000, Math.ceil(duration * 4)));

// ---------- Fichiers temporaires ----------
const tempFiles = new Set();
const tmpName = (name) => { const p = path.join(os.tmpdir(), `surround-${process.pid}-${Date.now()}-${name}`); tempFiles.add(p); return p; };
app.on('will-quit', () => { tempFiles.forEach((f) => { try { fs.unlinkSync(f); } catch (e) { /* ignore */ } }); });

// Démux de toutes les pistes audio : aperçu AAC (écoute) + forme d'onde. Plusieurs pistes en parallèle selon la puissance choisie.
let demuxGen = 0; const demuxProcs = new Set();
const throttled = (fn, ms = 90) => { let last = 0; return (...a) => { const n = Date.now(); if (n - last >= ms) { last = n; fn(...a); } }; };
ipcMain.handle('media:demux', async (_e, { file, tracks, duration, gen }) => {
  demuxGen = gen; demuxProcs.forEach((p) => { try { p.kill(); } catch (e) { /* ignore */ } }); demuxProcs.clear();
  const demuxOne = async (t) => {
    const ch = [1, 2, 3, 4, 5, 6, 8].includes(t.channels) ? t.channels : (t.channels === 7 ? 8 : t.channels > 8 ? 8 : 2); const preview = tmpName(`src${t.index}.m4a`);
    const peaks = makePeaks(ch, duration * 4000, bucketsFor(duration));
    const expected = Math.max(1, duration * 4000 * 2 * ch); let got = 0;
    const report = throttled((v) => send('demux:progress', { gen, index: t.index, value: v }));
    const args = ['-v', 'error', '-nostdin', '-i', file,
      '-map', `0:a:${t.index}`, '-vn', '-ac', String(ch), '-c:a', 'aac', '-b:a', `${Math.max(64, 48 * ch)}k`, '-ar', '48000', '-f', 'ipod', preview,
      '-map', `0:a:${t.index}`, '-ac', String(ch), '-ar', '4000', '-f', 's16le', '-'];
    const ok = await new Promise((resolve) => {
      const p = spawnFF(args); demuxProcs.add(p);
      p.stdout.on('data', (d) => { peaks.push(d); got += d.length; report(Math.min(0.99, got / expected)); });
      p.stderr.on('data', () => {});
      p.on('error', () => { demuxProcs.delete(p); resolve(false); }); p.on('close', (code) => { demuxProcs.delete(p); resolve(code === 0); });
    });
    if (demuxGen !== gen) return;
    send('demux:track', { gen, index: t.index, ok, channels: ch, wave: ok ? peaks.result() : null, previewUrl: ok ? pathToFileURL(preview).href : null });
  };
  let next = 0;
  const worker = async () => { while (demuxGen === gen) { const t = tracks[next++]; if (!t) return; await demuxOne(t); } };
  await Promise.all(Array.from({ length: Math.min(currentProfile().parallel, tracks.length) }, worker));
  return demuxGen === gen;
});

// Forme d'onde de la sortie : 6 canaux traités avec gains neutres (l'interface applique ensuite les dB)
let outWaveProc = null;
ipcMain.handle('media:waveformOut', (_e, p) => new Promise((resolve) => {
  if (outWaveProc) { try { outWaveProc.kill(); } catch (e) { /* ignore */ } }
  const ch = E.LAYOUTS[p.layout].channels.length;
  const peaks = makePeaks(ch, p.duration * 4000, bucketsFor(p.duration));
  const expected = Math.max(1, p.duration * 4000 * 2 * ch); let got = 0;
  const report = throttled((v) => send('wave:progress', { value: v }));
  const proc = spawnFF(E.buildWaveformArgs(p)); outWaveProc = proc;
  proc.stdout.on('data', (d) => { peaks.push(d); got += d.length; report(Math.min(0.99, got / expected)); });
  proc.stderr.on('data', () => {});
  proc.on('error', () => resolve(null));
  proc.on('close', (code, sig) => resolve(code === 0 ? peaks.result() : null));
}));

// Matériel détecté et réglage de puissance
ipcMain.handle('hw:info', async () => {
  const h = await getHw(); hwSync = h;
  return { cpu: h.cpu, totalMem: h.totalMem, freeMem: os.freemem(), gpus: h.gpus, platform: h.platform, power: currentProfile().power, profile: currentProfile(), recommended: HW.recommended(h) };
});
ipcMain.handle('hw:set', (_e, v) => { power = Math.max(10, Math.min(100, Math.round(+v || 75))); saveSettings(); return { power, profile: currentProfile() }; });

// Proxy de prévisualisation (sans piste audio) quand Chromium ne sait pas lire le codec
ipcMain.handle('media:proxy', async (_e, file) => {
  const out = path.join(os.tmpdir(), `surround-proxy-${Date.now()}.mp4`);
  const r = await runCollect(FFMPEG(), ['-hide_banner', '-y', '-nostdin', '-i', file, '-map', '0:v:0', '-an', '-sn', '-vf', 'scale=-2:540:flags=fast_bilinear,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30', '-g', '12', '-movflags', '+faststart', out]);
  if (r.code !== 0) throw new Error('Proxy de prévisualisation impossible :\n' + r.err.slice(-300));
  return pathToFileURL(out).href;
});

// Estimation empirique pour les formats sans perte : encode 20 s représentatives
ipcMain.handle('estimate:sample', async (_e, p) => {
  const dur = p.probe.duration; const len = Math.min(20, dur);
  const ss = Math.max(0, dur * 0.4 - len / 2);
  const out = path.join(os.tmpdir(), `surround-est-${Date.now()}.mkv`);
  const args = E.buildEncodeArgs({ ...p, formatId2: null, input: p.input, output: out, keepOriginal: false, measured: null, options: { ...p.options, loudness: 'off' } });
  const i = args.indexOf('-i');
  args.splice(i, 0, '-ss', String(ss), '-t', String(len));
  args.splice(args.indexOf(out), 0, '-f', 'matroska');
  const r = await runCollect(FFMPEG(), args.filter((a) => a !== 'pipe:1' && a !== '-progress' && a !== '-stats_period' && a !== '0.5'));
  if (r.code !== 0) return null;
  const size = fs.statSync(out).size; fs.unlink(out, () => {});
  return (size * 8) / len / 1000;
});

// Conversion : [analyse loudnorm] -> encodage + remux MKV -> contrôle de synchronisation
ipcMain.handle('job:start', async (_e, p) => {
  const total = p.probe.duration;
  const tmp = p.output + '.part';
  let cancelled = false;
  try {
    let measured = null;
    const useLoud = E.LOUDNESS_TARGETS[(p.options && p.options.loudness) || 'atsc'].I !== null;
    if (useLoud) {
      send('job:progress', { phase: 'Analyse du loudness', value: 0 });
      const a = await runCollect(FFMPEG(), E.buildAnalysisArgs(p), progressParser(total, (v) => send('job:progress', { phase: 'Analyse du loudness', value: v * 0.3 })), { job: true });
      if (currentJob && currentJob.killed) cancelled = true;
      if (cancelled) throw new Error('cancelled');
      if (a.code !== 0) throw new Error('Analyse impossible :\n' + a.err.slice(-500));
      const j = E.parseLoudnormJson(a.err);
      if (j) measured = j;
    }
    const args = E.buildEncodeArgs({ ...p, measured });
    args.splice(args.length - 1, 1, '-f', 'matroska', tmp);
    const base = useLoud ? 0.3 : 0;
    const r = await runCollect(FFMPEG(), args, progressParser(total, (v) => send('job:progress', { phase: 'Encodage et remux MKV', value: base + v * (1 - base) })), { job: true });
    if (currentJob && currentJob.killed) cancelled = true;
    if (cancelled) throw new Error('cancelled');
    if (r.code !== 0) throw new Error('Encodage impossible :\n' + r.err.slice(-700));
    fs.renameSync(tmp, p.output);
    currentJob = null;
    // Contrôle de synchronisation
    const out = await probe(FFPROBE(), p.output);
    const na = out.audio[0];
    const news = out.audio.slice(0, p.formatId2 ? 2 : 1); // nouvelles pistes encodées
    const sync = {
      durationDeltaMs: Math.max(...news.map((t) => Math.round(Math.abs((t.duration || 0) - (out.video ? out.video.duration : out.duration)) * 1000))),
      startDeltaMs: Math.max(...news.map((t) => Math.round(Math.abs((t.startTime || 0) - (out.video ? out.video.startTime : 0)) * 1000))),
    };
    return { ok: true, output: p.output, size: out.size, tracks: out.audio.length, codec: na.codec, channels: na.channels, codecs: news.map((t) => t.codec), sync, measured };
  } catch (e) {
    currentJob = null;
    try { fs.unlinkSync(tmp); } catch (x) { /* ignore */ }
    if (e.message === 'cancelled') return { ok: false, cancelled: true };
    return { ok: false, error: e.message };
  }
});

// Échantillon de test sur une zone choisie : MKV au vrai format + aperçu stéréo pour l'écoute
ipcMain.handle('job:sample', async (_e, p) => {
  const { inT, len } = p; const preview = tmpName('sample.m4a'); const tmp = p.sampleOut + '.part';
  try {
    let measured = null;
    const useLoud = E.LOUDNESS_TARGETS[(p.options && p.options.loudness) || 'atsc'].I !== null;
    if (useLoud) {
      send('job:progress', { phase: 'Échantillon : analyse', value: 0 });
      const a = await runCollect(FFMPEG(), E.buildSampleAnalysisArgs(p, inT, len), progressParser(len, (v) => send('job:progress', { phase: 'Échantillon : analyse', value: v * 0.3 })), { job: true });
      if (currentJob && currentJob.killed) throw new Error('cancelled');
      if (a.code !== 0) throw new Error('Analyse impossible :\n' + a.err.slice(-500));
      measured = E.parseLoudnormJson(a.err);
    }
    const args = E.buildSampleArgs({ ...p, measured }, inT, len, tmp, preview);
    args.splice(1, 0, '-progress', 'pipe:1', '-stats_period', '0.5');
    const base = useLoud ? 0.3 : 0;
    const r = await runCollect(FFMPEG(), args, progressParser(len, (v) => send('job:progress', { phase: 'Échantillon : encodage', value: base + v * (1 - base) })), { job: true });
    if (currentJob && currentJob.killed) throw new Error('cancelled');
    if (r.code !== 0) throw new Error('Échantillon impossible :\n' + r.err.slice(-700));
    fs.renameSync(tmp, p.sampleOut); currentJob = null;
    return { ok: true, sampleOut: p.sampleOut, size: fs.statSync(p.sampleOut).size, previewUrl: pathToFileURL(preview).href };
  } catch (e) {
    currentJob = null; try { fs.unlinkSync(tmp); } catch (x) { /* ignore */ }
    return e.message === 'cancelled' ? { ok: false, cancelled: true } : { ok: false, error: e.message };
  }
});

// ---------- Mises à jour : application (app.asar) et FFmpeg (BtbN) ----------
const REPO = 'agentia-GIT/Surround-Studio';
const FF_ASSET = 'ffmpeg-master-latest-win64-gpl.zip';
const UA = { 'User-Agent': 'SurroundStudio-Updater', Accept: 'application/vnd.github+json' };
function buildNumber() {
  try { return Number(JSON.parse(fs.readFileSync(path.join(__dirname, 'build-info.json'), 'utf8')).build) || 0; } catch (e) { return 0; }
}
const codecDir = () => path.dirname(FFMPEG());
const ffStampFile = () => path.join(codecDir(), 'ffmpeg-update.json');
async function ghJson(url) {
  const r = await net.fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`GitHub a répondu ${r.status}`);
  return r.json();
}
async function download(url, dest, onProgress) {
  const r = await net.fetch(url, { headers: { 'User-Agent': UA['User-Agent'] } });
  if (!r.ok) throw new Error(`Téléchargement refusé (${r.status})`);
  const total = Number(r.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(dest); const reader = r.body.getReader(); let got = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    await new Promise((res, rej) => out.write(value, (e) => (e ? rej(e) : res())));
    got += value.length; if (onProgress) onProgress(total ? got / total : 0);
  }
  await new Promise((res) => out.end(res));
  return got;
}
async function latestApp() {
  const rel = await ghJson(`https://api.github.com/repos/${REPO}/releases/latest`);
  const m = /build-(\d+)/.exec(rel.tag_name || '');
  const asset = (rel.assets || []).find((a) => a.name === 'app.asar');
  return { build: m ? Number(m[1]) : 0, tag: rel.tag_name, asset };
}
async function latestFfmpeg() {
  const rel = await ghJson('https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/tags/latest');
  const asset = (rel.assets || []).find((a) => a.name === FF_ASSET);
  if (!asset) throw new Error('Archive FFmpeg introuvable');
  return asset;
}
function ffStamp() { try { return JSON.parse(fs.readFileSync(ffStampFile(), 'utf8')); } catch (e) { return null; } }

ipcMain.handle('update:check', async () => {
  const out = { win: process.platform === 'win32', packaged: app.isPackaged, app: { current: buildNumber() }, ffmpeg: {} };
  try { out.lastLog = fs.readFileSync(path.join(app.getPath('userData'), 'update.log'), 'utf8').trim().split('\n').slice(-3).join('\n'); } catch (e) { out.lastLog = ''; }
  try {
    const l = await latestApp();
    out.app.latest = l.build; out.app.tag = l.tag; out.app.available = !!l.asset && l.build > out.app.current && out.packaged && out.win;
  } catch (e) { out.app.error = e.message; }
  try {
    const a = await latestFfmpeg(); const st = ffStamp();
    out.ffmpeg.latestDate = a.updated_at; out.ffmpeg.size = a.size; out.ffmpeg.currentDate = st ? st.updated_at : null;
    out.ffmpeg.available = out.win && (!st || new Date(st.updated_at) < new Date(a.updated_at));
    out.ffmpeg.unknown = !st;
  } catch (e) { out.ffmpeg.error = e.message; }
  try {
    const r = await runCollect(FFMPEG(), ['-version']);
    out.ffmpeg.version = (/ffmpeg version (\S+)/.exec(r.err) || [])[1] || '';
  } catch (e) { out.ffmpeg.version = ''; }
  return out;
});

ipcMain.handle('update:app', async () => {
  try {
    if (!app.isPackaged || process.platform !== 'win32') throw new Error('Mise à jour disponible uniquement dans l’application Windows installée.');
    const l = await latestApp();
    if (!l.asset) throw new Error('Aucun correctif publié.');
    let dest = path.join(process.resourcesPath, 'app.asar.new');
    const prog = (v) => send('update:progress', { what: 'app', value: v });
    try { await download(l.asset.browser_download_url, dest, prog); } catch (e) {
      if (e.code === 'EACCES' || e.code === 'EPERM') { dest = tmpName('app.asar.new'); await download(l.asset.browser_download_url, dest, prog); } else throw e;
    }
    if (fs.statSync(dest).size !== l.asset.size) throw new Error('Téléchargement incomplet.');
    const code = `process.noAsar=true;const fs=require('fs'),cp=require('child_process');
const [pid,src,dst,exe,logf]=process.argv.slice(1);
const log=(m)=>{try{fs.appendFileSync(logf,new Date().toISOString()+' '+m+'\\n')}catch(e){}};
const alive=(p)=>{try{process.kill(+p,0);return true}catch(e){return false}};
const wait=(ms)=>new Promise((r)=>setTimeout(r,ms));
(async()=>{log('attente fin de l application');for(let i=0;i<300&&alive(pid);i++)await wait(200);
let ok=false;const sz=fs.statSync(src).size,tmp=dst+'.tmp',bak=dst+'.bak';
for(let i=0;i<60&&!ok;i++){try{
fs.copyFileSync(src,tmp);if(fs.statSync(tmp).size!==sz)throw Object.assign(new Error('taille'),{code:'SIZE'});
try{fs.unlinkSync(bak)}catch(e){}
let had=false;try{fs.renameSync(dst,bak);had=true}catch(e){if(e.code!=='ENOENT')throw e}
try{fs.renameSync(tmp,dst)}catch(e){if(had){try{fs.renameSync(bak,dst)}catch(x){}}throw e}
ok=fs.statSync(dst).size===sz;if(!ok&&had){try{fs.unlinkSync(dst);fs.renameSync(bak,dst)}catch(x){}}
if(ok){try{fs.unlinkSync(src)}catch(e){}}
}catch(e){log('copie : '+e.code);try{fs.unlinkSync(tmp)}catch(x){}await wait(300)}}
log(ok?'app.asar remplace (sauvegarde app.asar.bak)':'ECHEC du remplacement - ancienne version conservee');
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
cp.spawn(exe,[],{detached:true,stdio:'ignore',env}).unref();log('relance');})();`;
    const target = path.join(process.resourcesPath, 'app.asar');
    spawn(process.execPath, ['-e', code, String(process.pid), dest, target, process.execPath, path.join(app.getPath('userData'), 'update.log')], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }).unref();
    setTimeout(() => app.quit(), 600);
    return { ok: true, build: l.build };
  } catch (e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('update:ffmpeg', async () => {
  const work = path.join(os.tmpdir(), `surround-ffupd-${Date.now()}`);
  try {
    if (process.platform !== 'win32') throw new Error('Mise à jour de FFmpeg disponible uniquement sous Windows.');
    if (currentJob) throw new Error('Une conversion est en cours.');
    const asset = await latestFfmpeg();
    fs.mkdirSync(work, { recursive: true });
    const zip = path.join(work, 'ffmpeg.zip');
    await download(asset.browser_download_url, zip, (v) => send('update:progress', { what: 'ffmpeg', value: v * 0.9 }));
    send('update:progress', { what: 'ffmpeg', value: 0.92, phase: 'Extraction' });
    const x = await runCollect('tar', ['-xf', zip, '-C', work]);
    if (x.code !== 0) throw new Error('Extraction impossible :\n' + x.err.slice(-300));
    const find = (dir, name) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { const r = find(p, name); if (r) return r; } else if (e.name.toLowerCase() === name) return p;
      }
      return null;
    };
    const ff = find(work, 'ffmpeg.exe'); const fp = find(work, 'ffprobe.exe');
    if (!ff || !fp) throw new Error('ffmpeg.exe introuvable dans l’archive.');
    fs.mkdirSync(codecDir(), { recursive: true });
    fs.copyFileSync(ff, path.join(codecDir(), 'ffmpeg.exe')); fs.copyFileSync(fp, path.join(codecDir(), 'ffprobe.exe'));
    fs.writeFileSync(ffStampFile(), JSON.stringify({ updated_at: asset.updated_at, installed: new Date().toISOString() }));
    send('update:progress', { what: 'ffmpeg', value: 1 });
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; } finally { try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) { /* ignore */ } }
});

ipcMain.handle('job:cancel', () => { if (currentJob) { currentJob.kill(); } return true; });
