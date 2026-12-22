'use strict';
// notifications, do not disturb and quiet hours
const FOREVER = -1;
const minutes = (t) => {
  const [h, m] = String(t || '')
    .split(':')
    .map(Number);
  return h * 60 + (m || 0);
};

function inQuietHours(s, date) {
  if (!s.quietHours) return false;
  if (s.quietWeekends && [0, 6].includes(date.getDay())) return true;
  const from = minutes(s.quietFrom),
    to = minutes(s.quietTo),
    now = date.getHours() * 60 + date.getMinutes();
  if (from === to) return false;
  return from < to ? now >= from && now < to : now >= from || now < to; // over midnight, e.g. 18:00 to 08:00
}

// null if not quiet, otherwise the reason and when it ends
function quietState(s, now = Date.now()) {
  if (s.pausedUntil === FOREVER) return { reason: 'paused', until: null };
  if (s.pausedUntil > now) return { reason: 'paused', until: s.pausedUntil };
  if (!inQuietHours(s, new Date(now))) return null;
  const d = new Date(now);
  d.setSeconds(0, 0);
  for (let i = 0; i < 4 * 1440 && inQuietHours(s, d); i++) d.setMinutes(d.getMinutes() + 1);
  return { reason: 'hours', until: d.getTime() };
}

class Notifier {
  constructor({ settings, show, focused, changed = () => {}, now = Date.now }) {
    Object.assign(this, { settings, show, focused, changed, now, missed: 0, last: 'null' });
  }

  newMail(list) {
    const s = this.settings();
    if (!list.length || !s.notify || this.focused()) return;
    if (quietState(s, this.now())) {
      this.missed += list.length;
      return;
    }
    const one = list.length === 1 && list[0],
      name = one && one.from && (one.from.name || one.from.address);
    const uid = list[list.length - 1].uid;
    if (!s.notifyDetails)
      this.show({
        title: list.length === 1 ? 'New message' : `${list.length} new messages`,
        body: 'Open KIR Mail to read it.',
        uid,
        isMail: true,
      });
    else if (one)
      this.show({
        title: name || 'New message',
        body: one.subject || '(no subject)',
        uid,
        isMail: true,
        mail: one,
      });
    else
      this.show({
        title: `${list.length} new messages`,
        body: list
          .map((m) => m.subject || '(no subject)')
          .slice(0, 3)
          .join('\n'),
        uid,
        isMail: true,
        list,
      });
  }

  // called every 15s, shows a summary once quiet time is over
  tick() {
    const s = this.settings(),
      q = quietState(s, this.now()),
      key = JSON.stringify(q);
    if (key !== this.last) {
      this.last = key;
      this.changed(q);
    }
    if (q || !this.missed) return;
    const n = this.missed;
    this.missed = 0;
    if (s.notify && !this.focused())
      this.show({
        title: n === 1 ? '1 new message' : `${n} new messages`,
        body: 'Received while notifications were paused.',
        isMail: true,
      });
  }

  seen() {
    this.missed = 0;
  }
}
module.exports = { Notifier, quietState, inQuietHours, FOREVER };
