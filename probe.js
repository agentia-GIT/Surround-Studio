'use strict';
const { spawn } = require('child_process');

function run(bin, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true });
    let out = ''; let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(err.trim().split('\n').slice(-4).join('\n') || `code ${code}`))));
  });
}

function fraction(s) {
  if (!s) return 0;
  const [a, b] = String(s).split('/').map(Number);
  return b ? a / b : a || 0;
}

/** Analyse un média : durée, vidéo, pistes audio, sous-titres, poids. */
async function probe(ffprobe, file) {
  const out = await run(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const j = JSON.parse(out);
  const f = j.format || {};
  const video = (j.streams || []).find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
  const audio = (j.streams || []).filter((s) => s.codec_type === 'audio').map((s, i) => ({
    index: i, streamIndex: s.index, codec: s.codec_name, profile: s.profile || '', channels: s.channels || 0,
    layout: s.channel_layout || '', sampleRate: Number(s.sample_rate) || 0,
    bitRate: Number(s.bit_rate) || Number(s.tags && (s.tags.BPS || s.tags['BPS-eng'])) || 0,
    lang: (s.tags && s.tags.language) || '', title: (s.tags && s.tags.title) || '',
    duration: Number(s.duration) || Number(f.duration) || 0, startTime: Number(s.start_time) || 0,
  }));
  const subs = (j.streams || []).filter((s) => s.codec_type === 'subtitle').map((s) => ({ codec: s.codec_name }));
  const duration = Number(f.duration) || 0;
  return {
    file, format: f.format_name || '', size: Number(f.size) || 0, duration,
    video: video ? {
      codec: video.codec_name, width: video.width, height: video.height,
      fps: fraction(video.avg_frame_rate) || fraction(video.r_frame_rate) || 25,
      startTime: Number(video.start_time) || 0, duration: Number(video.duration) || duration,
    } : null,
    audio, subs,
  };
}

module.exports = { probe, run };
