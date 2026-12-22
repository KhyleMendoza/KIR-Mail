'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Notifier, quietState, inQuietHours, FOREVER } = require('../src/main/notifier');
const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime(); // Dec 21 2026 = Monday
const night = { notify: true, notifyDetails: true, quietHours: true, quietFrom: '18:00', quietTo: '08:00' };

test('quiet hours run past midnight and end on time', () => {
  for (const [h, m, want] of [
    [17, 59, false],
    [18, 0, true],
    [23, 30, true],
    [0, 0, true],
    [7, 59, true],
    [8, 0, false],
    [12, 0, false],
  ])
    assert.equal(inQuietHours(night, new Date(at(22, h, m))), want, `${h}:${m}`);
  assert.deepEqual(quietState(night, at(22, 20)), { reason: 'hours', until: at(23, 8) });
  const day = { ...night, quietFrom: '12:00', quietTo: '13:00' };
  assert.equal(inQuietHours(day, new Date(at(22, 12, 30))), true);
  assert.equal(inQuietHours(day, new Date(at(22, 13))), false);
  assert.equal(inQuietHours({ ...night, quietTo: '18:00' }, new Date(at(22, 18))), false);
});

test('weekends can be quiet all day, joined to the nights around them', () => {
  const s = { ...night, quietWeekends: true };
  assert.deepEqual(quietState(s, at(25, 19)), { reason: 'hours', until: at(28, 8) });
  assert.equal(quietState({ ...s, quietHours: false }, at(26, 12)), null);
});

test('a pause ends by itself, or lasts until switched off', () => {
  assert.deepEqual(quietState({ pausedUntil: at(22, 10) }, at(22, 9)), {
    reason: 'paused',
    until: at(22, 10),
  });
  assert.equal(quietState({ pausedUntil: at(22, 10) }, at(22, 10)), null);
  assert.deepEqual(quietState({ pausedUntil: FOREVER }, at(22, 9)), { reason: 'paused', until: null });
});

test('mail during a pause is summed up once afterwards', () => {
  let now = at(22, 9),
    focused = false;
  const shown = [],
    states = [],
    s = { notify: true, notifyDetails: true, pausedUntil: at(22, 10) };
  const n = new Notifier({
    settings: () => s,
    show: (x) => shown.push(x),
    focused: () => focused,
    changed: (q) => states.push(q),
    now: () => now,
  });
  const mail = (subject) => ({ uid: 5, subject, from: { name: 'Ana' } });
  n.tick();
  n.newMail([mail('a')]);
  n.newMail([mail('b'), mail('c')]);
  n.tick();
  assert.equal(shown.length, 0);
  now = at(22, 10);
  n.tick();
  n.tick();
  assert.deepEqual(
    shown.map((x) => x.title),
    ['3 new messages'],
  );
  assert.equal(states.length, 2);
  n.newMail([mail('d')]);
  assert.deepEqual([shown[1].title, shown[1].body, shown[1].uid], ['Ana', 'd', 5]);
  s.notifyDetails = false;
  n.newMail([mail('private')]);
  assert.ok(!JSON.stringify(shown[2]).includes('private') && !JSON.stringify(shown[2]).includes('Ana'));
  focused = true;
  n.newMail([mail('e')]);
  focused = false;
  s.notify = false;
  n.newMail([mail('f')]);
  assert.equal(shown.length, 3);
});
