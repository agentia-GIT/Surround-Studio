'use strict';
/* Surround Studio — interface (processus de rendu) */
const $ = (id) => document.getElementById(id);
const S = {
  eng: null, media: null, audioIndex: 0, wave: null, formatId: 'ac3', layout: '5.1',
  gains: {}, speed: 1, loop: false, zoom: 1, outPath: '', busy: false, losslessKbps: null, estToken: 0,
};
const video = $('video');
const FIN_SPEEDS = [0.25, 0.5, 1, 2, 4];

// ---------- Utilitaires ----------
const fmtSize = (b) => (b >= 1e9 ? (b / 1e9).toFixed(2) + ' Go' : (b / 1e6).toFixed(1) + ' Mo');
const pad = (n, l = 2) => String(n).padStart(l, '0');
function timecode(t, fps) {
  fps = Math.round(fps || 25); t = Math.max(0, t || 0);
  const total = Math.floor(t); const f = Math.min(fps - 1, Math.floor((t - total) * fps + 1e-4));
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}:${pad(f)}`;
}
const fps = () => (S.media && S.media.video ? S.media.video.fps : 25);
const srcCh = () => (S.media ? S.media.audio[S.audioIndex].channels : 2);
const srcType = () => (srcCh() === 1 ? 'mono' : 'stéréo');

// ---------- Initialisation ----------
(async function init() {
  S.eng = await window.api.info();
  const pill = $('engineState');
  pill.textContent = S.eng.ok ? `FFmpeg ${S.eng.version.split('-')[0]} prêt` : 'FFmpeg introuvable (dossier codec)';
  pill.classList.add(S.eng.ok ? 'ok' : 'bad');
  buildFormats();
  fillLoudness();
  bind();
  window.api.onProgress(({ phase, value }) => {
    $('jobPhase').textContent = phase; $('jobPct').textContent = Math.round(value * 100) + ' %'; $('jobBar').style.width = value * 100 + '%';
  });
})();

function fillLoudness() {
  const sel = $('optLoud');
  Object.entries(S.eng.engine.loudness).forEach(([k, v]) => { const o = document.createElement('option'); o.value = k; o.textContent = v.label; sel.appendChild(o); });
  sel.value = 'atsc';
}

// ---------- Format de sortie ----------
const CHECK = '<svg viewBox="0 0 24 24"><path d="M5 12l5 5L20 7"/></svg>';
function buildFormats() {
  const box = $('formats'); box.innerHTML = '';
  ['ac3', 'dts', 'truehd'].forEach((id) => {
    const f = S.eng.engine.formats[id];
    const b = document.createElement('button');
    b.className = 'fmt' + (id === S.formatId ? ' sel' : ''); b.dataset.id = id; b.setAttribute('role', 'radio');
    b.innerHTML = `<span class="k">${CHECK}</span><span class="n">${f.label}</span><span class="d">${f.detail}</span>`;
    b.onclick = () => selectFormat(id);
    box.appendChild(b);
  });
  renderLayoutRow();
}

function selectFormat(id) {
  S.formatId = id; const f = S.eng.engine.formats[id];
  if (!f.layouts.includes(S.layout)) S.layout = f.layouts[0];
  document.querySelectorAll('.fmt').forEach((b) => b.classList.toggle('sel', b.dataset.id === id));
  S.losslessKbps = null;
  renderLayoutRow(); resetGains(); renderStrips(); updateEstimate(); suggestOutput(); measureLossless();
}

function renderLayoutRow() {
  const f = S.eng.engine.formats[S.formatId]; const row = $('layoutRow'); row.innerHTML = '<span class="lbl">Disposition</span>';
  ['5.1'].forEach((l) => {
    const b = document.createElement('button'); b.className = 'seg' + (l === S.layout ? ' sel' : ''); b.textContent = l;
    const ok = f.layouts.includes(l); b.disabled = !ok;
    if (!ok) b.title = (f.layoutsUnavailable && f.layoutsUnavailable[l]) || `${f.short} n’est pas proposé en ${l}`;
    b.onclick = () => { S.layout = l; renderLayoutRow(); resetGains(); renderStrips(); updateEstimate(); };
    row.appendChild(b);
  });
}

function resetGains() {
  S.gains = S.media ? window.EngineClientDefaults(srcCh(), S.layout) : {};
}
// Gains par défaut (miroir de engine.defaultGains, évite un aller-retour IPC)
window.EngineClientDefaults = (ch, layout) => {
  const mono = ch === 1;
  const base = mono ? { FL: -6, FR: -6, FC: 0, LFE: -3, SL: -12, SR: -12, BL: -15, BR: -15 } : { FL: 0, FR: 0, FC: 0, LFE: 0, SL: -2, SR: -2, BL: -5, BR: -5 };
  const out = {}; S.eng.engine.layouts[layout].channels.forEach((c) => { out[c] = base[c]; }); return out;
};

const CH = {
  FL: ['L', 'Avant gauche', 'Musique, effets larges'], FR: ['R', 'Avant droite', 'Musique, effets larges'],
  FC: ['C', 'Centre', 'Dialogues'], LFE: ['LFE', 'Basses fréquences', 'Caisson 20–120 Hz'],
  SL: ['Ls', 'Surround gauche', 'Ambiance latérale'], SR: ['Rs', 'Surround droit', 'Ambiance latérale'],
  BL: ['Lrs', 'Surround arrière G', 'Précision arrière'], BR: ['Rrs', 'Surround arrière D', 'Précision arrière'],
};
function procText(c) {
  const mono = srcCh() === 1; const boost = +$('optBoost').value;
  switch (c) {
    case 'FC': return `Passe-haut 80 Hz · anti-boue 250 Hz −1,5 dB · présence 3 kHz +3 dB · compresseur 3:1${$('optAuto').checked ? ' · nivellement voix' : ''} · +${boost} dB · limiteur −1 dBFS`;
    case 'FL': case 'FR': return mono ? 'Pseudo-stéréo décorrélée (retards 11/17 ms) · passe-haut 150 Hz' : 'Extraction du centre (−25 %) · creux 2,5 kHz −1,5 dB';
    case 'LFE': return 'Somme mono · passe-bas 120 Hz (2×) · passe-haut 20 Hz';
    case 'SL': case 'SR': return mono ? 'Ambiance par écho 40/70 ms · passe-haut 100 Hz · passe-bas 9 kHz' : 'Différence L−R (phase opposée) · passe-haut 100 Hz · retard 12 ms';
    default: return mono ? 'Ambiance diffuse écho 60/90 ms · passe-haut 120 Hz · passe-bas 8 kHz' : 'Différence L−R · passe-haut 120 Hz · retard 25 ms';
  }
}
function renderStrips() {
  const box = $('strips');
  if (!S.media) return;
  const f = S.eng.engine.formats[S.formatId]; const L = S.eng.engine.layouts[S.layout];
  $('trackTitle').textContent = `${f.label} · ${S.layout} · source ${srcType()}`;
  box.innerHTML = '';
  L.channels.forEach((c) => {
    const [short, long, role] = CH[c];
    const d = document.createElement('div'); d.className = 'strip' + (c === 'FC' ? ' center' : c === 'LFE' ? ' lfe' : '');
    const val = S.gains[c];
    d.innerHTML = `<div class="top"><span class="ch">${short}</span><div><div class="nm">${long}</div><div class="rl">${role}</div></div></div>
      <div class="g"><input type="range" min="-20" max="12" step="0.5" value="${val}"><output>${fmtDb(val)}</output></div>
      <div class="proc">${procText(c)}</div>`;
    const r = d.querySelector('input'); const o = d.querySelector('output');
    r.oninput = () => { S.gains[c] = +r.value; o.textContent = fmtDb(+r.value); };
    r.ondblclick = () => { const def = window.EngineClientDefaults(srcCh(), S.layout)[c]; r.value = def; r.oninput(); };
    box.appendChild(d);
  });
}
const fmtDb = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1).replace('.', ',') + ' dB';

// ---------- Estimation du poids ----------
function updateEstimate() {
  if (!S.media) return;
  const m = S.media; const f = S.eng.engine.formats[S.formatId]; const keep = $('optKeep').checked;
  const chn = S.eng.engine.layouts[S.layout].channels.length;
  let kbps; let tag = '';
  if (f.pcm) kbps = f.bitrateKbps;
  else if (f.lossless) { kbps = S.losslessKbps || chn * 24 * 48 * (f.ratio || 0.55); tag = S.losslessKbps ? 'mesuré sur 20 s' : 'estimation approximative'; }
  else kbps = f.bitrateKbps;
  const newTrack = kbps * 125 * m.duration;
  const origAudio = m.audio.reduce((a, x) => a + (x.bitRate || 0) / 8 * m.duration, 0);
  const base = m.size - (keep ? 0 : origAudio);
  const total = (base + newTrack) * 1.002;
  $('estTotal').textContent = '≈ ' + fmtSize(total);
  $('estBase').textContent = fmtSize(base); $('estNew').textContent = fmtSize(newTrack);
  $('estTag').textContent = tag;
  $('barBase').style.width = (base / total * 100) + '%'; $('barNew').style.width = (newTrack / total * 100) + '%';
}

let measureTimer;
function measureLossless() {
  const f = S.eng.engine.formats[S.formatId]; if (!S.media || f.pcm || !f.lossless) return;
  const token = ++S.estToken; clearTimeout(measureTimer);
  measureTimer = setTimeout(async () => {
    const k = await window.api.estimate(jobParams(true));
    if (token === S.estToken && k) { S.losslessKbps = k; updateEstimate(); }
  }, 500);
}

// ---------- Chargement d'un média ----------
async function loadFile(file) {
  if (!file || S.busy) return;
  showLoading('Analyse du fichier…');
  try {
    const m = await window.api.probe(file);
    if (!m.audio.length) throw new Error('Aucune piste audio dans ce fichier.');
    S.media = m; S.audioIndex = 0; S.wave = null; S.zoom = 1;
    document.body.classList.add('has-media'); $('dropHint').classList.add('hidden');
    $('fileChip').classList.remove('hidden');
    $('fileChip').innerHTML = `<b>${m.name}</b> · ${m.video ? `${m.video.width}×${m.video.height} ${m.video.codec.toUpperCase()} ${m.video.fps.toFixed(3).replace(/\.?0+$/, '')} i/s` : 'audio seul'} · ${fmtSize(m.size)}`;
    await setVideoSource(m.fileUrl, file);
    fillTrackSelect(); onTrackChanged(true);
    $('btnConvert').disabled = !S.eng.ok;
    $('result').classList.add('hidden');
    $('tcTotal').textContent = timecode(m.duration, fps());
  } catch (e) { showResult(`Impossible d’ouvrir le fichier :\n${e.message}`, true); }
  hideLoading();
}

async function setVideoSource(url, file) {
  if (!S.media.video) { video.removeAttribute('src'); return; }
  await new Promise((resolve) => {
    let done = false; const fin = () => { if (!done) { done = true; resolve(); } };
    video.onloadeddata = () => { video.onerror = null; fin(); };
    video.onerror = async () => {
      try { showLoading('Création d’un aperçu compatible…'); video.onerror = fin; video.src = await window.api.proxy(file); } catch (e) { fin(); }
    };
    video.src = url; video.load();
    setTimeout(fin, 15000);
  });
}

function fillTrackSelect() {
  const w = $('trackSelWrap'); const sel = $('trackSel'); sel.innerHTML = '';
  S.media.audio.forEach((a, i) => { const o = document.createElement('option'); o.value = i; o.textContent = `#${i + 1} · ${a.codec.toUpperCase()} ${a.channels === 1 ? 'mono' : a.channels === 2 ? 'stéréo' : a.channels + ' ch'}${a.lang ? ' · ' + a.lang : ''}`; sel.appendChild(o); });
  w.classList.toggle('hidden', S.media.audio.length < 2);
  sel.onchange = () => { S.audioIndex = +sel.value; onTrackChanged(false); };
}

