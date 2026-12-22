'use strict';
const {
  app,
  BrowserWindow,
  ipcMain,
  safeStorage,
  dialog,
  shell,
  Notification,
  Menu,
  Tray,
  nativeImage,
  nativeTheme,
} = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomUUID } = require('node:crypto');
const { MailService } = require('./mail');
const { ThunderbirdArchive } = require('./thunderbird');
const { Outbox } = require('./outbox');
const { Mailbox } = require('./mailbox');
const { Popups } = require('./popup');
const { Notifier, quietState, FOREVER } = require('./notifier');

if (process.env.KIRMAIL_USERDATA) app.setPath('userData', process.env.KIRMAIL_USERDATA);
// Windows uses this id for the taskbar icon, dev and test need their own or they mess up the real one
const TEST = !!process.env.KIRMAIL_USERDATA;
app.setAppUserModelId(`com.lkphils.kirmail${TEST ? '.test' : app.isPackaged ? '' : '.dev'}`);
// the installer calls this with --quit to close the running app before updating
const QUIT = process.argv.includes('--quit');
if (QUIT)
  (function wait(left) {
    if (app.requestSingleInstanceLock() || !left) app.exit();
    else setTimeout(wait, 300, left - 1);
  })(40);
else if (!app.requestSingleInstanceLock()) app.quit();
const INSTALLED =
  !TEST &&
  app.isPackaged &&
  fs.existsSync(path.join(path.dirname(process.execPath), 'Uninstall KIR Mail.exe'));

// default server for the sign in form, copy server.example.json to server.json
const DEFAULTS = (() => {
  try {
    return require('../../server.json');
  } catch {
    return { imap: { host: '', port: 143, tls: 'none' }, smtp: { host: '', port: 25, tls: 'none' } };
  }
})();
const file = (n) => path.join(app.getPath('userData'), n);
const readJson = (n, d) => {
  try {
    return JSON.parse(fs.readFileSync(file(n), 'utf8'));
  } catch {
    return d;
  }
};
const writeJson = (n, v) => {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(file(n), JSON.stringify(v, null, 2));
};

let win,
  mail,
  archive,
  mailbox,
  outbox,
  tray,
  quitting = false,
  closing = false;
const pending = new Map(); // sends that can still be undone
const emit = (name, data) => {
  if (win && !win.isDestroyed()) win.webContents.send('kir-event', name, data);
};
// older versions saved these two as false by default, ignore those
function savedSettings() {
  const s = readJson('settings.json', {});
  if (!(s.defaults >= 2)) {
    delete s.closeToTray;
    delete s.startWithWindows;
  }
  return s;
}
const settings = () => ({
  theme: 'system',
  signature: '',
  undoSeconds: 5,
  trusted: [],
  rules: [],
  templates: [],
  groups: [],
  density: 'comfortable',
  pane: 'right',
  notify: true,
  notifyDetails: true,
  notifySound: true,
  ownPopup: true,
  pausedUntil: 0,
  quietHours: false,
  quietFrom: '18:00',
  quietTo: '08:00',
  quietWeekends: false,
  darkMail: true,
  showThunderbird: true,
  closeToTray: true,
  startWithWindows: true,
  ...savedSettings(),
  defaults: 2,
});

const thunderbirdRoot = () =>
  process.env.KIRMAIL_THUNDERBIRD || path.join(app.getPath('appData'), 'Thunderbird', 'Profiles');
const publicAccount = (a) => a && { email: a.email, name: a.name, user: a.user, imap: a.imap, smtp: a.smtp };

