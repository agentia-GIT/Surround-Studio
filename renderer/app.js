'use strict';
/* Surround Studio — interface (processus de rendu) */
const $ = (id) => document.getElementById(id);
const RULER = 24; const SEC = 30; const GAP = 12; const ROW_HEAD = 30; const ROW_CH = 24; const ROW_OUT = 30; const GUTTER = 300; const MAX_SEL = 120;
const S = {
  eng: null, media: null, convIndex: 0, mute: [], waves: [], audios: [], outWave: null, formatId: 'ac3', formatId2: null, layout: '5.1',
  gains: {}, loop: false, zoom: 1, outPath: '', busy: false, losslessKbps: null, estToken: 0, gen: 0, owGen: 0,
  disabled: [], chMute: [], chOff: [], expanded: [], gains2: null, outMute: {}, outOff: {}, ac: null, nodes: [], sel: null, sample: null, sampleAudio: null, ab: 'src', stopAtB: false, upd: null,
};
const video = $('video');

// ---------- Utilitaires ----------
const fmtSize = (b) => (b >= 1e9 ? (b / 1e9).toFixed(2) + ' Go' : (b / 1e6).toFixed(1) + ' Mo');
const pad = (n, l = 2) => String(n).padStart(l, '0');
function timecode(t, f) {
  f = Math.round(f || 25); t = Math.max(0, t || 0);
  const total = Math.floor(t); const fr = Math.min(f - 1, Math.floor((t - total) * f + 1e-4));
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}:${pad(fr)}`;
}
const fps = () => (S.media && S.media.video ? S.media.video.fps : 25);
const srcCh = () => (S.media ? S.media.audio[S.convIndex].channels : 2);
const fmtDb = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1).replace('.', ',') + ' dB';
const ICO_SPK = '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9zM16.5 8.5a5 5 0 0 1 0 7"/></svg>';
const ICO_SPK_OFF = '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9zM17 9l5 6M22 9l-5 6"/></svg>';
const ICO_PWR = '<svg viewBox="0 0 24 24"><path d="M12 3v9M6.4 6.6a8 8 0 1 0 11.2 0"/></svg>';
const CH_NAMES = { 1: ['M'], 2: ['L', 'R'], 3: ['L', 'R', 'C'], 4: ['L', 'R', 'Ls', 'Rs'], 5: ['L', 'R', 'C', 'Ls', 'Rs'],
  6: ['L', 'R', 'C', 'LFE', 'Ls', 'Rs'], 7: ['L', 'R', 'C', 'LFE', 'Cs', 'Ls', 'Rs'], 8: ['L', 'R', 'C', 'LFE', 'Lrs', 'Rrs', 'Ls', 'Rs'] };
const WA2FF = { 8: [0, 1, 2, 3, 6, 7, 4, 5] };         // Web Audio 7.1 : L R C LFE SL SR RL RR
const MIX_DIALOG = { L: [0.707, 0], R: [0, 0.707], C: [1.414, 1.414], LFE: [0.5, 0.5], Ls: [0.5, 0], Rs: [0, 0.5], Lrs: [0.5, 0], Rrs: [0, 0.5], M: [0.8, 0.8], Cs: [0.5, 0.5] };
const mixTable = () => (($('optDown') && $('optDown').value) === 'dialog' ? MIX_DIALOG : MIX);
const MIX = { L: [1, 0], R: [0, 1], C: [0.707, 0.707], LFE: [0.5, 0.5], Ls: [0.707, 0], Rs: [0, 0.707], Lrs: [0.5, 0], Rrs: [0, 0.5], M: [0.8, 0.8], Cs: [0.5, 0.5] };
const chCount = (a) => Math.min(8, Math.max(1, a.channels || 2));
const chNames = (a) => CH_NAMES[chCount(a)] || Array.from({ length: chCount(a) }, (_, k) => 'Ch' + (k + 1));
const CHECK = '<svg viewBox="0 0 24 24"><path d="M5 12l5 5L20 7"/></svg>';

// ---------- Initialisation ----------
(async function init() {
  await refreshInfo();
  buildFormats(); fillLoudness(); bind();
  window.api.onProgress(({ phase, value }) => {
    $('jobPhase').textContent = phase; $('jobPct').textContent = Math.round(value * 100) + ' %'; $('jobBar').style.width = value * 100 + '%';
    if (busy.has('job')) busy.set('job', { sub: phase, value });
  });
  window.api.onDemux(onDemuxTrack);
  window.api.onDemuxProgress((v) => { if (S.load && v.gen === S.load.gen) { S.load.prog[v.index] = Math.max(S.load.prog[v.index] || 0, v.value); loadProgress(); } });
  window.api.onWaveProgress((v) => {
    if (S.load && !S.load.outDone) { S.load.out = Math.max(S.load.out, v.value); loadProgress(); } else if (busy.has('wave')) busy.set('wave', { value: v.value });
  });
  window.api.onUpdateProgress(onUpdateProgress);
  loadHw();
  setTimeout(() => checkUpdates(true), 2500);
})();

async function refreshInfo() {
  S.eng = await window.api.info();
  const pill = $('engineState');
  pill.className = 'pill nodrag ' + (S.eng.ok ? 'ok' : 'bad');
  pill.textContent = S.eng.ok ? `FFmpeg ${S.eng.version.split('-')[0]} prêt` : 'FFmpeg introuvable (dossier codec)';
  pill.title = `Application · build ${S.eng.build}`;
}

function fillLoudness() {
  const sel = $('optLoud');
  Object.entries(S.eng.engine.loudness).forEach(([k, v]) => { const o = document.createElement('option'); o.value = k; o.textContent = v.label; sel.appendChild(o); });
  sel.value = 'atsc';
  const dm = $('optDown');
  Object.entries(S.eng.engine.downmix).forEach(([k, v]) => { const o = document.createElement('option'); o.value = k; o.textContent = v.label; dm.appendChild(o); });
  dm.value = 'itu';
}

// ---------- Format de sortie ----------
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
  buildFormats2();
  renderLayoutRow();
}
// 2ᵉ sortie : « Aucune » ou l'un des deux autres formats (jamais le même que la sortie 1)
function buildFormats2() {
  const box = $('formats2'); box.innerHTML = '';
  const mk = (id, n, d) => {
    const b = document.createElement('button');
    const dis = id && id === S.formatId;
    b.className = 'fmt' + (id ? '' : ' none') + ((S.formatId2 || null) === id ? ' sel' : '') + (dis ? ' off' : '');
    b.dataset.id = id || ''; b.setAttribute('role', 'radio'); b.disabled = dis;
    b.innerHTML = `<span class="k">${CHECK}</span><span class="n">${n}</span><span class="d">${d}</span>`;
    b.onclick = () => selectFormat2(id);
    box.appendChild(b);
  };
  mk(null, 'Aucune', 'une seule piste encodée');
  ['ac3', 'dts', 'truehd'].forEach((id) => { const f = S.eng.engine.formats[id]; mk(id, f.label, f.detail); });
}
function selectFormat2(id) {
  S.formatId2 = id; buildFormats2();
  S.losslessKbps = null; invalidateSample();
  updateEstimate(); suggestOutput(); rebuildTimeline();
}
function selectFormat(id) {
  S.formatId = id;
  if (S.formatId2 === id) S.formatId2 = null;
  document.querySelectorAll('#formats .fmt').forEach((b) => b.classList.toggle('sel', b.dataset.id === id));
  buildFormats2();
  S.losslessKbps = null; invalidateSample();
  updateEstimate(); suggestOutput(); measureLossless(); rebuildTimeline();
}
function renderLayoutRow() {
  const row = $('layoutRow'); row.innerHTML = '<span class="lbl">Disposition</span>';
  const b = document.createElement('button'); b.className = 'seg sel'; b.textContent = '5.1'; row.appendChild(b);
}

// Gains par défaut (miroir de engine.defaultGains)
function defaultGains(ch) {
  const base = ch === 1 ? { FL: -6, FR: -6, FC: 0, LFE: -3, SL: -12, SR: -12 } : { FL: 0, FR: 0, FC: 0, LFE: 0, SL: -2, SR: -2 };
  return { ...base };
}
function resetGains() { S.gains = S.media ? defaultGains(srcCh()) : {}; }

const CH = {
  FL: ['L', 'Avant G', 'Avant gauche', 'Musique, effets larges'], FR: ['R', 'Avant D', 'Avant droite', 'Musique, effets larges'],
  FC: ['C', 'Centre', 'Centre', 'Dialogues'], LFE: ['LFE', 'Basses', 'Basses fréquences', 'Caisson 20–120 Hz'],
  SL: ['Ls', 'Surr. G', 'Surround gauche', 'Ambiance latérale'], SR: ['Rs', 'Surr. D', 'Surround droit', 'Ambiance latérale'],
};
function procText(c) {
  const mono = srcCh() === 1; const boost = +$('optBoost').value;
  switch (c) {
    case 'FC': return `Passe-haut 80 Hz · anti-boue 250 Hz −1,5 dB · présence 3 kHz +3 dB · compresseur 3:1${$('optAuto').checked ? ' · nivellement voix' : ''} · +${boost} dB · limiteur −1 dBFS`;
    case 'FL': case 'FR': return mono ? 'Pseudo-stéréo décorrélée (retards 11/17 ms) · passe-haut 150 Hz' : 'Extraction du centre (−25 %) · creux 2,5 kHz −1,5 dB';
    case 'LFE': return 'Somme mono · passe-bas 120 Hz (2×) · passe-haut 20 Hz';
    default: return mono ? 'Ambiance par écho 40/70 ms · passe-haut 100 Hz · passe-bas 9 kHz' : 'Différence L−R (phase opposée) · passe-haut 100 Hz · retard 12 ms';
  }
}

// ---------- Estimation du poids ----------
function updateEstimate() {
  if (!S.media) return;
  const m = S.media; const f = S.eng.engine.formats[S.formatId]; const keep = $('optKeep').checked;
  let kbps; let tag = '';
  if (f.lossless) { kbps = S.losslessKbps || 6 * 24 * 48 * (f.ratio || 0.55); tag = S.losslessKbps ? 'mesuré sur 20 s' : 'estimation approximative'; } else kbps = f.bitrateKbps;
  let newTrack = kbps * 125 * m.duration;
  if (S.formatId2) { const f2 = S.eng.engine.formats[S.formatId2]; newTrack += (f2.lossless ? 6 * 24 * 48 * (f2.ratio || 0.55) : f2.bitrateKbps) * 125 * m.duration; if (f2.lossless) tag = tag || 'estimation approximative'; }
  const bytes = (x) => (x.bitRate || 0) / 8 * m.duration;
  const removed = m.audio.reduce((a, x, i) => a + (!keep || S.disabled[i] ? bytes(x) : 0), 0);
  const base = m.size - removed;
  const total = (base + newTrack) * 1.002;
  $('estTotal').textContent = '≈ ' + fmtSize(total);
  $('estBase').textContent = fmtSize(base); $('estNew').textContent = fmtSize(newTrack); $('estTag').textContent = tag;
  $('barBase').style.width = (base / total * 100) + '%'; $('barNew').style.width = (newTrack / total * 100) + '%';
}
let measureTimer;
function measureLossless() {
  const f = S.eng.engine.formats[S.formatId]; if (!S.media || !f.lossless) return;
  const token = ++S.estToken; clearTimeout(measureTimer);
  measureTimer = setTimeout(async () => {
    busy.begin('est', { title: 'Estimation du poids', sub: 'Encodage d’un extrait de 20 s…', value: null, delay: 400 });
    const k = await window.api.estimate(jobParams());
    if (token === S.estToken) { busy.end('est'); if (k) { S.losslessKbps = k; updateEstimate(); } }
  }, 500);
}

// ---------- Chargement d'un média ----------
async function loadFile(file) {
  if (!file || S.busy || busy.blocking()) return;
  S.load = null;
  showLoading('Analyse du fichier…');
  try {
    const m = await window.api.probe(file);
    if (!m.audio.length) throw new Error('Aucune piste audio dans ce fichier.');
    video.pause(); S.audios.forEach((a) => a && a.pause()); if (S.sampleAudio) S.sampleAudio.pause();
    S.media = m; S.gen++; S.waves = m.audio.map(() => null); S.audios = m.audio.map(() => null); S.outWave = null;
    S.zoom = 1; S.sel = null; S.sample = null; S.sampleAudio = null; S.ab = 'src';
    S.convIndex = Math.max(0, m.audio.findIndex((a) => a.channels <= 2));
    S.mute = m.audio.map((_, i) => i !== S.convIndex); S.disabled = m.audio.map(() => false); S.outMute = {}; S.outOff = {};
    S.chMute = m.audio.map((a) => Array(chCount(a)).fill(false)); S.chOff = m.audio.map((a) => Array(chCount(a)).fill(false)); S.expanded = m.audio.map(() => true);
    S.nodes.forEach((n) => { try { n.el.pause(); } catch (e) { /* ignore */ } }); S.nodes = [];
    document.body.classList.add('has-media'); $('dropHint').classList.add('hidden');
    $('fileChip').classList.remove('hidden');
    $('fileChip').innerHTML = `<b>${m.name}</b> · ${m.video ? `${m.video.width}×${m.video.height} ${m.video.codec.toUpperCase()} ${m.video.fps.toFixed(3).replace(/\.?0+$/, '')} i/s` : 'audio seul'} · ${fmtSize(m.size)}`;
    await setVideoSource(m.fileUrl, file);
    resetGains(); updateSrcInfo(); rebuildTimeline(); updateEstimate(); suggestOutput(); measureLossless();
    updateSelUi(); invalidateSample();
    updateConvertEnabled(); $('result').classList.add('hidden');
    $('tcTotal').textContent = timecode(m.duration, fps());
    // démux de toutes les pistes (aperçu + forme d'onde), puis forme d'onde de sortie
    const gen = S.gen;
    S.load = { gen, n: m.audio.length, prog: m.audio.map(() => 0), done: m.audio.map(() => false), out: 0, outDone: false };
    busy.set('load', { title: 'Chargement des pistes', value: 0 }); loadProgress();
    window.api.demux({ file: m.file, tracks: m.audio.map((a) => ({ index: a.index, channels: a.channels })), duration: m.duration, gen })
      .then(() => { if (S.load && S.load.gen === gen) { S.load.done.fill(true); S.load.prog.fill(1); loadProgress(); } });
    computeOutWave();
  } catch (e) { S.load = null; showResult(`Impossible d’ouvrir le fichier :\n${e.message}`, true); }
  if (!S.load) hideLoading();
}
// Progression globale du chargement : pistes source (démux + forme d'onde) + forme d'onde de sortie
function loadProgress() {
  const L = S.load; if (!L) return;
  const sum = L.prog.reduce((x, y) => x + y, 0) + (L.outDone ? 1 : L.out);
  const value = Math.min(1, sum / (L.n + 1));
  const nDone = L.done.filter(Boolean).length;
  const parts = [`Pistes source ${nDone}/${L.n}`, L.outDone ? 'sortie prête' : `forme d’onde de sortie ${Math.round(L.out * 100)} %`];
  if (nDone >= L.n && L.outDone) { S.load = null; busy.end('load'); return; }
  busy.set('load', { title: 'Chargement des pistes', sub: parts.join(' · '), value });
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

function audioCtx() {
  if (!S.ac) S.ac = new (window.AudioContext || window.webkitAudioContext)();
  return S.ac;
}
// Chaque piste : élément audio -> séparation des canaux -> gain par canal -> downmix stéréo -> sortie
function buildTrackGraph(i, el) {
  const a = S.media.audio[i]; const n = chCount(a); const ac = audioCtx(); const names = chNames(a);
  const src = ac.createMediaElementSource(el); const sp = ac.createChannelSplitter(n); const mg = ac.createChannelMerger(2);
  src.channelCountMode = 'explicit'; src.channelCount = n; src.channelInterpretation = 'discrete';
  src.connect(sp);
  const gains = []; const mixes = [];
  for (let k = 0; k < n; k++) {
    const ffk = (WA2FF[n] || [])[k] !== undefined ? WA2FF[n][k] : k;       // indice FFmpeg du canal Web Audio k
    const g = ac.createGain(); sp.connect(g, k); gains[ffk] = g;
    const gl = ac.createGain(); g.connect(gl); gl.connect(mg, 0, 0);
    const gr = ac.createGain(); g.connect(gr); gr.connect(mg, 0, 1);
    mixes.push({ name: names[ffk], gl, gr });
  }
  mg.connect(ac.destination);
  gains.mixes = mixes; applyMixTable(gains);
  return gains;
}
function applyMixTable(gains) {
  const T = mixTable();
  (gains.mixes || []).forEach((m) => { const [l, r] = T[m.name] || [0.5, 0.5]; m.gl.gain.value = l; m.gr.gain.value = r; });
}
function onDemuxTrack(v) {
  if (!S.media || v.gen !== S.gen) return;
  S.waves[v.index] = v.wave;
  if (S.load && S.load.gen === v.gen) { S.load.done[v.index] = true; S.load.prog[v.index] = 1; }
  if (v.ok && v.previewUrl) {
    const el = new Audio(v.previewUrl); el.preload = 'auto'; el.playbackRate = video.playbackRate;
    try { S.nodes[v.index] = { el, gains: buildTrackGraph(v.index, el) }; } catch (e) { S.nodes[v.index] = { el, gains: [] }; }
    S.audios[v.index] = el; el.currentTime = video.currentTime;
    if (!video.paused) { audioCtx().resume(); el.play().catch(() => {}); }
    applyAudioState();
  }
  drawTimeline();
  loadProgress();
}

const chKind = (a) => (a.channels === 1 ? 'Mono' : a.channels === 2 ? 'Stéréo' : a.channels === 6 ? '5.1' : a.channels === 8 ? '7.1' : a.channels + ' canaux');
function renderSrcPick() {
  const sel = $('srcPick'); if (!S.media) return;
  sel.innerHTML = '';
  S.media.audio.forEach((a, i) => {
    const o = document.createElement('option'); o.value = i; o.disabled = !!S.disabled[i];
    o.textContent = `#${i + 1} · ${a.lang ? a.lang.toUpperCase() + ' · ' : ''}${a.codec.toUpperCase()} · ${chKind(a)}${a.bitRate ? ' · ' + Math.round(a.bitRate / 1000) + ' kbps' : ''}`;
    sel.appendChild(o);
  });
  sel.value = String(S.convIndex);
  const n = S.media.audio.length;
  sel.disabled = n < 2;
  $('srcPickHint').textContent = n < 2 ? 'Une seule piste audio dans ce fichier.' : `${n} pistes audio détectées — choisissez celle à convertir (écoute et table de montage suivent).`;
}
function updateSrcInfo() {
  renderSrcPick();
  const a = S.media.audio[S.convIndex];
  const badges = [`<span class="badge acc">Conversion : piste #${S.convIndex + 1}</span>`, `<span class="badge">${a.channels === 1 ? 'Mono' : a.channels === 2 ? 'Stéréo' : a.channels + ' canaux'}</span>`,
    `<span class="badge">${a.codec.toUpperCase()}</span>`, `<span class="badge">${(a.sampleRate / 1000).toFixed(1).replace('.0', '')} kHz</span>`];
  if (a.channels > 2) badges.push('<span class="badge warn">Multicanal : downmix puis upmix</span>');
  $('srcInfo').innerHTML = badges.join('');
}

