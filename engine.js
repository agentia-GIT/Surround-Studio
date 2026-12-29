'use strict';
/**
 * Surround Studio — moteur audio.
 * Fonctions pures : profils de sortie, graphe de filtres FFmpeg, estimation de poids, commandes.
 * Ordre des canaux : standard FFmpeg / SMPTE (FL FR FC LFE ... ) — identique AC-3 / DTS / TrueHD.
 */

const LAYOUTS = {
  '5.1': { ff: '5.1(side)', channels: ['FL', 'FR', 'FC', 'LFE', 'SL', 'SR'] },
  '7.1': { ff: '7.1', channels: ['FL', 'FR', 'FC', 'LFE', 'BL', 'BR', 'SL', 'SR'] },
};

// Métadonnées d'affichage des canaux (nom de piste, rôle)
const CHANNEL_INFO = {
  FL: { name: 'L', long: 'Avant gauche', role: 'Musique, effets larges' },
  FR: { name: 'R', long: 'Avant droite', role: 'Musique, effets larges' },
  FC: { name: 'C', long: 'Centre', role: 'Dialogues' },
  LFE: { name: 'LFE', long: 'Basses fréquences', role: 'Caisson 20–120 Hz' },
  SL: { name: 'Ls', long: 'Surround gauche', role: 'Ambiance latérale' },
  SR: { name: 'Rs', long: 'Surround droit', role: 'Ambiance latérale' },
  BL: { name: 'Lrs', long: 'Surround arrière gauche', role: 'Précision arrière' },
  BR: { name: 'Rrs', long: 'Surround arrière droit', role: 'Précision arrière' },
};

/**
 * Profils de sortie. `bitrateKbps` = débit constant ; `lossless` = estimation empirique.
 */
const FORMATS = {
  ac3: {
    id: 'ac3', label: 'Dolby Digital (AC-3)', short: 'AC-3', layouts: ['5.1'],
    detail: '5.1 · 640 kbps', bitrateKbps: 640, lossless: false, limit: 0.84, sampleFmt: 'fltp',
    codecArgs: ['-c:a', 'ac3', '-b:a', '640k', '-ar', '48000', '-dialnorm', '-31',
      '-center_mixlev', '0.707', '-surround_mixlev', '0.5'],
    trackTitle: (l) => `Dolby Digital ${l} · 640 kbps`,
  },
  dts: {
    id: 'dts', label: 'DTS (Digital Theater Systems)', short: 'DTS', layouts: ['5.1'],
    detail: '5.1 · 1509 kbps', bitrateKbps: 1509.75, lossless: false, limit: 0.84, sampleFmt: 's32',
    codecArgs: ['-c:a', 'dca', '-strict', '-2', '-b:a', '1509750', '-ar', '48000'],
    trackTitle: (l) => `DTS ${l} · 1509 kbps`,
  },
  truehd: {
    id: 'truehd', label: 'Dolby TrueHD', short: 'TrueHD', layouts: ['5.1'], 
    detail: '5.1 · sans perte', lossless: true, ratio: 0.55, limit: 0.89, sampleFmt: 's32p',
    codecArgs: ['-c:a', 'truehd', '-strict', '-2', '-ar', '48000'],
    trackTitle: (l) => `Dolby TrueHD ${l} · sans perte`,
  },
};

const LOUDNESS_TARGETS = {
  off: { label: 'Aucune normalisation', I: null },
  atsc: { label: 'ATSC A/85 · −24 LKFS', I: -24, TP: -2, LRA: 15 },
  ebu: { label: 'EBU R128 · −23 LUFS', I: -23, TP: -2, LRA: 15 },
  cine: { label: 'Cinéma · −27 LKFS', I: -27, TP: -2, LRA: 18 },
};

const r = (n) => Math.round(n * 10000) / 10000;
const dbToLin = (db) => Math.pow(10, db / 20);

/** Gains par défaut (dB) selon le type de source et la disposition. */
function defaultGains(sourceChannels, layoutId) {
  const mono = sourceChannels === 1;
  const g = mono
    ? { FL: -6, FR: -6, FC: 0, LFE: -3, SL: -12, SR: -12, BL: -15, BR: -15 }
    : { FL: 0, FR: 0, FC: 0, LFE: 0, SL: -2, SR: -2, BL: -5, BR: -5 };
  const out = {};
  LAYOUTS[layoutId].channels.forEach((c) => { out[c] = g[c]; });
  return out;
}