const popups = new Popups({ hidden: TEST });
const SOUND = pathToFileURL(
  path.join(process.env.SystemRoot || 'C:\\Windows', 'Media', 'Windows Notify Email.wav'),
).href;
const shown = new Set(); // keep a reference or the click handler gets garbage collected
const later = (ms) => new Promise((r) => setTimeout(r, ms));
async function popUp(item) {
  const { title, body, uid, list, isMail, sound = settings().notifySound, own = settings().ownPopup } = item;
  if (TEST) (global.pops ||= []).push({ title, body, silent: !sound, own });
  let mailInfo = item.mail;
  if (mailInfo && uid && mail) {
    // don't hold the notification back if the server is slow
    const found = mail.previews({ folder: 'INBOX', uids: [uid] }).catch(() => ({}));
    mailInfo = { ...mailInfo, preview: ((await Promise.race([found, later(2000)])) || {})[uid] || '' };
  }
  const act = (name) => {
    if (name === 'read') {
      if (mail)
        mail
          .flag({ folder: 'INBOX', uids: [uid], seen: true })
          .then(() => emit('changed', { folder: 'INBOX' }))
          .catch(() => {});
      return;
    }
    showWindow();
    if (uid) emit('openMessage', { folder: 'INBOX', uid });
  };
  if (own) {
    popups.show(
      {
        title,
        body,
        mail: mailInfo,
        list,
        isMail,
        canRead: !!item.mail && !!uid,
        sound: sound && !TEST && SOUND,
      },
      act,
    );
    return;
  }
  if (TEST) return;
  const text = [body, mailInfo && mailInfo.preview].filter(Boolean).join('\n');
  const n = new Notification({ title, body: text, icon: PICTURE, silent: !sound });
  shown.add(n);
  if (shown.size > 20) shown.delete(shown.values().next().value);
  n.on('click', () => {
    shown.delete(n);
    act('open');
  });
  n.show();
}
const notifier = new Notifier({
  settings,
  show: popUp,
  focused: () => !!win && win.isFocused(),
  changed: (q) => {
    emit('quiet', q);
    trayMenu();
  },
});
const pauseFor = (until) => {
  writeJson('settings.json', { ...settings(), pausedUntil: until, notify: true });
  notifier.tick();
};
const tomorrow = () => {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(8, 0, 0, 0);
  return d.getTime();
};

function wire(service) {
  service.on('changed', (d) => {
    if (service === mail) emit('changed', d);
  });
  service.on('status', (d) => {
    if (service === mail) emit('status', d);
  });
  service.on('newMail', (list) => {
    if (service !== mail || !list.length) return;
    emit('newMail', list);
    notifier.newMail(list);
  });
}

async function connect(account, quick) {
  const service = new MailService(account);
  service.rules = settings().rules;
  try {
    await service.signIn({ quick });
  } catch (e) {
    await service.close();
    throw e;
  }
  if (mail) await mail.close();
  mail = service;
  wire(service);
  if (outbox) outbox.close();
  outbox = new Outbox(
    file('outbox'),
    account.email.toLowerCase(),
    (d) => mail.send(d),
    () => emit('outbox', outbox ? outbox.list().length : 0),
  );
  outbox.onResult = (r) => emit('outboxResult', r);
  outbox.tick();
  archive = new ThunderbirdArchive(
    thunderbirdRoot(),
    account.email,
    file(`thunderbird-${account.email.toLowerCase().replace(/[^a-z0-9@._-]/g, '_')}.json`),
  );
  mailbox = new Mailbox(mail, archive, () => settings().showThunderbird);
}