function suggestOutput() {
  if (!S.media) return;
  const f = S.eng.engine.formats[S.formatId];
  const f2 = S.formatId2 ? S.eng.engine.formats[S.formatId2] : null;
  S.outPath = `${S.media.file.replace(/\.[^.\\/]+$/, '')}.${f.short}${f2 ? '+' + f2.short : ''}-51.mkv`;
  $('outPath').value = S.outPath;
}

// ---------- Choix de la piste à convertir / mute ----------
function selectConvTrack(i) {
  if (i === S.convIndex || S.disabled[i]) return;
  S.convIndex = i;
  S.mute = S.media.audio.map((_, k) => k !== i);   // on n'entend que la piste choisie (réglable ensuite)
  resetGains(); invalidateSample(); updateSrcInfo(); rebuildTimeline(); applyAudioState();
  S.losslessKbps = null; updateEstimate(); measureLossless(); computeOutWave();
}
function toggleMute(i) { if (S.disabled[i]) return; S.mute[i] = !S.mute[i]; rebuildTimeline(); applyAudioState(); }
function toggleDisable(i) {
  S.disabled[i] = !S.disabled[i];
  if (S.disabled[i]) S.mute[i] = true;
  if (S.disabled[i] && i === S.convIndex) {
    const next = S.media.audio.findIndex((_, k) => !S.disabled[k]);
    if (next >= 0) { S.disabled[i] = true; S.convIndex = -1; selectConvTrack(next); S.mute[next] = false; }
  }
  rebuildTimeline(); applyAudioState(); updateEstimate(); updateConvertEnabled();
}
function toggleOut(c, kind) {
  const m = kind === 'mute' ? S.outMute : S.outOff; m[c] = !m[c];
  invalidateSample(); rebuildTimeline();
}
const chLongName = (n) => ({ M: 'Mono', L: 'Gauche', R: 'Droite', C: 'Centre', LFE: 'Basses (LFE)', Ls: 'Surround G', Rs: 'Surround D', Lrs: 'Arrière G', Rrs: 'Arrière D', Cs: 'Arrière C' }[n] || n);
const hasConvTrack = () => !!S.media && S.media.audio.some((_, i) => !S.disabled[i]);
function updateConvertEnabled() {
  const ok = !!S.media && S.eng.ok && hasConvTrack();
  $('btnConvert').disabled = !ok || S.busy;
  updateSelUi();
}