// centerExtract : part du centre (M = (L+R)/2) retirée des avants. 0,7 → voix centrée −9,7 dB dans L/R (contre −6 dB à 0,5)
// et somme centre + avants cohérente avec le downmix stéréo du décodeur (0,707 · C + avant ≈ source, 0 dB).
const DEFAULT_OPTIONS = { dialogueBoostDb: 4, dialogueAutoLevel: true, loudness: 'atsc', downmix: 'itu', centerExtract: 0.7 };

// Préréglages de downmix Lo/Ro appliqués à une source multicanal avant l'upmix (sans effet sur une source mono/stéréo).
//  itu    : standard ITU-R BS.775 / ATSC A/52 — centre -3 dB, LFE exclu
//  dialog : dialogues renforcés — centre +3 dB (1,414), avants -3 dB, LFE à 0,5 (inspiré du gist MikeWeiZhou)
const DOWNMIX_PRESETS = {
  itu: { label: 'Standard ITU (centre −3 dB)', front: 0.7, center: 0.5, lfe: 0, surround: 0.5, side71: 0.35 },
  dialog: { label: 'Dialogues renforcés (+3 dB)', front: 0.707, center: 1.414, lfe: 0.5, surround: 0.5, side71: 0.5 },
};
/** Coefficients [indiceCanal, gainG, gainD] selon le nombre de canaux source (ordre FFmpeg). */
function downmixTerms(presetId, n) {
  const p = DOWNMIX_PRESETS[presetId] || DOWNMIX_PRESETS.itu;
  const t = [[0, p.front, 0], [1, 0, p.front]];
  if (n === 3) t.push([2, p.center, p.center]);
  else if (n === 4) t.push([2, p.surround, 0], [3, 0, p.surround]);
  else if (n === 5) t.push([2, p.center, p.center], [3, p.surround, 0], [4, 0, p.surround]);
  else if (n === 6) t.push([2, p.center, p.center], [3, p.lfe, p.lfe], [4, p.surround, 0], [5, 0, p.surround]);
  else if (n >= 7) t.push([2, p.center, p.center], [3, p.lfe, p.lfe], [4, p.side71, 0], [5, 0, p.side71], [6, p.side71, 0], [7, 0, p.side71]);
  return t.filter((x) => x[1] || x[2]);
}

/** Description lisible du traitement appliqué à chaque canal (affichée dans l'UI). */
function describeChain(channel, sourceChannels, opts) {
  const mono = sourceChannels === 1;
  const o = Object.assign({}, DEFAULT_OPTIONS, opts);
  switch (channel) {
    case 'FC': return `Passe-haut 80 Hz · anti-boue 250 Hz −1,5 dB · présence 3 kHz +3 dB · compresseur 3:1${o.dialogueAutoLevel ? ' · nivellement voix' : ''} · +${o.dialogueBoostDb} dB · limiteur −1 dBFS`;
    case 'FL': case 'FR': return mono ? 'Pseudo-stéréo décorrélée (Haas 11/17 ms) · passe-haut 150 Hz' : `Extraction centre −${Math.round((Number.isFinite(+o.centerExtract) ? +o.centerExtract : 0.7) * 50)} % · creux 2,5 kHz −1,5 dB (laisse la voix au centre)`;
    case 'LFE': return 'Somme mono · passe-bas 120 Hz (2×) · passe-haut 20 Hz';
    case 'SL': case 'SR': return mono ? 'Ambiance par écho (40/70 ms) · passe-haut 100 Hz · passe-bas 9 kHz' : 'Différence L−R (phase opposée) · passe-haut 100 Hz · retard 12 ms';
    case 'BL': case 'BR': return mono ? 'Ambiance diffuse (écho 60/90 ms) · passe-haut 120 Hz · passe-bas 8 kHz' : 'Différence L−R · passe-haut 120 Hz · retard 25 ms';
    default: return '';
  }
}

/**
 * Construit le graphe filter_complex.
 * @returns {string} graphe se terminant par l'étiquette [out]
 */