async function onTrackChanged(first) {
  const a = S.media.audio[S.audioIndex];
  const badges = [`<span class="badge acc">${a.channels === 1 ? 'Mono' : a.channels === 2 ? 'Stéréo' : a.channels + ' canaux'}</span>`, `<span class="badge">${a.codec.toUpperCase()}</span>`, `<span class="badge">${(a.sampleRate / 1000).toFixed(1).replace('.0', '')} kHz</span>`];
  if (a.bitRate) badges.push(`<span class="badge">${Math.round(a.bitRate / 1000)} kbps</span>`);
  if (a.channels > 2) badges.push('<span class="badge warn">Déjà multicanal : downmix stéréo puis ré-upmix</span>');
  $('srcInfo').innerHTML = badges.join('');
  $('lanesLabel').innerHTML = (a.channels === 1 ? ['M'] : ['L', 'R']).map((x) => `<span>${x}</span>`).join('');
  resetGains(); renderStrips(); updateEstimate(); suggestOutput(); measureLossless();
  S.wave = null; drawTimeline();
  S.wave = await window.api.waveform({ file: S.media.file, audioIndex: S.audioIndex, channels: a.channels, duration: S.media.duration });
  drawTimeline();
}

function suggestOutput() {
  if (!S.media) return;
  const f = S.eng.engine.formats[S.formatId];
  const base = S.media.file.replace(/\.[^.\\/]+$/, '');
  S.outPath = `${base}.${f.short}-${S.layout.replace('.', '')}.mkv`;
  $('outPath').value = S.outPath;
}