// ---------- Forme d'onde de sortie ----------
let owTimer;
function computeOutWave() {
  if (!S.media) return;
  S.outWave = null; drawTimeline();
  clearTimeout(owTimer);
  const gen = ++S.owGen;
  const loading = !!S.load && !S.load.outDone;
  if (!loading) busy.begin('wave', { title: 'Mise à jour des pistes', sub: 'Calcul de la forme d’onde de sortie…', value: 0, delay: 300 });
  owTimer = setTimeout(async () => {
    const w = await window.api.waveformOut({ input: S.media.file, audioIndex: S.convIndex, sourceChannels: srcCh(), srcChannels: srcCh(), srcMask: srcMask(), layout: S.layout,
      options: { dialogueAutoLevel: $('optAuto').checked, downmix: $('optDown').value }, duration: S.media.duration });
    if (gen === S.owGen) {
      S.outWave = w; drawTimeline();
      if (loading && S.load) { S.load.outDone = true; S.load.out = 1; loadProgress(); } else busy.end('wave');
    }
  }, 350);
}

// ---------- Timeline : lignes ----------
function outChannels() { return S.eng.engine.layouts[S.layout].channels; }
function layoutRows() {
  const rows = []; let y = RULER;
  const n = S.media.audio.length;
  rows.push({ type: 'sec', kind: 'src', y, h: SEC, label: 'Source', sub: `son d’origine · ${n} piste${n > 1 ? 's' : ''}` }); y += SEC;
  S.media.audio.forEach((a, i) => {
    rows.push({ type: 'src', i, y, h: ROW_HEAD }); y += ROW_HEAD;
    if (S.expanded[i]) chNames(a).forEach((nm, k) => { rows.push({ type: 'srcch', i, k, nm, y, h: ROW_CH }); y += ROW_CH; });
  });
  rows.push({ type: 'gap', y, h: GAP }); y += GAP;
  const f = S.eng.engine.formats[S.formatId];
  rows.push({ type: 'sec', kind: 'out', y, h: SEC, label: 'Sortie', sub: `${f.short}${S.formatId2 ? ' + ' + S.eng.engine.formats[S.formatId2].short : ''} ${S.layout} · issue de la piste #${S.convIndex + 1}` }); y += SEC;
  outChannels().forEach((c) => { rows.push({ type: 'out', c, y, h: ROW_OUT }); y += ROW_OUT; });
  return { rows, total: y };
}
let LAY = null;

