'use strict';
// Reads Thunderbird's local mail (mbox files). Read only! Our own changes go in a separate json.
const fs = require('node:fs/promises');
const { readFileSync, writeFileSync, renameSync } = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { simpleParser } = require('mailparser');
const { parseMessage, toPreview } = require('./mail');

const ROLE = {
  Inbox: 'inbox',
  Sent: 'sent',
  Drafts: 'drafts',
  Trash: 'trash',
  Junk: 'junk',
  Archives: 'archive',
};

function splitMbox(buf) {
  const starts = [];
  if (buf.subarray(0, 5).toString('latin1') === 'From ') starts.push(0);
  for (let i = buf.indexOf('\nFrom '); i !== -1; i = buf.indexOf('\nFrom ', i + 1)) starts.push(i + 1);
  return starts
    .map((s, i) => {
      const line = buf.indexOf(10, s);
      return {
        start: line === -1 ? buf.length : line + 1,
        end: i + 1 < starts.length ? starts[i + 1] : buf.length,
      };
    })
    .filter((r) => r.end > r.start);
}

const unescape = (b) =>
  b.includes('\n>From ') || b.includes('\n>>')
    ? Buffer.from(b.toString('latin1').replace(/^>(>*From )/gm, '$1'), 'latin1')
    : b;

class ThunderbirdArchive {
  constructor(root, email, stateFile) {
    Object.assign(this, {
      root,
      email: (email || '').toLowerCase(),
      stateFile,
      index: new Map(),
      texts: new Map(),
      changes: {},
    });
    try {
      if (stateFile) this.changes = JSON.parse(readFileSync(stateFile, 'utf8'));
    } catch {}
  }

  // prefill the sign in form
  static async suggest(root) {
    for (const p of await fs.readdir(root).catch(() => [])) {
      const prefs = await fs.readFile(path.join(root, p, 'prefs.js'), 'utf8').catch(() => '');
      const email = prefs.match(/user_pref\("mail\.identity\.(id\d+)\.useremail", "([^"\\]+)"\);/);
      if (!email) continue;
      const name = prefs.match(
        new RegExp(`user_pref\\("mail\\.identity\\.${email[1]}\\.fullName", (".*")\\);`),
      );
      try {
        return { email: email[2], name: name ? JSON.parse(name[1]) : '' };
      } catch {
        return { email: email[2], name: '' };
      }
    }
    return null;
  }

  async files() {
    const found = [];
    const profiles = await fs.readdir(this.root).catch(() => []);
    for (const p of profiles) {
      const prefs = await fs.readFile(path.join(this.root, p, 'prefs.js'), 'utf8').catch(() => '');
      const pref = (k) => {
        const m = prefs.match(new RegExp(`user_pref\\("${k.replace(/\./g, '\\.')}", "(.*)"\\);`));
        return m && JSON.parse(`"${m[1]}"`);
      };
      const ids = new Set([...prefs.matchAll(/mail\.server\.(server\d+)\.userName/g)].map((m) => m[1]));
      for (const id of ids) {
        if (
          (pref(`mail.server.${id}.userName`) || '').toLowerCase() !== this.email ||
          pref(`mail.server.${id}.type`) !== 'pop3'
        )
          continue;
        const rel = pref(`mail.server.${id}.directory-rel`);
        const dir =
          rel && rel.startsWith('[ProfD]')
            ? path.join(this.root, p, rel.slice(7))
            : pref(`mail.server.${id}.directory`);
        if (dir) await this.scan(dir, '', found);
      }
    }
    return found;
  }