function buildFilterGraph({ audioIndex = 0, sourceChannels = 2, layout = '5.1', gains, options = {}, formatId = 'ac3', formatId2 = null,
  finalLoudnorm = null, waveform = false, previewDownmix = false, srcChannels = 0, srcMask = null }) {
  const L = LAYOUTS[layout];
  const F = FORMATS[formatId];
  const o = Object.assign({}, DEFAULT_OPTIONS, options);
  const mono = sourceChannels === 1;
  const gn = Object.assign(defaultGains(sourceChannels, layout), gains || {});
  const is71 = layout === '7.1';
  const parts = [];

  // 1) Entrée normalisée : 48 kHz, flottant planaire, mono ou stéréo.
  //    Source multicanal : downmix Lo/Ro explicite (LFE exclu). srcMask[i] = 0 -> canal source désactivé (silence).
  const nSrc = srcChannels || sourceChannels;
  const kk = (i) => (srcMask && srcMask[i] === 0 ? 0 : 1);
  const term = (c, i) => (kk(i) && i < nSrc ? `${c}*c${i}` : null);
  const sum = (list) => { const t = list.filter(Boolean); return t.length ? t.join('+') : '0*c0'; };
  let pre;
  if (nSrc > 2) {
    const T = downmixTerms(o.downmix, nSrc);
    const Lx = T.filter((x) => x[1]).map((x) => term(x[1], x[0]));
    const Rx = T.filter((x) => x[2]).map((x) => term(x[2], x[0]));
    pre = `aresample=osr=48000,pan=stereo|c0=${sum(Lx)}|c1=${sum(Rx)},aformat=sample_fmts=fltp:channel_layouts=stereo`;
  } else if (nSrc === 2) {
    pre = `aresample=osr=48000,aformat=sample_fmts=fltp:channel_layouts=stereo`;
    if (kk(0) === 0 || kk(1) === 0) pre += `,pan=stereo|c0=${sum([term(1, 0)])}|c1=${sum([term(1, 1)].map((t) => (t ? t.replace('c1', 'c1') : t)))}`;
  } else {
    pre = `aresample=osr=48000,aformat=sample_fmts=fltp:channel_layouts=mono`;
  }

  // 2) Matrice de routage (pan) : une sortie par canal de la disposition
  let m;
  if (mono) {
    m = { FL: 'c0', FR: 'c0', FC: 'c0', LFE: 'c0', SL: 'c0', SR: 'c0', BL: 'c0', BR: 'c0' };
  } else {
    // Centre dérivé de la somme M/2 ; avant = source − 25 % du centre ; surround = différence (S/2).
    const kx = Math.min(1, Math.max(0, Number(o.centerExtract))); // NaN → 0
    const kd = r(1 - kx / 2); const ko = r(kx / 2);
    m = {
      FL: `${kd}*c0-${ko}*c1`, FR: `${kd}*c1-${ko}*c0`, FC: '0.5*c0+0.5*c1', LFE: '0.5*c0+0.5*c1',
      SL: is71 ? '0.5*c0-0.5*c1' : '0.5*c0-0.5*c1', SR: is71 ? '0.5*c1-0.5*c0' : '0.5*c1-0.5*c0',
      BL: '0.5*c0-0.5*c1', BR: '0.5*c1-0.5*c0',
    };
  }
  const panSpec = L.channels.map((c) => `${c}=${m[c]}`).join('|');
  parts.push(`[0:a:${audioIndex}]${pre},pan=${L.ff}|${panSpec},channelsplit=channel_layout=${L.ff}${L.channels.map((c) => `[s_${c}]`).join('')}`);

  // 3) Traitement par canal
  const g = (c) => `volume=${r(gn[c])}dB`;
  const boost = o.dialogueBoostDb;
  const chains = {
    FC: [
      'highpass=f=80:poles=2',
      'equalizer=f=250:t=q:w=1.0:g=-1.5',
      'equalizer=f=3000:t=q:w=0.8:g=3',
      'acompressor=threshold=0.08:ratio=3:attack=8:release=120:makeup=1.5:knee=3',
      o.dialogueAutoLevel ? 'speechnorm=p=0.85:e=3:c=3:r=0.0002:l=1' : null,
      `volume=${r(boost + gn.FC)}dB`,
      'alimiter=limit=0.89:attack=3:release=60:level=0',
    ],
    FL: mono ? ['highpass=f=150', 'adelay=delays=11:all=1', g('FL')] : ['equalizer=f=2500:t=q:w=0.9:g=-1.5', g('FL')],
    FR: mono ? ['highpass=f=150', 'adelay=delays=17:all=1', g('FR')] : ['equalizer=f=2500:t=q:w=0.9:g=-1.5', g('FR')],
    LFE: ['lowpass=f=120:poles=2', 'lowpass=f=120:poles=2', 'highpass=f=20', g('LFE')],
    SL: mono ? ['highpass=f=100', 'lowpass=f=9000', 'aecho=0.8:0.7:40|70:0.35|0.2', g('SL')]
      : ['highpass=f=100', 'adelay=delays=12:all=1', g('SL')],
    SR: mono ? ['highpass=f=100', 'lowpass=f=9000', 'aecho=0.8:0.7:47|83:0.35|0.2', g('SR')]
      : ['highpass=f=100', 'adelay=delays=12:all=1', g('SR')],
    BL: mono ? ['highpass=f=120', 'lowpass=f=8000', 'aecho=0.8:0.7:60|90:0.3|0.2', g('BL')]
      : ['highpass=f=120', 'adelay=delays=25:all=1', g('BL')],
    BR: mono ? ['highpass=f=120', 'lowpass=f=8000', 'aecho=0.8:0.7:67|97:0.3|0.2', g('BR')]
      : ['highpass=f=120', 'adelay=delays=25:all=1', g('BR')],
  };
  const silent = new Set((options && options.silent) || []);
  L.channels.forEach((c) => {
    const chain = silent.has(c) ? ['volume=0'] : chains[c].filter(Boolean);
    parts.push(`[s_${c}]${chain.join(',')}[p_${c}]`);
  });

  // 4) Réassemblage + limiteur final (marge de true-peak) + normalisation éventuelle
  const tail = `join=inputs=${L.channels.length}:channel_layout=${L.ff}`;
  const joined = L.channels.map((c) => `[p_${c}]`).join('');
  if (waveform) {
    // Forme d'onde de sortie : gains neutres, rééchantillonnage 4 kHz, entiers 16 bits
    parts.push(`${joined}${tail},aresample=osr=4000,aformat=sample_fmts=s16:channel_layouts=${L.ff}[out]`);
    return parts.join(';');
  }
  const F2 = formatId2 ? FORMATS[formatId2] : null;
  const post = [];
  if (finalLoudnorm) {
    post.push(finalLoudnorm);
    post.push('aresample=osr=48000'); // loudnorm travaille en 192 kHz
  }
  // Limiteur de true-peak : le plus strict des deux formats quand deux sorties sont demandées
  post.push(`alimiter=limit=${F2 ? Math.min(F.limit, F2.limit) : F.limit}:attack=2:release=50:level=0`);
  const fmt = (X) => `aformat=sample_fmts=${X.sampleFmt}:channel_layouts=${L.ff}`;
  const prevPan = 'pan=stereo|FL=0.8*FL+0.6*FC+0.45*SL|FR=0.8*FR+0.6*FC+0.45*SR,alimiter=limit=0.9:level=0';
  // Branches : sortie 1, sortie 2 (optionnelle), aperçu stéréo (échantillon)
  const br = [{ lab: 'out', f: F }];
  if (F2) br.push({ lab: 'out2', f: F2 });
  if (previewDownmix) br.push({ lab: 'prev', prev: true });
  if (br.length === 1) {
    post.push(fmt(F));
    parts.push(`${joined}${tail},${post.join(',')}[out]`);
  } else {
    parts.push(`${joined}${tail},${post.join(',')},asplit=${br.length}${br.map((b, i) => `[b${i}]`).join('')}`);
    br.forEach((b, i) => parts.push(`[b${i}]${b.prev ? prevPan : fmt(b.f)}[${b.lab}]`));
  }
  return parts.join(';');
}