function rebuildTimeline() {
  const g = $('gCol');
  if (!S.media) { g.innerHTML = ''; return; }
  LAY = layoutRows();
  g.innerHTML = '<div class="g-ruler">Pistes</div>';
  LAY.rows.forEach((r) => {
    const d = document.createElement('div');
    if (r.type === 'sec') { d.className = 'g-sec ' + r.kind; d.innerHTML = `${r.label}<small>${r.sub}</small>`; g.appendChild(d); return; }
    if (r.type === 'gap') { d.className = 'g-gap'; g.appendChild(d); return; }
    d.style.height = r.h + 'px';
    if (r.type === 'src') {
      const a = S.media.audio[r.i]; const isConv = r.i === S.convIndex;
      const off = S.disabled[r.i]; const mu = S.mute[r.i]; const ex = S.expanded[r.i];
      d.className = 'g-row src head' + (isConv ? ' convert' : '') + (off ? ' disabled' : '');
      const lang = a.lang ? ` · ${a.lang.toUpperCase()}` : '';
      const kind = a.channels === 1 ? 'Mono' : a.channels === 2 ? 'Stéréo' : a.channels === 6 ? '5.1' : a.channels === 8 ? '7.1' : `${a.channels} canaux`;
      d.innerHTML = `<button class="chev${ex ? ' open' : ''}" title="${ex ? 'Replier les canaux' : 'Déplier les canaux'}"><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg></button>
        <button class="pick" title="${off ? 'Piste désactivée' : 'Convertir cette piste'}"><i></i></button>
        <button class="ibtn mute${mu ? ' on' : ''}" title="${mu ? 'Réactiver le son de la piste' : 'Piste muette à la lecture'}">${mu ? ICO_SPK_OFF : ICO_SPK}</button>
        <button class="ibtn off${off ? ' on' : ''}" title="${off ? 'Réactiver la piste' : 'Désactiver la piste (ignorée : ni écoute, ni conversion, ni conservation)'}">${ICO_PWR}</button>
        <div class="lbl"><b>#${r.i + 1}${lang} · ${a.codec.toUpperCase()}</b><span>${kind}${a.bitRate ? ' · ' + Math.round(a.bitRate / 1000) + ' kbps' : ''}${isConv ? ' · À CONVERTIR' : off ? ' · DÉSACTIVÉE' : ''}</span></div>`;
      d.querySelector('.chev').onclick = () => { S.expanded[r.i] = !S.expanded[r.i]; rebuildTimeline(); };
      d.querySelector('.pick').onclick = () => selectConvTrack(r.i);
      d.querySelector('.mute').onclick = () => toggleMute(r.i);
      d.querySelector('.off').onclick = () => toggleDisable(r.i);
      d.querySelector('.lbl').onclick = () => selectConvTrack(r.i);
    } else if (r.type === 'srcch') {
      const trackOff = S.disabled[r.i]; const mu = S.chMute[r.i][r.k]; const off = S.chOff[r.i][r.k];
      d.className = 'g-row src sub' + (trackOff || off ? ' disabled' : '') + (r.i === S.convIndex ? ' convert-sub' : '');
      d.innerHTML = `<span class="ch sm">${r.nm}</span><div class="lbl"><b>${chLongName(r.nm)}</b></div>
        <button class="ibtn mute${mu ? ' on' : ''}" title="${mu ? 'Réactiver ce canal' : 'Canal muet à la lecture'}">${mu ? ICO_SPK_OFF : ICO_SPK}</button>
        <button class="ibtn off${off ? ' on' : ''}" title="${off ? 'Réactiver ce canal' : 'Désactiver ce canal (exclu de la conversion et de l’écoute)'}">${ICO_PWR}</button>`;
      d.querySelector('.mute').onclick = () => { S.chMute[r.i][r.k] = !S.chMute[r.i][r.k]; rebuildTimeline(); applyAudioState(); };
      d.querySelector('.off').onclick = () => { S.chOff[r.i][r.k] = !S.chOff[r.i][r.k]; invalidateSample(); rebuildTimeline(); applyAudioState(); if (r.i === S.convIndex) computeOutWave(); };
    } else {
      const [short, nm, long, role] = CH[r.c];
      const off = !!S.outOff[r.c]; const mu = !!S.outMute[r.c];
      d.className = 'g-row out' + (r.c === 'FC' ? ' fc' : r.c === 'LFE' ? ' lfe' : '') + (off ? ' disabled' : '');
      d.title = `${long} — ${role}\n${procText(r.c)}`;
      const val = S.gains[r.c];
      d.innerHTML = `<span class="ch">${short}</span><div class="lbl"><b>${nm}</b></div>
        <button class="ibtn mute${mu ? ' on' : ''}" title="${mu ? 'Rétablir le canal' : 'Canal muet (silence dans la conversion)'}">${mu ? ICO_SPK_OFF : ICO_SPK}</button>
        <button class="ibtn off${off ? ' on' : ''}" title="${off ? 'Réactiver le canal' : 'Désactiver le canal (non traité, sortie silencieuse)'}">${ICO_PWR}</button>
        <div class="gs"><input type="range" min="-20" max="12" step="0.5" value="${val}" ${off ? 'disabled' : ''}><output>${fmtDb(val)}</output></div>`;
      d.querySelector('.mute').onclick = () => toggleOut(r.c, 'mute');
      d.querySelector('.off').onclick = () => toggleOut(r.c, 'off');
      const rg = d.querySelector('input'); const o = d.querySelector('output');
      rg.oninput = () => { S.gains[r.c] = +rg.value; o.textContent = fmtDb(+rg.value); invalidateSample(); drawTimeline(); };
      rg.ondblclick = () => { rg.value = defaultGains(srcCh())[r.c]; rg.oninput(); };
    }
    g.appendChild(d);
  });
  drawTimeline();
}

// ---------- Timeline : dessin ----------
const cv = $('tlCanvas');
const viewW = () => Math.max(50, $('tlScroll').clientWidth - GUTTER);
const trackW = () => Math.max(viewW(), Math.floor(viewW() * S.zoom));
let drawQueued = false;
function drawTimeline() { if (drawQueued) return; drawQueued = true; requestAnimationFrame(() => { drawQueued = false; drawNow(); }); }

function peaksLane(g, wave, lane, x0, W, vw, y0, lh, k, style) {
  if (!wave) return;
  const mid = y0 + lh / 2; const amp = (lh - 3) / 2; const B = wave.buckets;
  const lanes = lane < 0 ? wave.min.map((_, c) => c) : [lane];
  g.fillStyle = style;
  for (let x = 0; x < vw; x++) {
    const b0 = Math.floor(((x0 + x) / W) * B); const b1 = Math.max(b0 + 1, Math.floor(((x0 + x + 1) / W) * B));
    let lo = 0; let hi = 0;
    for (const c of lanes) { const mn = wave.min[c]; const mx = wave.max[c]; for (let b = b0; b < b1 && b < B; b++) { if (mn[b] < lo) lo = mn[b]; if (mx[b] > hi) hi = mx[b]; } }
    lo = Math.max(-1, lo * k); hi = Math.min(1, hi * k);
    const top = mid - hi * amp; const bot = mid - lo * amp;
    g.fillRect(x, top, 1, Math.max(1, bot - top));
  }
}

function drawNow() {
  const sc = $('tlScroll'); const tCol = $('tCol');
  if (!S.media || !LAY) { cv.width = 1; cv.height = 1; return; }
  const dpr = window.devicePixelRatio || 1; const vw = viewW(); const vh = sc.clientHeight; const W = trackW(); const dur = S.media.duration;
  tCol.style.width = W + 'px'; tCol.style.height = LAY.total + 'px';
  cv.width = Math.floor(vw * dpr); cv.height = Math.floor(vh * dpr); cv.style.width = vw + 'px'; cv.style.height = vh + 'px';
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, vw, vh);
  const x0 = sc.scrollLeft; const sy = sc.scrollTop;
  $('zLabel').textContent = S.zoom.toFixed(S.zoom < 10 ? 1 : 0).replace('.0', '') + '×';

  // graduation (pas adapté au zoom)
  const steps = [0.04, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  const step = steps.find((s) => (s / dur) * W >= 90) || 3600;
  const tStart = Math.floor((x0 / W) * dur / step) * step; const tEnd = ((x0 + vw) / W) * dur;

  // fond + pistes (décalées par le défilement vertical)
  LAY.rows.forEach((r) => {
    const y = r.y - sy; if (y + r.h < RULER || y > vh) return;
    if (r.type === 'gap') { g.fillStyle = '#080a0f'; g.fillRect(0, y, vw, r.h); return; }
    if (r.type === 'sec') {
      const gr = g.createLinearGradient(0, 0, vw, 0); const col = r.kind === 'src' ? '109,134,201' : '53,224,200';
      gr.addColorStop(0, `rgba(${col},.20)`); gr.addColorStop(1, `rgba(${col},.03)`); g.fillStyle = '#0f131b'; g.fillRect(0, y, vw, r.h); g.fillStyle = gr; g.fillRect(0, y, vw, r.h);
      return;
    }
    g.fillStyle = r.type === 'out' ? '#0e1219' : '#0d1119'; g.fillRect(0, y, vw, r.h - 1);
    g.fillStyle = '#1a2030'; g.fillRect(0, y + r.h - 1, vw, 1);
    if (r.type === 'src' || r.type === 'srcch') {
      const wv = S.waves[r.i]; const isConv = r.i === S.convIndex; const tm = S.mute[r.i]; const td = S.disabled[r.i];
      const head = r.type === 'src'; const lane = head ? -1 : r.k;
      const cm = !head && S.chMute[r.i][r.k]; const co = !head && S.chOff[r.i][r.k];
      g.globalAlpha = (td || co) ? 0.12 : (tm || cm) ? 0.35 : head && S.expanded[r.i] ? 0.55 : 1;
      g.fillStyle = '#1a2030'; g.fillRect(0, y + r.h / 2, vw, 1);
      if (wv) {
        const gr = g.createLinearGradient(0, y, 0, y + r.h);
        if (isConv) { gr.addColorStop(0, '#8b7bff'); gr.addColorStop(0.5, '#35e0c8'); gr.addColorStop(1, '#8b7bff'); } else { gr.addColorStop(0, '#5b6a8f'); gr.addColorStop(1, '#6f7fa6'); }
        peaksLane(g, wv, lane, x0, W, vw, y + 1, r.h - 2, 1, gr);
      } else if (head) { g.fillStyle = '#5c647a'; g.font = '11px "Segoe UI",sans-serif'; g.fillText('Démux de la piste…', 12, y + r.h / 2 + 4); }
      g.globalAlpha = 1;
    } else {
      g.fillStyle = '#1a2030'; g.fillRect(0, y + r.h / 2, vw, 1);
      if (S.outWave) {
        const idx = outChannels().indexOf(r.c);
        const k = (S.outMute[r.c] || S.outOff[r.c]) ? 0 : Math.pow(10, (S.gains[r.c] + (r.c === 'FC' ? +$('optBoost').value : 0)) / 20);
        const col = r.c === 'FC' ? '#a99cff' : r.c === 'LFE' ? '#ffb454' : '#35e0c8';
        peaksLane(g, S.outWave, idx, x0, W, vw, y + 1, r.h - 3, k, col);
      } else if (r.c === 'FL') { g.fillStyle = '#5c647a'; g.font = '11px "Segoe UI",sans-serif'; g.fillText('Calcul de la forme d’onde de sortie…', 12, y + r.h / 2 + 4); }
    }
  });
  // lignes de graduation légères à travers les pistes
  g.strokeStyle = 'rgba(255,255,255,.035)'; g.lineWidth = 1;
  for (let t = tStart; t <= tEnd + step; t += step) { const x = Math.round((t / dur) * W - x0) + 0.5; g.beginPath(); g.moveTo(x, RULER); g.lineTo(x, vh); g.stroke(); }
  // règle (fixe en haut)
  g.fillStyle = '#10141d'; g.fillRect(0, 0, vw, RULER); g.fillStyle = '#232837'; g.fillRect(0, RULER - 1, vw, 1);
  g.font = '10px "Cascadia Mono",Consolas,monospace'; g.strokeStyle = '#3a4258';
  for (let t = tStart; t <= tEnd + step; t += step) {
    const x = Math.round((t / dur) * W - x0) + 0.5;
    g.beginPath(); g.moveTo(x, RULER - 8); g.lineTo(x, RULER - 1); g.stroke();
    g.fillStyle = '#8c94aa'; g.fillText(timecode(t, fps()).slice(0, step < 1 ? 11 : 8), x + 4, 15);
    const sub = step / 5; for (let k = 1; k < 5; k++) { const xs = Math.round(((t + sub * k) / dur) * W - x0) + 0.5; g.beginPath(); g.moveTo(xs, RULER - 4); g.lineTo(xs, RULER - 1); g.stroke(); }
  }
  movePlayhead(); placeSelection();
}