  async scan(dir, prefix, found) {
    for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory() && e.name.endsWith('.sbd'))
        await this.scan(path.join(dir, e.name), `${prefix}${e.name.slice(0, -4)}/`, found);
      else if (e.isFile() && !/\.(msf|dat|json|html|sqlite|log|tmp)$/i.test(e.name))
        found.push({ file: path.join(dir, e.name), name: prefix + e.name });
    }
  }

  async open(file) {
    const st = await fs.stat(file);
    const known = this.index.get(file);
    if (known && known.mtime === st.mtimeMs && known.size === st.size) return known;
    const buf = await fs.readFile(file);
    const rows = new Map();
    for (const r of splitMbox(buf)) {
      const slice = buf.subarray(r.start, r.end);
      const ends = [slice.indexOf('\r\n\r\n'), slice.indexOf('\n\n')].filter((n) => n >= 0);
      const head = slice.subarray(0, ends.length ? Math.min(...ends) + 2 : slice.length);
      const text = head.toString('latin1');
      const status = parseInt((text.match(/^X-Mozilla-Status: *([0-9a-f]+)/im) || [])[1] || '0', 16);
      if (status & 0x8) continue; // deleted but not compacted yet
      const h = await simpleParser(Buffer.concat([head, Buffer.from('\r\n')]));
      const list = (f) =>
        []
          .concat(f || [])
          .flatMap((x) => x.value)
          .flatMap((a) => a.group || [a])
          .filter((a) => a.address)
          .map((a) => ({ name: a.name || '', address: a.address }));
      // hash instead of offset, offsets change when Thunderbird compacts
      const uid = createHash('sha1')
        .update(h.messageId || `${h.subject}\n${h.date && h.date.getTime()}\n${h.from && h.from.text}`)
        .digest('hex')
        .slice(0, 20);
      rows.set(uid, {
        uid,
        start: r.start,
        end: r.end,
        size: r.end - r.start,
        messageId: h.messageId || '',
        links: [].concat(h.references || [], h.inReplyTo || []),
        subject: h.subject || '',
        from: list(h.from),
        to: list(h.to),
        cc: list(h.cc),
        date: h.date ? h.date.getTime() : 0,
        seen: !!(status & 0x1),
        flagged: !!(status & 0x4),
        answered: !!(status & 0x2),
        attachment: /^content-type:\s*multipart\/mixed/im.test(text),
      });
    }
    const box = { mtime: st.mtimeMs, size: st.size, rows };
    this.index.set(file, box);
    return box;
  }

  // read / starred / moved / deleted
  save() {
    if (!this.stateFile) return;
    writeFileSync(`${this.stateFile}.tmp`, JSON.stringify(this.changes));
    renameSync(`${this.stateFile}.tmp`, this.stateFile);
  }

  change(uids, what) {
    for (const u of uids) this.changes[u] = { ...this.changes[u], ...what };
    this.save();
  }

  async all(serverFolders) {
    const role = new Map(serverFolders.filter((f) => f.role).map((f) => [f.role, f.path])),
      paths = new Map(serverFolders.map((f) => [f.path.toLowerCase(), f.path]));
    const out = new Map(),
      extra = new Map();
    for (const f of await this.files()) {
      const box = await this.open(f.file).catch(() => null);
      if (!box) continue;
      const home = role.get(ROLE[f.name]) || paths.get(f.name.toLowerCase()) || `tb:${f.file}`;
      if (home.startsWith('tb:') && box.rows.size)
        extra.set(home, {
          path: home,
          name: f.name.split('/').at(-1),
          depth: 0,
          parentPath: '',
          selectable: true,
          archive: true,
          total: 0,
          unread: 0,
        });
      for (const r of box.rows.values()) {
        const c = this.changes[r.uid] || {};
        if (c.gone || out.has(r.uid)) continue;
        const moved =
          c.at &&
          (c.at.startsWith('role:')
            ? role.get(c.at.slice(5))
            : (paths.has(c.at.toLowerCase()) || c.at.startsWith('tb:')) && c.at);
        out.set(r.uid, {
          ...r,
          folder: `tb:${f.file}`,
          at: moved || home,
          seen: c.seen ?? r.seen,
          flagged: c.flagged ?? r.flagged,
        });
      }
    }
    return { rows: [...out.values()], extra: [...extra.values()] };
  }

  // don't open anything outside the mail folders
  async row(folder, uid) {
    const file = folder.slice(3);
    if (!this.index.has(file) && !(await this.files()).some((f) => f.file === file))
      throw new Error('That Thunderbird folder could not be found.');
    const row = (await this.open(file)).rows.get(uid);
    if (!row) throw new Error('This message is no longer in Thunderbird.');
    return { file, row };
  }

  async slice(folder, uid, max) {
    const { file, row } = await this.row(folder, uid);
    const len = Math.min(row.size, max || Infinity);
    const fh = await fs.open(file, 'r');
    try {
      const b = Buffer.alloc(len);
      await fh.read(b, 0, len, row.start);
      return unescape(b);
    } finally {
      await fh.close();
    }
  }

  async text(r) {
    if (!this.texts.has(r.uid)) {
      let t = '';
      try {
        const p = await simpleParser(await this.slice(r.folder, r.uid, 64 * 1024), { skipImageLinks: true });
        t = (p.text || '').slice(0, 20000).toLowerCase();
      } catch {}
      this.texts.set(r.uid, t);
    }
    return this.texts.get(r.uid);
  }

  async filter(rows, { query, filter, adv }) {
    if (filter === 'starred') rows = rows.filter((r) => r.flagged);
    if (filter === 'unread') rows = rows.filter((r) => !r.seen);
    if (filter === 'files' || (adv && adv.files)) rows = rows.filter((r) => r.attachment);
    if (adv) {
      const has = (l, t) =>
        !t || l.some((a) => `${a.name} ${a.address}`.toLowerCase().includes(t.toLowerCase()));
      const since = adv.since ? new Date(adv.since).getTime() : 0,
        before = adv.before ? new Date(adv.before).getTime() + 864e5 : Infinity;
      rows = rows.filter(
        (r) =>
          has(r.from, adv.from) &&
          has([...r.to, ...r.cc], adv.to) &&
          (!adv.subject || r.subject.toLowerCase().includes(adv.subject.toLowerCase())) &&
          r.date >= since &&
          r.date < before,
      );
    }
    if (query) {
      const q = query.toLowerCase(),
        hits = [];
      for (const r of rows)
        if (
          [r.subject, ...[...r.from, ...r.to, ...r.cc].flatMap((a) => [a.name, a.address])]
            .join('\n')
            .toLowerCase()
            .includes(q) ||
          (await this.text(r)).includes(q)
        )
          hits.push(r);
      rows = hits;
    }
    return rows;
  }

  async previews({ folder, uids }) {
    const out = {};
    for (const uid of uids) {
      try {
        const p = await simpleParser(await this.slice(folder, uid, 48 * 1024), { skipImageLinks: true });
        out[uid] = toPreview(p.text || p.html || '', !p.text);
      } catch {}
    }
    return out;
  }

  async read({ folder, uid }) {
    return (await parseMessage(await this.slice(folder, uid))).view;
  }

  async source({ folder, uid }) {
    return this.slice(folder, uid);
  }

  async attachment({ folder, uid, index }) {
    const a = (await parseMessage(await this.slice(folder, uid))).parsed.attachments[index];
    if (!a) throw new Error('That attachment could not be found.');
    return a.content;
  }
}

module.exports = { ThunderbirdArchive, splitMbox };