// ---------- Timeline ----------
const cv = $('tlCanvas');
function drawTimeline() {
  const scroll = $('tlScroll'); const inner = $('tlInner');
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(scroll.clientWidth, Math.floor(scroll.clientWidth * S.zoom)); const h = scroll.clientHeight;
  inner.style.width = w + 'px';
  cv.width = w * dpr; cv.height = h * dpr; cv.style.width = w + 'px'; cv.style.height = h + 'px';
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
  $('zLabel').textContent = S.zoom.toFixed(S.zoom < 10 ? 1 : 0).replace('.0', '') + '×';
  if (!S.media) return;
  const dur = S.media.duration; const rulerH = 22;
  // règle
  g.fillStyle = '#10141d'; g.fillRect(0, 0, w, rulerH);
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  const minPx = 90; const step = steps.find((s) => (s / dur) * w >= minPx) || 3600;
  g.font = '10px "Cascadia Mono",Consolas,monospace'; g.fillStyle = '#7d869e'; g.strokeStyle = '#2a3144'; g.lineWidth = 1;
  for (let t = 0; t <= dur; t += step) {
    const x = Math.round((t / dur) * w) + 0.5;
    g.beginPath(); g.moveTo(x, rulerH - 8); g.lineTo(x, rulerH); g.stroke();
    g.fillText(timecode(t, fps()).slice(0, step < 1 ? 11 : 8), x + 4, 13);
    const sub = step / 5; for (let k = 1; k < 5; k++) { const xs = Math.round(((t + sub * k) / dur) * w) + 0.5; g.beginPath(); g.moveTo(xs, rulerH - 4); g.lineTo(xs, rulerH); g.stroke(); }
  }
  // pistes
  const lanes = S.wave ? S.wave.channels : (srcCh() === 1 ? 1 : 2);
  const laneH = (h - rulerH - 8) / lanes;
  for (let l = 0; l < lanes; l++) {
    const y0 = rulerH + 4 + l * laneH; const mid = y0 + laneH / 2;
    g.fillStyle = l % 2 ? '#0e1119' : '#0f131c'; g.fillRect(0, y0, w, laneH - 2);
    g.strokeStyle = '#1d2333'; g.beginPath(); g.moveTo(0, mid); g.lineTo(w, mid); g.stroke();
    if (!S.wave) continue;
    const grad = g.createLinearGradient(0, y0, 0, y0 + laneH); grad.addColorStop(0, '#8b7bff'); grad.addColorStop(0.5, '#35e0c8'); grad.addColorStop(1, '#8b7bff');
    g.fillStyle = grad;
    const B = S.wave.buckets; const mn = S.wave.min[l]; const mx = S.wave.max[l];
    for (let x = 0; x < w; x++) {
      const b0 = Math.floor((x / w) * B); const b1 = Math.max(b0 + 1, Math.floor(((x + 1) / w) * B));
      let lo = 0; let hi = 0; for (let b = b0; b < b1 && b < B; b++) { if (mn[b] < lo) lo = mn[b]; if (mx[b] > hi) hi = mx[b]; }
      const amp = (laneH - 6) / 2; const top = mid - hi * amp; const bot = mid - lo * amp;
      g.fillRect(x, top, 1, Math.max(1, bot - top));
    }
  }
  movePlayhead();
}