function loudnormFilter(target, measured) {
  const t = LOUDNESS_TARGETS[target];
  if (!t || t.I === null) return null;
  let f = `loudnorm=I=${t.I}:TP=${t.TP}:LRA=${t.LRA}`;
  if (measured) {
    f += `:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}` +
      `:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true`;
  }
  return f + ':print_format=json';
}

/** Estimation de poids (octets). */
function estimateSize({ formatId, layout, durationSec, sourceSize, originalAudioBytes = 0, keepOriginal = true, losslessKbps = null }) {
  const F = FORMATS[formatId];
  let kbps;
  if (F.pcm) kbps = F.bitrateKbps;
  else if (F.lossless) {
    const ch = LAYOUTS[layout].channels.length;
    kbps = losslessKbps || (ch * 24 * 48 * (F.ratio || 0.55));
  } else kbps = F.bitrateKbps;
  const newTrack = (kbps * 1000 / 8) * durationSec;
  const base = sourceSize - (keepOriginal ? 0 : originalAudioBytes);
  const overhead = 0.002 * (base + newTrack); // Cluster/SimpleBlock Matroska
  return { newTrack, base, total: base + newTrack + overhead, kbps };
}

/**
 * Commande de mux/encodage complète.
 * @param {object} p {input, output, probe, audioIndex, formatId, layout, gains, options, keepOriginal, measured}
 */
