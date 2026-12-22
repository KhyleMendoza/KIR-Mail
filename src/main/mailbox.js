'use strict';
// merges server mail with the old mail Thunderbird already downloaded (POP3)
const { baseSubject } = require('./mail');

const name = (r) => (r.from[0] ? r.from[0].name || r.from[0].address : '').toLowerCase();
const ORDER = {
  newest: (a, b) => b.date - a.date,
  oldest: (a, b) => a.date - b.date,
  size: (a, b) => b.size - a.size,
  sender: (a, b) => name(a).localeCompare(name(b)) || b.date - a.date,
  subject: (a, b) => baseSubject(a.subject).localeCompare(baseSubject(b.subject)) || b.date - a.date,
};
const strip = ({ start, end, links, ...r }) => r;

class Mailbox {
  constructor(mail, archive, enabled = () => true) {
    Object.assign(this, { mail, archive, enabled });
  }

  async old(folders) {
    if (!this.enabled()) return { rows: [], extra: [] };
    return this.archive
      .all(folders || this.known || (this.known = await this.mail.folders()))
      .catch(() => ({ rows: [], extra: [] }));
  }

  async folders() {
    const list = (this.known = await this.mail.folders());
    const { rows, extra } = await this.old(list),
      out = [...list.map((f) => ({ ...f })), ...extra],
      by = new Map(out.map((f) => [f.path, f]));
    for (const r of rows) {
      const f = by.get(r.at);
      if (f) {
        f.total++;
        if (!r.seen) f.unread++;
      }
    }
    return out;
  }

  // cursor keeps the position in both sources between pages
  async list({ folder, cursor, limit = 50, sort = 'newest', ...q }) {
    const from = cursor || { s: 0, t: 0 },
      order = ORDER[sort],
      tbOnly = folder.startsWith('tb:');
    const server = tbOnly
      ? { rows: [], more: false, total: 0 }
      : await this.mail.list({
          folder,
          limit,
          sort,
          ...q,
          ...(sort === 'newest' ? { beforeUid: from.s || undefined } : { offset: from.s }),
        });
    const onServer = new Set(server.rows.map((r) => r.messageId).filter(Boolean));
    const mine = (
      await this.archive.filter(
        (await this.old()).rows.filter((r) => r.at === folder),
        q,
      )
    ).sort(order);
    const a = server.rows,
      b = mine.slice(from.t, from.t + limit),
      rows = [];
    let i = 0,
      j = 0;
    while (rows.length < limit && (i < a.length || j < b.length)) {
      if (j < b.length && onServer.has(b[j].messageId)) {
        j++;
        continue;
      }
      if (i < a.length && (j >= b.length || order(a[i], b[j]) <= 0)) rows.push(a[i++]);
      else rows.push(strip(b[j++]));
    }
    const s = sort === 'newest' ? (i ? a[i - 1].uid : from.s) : from.s + i;
    return {
      rows,
      cursor: { s, t: from.t + j },
      more: server.more || i < a.length || from.t + j < mine.length,
      total: server.total + mine.length,
    };
  }

  async searchAll(q) {
    const server = await this.mail.searchAll(q),
      seen = new Set(server.map((r) => r.messageId).filter(Boolean)),
      roles = this.mail.roles;
    const old = await this.archive.filter(
      (await this.old()).rows.filter((r) => r.at !== roles.trash && r.at !== roles.junk),
      q,
    );
    return [...server, ...old.filter((r) => !seen.has(r.messageId)).map(strip)]
      .sort(ORDER.newest)
      .slice(0, 300);
  }

  async thread({ folder, uid }) {
    const view = await (folder.startsWith('tb:') ? this.archive : this.mail).read({ folder, uid });
    return this.mail.thread({
      view,
      folder: folder.startsWith('tb:') ? null : folder,
      more: (await this.old()).rows.filter((r) => r.at !== this.mail.roles.trash),
    });
  }

  place(path) {
    const role = Object.keys(this.mail.roles).find((r) => this.mail.roles[r] === path);
    return role ? `role:${role}` : path;
  }

  async flag({ folder, uids, seen, flagged }) {
    if (!folder.startsWith('tb:')) return this.mail.flag({ folder, uids, seen, flagged });
    return this.archive.change(uids, {
      ...(seen === undefined ? {} : { seen }),
      ...(flagged === undefined ? {} : { flagged }),
    });
  }

  async move({ folder, uids, target, role }) {
    if (!folder.startsWith('tb:')) return this.mail.move({ folder, uids, target, role });
    const to = target || (await this.mail.roleFolder(role));
    this.archive.change(uids, { at: this.place(to) });
    return { target: to };
  }

  async remove({ folder, uids }) {
    if (!folder.startsWith('tb:')) return this.mail.remove({ folder, uids });
    const trash = await this.mail.roleFolder('trash'),
      at = new Map((await this.old()).rows.map((r) => [r.uid, r.at]));
    const gone = uids.filter((u) => at.get(u) === trash),
      rest = uids.filter((u) => at.get(u) !== trash);
    this.archive.change(gone, { gone: true });
    this.archive.change(rest, { at: 'role:trash' });
    return rest.length ? { permanent: false, target: trash } : { permanent: true };
  }

  async undoMove({ folder, uids, from, to, messageIds }) {
    if (!folder.startsWith('tb:')) return this.mail.undoMove({ from, to, messageIds });
    return this.archive.change(uids, { at: this.place(from) });
  }

  async markAllRead({ folder }) {
    if (!folder.startsWith('tb:')) await this.mail.markAllRead({ folder });
    this.archive.change(
      (await this.old()).rows.filter((r) => r.at === folder && !r.seen).map((r) => r.uid),
      { seen: true },
    );
  }

  async emptyFolder({ role }) {
    const path = await this.mail.roleFolder(role),
      mine = (await this.old()).rows.filter((r) => r.at === path);
    await this.mail.emptyFolder({ role });
    this.archive.change(
      mine.map((r) => r.uid),
      { gone: true },
    );
  }

  async renameFolder(a) {
    const mine = (await this.old()).rows.filter((r) => r.at === a.path || r.at.startsWith(`${a.path}.`));
    const next = await this.mail.renameFolder(a);
    for (const r of mine) this.archive.change([r.uid], { at: next + r.at.slice(a.path.length) });
    this.known = null;
    return next;
  }

  async deleteFolder(a) {
    const mine = (await this.old()).rows.filter((r) => r.at === a.path);
    await this.mail.deleteFolder(a);
    this.archive.change(
      mine.map((r) => r.uid),
      { at: 'role:trash' },
    );
    this.known = null;
  }
}
module.exports = { Mailbox };