function movePlayhead() {
  if (!S.media) return;
  const w = $('tlInner').clientWidth; const t = video.currentTime || 0; const x = (t / S.media.duration) * w;
  $('playhead').style.left = x + 'px';
  const sc = $('tlScroll');
  if (!video.paused && (x < sc.scrollLeft || x > sc.scrollLeft + sc.clientWidth - 40)) sc.scrollLeft = Math.max(0, x - 80);
}

function seekFromEvent(ev) {
  if (!S.media) return;
  const r = $('tlInner').getBoundingClientRect(); const x = Math.min(Math.max(0, ev.clientX - r.left), r.width);
  video.currentTime = (x / r.width) * S.media.duration; tick();
}

// ---------- Transport ----------
function tick() {
  const t = video.currentTime || 0;
  const tc = timecode(t, fps()); $('tcMain').textContent = tc; $('tcBig').textContent = tc; movePlayhead();
}
let rafId;
function loop() { tick(); if (!video.paused) rafId = requestAnimationFrame(loop); }
const PLAY = '<path d="M8 5v14l11-7z"/>'; const PAUSE = '<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>';
video.addEventListener('play', () => { $('icoPlay').innerHTML = PAUSE; loop(); });
video.addEventListener('pause', () => { $('icoPlay').innerHTML = PLAY; tick(); });
video.addEventListener('seeked', tick); video.addEventListener('timeupdate', () => { if (video.paused) tick(); });
video.addEventListener('ended', () => { if (S.loop) { video.currentTime = 0; video.play(); } });