function xOfTime(t) { return (t / S.media.duration) * trackW(); }
function movePlayhead() {
  if (!S.media) return;
  const x = xOfTime(video.currentTime || 0); $('playhead').style.left = x + 'px';
  const sc = $('tlScroll'); const vx = x - sc.scrollLeft;
  if (!video.paused && (vx < 0 || vx > viewW() - 30)) sc.scrollLeft = Math.max(0, x - 80);
}
const tFromEvent = (ev) => {
  const r = $('tCol').getBoundingClientRect(); const x = Math.min(Math.max(0, ev.clientX - r.left), r.width);
  return (x / r.width) * S.media.duration;
};

// ---------- Sélection (échantillon) ----------
function setSel(a, b) {
  const dur = S.media.duration; a = Math.max(0, Math.min(a, b)); b = Math.min(dur, Math.max(a, b));
  if (b - a > MAX_SEL) b = a + MAX_SEL;
  S.sel = b - a >= 0.5 ? { a, b } : null; invalidateSample(); updateSelUi(); placeSelection();
}
function placeSelection() {
  const el = $('selRegion');
  if (!S.sel || !S.media) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden'); el.classList.toggle('ready', !!S.sample);
  el.style.left = xOfTime(S.sel.a) + 'px'; el.style.width = Math.max(2, xOfTime(S.sel.b) - xOfTime(S.sel.a)) + 'px';
}
function updateSelUi() {
  const has = !!S.sel; const ok = !!S.media && !S.busy;
  $('btnClearSel').classList.toggle('hidden', !has);
  $('selInfo').innerHTML = has ? `<b>${timecode(S.sel.a, fps())}</b> → <b>${timecode(S.sel.b, fps())}</b> · ${(S.sel.b - S.sel.a).toFixed(1).replace('.', ',')} s` : 'Glissez sur les pistes pour sélectionner';
  const can = ok && hasConvTrack(); $('btnTest').disabled = !can; $('btnTest2').disabled = !can;
  $('btnTest').textContent = has ? 'Tester l’échantillon' : 'Tester 20 s';
  $('abBox').classList.toggle('hidden', !S.sample); $('btnRevealSample').classList.toggle('hidden', !S.sample);
  document.querySelectorAll('.ab .seg').forEach((b) => b.classList.toggle('sel', b.dataset.ab === S.ab));
}
function invalidateSample() {
  if (S.sample) { if (S.sampleAudio) S.sampleAudio.pause(); S.sample = null; S.sampleAudio = null; S.ab = 'src'; S.stopAtB = false; applyAudioState(); }
  updateSelUi(); placeSelection();
}

// Aller-retour : encode seulement la zone sélectionnée avec les réglages actuels, puis l'écoute
async function testSample() {
  if (!S.media || S.busy) return;
  if (!S.sel) { const t = video.currentTime || 0; setSel(t, Math.min(S.media.duration, t + 20)); }
  if (!S.sel) { showResult('Sélection trop courte.', true); return; }
  video.pause(); S.busy = true; updateSelUi();
  $('btnConvert').disabled = true; $('jobBox').classList.remove('hidden'); $('result').classList.add('hidden');
  $('jobBar').style.width = '0%'; $('jobPhase').textContent = 'Échantillon…';
  const sampleOut = S.outPath.replace(/\.mkv$/i, '') + '.ECHANTILLON.mkv';
  const sel = { ...S.sel };
  busy.begin('job', { title: 'Test de l’échantillon', sub: 'Préparation…', value: 0, cancel: () => window.api.cancel() });
  const r = await window.api.sample({ ...jobParams(), sampleOut, inT: sel.a, len: sel.b - sel.a });
  busy.end('job'); S.busy = false; updateConvertEnabled(); $('jobBox').classList.add('hidden');
  if (r.ok && S.sel && Math.abs(S.sel.a - sel.a) < 1e-6) {
    S.sample = { file: r.sampleOut, size: r.size }; S.sampleAudio = new Audio(r.previewUrl); S.sampleAudio.preload = 'auto';
    S.ab = 'conv'; S.stopAtB = true;
    showResult(`<b class="ok">Échantillon prêt</b> · ${fmtSize(r.size)}<br>Écoute dans l’application : <b>downmix stéréo</b> de la piste convertie (bouton « Converti » / « Source » pour comparer).<br>Fichier 5.1 réel pour votre système : <b>${r.sampleOut.split(/[\\/]/).pop()}</b>`, false, true);
    video.currentTime = sel.a; S.sampleAudio.currentTime = 0; tick(); applyAudioState(); video.play();
  } else if (!r.ok && !r.cancelled) showResult(r.error, true);
  updateSelUi(); placeSelection();
}

// ---------- Transport / lecture synchronisée ----------
function tick() {
  const t = video.currentTime || 0;
  const tc = timecode(t, fps()); $('tcMain').textContent = tc; $('tcBig').textContent = tc; movePlayhead();
}
function applyAudioState() {
  const t = video.currentTime || 0;
  const inReg = S.sample && S.sel && t >= S.sel.a && t < S.sel.b;
  const useSample = S.ab === 'conv' && inReg;
  S.nodes.forEach((nd, i) => {
    if (!nd) return;
    const trackOff = !!S.mute[i] || !!S.disabled[i] || useSample;
    nd.el.muted = false;
    nd.gains.forEach((g, k) => { if (g) g.gain.value = (trackOff || (S.chMute[i] && S.chMute[i][k]) || (S.chOff[i] && S.chOff[i][k])) ? 0 : 1; });
  });
  const sa = S.sampleAudio;
  if (sa) {
    sa.muted = !useSample;
    if (useSample) {
      const want = t - S.sel.a;
      if (Math.abs(sa.currentTime - want) > 0.12) sa.currentTime = want;
      if (!video.paused && sa.paused) sa.play().catch(() => {});
    } else if (!sa.paused) sa.pause();
  }
}
function syncAudios(force) {
  const t = video.currentTime || 0;
  S.audios.forEach((a) => {
    if (!a) return;
    if (force || Math.abs(a.currentTime - t) > 0.15) a.currentTime = t;
    a.playbackRate = video.playbackRate;
    if (!video.paused && a.paused) a.play().catch(() => {}); else if (video.paused && !a.paused) a.pause();
  });
  applyAudioState();
}
let rafId;
function loop() {
  tick(); syncAudios(false);
  if (S.stopAtB && S.sel && video.currentTime >= S.sel.b) { video.pause(); S.stopAtB = false; }
  if (!video.paused) rafId = requestAnimationFrame(loop);
}
const PLAY = '<path d="M8 5v14l11-7z"/>'; const PAUSE = '<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>';
video.addEventListener('play', () => { $('icoPlay').innerHTML = PAUSE; if (S.ac) S.ac.resume(); syncAudios(true); loop(); });
video.addEventListener('pause', () => { $('icoPlay').innerHTML = PLAY; S.audios.forEach((a) => a && a.pause()); if (S.sampleAudio) S.sampleAudio.pause(); tick(); });
video.addEventListener('seeked', () => { tick(); syncAudios(true); });
video.addEventListener('ratechange', () => syncAudios(true));
video.addEventListener('timeupdate', () => { if (video.paused) tick(); });
video.addEventListener('ended', () => { if (S.loop) { video.currentTime = 0; video.play(); } });

