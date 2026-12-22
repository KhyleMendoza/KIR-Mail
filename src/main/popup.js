'use strict';
// our own notification window, Windows hides the normal ones when its Do not disturb is on
const { BrowserWindow, ipcMain, screen } = require('electron');
const path = require('node:path');

const WIDTH = 412;
const GAP = 8;

class Popups {
  constructor({ hidden = false } = {}) {
    this.hidden = hidden; // tests
    this.actions = new Map();
    this.nextId = 1;
    ipcMain.on('popup', (e, type, value, name) => {
      if (!this.win || e.sender !== this.win.webContents) return;
      if (type === 'height') this.resize(value);
      if (type === 'act') {
        const run = this.actions.get(value);
        this.actions.delete(value);
        if (run) run(name);
      }
    });
  }

  async show(item, onAction) {
    const id = this.nextId++;
    this.actions.set(id, onAction);
    const win = this.open();
    await this.ready;
    if (!win.isDestroyed()) win.webContents.send('popup', { ...item, id });
  }

  open() {
    if (this.win) return this.win;
    const win = new BrowserWindow({
      width: WIDTH,
      height: 100,
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      title: 'KIR Mail notification',
      webPreferences: {
        preload: path.join(__dirname, 'popup-preload.js'),
        sandbox: true,
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
      },
    });
    this.win = win;
    win.setAlwaysOnTop(true, 'pop-up-menu');
    if (this.hidden) win.setOpacity(0);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.on('closed', () => {
      if (this.win !== win) return;
      this.win = null;
      this.actions.clear();
    });
    this.ready = win.loadFile(path.join(__dirname, '../renderer/popup.html')).catch(() => {});
    return win;
  }

  // the page tells us how tall it is, 0 means everything is gone
  resize(height) {
    if (!height) return this.close();
    const area = screen.getPrimaryDisplay().workArea;
    const h = Math.min(Math.ceil(Number(height)) || 0, area.height);
    this.win.setBounds({
      x: area.x + area.width - WIDTH - GAP,
      y: area.y + area.height - h - GAP,
      width: WIDTH,
      height: h,
    });
    if (!this.win.isVisible()) this.win.showInactive();
  }

  close() {
    const win = this.win;
    this.win = null;
    this.actions.clear();
    if (win && !win.isDestroyed()) win.destroy();
  }
}
module.exports = { Popups };
