'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  info: () => ipcRenderer.invoke('app:info'),
  openDialog: () => ipcRenderer.invoke('dialog:open'),
  saveDialog: (s) => ipcRenderer.invoke('dialog:save', s),
  probe: (f) => ipcRenderer.invoke('media:probe', f),
  demux: (o) => ipcRenderer.invoke('media:demux', o),
  waveformOut: (o) => ipcRenderer.invoke('media:waveformOut', o),
  sample: (o) => ipcRenderer.invoke('job:sample', o),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateApp: () => ipcRenderer.invoke('update:app'),
  updateFfmpeg: () => ipcRenderer.invoke('update:ffmpeg'),
  onDemux: (cb) => ipcRenderer.on('demux:track', (_e, v) => cb(v)),
  onUpdateProgress: (cb) => ipcRenderer.on('update:progress', (_e, v) => cb(v)),
  proxy: (f) => ipcRenderer.invoke('media:proxy', f),
  estimate: (p) => ipcRenderer.invoke('estimate:sample', p),
  start: (p) => ipcRenderer.invoke('job:start', p),
  cancel: () => ipcRenderer.invoke('job:cancel'),
  reveal: (f) => ipcRenderer.invoke('shell:reveal', f),
  onProgress: (cb) => ipcRenderer.on('job:progress', (_e, v) => cb(v)),
  pathForFile: (file) => { try { return require('electron').webUtils.getPathForFile(file); } catch (e) { return file.path; } },
});
