'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('popup', {
  on: (fn) => {
    ipcRenderer.on('popup', (_e, item) => fn(item));
  },
  height: (n) => ipcRenderer.send('popup', 'height', n),
  act: (id, name) => ipcRenderer.send('popup', 'act', id, name),
});