function act(a) {
  if (!S.media) return;
  S.stopAtB = false;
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
const srcMask = () => (S.chOff[S.convIndex] || []).map((o) => (o ? 0 : 1));
function jobParams() {
  return {
    srcMask: srcMask(),
    input: S.media.file, output: S.outPath, probe: S.media, audioIndex: S.convIndex, formatId: S.formatId, formatId2: S.formatId2, layout: S.layout,
    gains: S.gains, keepOriginal: $('optKeep').checked, keepTracks: S.media.audio.map((_, i) => i).filter((i) => !S.disabled[i]),
    options: { dialogueBoostDb: +$('optBoost').value, dialogueAutoLevel: $('optAuto').checked, loudness: $('optLoud').value, downmix: $('optDown').value,
      silent: outChannels().filter((c) => S.outMute[c] || S.outOff[c]) },
  };
}
async function convert() {
  if (!S.media || S.busy) return;
  if (S.outPath.toLowerCase() === S.media.file.toLowerCase()) { showResult('Le fichier de sortie ne peut pas écraser la source.', true); return; }
  S.busy = true; video.pause(); updateSelUi();
  $('btnConvert').disabled = true; $('jobBox').classList.remove('hidden'); $('result').classList.add('hidden');
  $('jobBar').style.width = '0%'; $('jobPhase').textContent = 'Préparation…';
  busy.begin('job', { title: 'Conversion en cours', sub: 'Préparation…', value: 0, cancel: () => window.api.cancel() });
  const r = await window.api.start(jobParams());
  busy.end('job'); S.busy = false; updateConvertEnabled(); $('jobBox').classList.add('hidden');
  if (r.ok) {
    const s = r.sync; const good = s.durationDeltaMs <= 50 && s.startDeltaMs <= 50;
    const html = `<b class="ok">Conversion terminée</b><br>Fichier : <b>${r.output.split(/[\\/]/).pop()}</b> · ${fmtSize(r.size)}<br>` +
      `Pistes audio : ${r.tracks} · nouvelle(s) piste(s) ${(r.codecs || [r.codec]).map((c) => c.toUpperCase()).join(' + ')} ${r.channels} canaux (la 1ʳᵉ par défaut)<br>` +
      `Synchro : écart de durée ${s.durationDeltaMs} ms · décalage de départ ${s.startDeltaMs} ms ` + (good ? '<span class="ok">✔ synchronisé</span>' : '<span class="warn">⚠ à vérifier</span>') +
      (r.measured ? `<br>Loudness mesuré avant normalisation : ${(+r.measured.input_i).toFixed(1)} LUFS · crête ${(+r.measured.input_tp).toFixed(1)} dBTP` : '') +
      '<br><button class="btn small" id="btnReveal" style="margin-top:8px">Afficher dans le dossier</button>';
    showResult(html, false, true);
    $('btnReveal').onclick = () => window.api.reveal(r.output);
  } else if (!r.cancelled) showResult(r.error, true);
  else showResult('Conversion annulée.', false);
}
function showResult(html, err, isHtml) {
  const el = $('result'); el.classList.remove('hidden'); el.classList.toggle('err', !!err);
  if (err || !isHtml) el.textContent = html; else el.innerHTML = html;
}
function showLoading(t) { if (busy.has('load')) busy.set('load', { sub: t }); else busy.begin('load', { title: 'Chargement du fichier', sub: t, value: null }); }
function hideLoading() { busy.end('load'); }

// ---------- Mises à jour ----------
async function checkUpdates(silent) {
  if (!silent) { $('updApp').innerHTML = '<div class="s">Vérification…</div>'; $('updFf').innerHTML = ''; }
  try { S.upd = await window.api.updateCheck(); } catch (e) { S.upd = null; }
  renderUpdates();
}
function renderUpdates() {
  const u = S.upd; if (!u) { $('updApp').innerHTML = '<div class="s bad">Vérification impossible (réseau).</div>'; $('updFf').innerHTML = ''; return; }
  $('updDot').classList.toggle('hidden', !(u.app.available || u.ffmpeg.available));
  if (u.app.available && !S.toastShown) {
    S.toastShown = true; $('toastText').textContent = `Nouvelle version disponible (build ${u.app.latest})`;
    $('updToast').classList.remove('hidden');
    $('toastGo').onclick = async () => { $('toastGo').disabled = true; $('toastText').textContent = 'Téléchargement de la mise à jour…'; const r = await window.api.updateApp(); $('toastText').textContent = r.ok ? 'Installé : redémarrage…' : r.error; if (!r.ok) $('toastGo').disabled = false; };
    $('toastLater').onclick = () => $('updToast').classList.add('hidden');
  }
  // application
  let st; let btn = '';
  if (u.app.error) st = `<div class="s bad">Vérification impossible : ${u.app.error}</div>`;
  else if (!u.win || !u.packaged) st = `<div class="s">Dernier build publié : ${u.app.latest || '—'}. La mise à jour automatique fonctionne dans l’application Windows.</div>`;
  else if (u.app.available) { st = `<div class="s ok">Build ${u.app.latest} disponible (vous avez le build ${u.app.current}). L’application redémarrera.</div>`; btn = '<button class="btn small accent" id="doUpdApp">Mettre à jour</button>'; }
  else st = `<div class="s ok">À jour (build ${u.app.current}).</div>`;
  $('updApp').innerHTML = `<div class="t"><b>Application</b>${btn}</div>${st}<div class="progress hidden" id="pgApp"><i></i></div>`;
  // FFmpeg
  let sf; let bf = '';
  if (u.ffmpeg.error) sf = `<div class="s bad">Vérification impossible : ${u.ffmpeg.error}</div>`;
  else if (!u.win) sf = '<div class="s">La mise à jour de FFmpeg est disponible sous Windows.</div>';
  else if (u.ffmpeg.available) { sf = `<div class="s ok">${u.ffmpeg.unknown ? 'Version installée inconnue : ' : 'Nouvelle version : '}build du ${new Date(u.ffmpeg.latestDate).toLocaleDateString('fr-FR')} (${fmtSize(u.ffmpeg.size)}).</div>`; bf = '<button class="btn small accent" id="doUpdFf">Mettre à jour</button>'; }
  else sf = `<div class="s ok">À jour (build du ${new Date(u.ffmpeg.currentDate || u.ffmpeg.latestDate).toLocaleDateString('fr-FR')}).</div>`;
  $('updFf').innerHTML = `<div class="t"><b>FFmpeg</b>${bf}</div><div class="s">${u.ffmpeg.version ? 'Version : ' + u.ffmpeg.version : ''}</div>${sf}<div class="progress hidden" id="pgFf"><i></i></div>`;
  if ($('doUpdApp')) $('doUpdApp').onclick = updateApp;
  if ($('doUpdFf')) $('doUpdFf').onclick = updateFfmpeg;
}
function onUpdateProgress({ what, value }) {
  if (busy.has('update')) busy.set('update', { value });
  const el = $(what === 'app' ? 'pgApp' : 'pgFf'); if (!el) return;
  el.classList.remove('hidden'); el.firstElementChild.style.width = (value * 100) + '%';
}
async function updateApp() {
  $('doUpdApp').disabled = true;
  busy.begin('update', { title: 'Mise à jour de l’application', sub: 'Téléchargement de la nouvelle version…', value: 0 });
  const r = await window.api.updateApp();
  if (!r.ok) busy.end('update'); else busy.set('update', { sub: 'Mise à jour installée : redémarrage…', value: 1 });
  if (!r.ok) { $('updApp').insertAdjacentHTML('beforeend', `<div class="s bad">${r.error}</div>`); $('doUpdApp').disabled = false; } else $('updApp').insertAdjacentHTML('beforeend', '<div class="s ok">Mise à jour installée : redémarrage…</div>');
}
async function updateFfmpeg() {
  if (S.busy) { $('updFf').insertAdjacentHTML('beforeend', '<div class="s bad">Une conversion est en cours.</div>'); return; }
  $('doUpdFf').disabled = true;
  busy.begin('update', { title: 'Mise à jour de FFmpeg', sub: 'Téléchargement et installation…', value: 0 });
  const r = await window.api.updateFfmpeg(); busy.end('update');
  if (!r.ok) { $('updFf').insertAdjacentHTML('beforeend', `<div class="s bad">${r.error}</div>`); $('doUpdFf').disabled = false; return; }
  await refreshInfo(); await checkUpdates(true);
}


// ---------- Écran de progression bloquant ----------
const BUSY_PRIO = { job: 5, update: 4, load: 3, wave: 2, est: 1 };
const busy = {
  tasks: new Map(), timer: null, shown: null,
  begin(key, o) { this.tasks.set(key, { key, title: '', sub: '', value: null, cancel: null, delay: 0, t0: performance.now(), ...o, showAt: performance.now() + (o.delay || 0) }); this.render(); },
  set(key, o) { const t = this.tasks.get(key); if (!t) return; Object.assign(t, o); this.render(); },
  end(key) { if (this.tasks.delete(key)) this.render(); },
  has(key) { return this.tasks.has(key); },
  top() {
    const now = performance.now();
    return [...this.tasks.values()].filter((t) => t.showAt <= now).sort((a, b) => BUSY_PRIO[b.key] - BUSY_PRIO[a.key])[0] || null;
  },
  blocking() { return !!this.shown; },
  render() {
    clearTimeout(this.timer);
    const now = performance.now();
    const waiting = [...this.tasks.values()].filter((t) => t.showAt > now);
    if (waiting.length) this.timer = setTimeout(() => this.render(), Math.max(10, Math.min(...waiting.map((t) => t.showAt)) - now + 5));
    paintBusy(this.top());
  },
};
const fmtEta = (s) => (s < 60 ? `${Math.max(1, Math.round(s))} s` : `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s`);
function paintBusy(t) {
  const el = $('busy'); const was = !!busy.shown; busy.shown = t;
  const inertIds = ['titlebar', 'app', 'updPanel', 'hwPanel', 'updToast'];
  if (!t) {
    el.classList.add('hidden'); inertIds.forEach((id) => { $(id).inert = false; });
    return;
  }
  if (!was) {
    el.classList.remove('hidden'); inertIds.forEach((id) => { $(id).inert = true; });
    $('updPanel').classList.add('hidden'); $('hwPanel').classList.add('hidden');
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    el.querySelector('.busy-card').focus();
  }
  const indet = t.value === null || t.value === undefined;
  $('busyTitle').textContent = t.title; $('busySub').textContent = t.sub || '';
  $('busyRing').classList.toggle('indet', indet); document.querySelector('.ringwrap').classList.toggle('indet', indet);
  if (!indet) {
    const v = Math.max(0, Math.min(1, t.value));
    $('busyBar').style.strokeDashoffset = String(100 - v * 100); $('busyPct').textContent = String(Math.round(v * 100));
    const el2 = (performance.now() - t.t0) / 1000;
    $('busyEta').textContent = v > 0.03 && el2 > 3 && v < 0.995 ? `Temps restant estimé : ${fmtEta(el2 * (1 - v) / v)}` : '';
  } else { $('busyBar').style.strokeDashoffset = '0'; $('busyEta').textContent = ''; }
  $('busyCancel').classList.toggle('hidden', !t.cancel);
}

// ---------- Matériel et puissance de traitement ----------
const MODES = [[38, 'ÉCO'], [63, 'ÉQUILIBRÉ'], [88, 'PERFORMANCE'], [101, 'MAXIMUM']];
const PRESETS = [['Éco', 25], ['Équilibré', 50], ['Performance', 75], ['Max', 100]];
const G = { cx: 140, cy: 152, R: 100 };
const gPoint = (v, r) => { const th = Math.PI * (1 - v / 100); return [G.cx + r * Math.cos(th), G.cy - r * Math.sin(th)]; };
let hwTimer;
function buildGauge() {
  const svg = $('gauge'); const NS = 'http://www.w3.org/2000/svg';
  const add = (name, attrs, text) => { const e = document.createElementNS(NS, name); Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v)); if (text !== undefined) e.textContent = text; svg.appendChild(e); return e; };
  svg.innerHTML = '<defs><linearGradient id="gg" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#35e0c8"/><stop offset=".6" stop-color="#8b7bff"/><stop offset="1" stop-color="#ff7ab6"/></linearGradient></defs>';
  const d = `M ${G.cx - G.R} ${G.cy} A ${G.R} ${G.R} 0 0 1 ${G.cx + G.R} ${G.cy}`;
  add('path', { d, class: 'g-track', pathLength: 100 });
  add('path', { d, class: 'g-val', id: 'gVal', pathLength: 100, 'stroke-dasharray': '100 100', 'stroke-dashoffset': 100 });
  for (let v = 0; v <= 100; v += 5) {
    const major = [25, 50, 75, 100].includes(v) || v === 10;
    const [x1, y1] = gPoint(v, G.R + 12); const [x2, y2] = gPoint(v, G.R + (major ? 22 : 17));
    add('line', { x1, y1, x2, y2, class: 'g-tick' + (major ? ' major' : ''), 'data-v': v });
    if ([25, 50, 75, 100].includes(v)) { const [tx, ty] = gPoint(v, G.R + 42); add('text', { x: tx, y: ty + 3.5, class: 'g-lab', 'data-v': v }, v + ' %'); }
  }
  const nd = add('g', { class: 'g-needle', id: 'gNeedle' });
  const ln = document.createElementNS(NS, 'line'); ln.setAttribute('x1', G.cx); ln.setAttribute('y1', G.cy); ln.setAttribute('x2', G.cx); ln.setAttribute('y2', G.cy - (G.R - 24)); nd.appendChild(ln);
  const kn = document.createElementNS(NS, 'circle'); kn.setAttribute('cx', G.cx); kn.setAttribute('cy', G.cy); kn.setAttribute('r', 9); kn.setAttribute('class', 'g-needle-knob'); nd.appendChild(kn);
  add('text', { x: G.cx, y: G.cy + 36, class: 'g-pct', id: 'gPct' }, '');
  add('text', { x: G.cx, y: G.cy + 54, class: 'g-mode', id: 'gMode' }, '');
}
function localProfile(p) {
  const h = S.hw; if (!h) return null;
  let threads = Math.max(1, Math.round(h.cpu.threads * p / 100)); let note = '';
  if (h.freeMem / 2 ** 30 < 2) { threads = Math.min(threads, 4); note = 'RAM disponible faible : threads limités à 4.'; }
  return { power: p, threads, parallel: Math.max(1, Math.min(4, Math.round(h.cpu.threads * p / 100 / 3))), priority: p <= 25 ? 'below' : p > 85 ? 'above' : 'normal', note };
}
function drawGauge() {
  const p = S.power;
  $('gVal').setAttribute('stroke-dashoffset', String(100 - p));
  $('gNeedle').style.transform = `rotate(${(p - 50) / 50 * 90}deg)`;
  document.querySelectorAll('#gauge .g-tick').forEach((t) => t.classList.toggle('on', +t.dataset.v <= p));
  document.querySelectorAll('#gauge .g-lab').forEach((t) => t.classList.toggle('on', +t.dataset.v <= p));
  $('gPct').textContent = p + ' %'; $('gMode').textContent = (MODES.find((m) => p < m[0]) || MODES[3])[1];
  $('gauge').setAttribute('aria-valuenow', String(p)); $('gauge').setAttribute('aria-valuetext', p + ' %');
  document.querySelectorAll('#hwPresets .btn[data-p]').forEach((b) => b.classList.toggle('on', +b.dataset.p === p));
  const pr = (S.hw && S.hw.profile && S.hw.profile.power === p) ? S.hw.profile : localProfile(p);
  if (pr) {
    const prio = { below: 'sous la normale', normal: 'normale', above: 'au-dessus de la normale' }[pr.priority];
    $('hwEffect').innerHTML = `<b>${pr.threads}</b> thread${pr.threads > 1 ? 's' : ''} FFmpeg sur ${S.hw.cpu.threads}<br><b>${pr.parallel}</b> piste${pr.parallel > 1 ? 's' : ''} lue${pr.parallel > 1 ? 's' : ''} en parallèle au chargement<br>Priorité du processus : <b>${prio}</b>` + (pr.note ? `<br><span class="warn">${pr.note}</span>` : '');
  }
}
function setPower(v, persist = true) {
  S.power = Math.max(10, Math.min(100, Math.round(v / 5) * 5));
  drawGauge();
  if (persist) { clearTimeout(hwTimer); hwTimer = setTimeout(() => window.api.hwSet(S.power).then((r) => { if (S.hw) S.hw.profile = r.profile; drawGauge(); }), 150); }
}
function bindGauge() {
  buildGauge();
  $('hwPresets').innerHTML = PRESETS.map(([n, v]) => `<button class="btn small" data-p="${v}">${n} · ${v} %</button>`).join('') + '<button class="btn small" id="hwAutoChip" title="Réglage conseillé">Auto</button>';
  $('hwPresets').querySelectorAll('.btn[data-p]').forEach((b) => { b.onclick = () => setPower(+b.dataset.p); });
  const auto = () => { if (S.hw) setPower(S.hw.recommended); };
  $('hwAuto').onclick = auto; $('hwAutoChip').onclick = auto;
  const svg = $('gauge'); let drag = false;
  const fromEvent = (e) => {
    const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY; const q = pt.matrixTransform(svg.getScreenCTM().inverse());
    let a = Math.atan2(G.cy - q.y, q.x - G.cx); if (a < 0) a = q.x < G.cx ? Math.PI : 0;
    setPower((1 - a / Math.PI) * 100);
  };
  svg.addEventListener('pointerdown', (e) => { drag = true; svg.setPointerCapture(e.pointerId); fromEvent(e); });
  svg.addEventListener('pointermove', (e) => { if (drag) fromEvent(e); });
  svg.addEventListener('pointerup', () => { drag = false; });
  svg.addEventListener('keydown', (e) => {
    const k = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5, PageDown: -25, PageUp: 25 }[e.key];
    if (k) { e.preventDefault(); setPower(S.power + k); } else if (e.key === 'Home') { e.preventDefault(); setPower(10); } else if (e.key === 'End') { e.preventDefault(); setPower(100); }
  });
  S.power = 75; drawGauge();
}
const fmtGo = (b) => (b / 2 ** 30).toFixed(b / 2 ** 30 >= 10 ? 0 : 1).replace('.', ',') + ' Go';
async function loadHw() {
  try {
    S.hw = await window.api.hwInfo(); S.power = S.hw.power;
    const h = S.hw;
    $('hwCpu').innerHTML = `${h.cpu.model}<small>${h.cpu.threads} threads logiques</small>`;
    $('hwRam').innerHTML = `${fmtGo(h.totalMem)}<small>${fmtGo(h.freeMem)} disponibles</small>`;
    $('hwRamBar').style.width = Math.round((1 - h.freeMem / h.totalMem) * 100) + '%';
    $('hwGpu').innerHTML = h.gpus.length ? h.gpus.map((g) => `${g.name}<small>${[g.vramMB ? Math.round(g.vramMB / 1024) + ' Go de VRAM' : '', g.driver ? 'pilote ' + g.driver : ''].filter(Boolean).join(' · ') || 'GPU détecté'}</small>`).join('') : 'Non détecté';
    drawGauge();
  } catch (e) { /* ignore */ }
}

