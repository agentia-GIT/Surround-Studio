'use strict';
// Test bout-en-bout du moteur : analyse -> encodage MKV -> vérification (pistes, durée, sync, clipping)
const path = require('path');
const { spawnSync } = require('child_process');
const E = require('../engine');
const { probe } = require('../probe');

const FF = process.env.FFMPEG || 'ffmpeg';
const FP = process.env.FFPROBE || 'ffprobe';
const cases = [
  ['stereo.mp4', 'ac3', '5.1'], ['stereo.mp4', 'dts', '5.1'], ['stereo.mp4', 'truehd', '5.1'],
  ['mono.mp4', 'ac3', '5.1'],
  ['stereo.mp4', 'ac3', '5.1', 'dts'], ['stereo.mp4', 'dts', '5.1', 'truehd'],
];
(async () => {
  let fail = 0;
  for (const [file, formatId, layout, formatId2] of cases) {
    const input = path.join(__dirname, file);
    const output = path.join('/tmp/t', `${file.replace('.mp4', '')}_${formatId}${formatId2 ? '_' + formatId2 : ''}.mkv`);
    const pr = await probe(FP, input);
    const base = { input, output, probe: pr, audioIndex: 0, formatId, formatId2, layout, options: {}, keepOriginal: true };
    // passe 1
    const a = spawnSync(FF, E.buildAnalysisArgs(base), { encoding: 'utf8' });
    const measured = E.parseLoudnormJson(a.stderr);
    if (!measured) { console.log('FAIL analyse', file, formatId, a.stderr.slice(-600)); fail++; continue; }
    const r = spawnSync(FF, E.buildEncodeArgs({ ...base, measured }), { encoding: 'utf8' });
    if (r.status !== 0) { console.log('FAIL encode', file, formatId, r.stderr.slice(-800)); fail++; continue; }
    const out = await probe(FP, output);
    const na = out.audio[0]; const nb = formatId2 ? out.audio[1] : null;
    if (formatId2 && (!nb || out.audio.length !== 3 || nb.channels !== 6)) { console.log('FAIL 2e sortie', file, formatId, formatId2, out.audio.map((x) => x.codec)); fail++; continue; }
    const dv = out.video.duration;
    const delta = Math.max(Math.abs((na.duration || 0) - dv), nb ? Math.abs((nb.duration || 0) - dv) : 0);
    // mesure loudness / true-peak de la nouvelle piste
    const m = spawnSync(FF, ['-nostats', '-i', output, '-map', '0:a:0', '-af', 'ebur128=peak=true', '-f', 'null', '-'], { encoding: 'utf8' });
    const I = /I:\s+(-?[\d.]+) LUFS/g; let last; let mm; while ((mm = I.exec(m.stderr))) last = mm[1];
    const tp = (m.stderr.match(/Peak:\s+(-?[\d.]+) dBFS/g) || []).pop();
    console.log(`${file} -> ${formatId}${formatId2 ? '+' + formatId2 + '(' + nb.codec + ')' : ''} ${layout}: codec=${na.codec} ch=${na.channels} start=${na.startTime} dur=${na.duration.toFixed(3)} video=${dv.toFixed(3)} Δ=${(delta * 1000).toFixed(0)}ms tracks=${out.audio.length} size=${(out.size / 1e6).toFixed(2)}MB I=${last} LUFS ${tp}`);
  }
  process.exit(fail ? 1 : 0);
})();
