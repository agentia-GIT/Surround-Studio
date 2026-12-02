'use strict';
// Test : forme d'onde de sortie (6 canaux) + échantillon de test (MKV réel + aperçu stéréo)
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const E = require('../engine');
const { probe } = require('../probe');
const FF = process.env.FFMPEG || 'ffmpeg'; const FP = process.env.FFPROBE || 'ffprobe';
(async () => {
  let fail = 0;
  for (const file of ['stereo.mp4', 'mono.mp4']) {
    const input = path.join(__dirname, file); const pr = await probe(FP, input);
    const ch = pr.audio[0].channels;
    const w = spawnSync(FF, E.buildWaveformArgs({ input, audioIndex: 0, sourceChannels: ch, layout: '5.1', options: {} }), { maxBuffer: 1 << 28 });
    const expect = 30 * 4000 * 6 * 2;
    const ok = w.status === 0 && Math.abs(w.stdout.length - expect) < 4000 * 6 * 2 * 0.2;
    console.log(`waveform ${file}: status=${w.status} bytes=${w.stdout.length} (attendu ≈ ${expect}) ${ok ? 'OK' : 'ECHEC'}`); if (!ok) { fail++; console.log(String(w.stderr).slice(-500)); }
    for (const formatId of ['ac3', 'dts', 'truehd']) {
      const sample = `/tmp/t/sample_${file}_${formatId}.mkv`; const prev = `/tmp/t/sample_${file}_${formatId}.m4a`;
      const base = { input, probe: pr, audioIndex: 0, formatId, layout: '5.1', options: {}, keepOriginal: false };
      const a = spawnSync(FF, E.buildSampleAnalysisArgs(base, 5, 10), { encoding: 'utf8' });
      const measured = E.parseLoudnormJson(a.stderr);
      const r = spawnSync(FF, E.buildSampleArgs({ ...base, measured }, 5, 10, sample, prev), { encoding: 'utf8' });
      if (r.status !== 0) { console.log('ECHEC échantillon', file, formatId, r.stderr.slice(-600)); fail++; continue; }
      const o = await probe(FP, sample); const p2 = await probe(FP, prev);
      console.log(`sample ${file} ${formatId}: audio=${o.audio[0].codec}/${o.audio[0].channels}ch dur=${o.duration.toFixed(2)} video=${o.video ? o.video.height + 'p' : '-'} | aperçu ${p2.audio[0].codec}/${p2.audio[0].channels}ch ${p2.duration.toFixed(2)}s measuredI=${measured && measured.input_i}`);
    }
  }
  process.exit(fail ? 1 : 0);
})();
