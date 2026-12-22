'use strict';
// makes build/icon.ico and icon.png from pet.js (npm run icon)
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { petSvg } = require('../src/renderer/pet.js');
const out = path.join(__dirname, '../build');

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 512,
    height: 512,
    show: false,
    frame: false,
    transparent: true,
    useContentSize: true,
    webPreferences: { offscreen: true },
  });
  await win.loadURL('data:text/html,<canvas></canvas>');
  const draw = async (size) =>
    Buffer.from(
      await win.webContents.executeJavaScript(
        `new Promise((res, rej) => { const i = new Image(); i.onload = () => { const c = document.createElement('canvas'); c.width = c.height = ${size}; const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(i, 0, 0, ${size}, ${size}); res(c.toDataURL().split(',')[1]); }; i.onerror = rej; i.src = 'data:image/svg+xml;base64,${Buffer.from(petSvg({ tile: true, small: size <= 24 ? 'K' : size <= 48 }).replace('<svg ', `<svg width="${size}" height="${size}" `)).toString('base64')}'; })`,
      ),
      'base64',
    );
  const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256],
    images = [];
  for (const s of sizes) images.push(await draw(s));
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sizes.length, 4);
  let at = head.length;
  sizes.forEach((s, i) => {
    const o = 6 + 16 * i;
    head[o] = head[o + 1] = s % 256;
    head.writeUInt16LE(1, o + 4);
    head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(images[i].length, o + 8);
    head.writeUInt32LE(at, o + 12);
    at += images[i].length;
  });
  fs.writeFileSync(path.join(out, 'icon.ico'), Buffer.concat([head, ...images]));
  fs.writeFileSync(path.join(out, 'icon.png'), await draw(512));
  app.quit();
});