const source = (folder) => (folder.startsWith('tb:') ? archive : mail);
const box = () => {
  needMail();
  return mailbox;
};
const needMail = () => {
  if (!mail) throw new Error('Sign in first.');
  return mail;
};
const safeName = (n) =>
  path
    .basename(String(n).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_'))
    .replace(/[. ]+$/, '')
    .slice(0, 150) || 'attachment';
const OPENABLE =
  /\.(pdf|png|jpe?g|gif|webp|bmp|tiff?|txt|csv|log|docx?|xlsx?|pptx?|odt|ods|odp|rtf|mp3|mp4|wav|zip)$/i;

// mark of the web, so Office opens attachments in protected view
function writeDownload(target, data) {
  fs.writeFileSync(target, data);
  try {
    fs.writeFileSync(`${target}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n');
  } catch {}
}

async function deliver(id) {
  const item = pending.get(id);
  if (!item || item.running) return item && item.running;
  clearTimeout(item.timer);
  item.running = mail
    .send(item.draft)
    .then(
      (r) => emit('sendResult', { id, ok: true, warnings: r.warnings }),
      (e) => {
        if (!e.neverSent) return emit('sendResult', { id, ok: false, error: e.message });
        try {
          outbox.add(item.draft, { sendAt: Date.now() + 60000, error: e.message });
        } catch (x) {
          return emit('sendResult', {
            id,
            ok: false,
            error: `${e.message} It could not be kept in the Outbox either: ${x.message}`,
          });
        }
        return emit('sendResult', { id, ok: true, queued: true, warnings: [] });
      },
    )
    .finally(() => pending.delete(id));
  return item.running;
}

const api = {
  async start() {
    const a = readJson('account.json', null);
    return {
      suggested: a ? null : await ThunderbirdArchive.suggest(thunderbirdRoot()),
      account: publicAccount(a),
      hasPassword: !!(a && a.secret),
      defaults: DEFAULTS,
      settings: { ...settings(), startWithWindows: startsWithWindows() },
      canRemember: safeStorage.isEncryptionAvailable(),
      packaged: INSTALLED,
      quiet: quietState(settings()),
    };
  },
  async resume() {
    const a = readJson('account.json', null);
    if (!a || !a.secret) throw new Error('Sign in first.');
    let pass;
    try {
      pass = safeStorage.decryptString(Buffer.from(a.secret, 'base64'));
    } catch {
      throw new Error('Your saved password could not be read. Please sign in again.');
    }
    try {
      await connect({ ...publicAccount(a), pass }, true);
    } catch (e) {
      if (e.offline) return { offline: e.message };
      throw e;
    }
    return publicAccount(a);
  },
  async signIn({ email, name, user, pass, imap, smtp, remember }) {
    const account = {
      email: email.trim(),
      name: (name || '').trim(),
      user: (user || email).trim(),
      imap,
      smtp,
    };
    await connect({ ...account, pass });
    const secret =
      remember && safeStorage.isEncryptionAvailable()
        ? safeStorage.encryptString(pass).toString('base64')
        : undefined;
    writeJson('account.json', { ...account, secret });
    return account;
  },
  async signOut() {
    for (const id of [...pending.keys()]) await deliver(id);
    if (mail) await mail.close();
    if (outbox) outbox.close();
    mail = archive = mailbox = outbox = null;
    const a = readJson('account.json', null);
    if (a) writeJson('account.json', { ...a, secret: undefined });
  },
  saveSettings(s) {
    const next = { ...settings(), ...s };
    writeJson('settings.json', next);
    nativeTheme.themeSource = next.theme;
    if (mail) mail.rules = next.rules;
    if (INSTALLED && s.startWithWindows !== undefined)
      app.setLoginItemSettings({ openAtLogin: !!next.startWithWindows, args: ['--hidden'] });
    setTray(next.closeToTray);
    notifier.tick();
    return next;
  },
  pause({ how }) {
    pauseFor({ hour: Date.now() + 3600e3, tomorrow: tomorrow(), forever: FOREVER, resume: 0 }[how] ?? 0);
    return { settings: settings(), quiet: quietState(settings()) };
  },
  testNotification: ({ sound, own }) =>
    popUp({
      title: 'KIR Mail',
      body: 'This is only a test',
      isMail: true,
      mail: {
        from: { name: 'KIR Mail', address: 'test' },
        subject: 'This is only a test',
        preview: 'New mail will pop up like this, with the sender, the subject and the first few lines.',
      },
      sound,
      own,
    }),
  setName({ name }) {
    const a = readJson('account.json', null);
    if (a) writeJson('account.json', { ...a, name });
    if (mail) mail.account.name = name;
  },
  folders: () => box().folders(),
  createFolder: ({ name, parent }) => needMail().createFolder(name, parent),
  renameFolder: (a) => box().renameFolder(a),
  deleteFolder: (a) => box().deleteFolder(a),
  markAllRead: (a) => box().markAllRead(a),
  runRules: () => needMail().runRules(),
  searchAll: (a) => box().searchAll(a),
  thread: (a) => box().thread(a),
  undoMove: (a) => box().undoMove(a),
  outboxList: () => (outbox ? outbox.list() : []),
  outboxTake: ({ id }) => outbox.take(id),
  outboxSend: ({ id }) => outbox.deliver(id),
  async schedule({ draft, sendAt }) {
    needMail();
    if (!(sendAt > Date.now())) throw new Error('Pick a time in the future.');
    const { draftUid, ...rest } = draft;
    const id = outbox.add(rest, { sendAt });
    if (draftUid) mail.discardDraft({ uid: draftUid }).catch(() => {});
    return { id };
  },
  async viewSource(a) {
    return (await source(a.folder).source(a)).toString('utf8').slice(0, 400000);
  },
  async saveMessage(a) {
    const r = await dialog.showSaveDialog(win, {
      defaultPath: path.join(app.getPath('downloads'), `${safeName(a.name || 'message')}.eml`),
      filters: [{ name: 'Email message', extensions: ['eml'] }],
    });
    if (r.canceled) return null;
    writeDownload(r.filePath, await source(a.folder).source(a));
    return r.filePath;
  },
  async saveAll(a) {
    const r = await dialog.showOpenDialog(win, {
      properties: ['openDirectory', 'createDirectory'],
      defaultPath: app.getPath('downloads'),
      buttonLabel: 'Save here',
    });
    if (r.canceled) return 0;
    for (const f of a.files) {
      const { name, ext } = path.parse(safeName(f.name));
      let target = path.join(r.filePaths[0], name + ext);
      for (let i = 2; fs.existsSync(target); i++) target = path.join(r.filePaths[0], `${name} (${i})${ext}`);
      writeDownload(
        target,
        await source(a.folder).attachment({ folder: a.folder, uid: a.uid, index: f.index }),
      );
    }
    return a.files.length;
  },
  async saveText({ name, text }) {
    const r = await dialog.showSaveDialog(win, {
      defaultPath: path.join(app.getPath('documents'), safeName(name)),
    });
    if (r.canceled) return null;
    fs.writeFileSync(r.filePath, `\ufeff${text}`);
    return r.filePath;
  },
  // hidden window with scripts disabled
  async print({ html, pdf, name }) {
    let target;
    if (pdf) {
      const r = await dialog.showSaveDialog(win, {
        defaultPath: path.join(app.getPath('downloads'), `${safeName(name)}.pdf`),
        filters: [{ name: 'PDF', extensions: ['pdf'] }],
      });
      if (r.canceled) return null;
      target = r.filePath;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kirprint-'));
    const page = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, javascript: false },
    });
    try {
      fs.writeFileSync(path.join(dir, 'message.html'), html);
      await page.loadFile(path.join(dir, 'message.html'));
      if (pdf) {
        fs.writeFileSync(
          target,
          await page.webContents.printToPDF({
            printBackground: true,
            margins: { top: 0.5, bottom: 0.5, left: 0.5, right: 0.5 },
          }),
        );
        return target;
      }
      await new Promise((res, rej) =>
        page.webContents.print({ printBackground: true }, (ok, why) =>
          ok || /cancel/i.test(why) ? res() : rej(new Error(`Printing failed: ${why}`)),
        ),
      );
      return null;
    } finally {
      page.destroy();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
  badge({ count, image }) {
    if (win)
      win.setOverlayIcon(image ? nativeImage.createFromDataURL(image) : null, count ? `${count} unread` : '');
    if (tray) tray.setToolTip(count ? `KIR Mail: ${count} unread` : 'KIR Mail');
  },
  list: (a) => box().list(a),
  previews: (a) => source(a.folder).previews(a),
  read: (a) => source(a.folder).read(a),
  prefetch: (a) => (a.folder.startsWith('tb:') ? undefined : needMail().prefetch(a)),
  flag: (a) => box().flag(a),
  move: (a) => box().move(a),
  remove: (a) => box().remove(a),
  async emptyFolder({ role }) {
    const label = role === 'junk' ? 'Junk' : 'Trash';
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning',
      buttons: [`Empty ${label}`, 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      message: `Empty ${label}?`,
      detail: `Everything in ${label} is deleted for good. This cannot be undone.`,
    });
    if (response !== 0) return false;
    await box().emptyFolder({ role });
    return true;
  },
  attachmentData: async (a) => new Uint8Array(await source(a.folder).attachment(a)),
  async saveAttachment(a) {
    const r = await dialog.showSaveDialog(win, {
      defaultPath: path.join(app.getPath('downloads'), safeName(a.name)),
    });
    if (r.canceled) return null;
    writeDownload(r.filePath, await source(a.folder).attachment(a));
    return r.filePath;
  },
  async openAttachment(a) {
    const name = safeName(a.name);
    if (!OPENABLE.test(name))
      throw new Error(
        'This kind of file can harm your PC, so it is not opened directly. Save it if you trust the sender.',
      );
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kirmail-'));
    writeDownload(path.join(dir, name), await source(a.folder).attachment(a));
    const problem = await shell.openPath(path.join(dir, name));
    if (problem) throw new Error(problem);
  },
  openLink: async ({ url }) => {
    const u = new URL(url);
    if (!['http:', 'https:', 'tel:'].includes(u.protocol)) throw new Error('That kind of link is blocked.');
    await shell.openExternal(u.href);
  },
  queueSend({ draft }) {
    needMail();
    const id = randomUUID();
    pending.set(id, { draft, timer: setTimeout(() => deliver(id), settings().undoSeconds * 1000) });
    return { id };
  },
  undoSend({ id }) {
    const item = pending.get(id);
    if (!item || item.running) return false;
    clearTimeout(item.timer);
    pending.delete(id);
    return true;
  },
  saveDraft: (a) => needMail().saveDraft(a),
  discardDraft: (a) => needMail().discardDraft(a),
  readyToClose() {
    closing = 'ready';
    if (win) win.close();
  },
};

ipcMain.handle('kir', async (event, method, args) => {
  try {
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame)
      throw new Error('Not allowed.');
    if (!Object.hasOwn(api, method)) throw new Error(`Unknown request: ${method}`);
    return { ok: true, data: await api[method](args || {}) };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
});

// can also be turned off in Task Manager so ask Windows
const startsWithWindows = () =>
  INSTALLED
    ? app.getLoginItemSettings({ args: ['--hidden'] }).executableWillLaunchAtLogin
    : settings().startWithWindows;
function setUpStart() {
  if (!INSTALLED || savedSettings().startSet) return; // only on first run
  app.setLoginItemSettings({ openAtLogin: settings().startWithWindows, args: ['--hidden'] });
  writeJson('settings.json', { ...settings(), startSet: true });
}
function hideToTray() {
  win.hide();
  if (settings().trayTold) return;
  writeJson('settings.json', { ...settings(), trayTold: true });
  popUp({
    title: 'KIR Mail is still running',
    body: 'It keeps checking for new mail. Click the cat near the clock to open it.',
  });
}
const ICON = path.join(__dirname, '../../build/icon.ico');
const PICTURE = path.join(__dirname, '../../build/icon.png');
// after install Windows sometimes opens us behind other windows
function bringForward() {
  win.show();
  win.setAlwaysOnTop(true);
  win.focus();
  win.moveTop();
  setTimeout(() => {
    if (win && !win.isDestroyed()) win.setAlwaysOnTop(false);
  }, 400);
}
function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return undefined;
}
function setTray(on) {
  if (!on) {
    if (tray) tray.destroy();
    tray = null;
    return;
  }
  if (tray) return;
  tray = new Tray(ICON);
  tray.setToolTip('KIR Mail');
  tray.on('click', showWindow);
  trayMenu();
}
function trayMenu() {
  if (!tray) return;
  const paused = (quietState(settings()) || {}).reason === 'paused';
  const pause = paused
    ? [{ label: 'Turn notifications back on', click: () => pauseFor(0) }]
    : [
        {
          label: 'Pause notifications',
          submenu: [
            { label: 'For 1 hour', click: () => pauseFor(Date.now() + 3600e3) },
            { label: 'Until tomorrow, 8:00 AM', click: () => pauseFor(tomorrow()) },
            { label: 'Until I turn them back on', click: () => pauseFor(FOREVER) },
          ],
        },
      ];
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open KIR Mail', click: showWindow },
      {
        label: 'New message',
        click: () => {
          showWindow();
          emit('compose');
        },
      },
      ...pause,
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          quitting = true;
          if (win) win.close();
          else app.quit();
        },
      },
    ]),
  );
}

function createWindow() {
  const s = settings();
  nativeTheme.themeSource = s.theme;
  const size = readJson('window.json', { width: 1320, height: 840 });
  win = new BrowserWindow({
    ...size,
    minWidth: 900,
    minHeight: 560,
    show: false,
    skipTaskbar: TEST,
    title: 'KIR Mail',
    icon: ICON,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#151817' : '#eef0ee',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  setTray(s.closeToTray);
  win.once('ready-to-show', () => {
    if (process.argv.includes('--hidden')) {
      if (!s.closeToTray) win.minimize();
    } else if (TEST) win.showInactive();
    else bringForward();
  });
  if (app.isPackaged && !TEST)
    win.setAppDetails({
      appId: 'com.lkphils.kirmail',
      appIconPath: process.execPath,
      appIconIndex: 0,
      relaunchCommand: `"${process.execPath}"`,
      relaunchDisplayName: 'KIR Mail',
    });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('will-frame-navigate', (e) => {
    if (!e.isMainFrame && !/^about:/.test(e.url)) e.preventDefault();
  });
  win.webContents.session.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  win.webContents.on('context-menu', (_e, p) => {
    const items = [];
    if (p.misspelledWord)
      p.dictionarySuggestions
        .slice(0, 5)
        .forEach((w) => items.push({ label: w, click: () => win.webContents.replaceMisspelling(w) }));
    if (items.length) items.push({ type: 'separator' });
    if (p.isEditable) items.push({ role: 'cut' });
    if (p.selectionText || p.isEditable) items.push({ role: 'copy' });
    if (p.isEditable) items.push({ role: 'paste' }, { role: 'selectAll' });
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
  // send what's pending and save open drafts first
  win.on('close', (e) => {
    if (closing === 'ready') return;
    e.preventDefault();
    if (tray && !quitting && !closing) {
      hideToTray();
      return;
    }
    if (closing) return;
    closing = true;
    if (!win.isMaximized() && !win.isMinimized()) {
      const [width, height] = win.getSize();
      writeJson('window.json', { width, height });
    }
    const finish = async () => {
      await Promise.all([...pending.keys()].map(deliver));
    };
    finish().finally(() => {
      emit('closing');
      setTimeout(() => {
        closing = 'ready';
        if (win) win.close();
      }, 10000);
    });
  });
  // shutdown, don't hide to tray
  win.on('query-session-end', () => {
    quitting = true;
  });
  win.on('focus', () => notifier.seen());
  win.on('closed', () => {
    win = null;
    popups.close();
  });
  win.loadFile(path.join(__dirname, '../renderer/index.html'));
}

app.on('second-instance', (_e, argv) => {
  if (!argv.includes('--quit')) {
    showWindow();
    return;
  }
  quitting = true;
  if (win) win.close();
  else app.quit();
});
app.on('before-quit', () => {
  quitting = true;
});
app.whenReady().then(() => {
  if (QUIT || !app.hasSingleInstanceLock()) return;
  setUpStart();
  Menu.setApplicationMenu(null);
  createWindow();
  setInterval(() => notifier.tick(), 15000);
});
app.on('window-all-closed', async () => {
  if (mail) await mail.close();
  app.quit();
});
