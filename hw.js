'use strict';
// Détection du matériel (CPU, RAM, GPU) et profil de puissance de traitement.
const os = require('os');
const { execFile } = require('child_process');

const run = (cmd, args, timeout = 4000) => new Promise((resolve) => {
  try { execFile(cmd, args, { timeout, windowsHide: true }, (e, out) => resolve(e ? '' : String(out))); } catch (e) { resolve(''); }
});

const VENDORS = { 0x10de: 'NVIDIA', 0x1002: 'AMD', 0x8086: 'Intel', 0x1022: 'AMD' };
const vendorOf = (name) => (/nvidia|geforce|quadro|rtx/i.test(name) ? 'NVIDIA' : /amd|radeon/i.test(name) ? 'AMD' : /intel/i.test(name) ? 'Intel' : '');

async function detectGpus(app) {
  const gpus = [];
  // NVIDIA : nvidia-smi donne la VRAM exacte (WMI plafonne à 4 Go)
  const nv = await run('nvidia-smi', ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader,nounits']);
  nv.split(/\r?\n/).filter(Boolean).forEach((l) => {
    const [name, mem, drv] = l.split(',').map((s) => s.trim());
    if (name) gpus.push({ name, vramMB: Number(mem) || null, driver: drv || '', vendor: 'NVIDIA' });
  });
  if (process.platform === 'win32') {
    const ps = await run('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion | ConvertTo-Json -Compress'], 8000);
    try {
      let j = JSON.parse(ps); if (!Array.isArray(j)) j = [j];
      j.forEach((g) => {
        if (!g || !g.Name) return;
        if (gpus.some((x) => g.Name.includes(x.name) || x.name.includes(g.Name))) return;
        gpus.push({ name: g.Name, vramMB: null, driver: g.DriverVersion || '', vendor: vendorOf(g.Name) });
      });
    } catch (e) { /* ignore */ }
  }
  if (!gpus.length && app && app.getGPUInfo) {
    try {
      const info = await app.getGPUInfo('basic');
      (info.gpuDevice || []).forEach((d) => {
        if (!d.vendorId && !d.deviceId) return;
        const v = VENDORS[d.vendorId] || '';
        gpus.push({ name: `${v} ${d.deviceString || 'GPU 0x' + Number(d.deviceId).toString(16)}`.trim(), vramMB: null, driver: d.driverVersion || '', vendor: v });
      });
    } catch (e) { /* ignore */ }
  }
  return gpus;
}

async function detect(app) {
  const cpus = os.cpus() || [];
  return {
    cpu: { model: (cpus[0] && cpus[0].model || 'Processeur').replace(/\s+/g, ' ').trim(), threads: (os.availableParallelism ? os.availableParallelism() : cpus.length) || 1 },
    totalMem: os.totalmem(),
    gpus: await detectGpus(app),
    platform: process.platform,
  };
}

/** Puissance conseillée selon la machine. */
function recommended(hw) {
  const gb = hw.totalMem / 2 ** 30;
  if (hw.cpu.threads <= 4 || gb < 8) return 50;
  return 75;
}

/** Paramètres de traitement dérivés de la puissance (10–100 %). */
function profile(power, hw, freeMem) {
  const p = Math.max(10, Math.min(100, Math.round(power)));
  let threads = Math.max(1, Math.round(hw.cpu.threads * p / 100));
  let note = '';
  if (freeMem / 2 ** 30 < 2) { threads = Math.min(threads, 4); note = 'RAM disponible faible : threads limités à 4.'; }
  const parallel = Math.max(1, Math.min(4, Math.round(hw.cpu.threads * p / 100 / 3)));
  const priority = p <= 25 ? 'below' : p > 85 ? 'above' : 'normal';
  return { power: p, threads, parallel, priority, note };
}

const PRIORITY = { below: os.constants.priority.PRIORITY_BELOW_NORMAL, normal: os.constants.priority.PRIORITY_NORMAL, above: os.constants.priority.PRIORITY_ABOVE_NORMAL };

module.exports = { detect, recommended, profile, PRIORITY };
