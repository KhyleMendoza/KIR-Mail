'use strict';
// scheduled mail, and mail that couldn't be sent while offline
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const pack = (d) => ({
  ...d,
  attachments: (d.attachments || []).map((a) => ({
    name: a.name,
    type: a.type,
    data: Buffer.from(a.data).toString('base64'),
  })),
});
const unpack = (d) => ({
  ...d,
  attachments: (d.attachments || []).map((a) => ({
    name: a.name,
    type: a.type,
    data: new Uint8Array(Buffer.from(a.data, 'base64')),
  })),
});

class Outbox {
  constructor(dir, owner, send, changed) {
    Object.assign(this, { dir, owner, send, changed, items: new Map(), busy: false });
    fs.mkdirSync(dir, { recursive: true });
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const item = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        if (item.owner !== owner) continue;
        // app closed while sending, it might have gone out so don't resend
        if (item.state === 'sending')
          Object.assign(item, {
            state: 'failed',
            error: 'The app closed while this was being sent. Check Sent before sending it again.',
          });
        this.items.set(item.id, item);
      } catch {}
    }
    this.timer = setInterval(() => this.tick(), 15000);
  }

  save(item) {
    const file = path.join(this.dir, `${item.id}.json`);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(item));
    fs.renameSync(`${file}.tmp`, file);
  }

  add(draft, { sendAt = Date.now(), error = '' } = {}) {
    const item = { id: randomUUID(), owner: this.owner, state: 'waiting', sendAt, error, draft: pack(draft) };
    this.save(item);
    this.items.set(item.id, item);
    this.changed();
    return item.id;
  }

  list() {
    return [...this.items.values()]
      .sort((a, b) => a.sendAt - b.sendAt)
      .map(({ id, state, sendAt, error, draft }) => ({
        id,
        state,
        sendAt,
        error,
        to: [...(draft.to || []), ...(draft.cc || []), ...(draft.bcc || [])],
        subject: draft.subject || '',
        text: (draft.text || '').slice(0, 2000),
        files: draft.attachments.map((a) => a.name),
      }));
  }

  take(id) {
    const item = this.items.get(id);
    if (!item) throw new Error('That message has already gone out.');
    if (item.state === 'sending') throw new Error('That message is being sent right now.');
    this.items.delete(id);
    fs.rmSync(path.join(this.dir, `${id}.json`), { force: true });
    this.changed();
    return unpack(item.draft);
  }

  async deliver(id) {
    const item = this.items.get(id);
    if (!item || item.state === 'sending') return null;
    Object.assign(item, { state: 'sending', error: '' });
    this.save(item);
    this.changed();
    try {
      const r = await this.send(unpack(item.draft));
      this.items.delete(id);
      fs.rmSync(path.join(this.dir, `${id}.json`), { force: true });
      this.changed();
      return { ok: true, subject: item.draft.subject, warnings: r.warnings };
    } catch (e) {
      // only retry if we never reached the server
      Object.assign(
        item,
        e.neverSent
          ? { state: 'waiting', sendAt: Date.now() + 60000, error: e.message }
          : { state: 'failed', error: e.message },
      );
      this.save(item);
      this.changed();
      return { ok: false, retry: !!e.neverSent, subject: item.draft.subject, error: e.message };
    }
  }

  async tick(onResult = this.onResult) {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const item of [...this.items.values()])
        if (item.state === 'waiting' && item.sendAt <= Date.now()) {
          const r = await this.deliver(item.id);
          if (r && onResult && (r.ok || !r.retry)) onResult(r);
        }
    } finally {
      this.busy = false;
    }
  }

  close() {
    clearInterval(this.timer);
  }
}
module.exports = { Outbox };
