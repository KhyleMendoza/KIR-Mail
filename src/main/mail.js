'use strict';
// IMAP for reading, SMTP for sending
const { EventEmitter } = require('node:events');
const { ImapFlow } = require('imapflow');
const nodemailer = require('nodemailer');
const MailComposer = require('nodemailer/lib/mail-composer');
const { simpleParser } = require('mailparser');
const { randomUUID } = require('node:crypto');

const ROLES = {
  '\\Inbox': 'inbox',
  '\\Sent': 'sent',
  '\\Drafts': 'drafts',
  '\\Trash': 'trash',
  '\\Junk': 'junk',
  '\\Archive': 'archive',
};
const ROLE_NAMES = { sent: 'Sent', drafts: 'Drafts', trash: 'Trash', junk: 'Junk', archive: 'Archive' };

function friendlyError(err, where) {
  const code = err && (err.code || (err.cause && err.cause.code));
  if (err && (err.authenticationFailed || code === 'EAUTH'))
    return new Error('The server did not accept that email address and password.');
  if (
    [
      'ECONNREFUSED',
      'ETIMEDOUT',
      'EHOSTUNREACH',
      'ENETUNREACH',
      'ENOTFOUND',
      'EDNS',
      'ESOCKET',
      'ECONNECTION',
      'CONNECT_TIMEOUT',
      'GREETING_TIMEOUT',
      'UPGRADE_TIMEOUT',
    ].includes(code)
  ) {
    return Object.assign(
      new Error(
        `Can't reach the mail server${where ? ` at ${where}` : ''}. Check that you are on the office network.`,
      ),
      { offline: true },
    );
  }
  const text = (err && (err.responseText || err.response || err.message)) || 'Something went wrong.';
  return new Error(String(text));
}

// only true if we never connected, otherwise a retry could send the mail twice
const neverSent = (err) =>
  !!err &&
  (err.command === 'CONN' ||
    ['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EDNS'].includes(err.code));

const baseSubject = (s) =>
  String(s || '')
    .replace(/^(\s*(re|fw|fwd|aw|sv)\s*(\[\d+\])?:\s*)+/i, '')
    .trim();

function ruleMatches(rule, m) {
  const list = (l) => (l || []).map((a) => `${a.name} ${a.address}`).join(' ');
  const hay = { from: list(m.from), to: `${list(m.to)} ${list(m.cc)}`, subject: m.subject || '' };
  const text = (rule.field === 'any' ? Object.values(hay).join(' ') : hay[rule.field] || '').toLowerCase();
  return !!rule.text && text.includes(rule.text.toLowerCase());
}

const addr = (list) =>
  (list || []).filter((a) => a && a.address).map((a) => ({ name: a.name || '', address: a.address }));
const parsedAddr = (field) =>
  []
    .concat(field || [])
    .flatMap((f) => f.value || [])
    .flatMap((a) => (a.group ? a.group : [a]))
    .filter((a) => a.address)
    .map((a) => ({ name: a.name || '', address: a.address }));

function walk(node, fn) {
  if (!node) return;
  fn(node);
  (node.childNodes || []).forEach((c) => walk(c, fn));
}

function hasAttachment(structure) {
  let found = false;
  walk(structure, (n) => {
    if (n.childNodes) return;
    const named =
      (n.dispositionParameters && n.dispositionParameters.filename) || (n.parameters && n.parameters.name);
    if (n.disposition === 'attachment' || (named && !n.id)) found = true;
  });
  return found;
}

function textPart(structure) {
  let plain, html;
  walk(structure, (n) => {
    if (n.disposition === 'attachment') return;
    if (n.type === 'text/plain' && !plain) plain = n;
    if (n.type === 'text/html' && !html) html = n;
  });
  return plain || html;
}

function decodeBody(buf, encoding, charset) {
  const enc = (encoding || '').toLowerCase();
  if (enc === 'base64') {
    const clean = buf.toString('latin1').replace(/[^A-Za-z0-9+/]/g, '');
    buf = Buffer.from(clean.slice(0, clean.length - (clean.length % 4)), 'base64');
  } else if (enc === 'quoted-printable') {
    buf = Buffer.from(
      buf
        .toString('latin1')
        .replace(/=\r?\n/g, '')
        .replace(/=$|=[0-9A-F]$/i, '')
        .replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))),
      'latin1',
    );
  }
  try {
    return new TextDecoder(charset || 'utf-8').decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}

