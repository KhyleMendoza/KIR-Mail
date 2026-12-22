'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('kir', {
  call: async (method, args) => {
    const r = await ipcRenderer.invoke('kir', method, args);
    if (!r.ok) throw new Error(r.error);
    return r.data;
  },
  on: (fn) => {
    ipcRenderer.on('kir-event', (_e, name, data) => fn(name, data));
  },
});