/** Dialnorm AC-3 (−31…−1) : niveau de dialogue réellement produit par la cible de loudness (−31 = neutre si aucune normalisation). */
function ac3Dialnorm(target) {
  const t = LOUDNESS_TARGETS[target];
  return t && t.I !== null ? String(Math.max(-31, Math.min(-1, Math.round(t.I)))) : '-31';
}
/** Arguments codec d'un format, ajustés à la cible de loudness. */
function codecArgsFor(formatId, target) {
  const a = FORMATS[formatId].codecArgs.slice();
  if (formatId === 'ac3') { const i = a.indexOf('-dialnorm'); if (i >= 0) a[i + 1] = ac3Dialnorm(target); }
  return a;
}
/** Options codec ciblées sur la piste de sortie `idx` (-c:a:IDX, -b:a:IDX…) pour encoder plusieurs pistes dans un même fichier. */
function codecArgsIdx(formatId, target, idx) {
  const a = codecArgsFor(formatId, target); const out = [];
  for (let i = 0; i < a.length; i += 2) out.push(`${a[i].replace(/:a$/, '')}:a:${idx}`, a[i + 1]); // -c:a → -c:a:IDX (et non -c:a:a:IDX)
  return out;
}
function buildEncodeArgs(p) {
  const F = FORMATS[p.formatId];
  const F2 = p.formatId2 ? FORMATS[p.formatId2] : null;
  const nOut = F2 ? 2 : 1;
  const probe = p.probe;
  const src = probe.audio[p.audioIndex];
  const target = (p.options && p.options.loudness) || DEFAULT_OPTIONS.loudness;
  const graph = buildFilterGraph({
    audioIndex: p.audioIndex, sourceChannels: Math.min(src.channels, 3), srcChannels: src.channels, srcMask: p.srcMask, layout: p.layout, gains: p.gains,
    options: p.options, formatId: p.formatId, formatId2: p.formatId2 || null, finalLoudnorm: loudnormFilter(target, p.measured),
  });
  const args = ['-hide_banner', '-y', '-nostdin', '-i', p.input, '-filter_complex', graph];
  args.push('-map', '0:v?', '-map', '[out]');
  if (F2) args.push('-map', '[out2]');
  const keep = p.keepOriginal ? (p.keepTracks || probe.audio.map((_, i) => i)) : [];
  keep.forEach((i) => args.push('-map', `0:a:${i}`));
  args.push('-map', '0:s?', '-map', '0:t?', '-map_chapters', '0');
  args.push('-c', 'copy');
  if (probe.subs.some((s) => s.codec === 'mov_text')) args.push('-c:s', 'srt');
  // Les nouvelles pistes sont les premiers flux audio de sortie (a:0, puis a:1)
  args.push(...codecArgsIdx(p.formatId, target, 0));
  if (F2) args.push(...codecArgsIdx(p.formatId2, target, 1));
  const lang = src.lang || 'und';
  args.push('-metadata:s:a:0', `title=${F.trackTitle(p.layout)}`, '-metadata:s:a:0', `language=${lang}`);
  if (F2) args.push('-metadata:s:a:1', `title=${F2.trackTitle(p.layout)}`, '-metadata:s:a:1', `language=${lang}`);
  args.push('-disposition:a:0', 'default');
  if (F2) args.push('-disposition:a:1', '0');
  keep.forEach((_, i) => args.push(`-disposition:a:${i + nOut}`, '0'));
  args.push('-progress', 'pipe:1', '-stats_period', '0.5', p.output);
  return args;
}

