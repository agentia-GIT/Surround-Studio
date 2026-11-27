'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const E = require('./engine');
const { probe } = require('./probe');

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

function createWindow() {
  win = new BrowserWindow({
    width: 1480, height: 940, minWidth: 1180, minHeight: 760, backgroundColor: '#0b0d12', show: false,
    title: 'Surround Studio', autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0b0d12', symbolColor: '#aab1c5', height: 44 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (currentJob) currentJob.kill(); app.quit(); });

const send = (ch, payload) => { if (win && !win.isDestroyed()) win.webContents.send(ch, payload); };

// ---------- Utilitaires ----------
function runCollect(bin, args, onLine) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true });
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
    currentJob = p;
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
  currentJob = null;
  return { ffmpeg: FFMPEG(), ok, version, engine: JSON.parse(JSON.stringify({ formats: E.FORMATS, layouts: E.LAYOUTS, loudness: E.LOUDNESS_TARGETS })) };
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

// Forme d'onde : décodage mono/stéréo 4 kHz, pics min/max par colonne
ipcMain.handle('media:waveform', (_e, { file, audioIndex, channels, duration }) => new Promise((resolve, reject) => {
  const ch = channels === 1 ? 1 : 2; const sr = 4000; const BUCKETS = 4000;
  const per = Math.max(1, Math.ceil((duration * sr) / BUCKETS));
  const mn = [new Float32Array(BUCKETS + 2), new Float32Array(BUCKETS + 2)];
  const mx = [new Float32Array(BUCKETS + 2), new Float32Array(BUCKETS + 2)];
  let frame = 0; let carry = Buffer.alloc(0);
  const p = spawn(FFMPEG(), ['-v', 'error', '-nostdin', '-i', file, '-map', `0:a:${audioIndex}`, '-ac', String(ch), '-ar', String(sr), '-f', 's16le', '-'], { windowsHide: true });
  p.stdout.on('data', (chunk) => {
    const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
    const fsz = 2 * ch; const n = Math.floor(buf.length / fsz);
    for (let i = 0; i < n; i++) {
      const b = Math.min(BUCKETS, Math.floor(frame / per));
      for (let c = 0; c < ch; c++) {
        const v = buf.readInt16LE(i * fsz + c * 2) / 32768;
        if (v < mn[c][b]) mn[c][b] = v; if (v > mx[c][b]) mx[c][b] = v;
      }
      frame++;
    }
    carry = buf.subarray(n * fsz);
  });
  p.on('error', reject);
  p.on('close', () => resolve({ channels: ch, buckets: Math.min(BUCKETS, Math.ceil(frame / per)) || 1,
    min: mn.slice(0, ch).map((a) => Array.from(a)), max: mx.slice(0, ch).map((a) => Array.from(a)) }));
}));

// Proxy de prévisualisation (sans piste audio) quand Chromium ne sait pas lire le codec
ipcMain.handle('media:proxy', async (_e, file) => {
  const out = path.join(os.tmpdir(), `surround-proxy-${Date.now()}.mp4`);
  const r = await runCollect(FFMPEG(), ['-hide_banner', '-y', '-nostdin', '-i', file, '-map', '0:v:0', '-an', '-sn', '-vf', 'scale=-2:540:flags=fast_bilinear,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30', '-g', '12', '-movflags', '+faststart', out]);
  currentJob = null;
  if (r.code !== 0) throw new Error('Proxy de prévisualisation impossible :\n' + r.err.slice(-300));
  return pathToFileURL(out).href;
});

// Estimation empirique pour les formats sans perte : encode 20 s représentatives
ipcMain.handle('estimate:sample', async (_e, p) => {
  const dur = p.probe.duration; const len = Math.min(20, dur);
  const ss = Math.max(0, dur * 0.4 - len / 2);
  const out = path.join(os.tmpdir(), `surround-est-${Date.now()}.mkv`);
  const args = E.buildEncodeArgs({ ...p, input: p.input, output: out, keepOriginal: false, measured: null, options: { ...p.options, loudness: 'off' } });
  const i = args.indexOf('-i');
  args.splice(i, 0, '-ss', String(ss), '-t', String(len));
  args.splice(args.indexOf(out), 0, '-f', 'matroska');
  const r = await runCollect(FFMPEG(), args.filter((a) => a !== 'pipe:1' && a !== '-progress' && a !== '-stats_period' && a !== '0.5'));
  currentJob = null;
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
      const a = await runCollect(FFMPEG(), E.buildAnalysisArgs(p), progressParser(total, (v) => send('job:progress', { phase: 'Analyse du loudness', value: v * 0.3 })));
      if (currentJob && currentJob.killed) cancelled = true;
      if (cancelled) throw new Error('cancelled');
      if (a.code !== 0) throw new Error('Analyse impossible :\n' + a.err.slice(-500));
      const j = E.parseLoudnormJson(a.err);
      if (j) measured = j;
    }
    const args = E.buildEncodeArgs({ ...p, measured });
    args.splice(args.length - 1, 1, '-f', 'matroska', tmp);
    const base = useLoud ? 0.3 : 0;
    const r = await runCollect(FFMPEG(), args, progressParser(total, (v) => send('job:progress', { phase: 'Encodage et remux MKV', value: base + v * (1 - base) })));
    if (currentJob && currentJob.killed) cancelled = true;
    if (cancelled) throw new Error('cancelled');
    if (r.code !== 0) throw new Error('Encodage impossible :\n' + r.err.slice(-700));
    fs.renameSync(tmp, p.output);
    currentJob = null;
    // Contrôle de synchronisation
    const out = await probe(FFPROBE(), p.output);
    const na = out.audio[0];
    const sync = {
      durationDeltaMs: Math.round(Math.abs((na.duration || 0) - (out.video ? out.video.duration : out.duration)) * 1000),
      startDeltaMs: Math.round(Math.abs((na.startTime || 0) - (out.video ? out.video.startTime : 0)) * 1000),
    };
    return { ok: true, output: p.output, size: out.size, tracks: out.audio.length, codec: na.codec, channels: na.channels, sync, measured };
  } catch (e) {
    currentJob = null;
    try { fs.unlinkSync(tmp); } catch (x) { /* ignore */ }
    if (e.message === 'cancelled') return { ok: false, cancelled: true };
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('job:cancel', () => { if (currentJob) { currentJob.kill(); } return true; });