function act(a) {
  if (!S.media) return;
  const f = 1 / fps();
  const seek = (d) => { video.pause(); video.currentTime = Math.min(S.media.duration, Math.max(0, video.currentTime + d)); };
  switch (a) {
    case 'start': video.currentTime = 0; break;
    case 'end': video.currentTime = Math.max(0, S.media.duration - f); break;
    case 'back5': seek(-5); break;
    case 'fwd5': seek(5); break;
    case 'frameBack': seek(-f); break;
    case 'frameFwd': seek(f); break;
    case 'play': video.paused ? video.play() : video.pause(); break;
    case 'stop': video.pause(); video.currentTime = 0; break;
    default:
  }
  tick();
}

// ---------- Conversion ----------
function jobParams(forEstimate) {
  return {
    input: S.media.file, output: S.outPath, probe: S.media, audioIndex: S.audioIndex, formatId: S.formatId, layout: S.layout,
    gains: S.gains, keepOriginal: $('optKeep').checked,
    options: { dialogueBoostDb: +$('optBoost').value, dialogueAutoLevel: $('optAuto').checked, loudness: $('optLoud').value },
  };
}

async function convert() {
  if (!S.media || S.busy) return;
  if (S.outPath.toLowerCase() === S.media.file.toLowerCase()) { showResult('Le fichier de sortie ne peut pas écraser la source.', true); return; }
  S.busy = true; video.pause();
  $('btnConvert').disabled = true; $('jobBox').classList.remove('hidden'); $('result').classList.add('hidden');
  $('jobBar').style.width = '0%'; $('jobPhase').textContent = 'Préparation…';
  const r = await window.api.start(jobParams());
  S.busy = false; $('btnConvert').disabled = false; $('jobBox').classList.add('hidden');
  if (r.ok) {
    const s = r.sync; const good = s.durationDeltaMs <= 50 && s.startDeltaMs <= 50;
    const html = `<b class="ok">Conversion terminée</b><br>Fichier : <b>${r.output.split(/[\\/]/).pop()}</b> · ${fmtSize(r.size)}<br>` +
      `Pistes audio : ${r.tracks} · nouvelle piste ${r.codec.toUpperCase()} ${r.channels} canaux (par défaut)<br>` +
      `Synchro : écart de durée ${s.durationDeltaMs} ms · décalage de départ ${s.startDeltaMs} ms ` +
      (good ? '<span class="ok">✔ synchronisé</span>' : '<span class="warn">⚠ à vérifier</span>') +
      (r.measured ? `<br>Loudness mesuré avant normalisation : ${(+r.measured.input_i).toFixed(1)} LUFS · crête ${(+r.measured.input_tp).toFixed(1)} dBTP` : '') +
      `<br><button class="btn small" id="btnReveal" style="margin-top:8px">Afficher dans le dossier</button>`;
    showResult(html, false, true);
    $('btnReveal').onclick = () => window.api.reveal(r.output);
  } else if (!r.cancelled) showResult(r.error, true);
  else showResult('Conversion annulée.', false);
}