/** Passe 1 : mesure loudnorm (aucun fichier écrit). */
function buildAnalysisArgs(p) {
  const src = p.probe.audio[p.audioIndex];
  const target = (p.options && p.options.loudness) || DEFAULT_OPTIONS.loudness;
  const graph = buildFilterGraph({
    audioIndex: p.audioIndex, sourceChannels: Math.min(src.channels, 3), srcChannels: src.channels, srcMask: p.srcMask, layout: p.layout, gains: p.gains,
    options: p.options, formatId: p.formatId, finalLoudnorm: loudnormFilter(target, null),
  });
  return ['-hide_banner', '-nostdin', '-i', p.input, '-filter_complex', graph, '-map', '[out]', '-f', 'null',
    '-progress', 'pipe:1', '-stats_period', '0.5', '-'];
}


/** Graphe pour la forme d'onde de sortie (6 canaux, gains neutres). */
function buildWaveformArgs({ input, audioIndex, sourceChannels, srcChannels, srcMask, layout, options }) {
  const zero = {}; LAYOUTS[layout].channels.forEach((c) => { zero[c] = 0; });
  const graph = buildFilterGraph({ audioIndex, sourceChannels: Math.min(sourceChannels, 3), srcChannels: srcChannels || sourceChannels, srcMask, layout, gains: zero,
    options: Object.assign({}, options, { dialogueBoostDb: 0 }), formatId: 'ac3', waveform: true });
  return ['-v', 'error', '-nostdin', '-i', input, '-filter_complex', graph, '-map', '[out]', '-f', 's16le', '-'];
}

/**
 * Échantillon de test sur [inT, inT+len] : MKV au vrai format (vidéo basse définition pour la synchro)
 * + aperçu stéréo AAC pour l'écoute dans l'application.
 */
function buildSampleArgs(p, inT, len, sampleOut, previewOut) {
  const F = FORMATS[p.formatId];
  const src = p.probe.audio[p.audioIndex];
  const target = (p.options && p.options.loudness) || DEFAULT_OPTIONS.loudness;
  const graph = buildFilterGraph({
    audioIndex: p.audioIndex, sourceChannels: Math.min(src.channels, 3), srcChannels: src.channels, srcMask: p.srcMask, layout: p.layout, gains: p.gains,
    options: p.options, formatId: p.formatId, formatId2: p.formatId2 || null, finalLoudnorm: loudnormFilter(target, p.measured), previewDownmix: true,
  });
  const a = ['-hide_banner', '-y', '-nostdin', '-ss', String(inT), '-t', String(len), '-i', p.input, '-filter_complex', graph];
  // sortie 1 : MKV de test
  if (p.probe.video) a.push('-map', '0:v:0', '-vf', 'scale=-2:360:flags=fast_bilinear,format=yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '32');
  a.push('-map', '[out]', ...codecArgsIdx(p.formatId, target, 0));
  if (p.formatId2) a.push('-map', '[out2]', ...codecArgsIdx(p.formatId2, target, 1));
  a.push('-metadata:s:a:0', `title=${F.trackTitle(p.layout)} (échantillon)`);
  if (p.formatId2) a.push('-metadata:s:a:1', `title=${FORMATS[p.formatId2].trackTitle(p.layout)} (échantillon)`);
  a.push('-f', 'matroska', sampleOut);
  // sortie 2 : aperçu stéréo
  a.push('-map', '[prev]', '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-f', 'ipod', previewOut);
  return a;
}

/** Analyse loudnorm limitée à la zone de l'échantillon. */
function buildSampleAnalysisArgs(p, inT, len) {
  const args = buildAnalysisArgs(p);
  const i = args.indexOf('-i');
  args.splice(i, 0, '-ss', String(inT), '-t', String(len));
  return args;
}

function parseLoudnormJson(stderr) {
  const i = stderr.lastIndexOf('{');
  const j = stderr.lastIndexOf('}');
  if (i < 0 || j < i) return null;
  try { return JSON.parse(stderr.slice(i, j + 1)); } catch (e) { return null; }
}

module.exports = { DOWNMIX_PRESETS, downmixTerms, LAYOUTS, CHANNEL_INFO, FORMATS, LOUDNESS_TARGETS, DEFAULT_OPTIONS, defaultGains, describeChain,
  ac3Dialnorm, codecArgsFor, codecArgsIdx, buildFilterGraph, buildEncodeArgs, buildAnalysisArgs, buildWaveformArgs, buildSampleArgs, buildSampleAnalysisArgs, loudnormFilter, parseLoudnormJson, estimateSize, dbToLin };