// ---------- Liaisons ----------
function bind() {
  $('btnOpen').onclick = async () => { const f = await window.api.openDialog(); if (f) loadFile(f); };
  $('btnBrowse').onclick = async () => { if (!S.media) return; const p = await window.api.saveDialog(S.outPath); if (p) { S.outPath = p; $('outPath').value = p; } };
  $('btnConvert').onclick = convert; $('btnCancel').onclick = () => window.api.cancel();
  $('btnTest').onclick = testSample; $('btnTest2').onclick = testSample;
  $('btnClearSel').onclick = () => { S.sel = null; invalidateSample(); updateSelUi(); placeSelection(); };
  $('btnSetIn').onclick = () => { if (S.media) setSel(video.currentTime, S.sel ? Math.max(S.sel.b, video.currentTime + 1) : video.currentTime + 20); };
  $('btnSetOut').onclick = () => { if (S.media) setSel(S.sel ? Math.min(S.sel.a, video.currentTime - 1) : Math.max(0, video.currentTime - 20), video.currentTime); };
  $('btnRevealSample').onclick = () => S.sample && window.api.reveal(S.sample.file);
  document.querySelectorAll('.ab .seg').forEach((b) => { b.onclick = () => { S.ab = b.dataset.ab; updateSelUi(); applyAudioState(); }; });
  document.querySelectorAll('.tbtn[data-act]').forEach((b) => { b.onclick = () => act(b.dataset.act); });
  $('btnLoop').onclick = () => { S.loop = !S.loop; $('btnLoop').classList.toggle('on', S.loop); video.loop = S.loop; };
  $('speed').onchange = (e) => { video.playbackRate = +e.target.value; };
  $('optBoost').oninput = (e) => { $('outBoost').textContent = '+' + e.target.value.replace('.', ',') + ' dB'; invalidateSample(); rebuildTimeline(); };
  $('optAuto').onchange = () => { invalidateSample(); rebuildTimeline(); computeOutWave(); };
  $('srcPick').onchange = (e) => { const i = +e.target.value; selectConvTrack(i); S.mute[i] = false; rebuildTimeline(); applyAudioState(); };
  $('optKeep').onchange = updateEstimate; $('optLoud').onchange = invalidateSample;
  $('optDown').onchange = () => { S.nodes.forEach((n) => n && applyMixTable(n.gains)); invalidateSample(); computeOutWave(); };
  $('zIn').onclick = () => zoomBy(1.6); $('zOut').onclick = () => zoomBy(1 / 1.6); $('zFit').onclick = () => { S.zoom = 1; $('tlScroll').scrollLeft = 0; drawTimeline(); };

  // mises à jour
  const pop = $('updPanel');
  $('btnUpdate').onclick = (e) => { e.stopPropagation(); $('hwPanel').classList.add('hidden'); pop.classList.toggle('hidden'); if (!pop.classList.contains('hidden')) { renderUpdates(); if (!S.upd) checkUpdates(false); } };
  $('updRefresh').onclick = () => checkUpdates(false);
  document.addEventListener('click', (e) => {
    if (!pop.contains(e.target) && !$('btnUpdate').contains(e.target)) pop.classList.add('hidden');
    if (!$('hwPanel').contains(e.target) && !$('btnHw').contains(e.target)) $('hwPanel').classList.add('hidden');
  });
  $('btnHw').onclick = (e) => { e.stopPropagation(); pop.classList.add('hidden'); $('hwPanel').classList.toggle('hidden'); if (!$('hwPanel').classList.contains('hidden')) loadHw(); };
  bindGauge();
  $('busyCancel').onclick = () => { const t = busy.top(); if (t && t.cancel) t.cancel(); };

  // hauteur de la table de montage (poignée)
  try { const h = Number(localStorage.getItem('tlh')); if (h >= 260) $('app').style.setProperty('--tlh', h + 'px'); } catch (e) { /* ignore */ }
  let gripY = null; let gripH = 0;
  $('tlGrip').addEventListener('mousedown', (e) => { gripY = e.clientY; gripH = $('timelinePanel').getBoundingClientRect().height; e.preventDefault(); });
  window.addEventListener('mousemove', (e) => {
    if (gripY === null) return;
    const h = Math.max(260, Math.min(window.innerHeight - 280, gripH + (gripY - e.clientY)));
    $('app').style.setProperty('--tlh', h + 'px'); drawTimeline();
  });
  window.addEventListener('mouseup', () => { if (gripY !== null) { gripY = null; try { localStorage.setItem('tlh', String(Math.round($('timelinePanel').getBoundingClientRect().height))); } catch (e) { /* ignore */ } } });

  // timeline : défilement, zoom, scrub, sélection
  const sc = $('tlScroll');
  sc.addEventListener('scroll', drawTimeline);
  sc.addEventListener('wheel', (e) => { if (e.ctrlKey) { e.preventDefault(); zoomBy(e.deltaY < 0 ? 1.25 : 0.8, e.clientX); } }, { passive: false });
  let mode = null; let startT = 0; let startX = 0; let moved = false; let fixed = 0;
  sc.addEventListener('mousedown', (e) => {
    if (!S.media || e.button !== 0 || e.target.closest('.g-col')) return;
    const r = sc.getBoundingClientRect(); const inRuler = e.clientY - r.top < RULER;
    startX = e.clientX; moved = false; startT = tFromEvent(e);
    if (e.target.classList.contains('h')) { mode = 'edge'; fixed = e.target.classList.contains('l') ? S.sel.b : S.sel.a; return; }
    mode = inRuler ? 'scrub' : 'select';
    if (inRuler) { video.currentTime = startT; tick(); }
  });
  window.addEventListener('mousemove', (e) => {
    if (!mode) return;
    const t = tFromEvent(e);
    if (mode === 'scrub') { video.currentTime = t; tick(); return; }
    if (Math.abs(e.clientX - startX) > 4) moved = true;
    if (!moved) return;
    if (mode === 'select') setSel(startT, t); else if (mode === 'edge') setSel(fixed, t);
  });
  window.addEventListener('mouseup', () => {
    if (mode === 'select' && !moved) { video.currentTime = startT; S.stopAtB = false; tick(); }
    mode = null;
  });
  new ResizeObserver(() => drawTimeline()).observe(sc);

  // glisser-déposer
  const wrap = document.body;
  ['dragenter', 'dragover'].forEach((ev) => wrap.addEventListener(ev, (e) => { e.preventDefault(); $('videoWrap').classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => wrap.addEventListener(ev, (e) => { e.preventDefault(); $('videoWrap').classList.remove('drag'); }));
  wrap.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) loadFile(window.api.pathForFile(f)); });

  // raccourcis magnétoscope
  window.addEventListener('keydown', (e) => {
    if (busy.blocking()) { if (e.key !== 'F12' && !(e.ctrlKey || e.metaKey)) e.preventDefault(); return; }
    if (e.target && e.target.id === 'gauge') return;
    if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.key !== ' ') return;
    if (e.key === 'i' || e.key === 'I') { $('btnSetIn').click(); return; }
    if (e.key === 'o' || e.key === 'O') { $('btnSetOut').click(); return; }
    if (e.key === 'Escape') { $('btnClearSel').click(); return; }
    const map = { ' ': 'play', ArrowLeft: 'frameBack', ArrowRight: 'frameFwd', j: 'back5', J: 'back5', l: 'fwd5', L: 'fwd5', k: 'stop', K: 'stop', Home: 'start', End: 'end' };
    if (map[e.key]) { e.preventDefault(); if (e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { video.currentTime += e.key === 'ArrowLeft' ? -1 : 1; tick(); } else act(map[e.key]); }
  });
}
function zoomBy(k, clientX) {
  if (!S.media) return;
  const sc = $('tlScroll'); const rect = sc.getBoundingClientRect();
  const anchor = clientX != null ? clientX - rect.left - GUTTER : viewW() / 2;
  const t = ((sc.scrollLeft + anchor) / trackW()) * S.media.duration;
  S.zoom = Math.min(80, Math.max(1, S.zoom * k));
  drawNow(); sc.scrollLeft = (t / S.media.duration) * trackW() - anchor; drawTimeline();
}