function showResult(html, err, isHtml) {
  const el = $('result'); el.classList.remove('hidden'); el.classList.toggle('err', !!err);
  if (err || !isHtml) el.textContent = html; else el.innerHTML = html;
}
function showLoading(t) { $('loadingText').textContent = t; $('loading').classList.remove('hidden'); }
function hideLoading() { $('loading').classList.add('hidden'); }

// ---------- Liaisons ----------
function bind() {
  $('btnOpen').onclick = async () => { const f = await window.api.openDialog(); if (f) loadFile(f); };
  $('btnBrowse').onclick = async () => { if (!S.media) return; const p = await window.api.saveDialog(S.outPath); if (p) { S.outPath = p; $('outPath').value = p; } };
  $('btnConvert').onclick = convert; $('btnCancel').onclick = () => window.api.cancel();
  $('btnResetGains').onclick = () => { resetGains(); renderStrips(); };
  document.querySelectorAll('.tbtn[data-act]').forEach((b) => { b.onclick = () => act(b.dataset.act); });
  $('btnLoop').onclick = () => { S.loop = !S.loop; $('btnLoop').classList.toggle('on', S.loop); video.loop = S.loop; };
  $('speed').onchange = (e) => { video.playbackRate = +e.target.value; };
  $('optBoost').oninput = (e) => { $('outBoost').textContent = '+' + e.target.value.replace('.', ',') + ' dB'; renderStrips(); };
  $('optAuto').onchange = renderStrips;
  $('optKeep').onchange = updateEstimate; $('optLoud').onchange = () => {};
  $('zIn').onclick = () => zoomBy(1.6); $('zOut').onclick = () => zoomBy(1 / 1.6); $('zFit').onclick = () => { S.zoom = 1; drawTimeline(); };
  const sc = $('tlScroll');
  sc.addEventListener('wheel', (e) => { if (e.ctrlKey) { e.preventDefault(); zoomBy(e.deltaY < 0 ? 1.25 : 0.8, e); } }, { passive: false });
  let drag = false;
  sc.addEventListener('mousedown', (e) => { drag = true; seekFromEvent(e); });
  window.addEventListener('mousemove', (e) => { if (drag) seekFromEvent(e); });
  window.addEventListener('mouseup', () => { drag = false; });
  new ResizeObserver(() => drawTimeline()).observe(sc);
  // Glisser-déposer
  const wrap = document.body;
  ['dragenter', 'dragover'].forEach((ev) => wrap.addEventListener(ev, (e) => { e.preventDefault(); $('videoWrap').classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => wrap.addEventListener(ev, (e) => { e.preventDefault(); $('videoWrap').classList.remove('drag'); }));
  wrap.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) loadFile(window.api.pathForFile(f)); });
  // Raccourcis magnétoscope
  window.addEventListener('keydown', (e) => {
    if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.key !== ' ') return;
    const map = { ' ': 'play', ArrowLeft: 'frameBack', ArrowRight: 'frameFwd', j: 'back5', J: 'back5', l: 'fwd5', L: 'fwd5', k: 'stop', K: 'stop', Home: 'start', End: 'end' };
    if (map[e.key]) { e.preventDefault(); if (e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { video.currentTime += e.key === 'ArrowLeft' ? -1 : 1; tick(); } else act(map[e.key]); }
  });
}
function zoomBy(k, ev) {
  const sc = $('tlScroll'); const before = sc.scrollLeft + (ev ? ev.clientX - sc.getBoundingClientRect().left : sc.clientWidth / 2);
  const ratio = before / $('tlInner').clientWidth;
  S.zoom = Math.min(60, Math.max(1, S.zoom * k)); drawTimeline();
  sc.scrollLeft = ratio * $('tlInner').clientWidth - (ev ? ev.clientX - sc.getBoundingClientRect().left : sc.clientWidth / 2);
}