function toPreview(text, isHtml) {
  if (isHtml) {
    text = text
      .replace(/<(style|script|head|title)[\s\S]*?(<\/\1>|$)/gi, ' ')
      .replace(/<!--[\s\S]*?(-->|$)/g, ' ')
      .replace(/<[^>]*(>|$)/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#(\d+);/g, (_, n) => (n < 0x110000 ? String.fromCodePoint(+n) : ''));
  }
  // strip raw links, they just fill up the preview line
  text = text
    .replace(/!?\[([^\]\n]*)\]\s*\((?:https?:|mailto:)[^)\s]*(?:\)|$)/g, '$1')
    .replace(/[<[(]?\bhttps?:\/\/[^\s<>\])]*[>\])]?/g, ' ')
    .replace(/\[\s*\]/g, ' ');
  return text
    .replace(/[\u200b-\u200f\u034f\ufeff\ufffd]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

// also used by thunderbird.js
async function parseMessage(source) {
  const p = await simpleParser(source, { maxInlinedImagesSize: 15 * 1024 * 1024 });
  return {
    parsed: p,
    view: {
      subject: p.subject || '',
      from: parsedAddr(p.from),
      to: parsedAddr(p.to),
      cc: parsedAddr(p.cc),
      bcc: parsedAddr(p.bcc),
      replyTo: parsedAddr(p.replyTo),
      date: p.date ? p.date.getTime() : null,
      messageId: p.messageId || '',
      references: [].concat(p.references || []),
      inReplyTo: p.inReplyTo || '',
      html: p.html || p.textAsHtml || '',
      isPlain: !p.html,
      important: p.headers.get('priority') === 'high',
      unsubscribe: (p.headers.get('list') || {}).unsubscribe || null,
      text: p.text || '',
      attachments: p.attachments.map((a, index) => ({
        index,
        name: a.filename || (a.contentType === 'message/rfc822' ? 'message.eml' : `attachment-${index + 1}`),
        type: a.contentType,
        size: a.size,
        inline: !!(a.related && /^image\//.test(a.contentType)),
      })),
    },
  };
}

class MailService extends EventEmitter {
  constructor(account) {
    super();
    this.account = account;
    this.cache = new Map();
    this.loading = new Map();
    this.rowCache = new Map(); // everything except flags, per folder
    this.connecting = {};
    this.roles = {};
    this.rules = [];
    this.closed = false;
    this.retry = 0;
  }

  newClient(extra) {
    const { imap, user, pass } = this.account;
    const client = new ImapFlow({
      host: imap.host,
      port: imap.port,
      secure: imap.tls === 'ssl',
      doSTARTTLS: imap.tls === 'starttls',
      auth: { user, pass },
      logger: false,
      connectionTimeout: 10000,
      greetingTimeout: 8000,
      maxIdleTime: 4 * 60 * 1000,
      clientInfo: { name: 'KIR Mail' },
      ...extra,
    });
    client.on('error', () => {}); // handled in 'close'
    return client;
  }

  // main = what the user clicked, side = background stuff (previews, threads, prefetch)
  async client(kind = 'main') {
    if (this.closed) throw new Error('Signed out.');
    if (this[kind] && this[kind].usable) return this[kind];
    if (!this.connecting[kind]) {
      this.connecting[kind] = (async () => {
        const c = this.newClient();
        try {
          await c.connect();
        } catch (e) {
          try {
            c.close();
          } catch {}
          throw friendlyError(e, `${this.account.imap.host}:${this.account.imap.port}`);
        }
        if (this.closed) {
          c.close();
          throw new Error('Signed out.');
        }
        this[kind] = c;
        return c;
      })().finally(() => {
        this.connecting[kind] = null;
      });
    }
    return this.connecting[kind];
  }

  async inFolder(folder, fn, kind = 'main') {
    const c = kind === 'main' ? await this.client() : await this.client(kind).catch(() => this.client());
    const lock = await c.getMailboxLock(folder);
    try {
      return await fn(c);
    } finally {
      lock.release();
    }
  }

  transport() {
    const { smtp, user, pass } = this.account;
    return nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.tls === 'ssl',
      requireTLS: smtp.tls === 'starttls',
      ignoreTLS: smtp.tls === 'none',
      auth: { user, pass },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 120000,
      name: 'kirmail.local',
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }

  // quick skips the SMTP check for an account that already worked
  async signIn({ quick = false } = {}) {
    await this.client();
    const t = this.transport();
    try {
      if (!quick) await t.verify();
    } catch (e) {
      const { smtp } = this.account;
      const f = friendlyError(e, `${smtp.host}:${smtp.port}`);
      throw new Error(`Receiving works, but sending does not: ${f.message}`);
    } finally {
      t.close();
    }
    await this.folders();
    // new hMail accounts only have an inbox
    for (const role of ['drafts', 'sent', 'archive', 'junk', 'trash'])
      await this.roleFolder(role).catch(() => {});
    const sorting = this.runRules({ unreadOnly: true }).catch(() => {});
    if (!quick) await sorting; // catch up on mail that came in while we were closed
    this.watch();
  }

  // separate connection that idles on the inbox
  async watch() {
    if (this.closed) return;
    // renew IDLE every minute so we notice dead connections
    const c = this.newClient({ autoIdleDelay: 200, maxIdleTime: 60000 });
    this.watcher = c;
    c.on('close', () => {
      if (this.closed || this.watcher !== c) return;
      this.emit('status', { online: false });
      const wait = Math.min(60000, 3000 * 2 ** this.retry++);
      this.retryTimer = setTimeout(() => this.watch(), wait);
    });
    try {
      await c.connect();
      const box = await c.mailboxOpen('INBOX', { readOnly: true });
      let next = box.uidNext || 1;
      if (this.retry) this.emit('changed', { folder: 'INBOX' });
      this.retry = 0;
      this.emit('status', { online: true });
      let busy = false,
        again = false;
      const check = async () => {
        if (busy) {
          again = true;
          return;
        }
        busy = true;
        try {
          do {
            again = false;
            const fresh = [];
            for await (const m of c.fetch(
              `${next}:*`,
              { uid: true, envelope: true, flags: true, bodyStructure: true },
              { uid: true },
            )) {
              if (m.uid >= next) fresh.push(m); // n:* always returns at least the last message
            }
            if (fresh.length) {
              next = Math.max(...fresh.map((m) => m.uid)) + 1;
              const moved = await this.applyRules(fresh.map((m) => this.ruleView(m))).catch(() => new Set());
              const news = fresh.filter((m) => !m.flags.has('\\Seen') && !moved.has(m.uid));
              if (news.length)
                this.emit(
                  'newMail',
                  news.map((m) => ({
                    uid: m.uid,
                    from: addr(m.envelope.from)[0],
                    subject: m.envelope.subject || '',
                    attachment: hasAttachment(m.bodyStructure),
                  })),
                );
            }
          } while (again);
        } catch {
        } finally {
          busy = false;
        }
      };
      c.on('exists', (e) => {
        this.emit('changed', { folder: 'INBOX' });
        if (e.count > e.prevCount) check();
      });
      c.on('expunge', () => this.emit('changed', { folder: 'INBOX' }));
      c.on('flags', () => this.emit('changed', { folder: 'INBOX' }));
    } catch {
      try {
        c.close();
      } catch {}
    }
  }

  async folders() {
    const c = await this.client();
    const list = await c.list({ statusQuery: { messages: true, unseen: true } });
    this.roles = {};
    const out = list.map((f) => {
      let role = f.path.toUpperCase() === 'INBOX' ? 'inbox' : ROLES[f.specialUse];
      if (role && this.roles[role]) role = undefined;
      if (role) this.roles[role] = f.path;
      return {
        path: f.path,
        delimiter: f.delimiter,
        parentPath: f.parentPath || '',
        name: role === 'inbox' ? 'Inbox' : f.name,
        role,
        depth: f.parent.length,
        selectable: !f.flags.has('\\Noselect') && !f.flags.has('\\NonExistent'),
        total: (f.status && f.status.messages) || 0,
        unread: (f.status && f.status.unseen) || 0,
      };
    });
    const order = ['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash'];
    const special = order
      .map((r) => out.find((f) => f.role === r))
      .filter(Boolean)
      .map((f) => ({ ...f, depth: 0 }));
    return [...special, ...out.filter((f) => !f.role)];
  }

  async roleFolder(role) {
    if (!this.roles[role]) await this.folders();
    if (!this.roles[role]) {
      const c = await this.client();
      const made = await c.mailboxCreate(ROLE_NAMES[role]);
      await c.mailboxSubscribe(made.path).catch(() => {});
      this.roles[role] = made.path;
      this.emit('changed', { folders: true });
    }
    return this.roles[role];
  }

  folderName(name, delimiter = '.') {
    name = String(name || '').trim();
    if (!name) throw new Error('Type a folder name.');
    if (name.includes(delimiter) || /[\\/%*"\x00-\x1f]/.test(name))
      throw new Error(`A folder name can't contain ${delimiter} \\ / % * or quotes.`);
    return name;
  }

  async folderByPath(p) {
    const f = (await this.folders()).find((x) => x.path === p);
    if (!f) throw new Error('That folder no longer exists.');
    return f;
  }

  async renameFolder({ path, name }) {
    const f = await this.folderByPath(path);
    if (f.role) throw new Error('This folder is needed by the app, so it keeps its name.');
    const next = (f.parentPath ? f.parentPath + f.delimiter : '') + this.folderName(name, f.delimiter);
    const done = await this.inFolder('INBOX', (c) => c.mailboxRename(path, next));
    this.cache.clear();
    this.rowCache.clear();
    await (await this.client()).mailboxSubscribe(done.newPath).catch(() => {});
    return done.newPath;
  }

  // move the mail to Trash before deleting the folder
  async deleteFolder({ path }) {
    const f = await this.folderByPath(path);
    if (f.role) throw new Error('This folder is needed by the app and stays.');
    if ((await this.folders()).some((x) => x.path.startsWith(path + f.delimiter)))
      throw new Error('Delete the folders inside it first.');
    const trash = await this.roleFolder('trash');
    await this.inFolder(path, async (c) => {
      if (c.mailbox.exists && !(await c.messageMove('1:*', trash)))
        throw new Error('The messages could not be moved to Trash, so the folder was kept.');
    });
    await this.inFolder('INBOX', (c) => c.mailboxDelete(path));
  }

  async markAllRead({ folder }) {
    await this.inFolder(folder, async (c) => {
      const uids = (await c.search({ seen: false }, { uid: true })) || [];
      if (uids.length && !(await c.messageFlagsAdd(uids.join(','), ['\\Seen'], { uid: true })))
        throw new Error('The server did not save that change.');
    });
  }

  async createFolder(name, parent) {
    const up = parent ? await this.folderByPath(parent) : (await this.folders())[0];
    name = (parent ? parent + up.delimiter : '') + this.folderName(name, up.delimiter);
    const c = await this.client();
    const made = await c.mailboxCreate(name);
    if (!made || !made.created) throw new Error('A folder with that name already exists.');
    await c.mailboxSubscribe(made.path).catch(() => {});
    return made.path;
  }

  async sorted(c, sort) {
    const atom = (value) => ({ type: 'ATOM', value });
    const keys = {
      oldest: ['DATE'],
      sender: ['FROM', 'REVERSE', 'DATE'],
      subject: ['SUBJECT', 'REVERSE', 'DATE'],
      size: ['REVERSE', 'SIZE'],
    }[sort];
    const order = [];
    try {
      const r = await c.exec('UID SORT', [keys.map(atom), atom('UTF-8'), atom('ALL')], {
        untagged: {
          SORT: async (u) => {
            for (const a of u.attributes || []) order.push(Number(a.value));
          },
        },
      });
      r.next();
    } catch {
      throw new Error('The server could not sort this folder.');
    }
    return order;
  }

  async list({ folder, beforeUid, offset = 0, limit = 50, query, filter, adv, sort }) {
    return this.inFolder(folder, async (c) => {
      if (!c.mailbox.exists) return { rows: [], more: false, total: 0 };
      const base = { deleted: false };
      if (filter === 'unread') base.seen = false;
      if (filter === 'starred') base.flagged = true;
      const header = { header: { 'Content-Type': 'multipart/mixed' } };
      if (filter === 'files') Object.assign(base, header);
      if (adv) {
        for (const k of ['from', 'to', 'subject']) if (adv[k]) base[k] = adv[k];
        if (adv.since) base.since = new Date(adv.since);
        if (adv.before) base.before = new Date(new Date(adv.before).getTime() + 864e5); // include the day itself
        if (adv.files) Object.assign(base, header);
      }
      const find = async (q) => {
        try {
          return (await c.search(q, { uid: true })) || null;
        } catch {
          return null;
        }
      };
      let uids;
      if (query) {
        // TEXT misses encoded headers, so search the fields too
        const hits = [];
        for (const key of ['text', 'subject', 'from', 'to']) hits.push(await find({ ...base, [key]: query }));
        if (hits.every((h) => h === null)) throw new Error('The server could not run that search.');
        // names with accents (José, Peña) are encoded on the server, check those here
        if (/[^\x00-\x7f]/.test(query)) {
          const pool = ((await find(base)) || []).sort((a, b) => b - a).slice(0, 2000),
            q = query.toLowerCase();
          if (pool.length)
            for await (const m of c.fetch(pool.join(','), { uid: true, envelope: true }, { uid: true })) {
              const e = m.envelope || {};
              if (
                [e.subject, ...[...addr(e.from), ...addr(e.to)].map((a) => a.name)]
                  .join('\n')
                  .toLowerCase()
                  .includes(q)
              )
                hits.push([m.uid]);
            }
        }
        uids = [...new Set(hits.flatMap((h) => h || []))];
      } else {
        uids = (await find(base)) || (filter || adv ? null : await find({ all: true }));
        if (uids === null) throw new Error('The server could not list this folder.');
      }
      if (sort && sort !== 'newest') {
        const want = new Set(uids);
        uids = (await this.sorted(c, sort)).filter((u) => want.has(u));
      } else uids.sort((a, b) => b - a);
      const total = uids.length;
      if (beforeUid) uids = uids.filter((u) => u < beforeUid);
      if (offset) uids = uids.slice(offset);
      const page = uids.slice(0, limit);
      const rows = [];
      if (page.length) {
        const validity = String(c.mailbox.uidValidity);
        let known = this.rowCache.get(folder);
        if (!known || known.validity !== validity || known.rows.size > 5000)
          this.rowCache.set(folder, (known = { validity, rows: new Map() }));
        const flags = (m) => ({
          seen: m.flags.has('\\Seen'),
          flagged: m.flags.has('\\Flagged'),
          answered: m.flags.has('\\Answered'),
        });
        const before = page.filter((u) => known.rows.has(u)),
          fresh = page.filter((u) => !known.rows.has(u));
        if (before.length)
          for await (const m of c.fetch(before.join(','), { uid: true, flags: true }, { uid: true }))
            if (known.rows.has(m.uid)) rows.push({ ...known.rows.get(m.uid), ...flags(m) });
        if (fresh.length)
          for await (const m of c.fetch(
            fresh.join(','),
            { uid: true, flags: true, envelope: true, internalDate: true, size: true, bodyStructure: true },
            { uid: true },
          )) {
            const e = m.envelope || {};
            const when = new Date(e.date || m.internalDate || 0).getTime();
            const row = {
              uid: m.uid,
              size: m.size || 0,
              messageId: e.messageId || '',
              subject: e.subject || '',
              from: addr(e.from),
              to: addr(e.to),
              cc: addr(e.cc),
              date: Number.isFinite(when) && when > 0 ? when : new Date(m.internalDate).getTime(),
              attachment: hasAttachment(m.bodyStructure),
            };
            known.rows.set(m.uid, row);
            rows.push({ ...row, ...flags(m) });
          }
      }
      const place = new Map(page.map((u, i) => [u, i]));
      rows.sort((a, b) => place.get(a.uid) - place.get(b.uid));
      return { rows, more: uids.length > page.length, total };
    });
  }

  async searchAll({ query, adv }) {
    const rows = [];
    for (const f of await this.folders()) {
      if (!f.selectable || !f.total || f.role === 'trash' || f.role === 'junk') continue;
      const r = await this.list({ folder: f.path, query, adv, limit: 60 }).catch(() => ({ rows: [] }));
      rows.push(...r.rows.map((x) => ({ ...x, folder: f.path })));
    }
    return rows;
  }

  // looks in the current folder, inbox, Sent and Archive
  async thread({ folder, view, more = [] }) {
    const subject = baseSubject(view.subject);
    if (subject.length < 2) return [];
    const found = more.filter((r) => baseSubject(r.subject) === subject).map((r) => ({ ...r }));
    for (const path of new Set([folder, 'INBOX', this.roles.sent, this.roles.archive].filter(Boolean))) {
      await this.inFolder(
        path,
        async (c) => {
          if (!c.mailbox.exists) return;
          const uids = ((await c.search({ subject, deleted: false }, { uid: true })) || []).slice(-40);
          if (!uids.length) return;
          for await (const m of c.fetch(
            uids.join(','),
            {
              uid: true,
              envelope: true,
              flags: true,
              internalDate: true,
              headers: ['references', 'in-reply-to'],
            },
            { uid: true },
          )) {
            const e = m.envelope || {};
            found.push({
              folder: path,
              uid: m.uid,
              messageId: e.messageId || '',
              from: addr(e.from),
              subject: e.subject || '',
              date: new Date(e.date || m.internalDate).getTime(),
              links: String(m.headers || '').match(/<[^<>\s]+>/g) || [],
            });
          }
        },
        'side',
      ).catch(() => {});
    }
    const known = new Set([view.messageId, view.inReplyTo, ...view.references].filter(Boolean)),
      picked = new Set();
    for (let grew = true; grew;) {
      grew = false;
      for (const m of found) {
        if (picked.has(m) || !(known.has(m.messageId) || m.links.some((l) => known.has(l)))) continue;
        picked.add(m);
        grew = true;
        [m.messageId, ...m.links].filter(Boolean).forEach((x) => known.add(x));
      }
    }
    const seen = new Set([view.messageId]);
    return [...picked]
      .filter((m) => m.messageId && !seen.has(m.messageId) && seen.add(m.messageId))
      .sort((a, b) => a.date - b.date)
      .map(({ links, start, end, ...m }) => m);
  }

  async previews({ folder, uids }) {
    if (!uids.length) return {};
    return this.inFolder(
      folder,
      async (c) => {
        const groups = new Map();
        for await (const m of c.fetch(uids.join(','), { uid: true, bodyStructure: true }, { uid: true })) {
          const part = textPart(m.bodyStructure);
          if (!part) continue;
          const html = part.type === 'text/html';
          const key = `${part.part || '1'}|${html}`;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push({ uid: m.uid, part, html });
        }
        const out = {};
        for (const items of groups.values()) {
          const key = items[0].part.part || '1';
          const by = new Map(items.map((i) => [i.uid, i]));
          const query = { uid: true, bodyParts: [{ key, start: 0, maxLength: items[0].html ? 8192 : 700 }] };
          for await (const m of c.fetch(items.map((i) => i.uid).join(','), query, { uid: true })) {
            const buf = m.bodyParts && [...m.bodyParts.values()][0];
            const i = by.get(m.uid);
            if (!buf || !i) continue;
            const decoded = m.binaryParts && m.binaryParts.size;
            out[m.uid] = toPreview(
              decodeBody(buf, decoded ? '' : i.part.encoding, i.part.parameters && i.part.parameters.charset),
              i.html,
            );
          }
        }
        return out;
      },
      'side',
    );
  }

  async prefetch({ folder, uid }) {
    await this.load(folder, uid, 'side');
  }

  async load(folder, uid, kind) {
    const key = `${folder}\n${uid}`;
    const hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key);
      this.cache.set(key, hit);
      return hit.msg;
    }
    if (this.loading.has(key)) return this.loading.get(key);
    const work = (async () => {
      const m = await this.inFolder(
        folder,
        (c) => c.fetchOne(String(uid), { uid: true, source: true }, { uid: true }),
        kind,
      );
      if (!m || !m.source) throw new Error('This message is no longer on the server.');
      const msg = await parseMessage(m.source);
      this.cache.set(key, { msg, bytes: m.source.length });
      // max 60 messages or 40 MB
      let bytes = 0;
      for (const x of this.cache.values()) bytes += x.bytes;
      for (const [k, x] of this.cache) {
        if (this.cache.size === 1 || (this.cache.size <= 60 && bytes <= 40e6)) break;
        this.cache.delete(k);
        bytes -= x.bytes;
      }
      return msg;
    })().finally(() => this.loading.delete(key));
    this.loading.set(key, work);
    return work;
  }

  async read({ folder, uid }) {
    return (await this.load(folder, uid)).view;
  }

  async source({ folder, uid }) {
    const m = await this.inFolder(folder, (c) =>
      c.fetchOne(String(uid), { uid: true, source: true }, { uid: true }),
    );
    if (!m || !m.source) throw new Error('This message is no longer on the server.');
    return m.source;
  }

  async attachment({ folder, uid, index }) {
    const a = (await this.load(folder, uid)).parsed.attachments[index];
    if (!a) throw new Error('That attachment could not be found.');
    return a.content;
  }

  async flag({ folder, uids, seen, flagged }) {
    const range = uids.join(',');
    return this.inFolder(folder, async (c) => {
      const set = async (on, flag) => {
        const ok = on
          ? await c.messageFlagsAdd(range, [flag], { uid: true })
          : await c.messageFlagsRemove(range, [flag], { uid: true });
        if (!ok) throw new Error('The server did not save that change.');
      };
      if (seen !== undefined) await set(seen, '\\Seen');
      if (flagged !== undefined) await set(flagged, '\\Flagged');
    });
  }

  async move({ folder, uids, target, role }) {
    const to = target || (await this.roleFolder(role));
    if (to === folder) return { target: to };
    const ok = await this.inFolder(folder, (c) => c.messageMove(uids.join(','), to, { uid: true }));
    if (!ok) throw new Error('The server could not move the message.');
    return { target: to };
  }

  // no UIDPLUS on hMail so we have to find them again by Message-ID
  async undoMove({ from, to, messageIds }) {
    const want = new Set(messageIds.filter(Boolean));
    const uids = await this.inFolder(to, async (c) => {
      await c.noop();
      const n = c.mailbox.exists,
        hits = new Map();
      if (n)
        for await (const m of c.fetch(`${Math.max(1, n - 199 - want.size)}:${n}`, {
          uid: true,
          envelope: true,
        }))
          if (m.envelope && want.has(m.envelope.messageId)) hits.set(m.envelope.messageId, m.uid);
      return [...hits.values()];
    });
    if (!uids.length) throw new Error('Those messages could not be found to move back.');
    await this.move({ folder: to, uids, target: from });
  }

  ruleView(m) {
    const e = m.envelope || {};
    return { uid: m.uid, from: addr(e.from), to: addr(e.to), cc: addr(e.cc), subject: e.subject || '' };
  }

  // first match wins, returns the uids that were moved out
  async applyRules(messages) {
    const jobs = new Map(),
      gone = new Set();
    for (const m of messages) {
      const rule = this.rules.find((r) => r.on !== false && ruleMatches(r, m));
      if (rule) jobs.set(rule, [...(jobs.get(rule) || []), m.uid]);
    }
    for (const [rule, uids] of jobs) {
      try {
        if (rule.action === 'star') await this.flag({ folder: 'INBOX', uids, flagged: true });
        else if (rule.action === 'read') await this.flag({ folder: 'INBOX', uids, seen: true });
        else {
          if (rule.action === 'move' && !(await this.folders()).some((f) => f.path === rule.target)) continue; // folder is gone, leave it in the inbox
          await this.move({
            folder: 'INBOX',
            uids,
            ...(rule.action === 'move' ? { target: rule.target } : { role: rule.action }),
          });
          uids.forEach((u) => gone.add(u));
        }
      } catch {}
    }
    if (jobs.size) this.emit('changed', { folder: 'INBOX', folders: true });
    gone.matched = [...jobs.values()].reduce((n, u) => n + u.length, 0);
    return gone;
  }

  async runRules({ unreadOnly } = {}) {
    if (!this.rules.some((r) => r.on !== false)) return { matched: 0 };
    const list = await this.inFolder('INBOX', async (c) => {
      if (!c.mailbox.exists) return [];
      const uids = (await c.search(unreadOnly ? { seen: false } : { all: true }, { uid: true })) || [];
      return uids.length
        ? (await c.fetchAll(uids.join(','), { uid: true, envelope: true }, { uid: true })).map((m) =>
            this.ruleView(m),
          )
        : [];
    });
    return { matched: (await this.applyRules(list)).matched };
  }

  // moves to Trash, or deletes for good if it's already there
  async remove({ folder, uids }) {
    const trash = await this.roleFolder('trash');
    if (folder !== trash) {
      await this.move({ folder, uids, target: trash });
      return { permanent: false, target: trash };
    }
    const ok = await this.inFolder(folder, (c) => c.messageDelete(uids.join(','), { uid: true }));
    if (!ok) throw new Error('The server could not delete the message.');
    return { permanent: true };
  }

  async emptyFolder({ role }) {
    if (!['trash', 'junk'].includes(role)) throw new Error('Only Trash and Junk can be emptied.');
    const box = await this.roleFolder(role);
    await this.inFolder(box, async (c) => {
      if (c.mailbox.exists && !(await c.messageDelete('1:*')))
        throw new Error('The server could not empty the folder.');
    });
  }

  compose(d) {
    const attachments = (d.attachments || []).map((a) => ({
      filename: a.name,
      contentType: a.type || undefined,
      content: Buffer.from(a.data),
    }));
    const html = (d.html || '').replace(
      /(<img\b[^>]*?\bsrc=)(["'])data:(image\/[\w.+-]+);base64,([^"']+)\2/gi,
      (_, pre, q, type, data) => {
        const cid = `${randomUUID()}@kirmail`;
        attachments.push({
          cid,
          filename: `image.${type.split('/')[1].replace('jpeg', 'jpg').replace('svg+xml', 'svg')}`,
          contentType: type,
          content: Buffer.from(data, 'base64'),
        });
        return `${pre}${q}cid:${cid}${q}`;
      },
    );
    const domain = this.account.email.split('@')[1] || 'kirmail.local';
    return {
      from: { name: this.account.name || '', address: this.account.email },
      to: d.to,
      cc: d.cc,
      bcc: d.bcc,
      subject: d.subject || '',
      text: d.text || '',
      html: html || undefined,
      attachments,
      headers: d.important ? { 'X-Priority': '1 (Highest)', Importance: 'High' } : undefined,
      inReplyTo: d.inReplyTo || undefined,
      references: d.references && d.references.length ? d.references : undefined,
      messageId: `<${randomUUID()}@${domain}>`,
      date: new Date(),
      disableFileAccess: true,
      disableUrlAccess: true,
    };
  }

  build(mail, keepBcc) {
    const node = new MailComposer(mail).compile();
    node.keepBcc = keepBcc;
    return node.build();
  }

  async send(d) {
    const everyone = [...(d.to || []), ...(d.cc || []), ...(d.bcc || [])];
    if (!everyone.length) throw new Error('Add at least one recipient.');
    const mail = this.compose(d);
    const raw = await this.build(mail, false);
    const t = this.transport();
    let info;
    try {
      info = await t.sendMail({
        envelope: { from: this.account.email, to: everyone.map((a) => a.address) },
        raw,
      });
    } catch (e) {
      const refused = e.rejected && e.rejected.length ? ` Refused: ${e.rejected.join(', ')}.` : '';
      throw Object.assign(
        new Error(friendlyError(e, `${this.account.smtp.host}:${this.account.smtp.port}`).message + refused),
        { neverSent: neverSent(e) },
      );
    } finally {
      t.close();
    }

    // already sent at this point, so only warn from here
    const warnings = [];
    if (info.rejected && info.rejected.length)
      warnings.push(`Not delivered to ${info.rejected.join(', ')}: the server refused the address.`);
    try {
      const sent = await this.roleFolder('sent');
      const copy = await this.build(mail, true);
      if (!(await (await this.client()).append(sent, copy, ['\\Seen'], mail.date)))
        throw new Error('refused');
    } catch {
      warnings.push('Sent, but a copy could not be saved in the Sent folder.');
    }
    if (d.replyRef)
      await this.inFolder(d.replyRef.folder, (c) =>
        c.messageFlagsAdd(String(d.replyRef.uid), ['\\Answered'], { uid: true }),
      ).catch(() => {});
    if (d.draftUid) await this.discardDraft({ uid: d.draftUid }).catch(() => {});
    this.emit('changed', { folders: true });
    return { warnings };
  }

  async saveDraft(d) {
    const drafts = await this.roleFolder('drafts');
    const mail = this.compose(d);
    const raw = await this.build(mail, true);
    const c = await this.client();
    const res = await c.append(drafts, raw, ['\\Draft', '\\Seen'], mail.date);
    if (!res) throw new Error('The server could not save the draft.');
    // hMail doesn't return the new uid
    const uid =
      res.uid ||
      (await this.inFolder(drafts, async (k) => {
        await k.noop();
        const n = k.mailbox.exists;
        for (const m of n
          ? await k.fetchAll(`${Math.max(1, n - 9)}:${n}`, { uid: true, envelope: true })
          : []) {
          if (m.envelope && m.envelope.messageId === mail.messageId) return m.uid;
        }
        return null;
      }));
    if (d.draftUid && d.draftUid !== uid) await this.discardDraft({ uid: d.draftUid }).catch(() => {});
    this.emit('changed', { folder: drafts, folders: true });
    return { uid };
  }

  async discardDraft({ uid }) {
    const drafts = await this.roleFolder('drafts');
    await this.inFolder(drafts, (c) => c.messageDelete(String(uid), { uid: true }));
    this.emit('changed', { folder: drafts, folders: true });
  }

  async close() {
    this.closed = true;
    clearTimeout(this.retryTimer);
    for (const c of [this.main, this.side, this.watcher])
      if (c) {
        try {
          c.close();
        } catch {}
      }
  }
}

module.exports = { MailService, parseMessage, toPreview, friendlyError, baseSubject, ruleMatches };
