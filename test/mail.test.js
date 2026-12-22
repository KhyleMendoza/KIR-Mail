'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MailService } = require('../src/main/mail');
const { ThunderbirdArchive } = require('../src/main/thunderbird');
const { Mailbox } = require('../src/main/mailbox');
const { Outbox } = require('../src/main/outbox');
const { start, USER, PASS } = require('./server');

let srv, mail;
const account = (pass = PASS) => ({
  email: USER,
  name: 'Alex Test',
  user: USER,
  pass,
  imap: { host: '127.0.0.1', port: srv.imapPort, tls: 'none' },
  smtp: { host: '127.0.0.1', port: srv.smtpPort, tls: 'none' },
});
const inbox = (o) => mail.list({ folder: 'INBOX', ...o });
const once = (name, ms = 5000) =>
  new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`no ${name} event`)), ms);
    mail.once(name, (d) => {
      clearTimeout(t);
      res(d);
    });
  });

before(async () => {
  srv = await start();
  mail = new MailService(account());
  await mail.signIn();
});
after(async () => {
  await mail.close();
  await srv.stop();
  setTimeout(() => process.exit(), 200).unref();
});

test('wrong password gives a clear message', async () => {
  const bad = new MailService(account('nope'));
  await assert.rejects(bad.signIn(), /did not accept/);
  await bad.close();
});

test('unreachable server gives a clear message', async () => {
  const bad = new MailService({ ...account(), imap: { host: '127.0.0.1', port: 1, tls: 'none' } });
  await assert.rejects(bad.signIn(), /Can't reach/);
  await bad.close();
});

test('folders, paging, previews and decoding', async () => {
  const f = await mail.folders();
  assert.equal(f[0].role, 'inbox');
  assert.equal(f[0].unread, 3);
  const a = await inbox();
  assert.equal(a.rows.length, 50);
  assert.equal(a.more, true);
  assert.equal(a.total, 64);
  assert.equal(a.rows[0].subject, 'Question about the invoice');
  assert.equal(a.rows[2].subject, 'Presupuesto año 2027');
  assert.equal(a.rows[2].from[0].name, 'José Reyes');
  assert.equal(a.rows[2].attachment, true);
  assert.equal(a.rows[1].attachment, false);
  const b = await inbox({ beforeUid: a.rows.at(-1).uid });
  assert.equal(b.rows.length, 14);
  assert.equal(b.more, false);
  const p = await mail.previews({ folder: 'INBOX', uids: a.rows.slice(0, 4).map((r) => r.uid) });
  assert.match(p[a.rows[0].uid], /Could you check line 3/);
  assert.match(p[a.rows[2].uid], /Señal clara/);
  assert.match(p[a.rows[1].uid], /What is new Three updates/);
});

test('search and filters', async () => {
  assert.equal((await inbox({ query: 'invoice' })).rows[0].from[0].address, 'sam@outside.test');
  assert.equal((await inbox({ query: 'año' })).rows.length, 1);
  assert.equal((await inbox({ query: 'zzzz' })).rows.length, 0);
  assert.equal((await inbox({ filter: 'starred' })).rows.length, 1);
  assert.equal((await inbox({ filter: 'unread' })).rows.length, 3);
});

test('attachments download intact', async () => {
  const row = (await inbox({ query: 'budget' })).rows[0];
  const m = await mail.read({ folder: 'INBOX', uid: row.uid });
  assert.equal(m.attachments[0].name, 'budget.pdf');
  assert.equal(
    (await mail.attachment({ folder: 'INBOX', uid: row.uid, index: 0 })).toString(),
    '%PDF-1.4 test',
  );
});

test('sends outside with cc, bcc, attachment and inline image; files a Sent copy', async () => {
  const r = await mail.send({
    to: [{ name: 'Sam', address: 'sam@outside.test' }],
    cc: [{ address: 'cc@outside.test' }],
    bcc: [{ address: 'secret@outside.test' }],
    subject: 'Héllo outside',
    html: '<p>Hi <img src="data:image/png;base64,aGk="></p>',
    text: 'Hi',
    attachments: [{ name: 'note.txt', type: 'text/plain', data: Buffer.from('abc') }],
  });
  assert.deepEqual(r.warnings, []);
  const out = srv.outbox.at(-1);
  assert.deepEqual(out.to, ['sam@outside.test', 'cc@outside.test', 'secret@outside.test']);
  assert.ok(!/secret@outside/.test(out.data), 'bcc must not leak to recipients');
  assert.match(out.data, /cid:/);
  const sent = await mail.list({ folder: 'Sent' });
  const m = await mail.read({ folder: 'Sent', uid: sent.rows[0].uid });
  assert.equal(m.subject, 'Héllo outside');
  assert.equal(m.bcc[0].address, 'secret@outside.test');
  assert.equal(m.attachments.find((a) => a.name === 'note.txt').size, 3);
});

test('mail sent to an inside address arrives live', async () => {
  const waiting = once('newMail');
  await mail.send({ to: [{ address: USER }], subject: 'Inside note', text: 'x', html: '<p>x</p>' });
  assert.equal((await waiting)[0].subject, 'Inside note');
  assert.equal((await inbox()).rows[0].subject, 'Inside note');
});

test('mail from outside arrives live', async () => {
  const waiting = once('newMail');
  srv.deliver('From the outside');
  assert.equal((await waiting)[0].subject, 'From the outside');
});

test('refused recipients are reported', async () => {
  const r = await mail.send({
    to: [{ address: 'ok@outside.test' }, { address: 'nobody@outside.test' }],
    subject: 'Part',
    text: 'x',
  });
  assert.match(r.warnings[0], /nobody@outside\.test/);
  await assert.rejects(
    mail.send({ to: [{ address: 'nobody@outside.test' }], subject: 'None', text: 'x' }),
    /nobody@outside\.test/,
  );
});

test('draft is replaced on save and removed on send', async () => {
  const one = await mail.saveDraft({ to: [], subject: 'Draft A', text: 'a' });
  assert.ok(one.uid);
  const two = await mail.saveDraft({ to: [], subject: 'Draft B', text: 'b', draftUid: one.uid });
  let d = await mail.list({ folder: 'Drafts' });
  assert.deepEqual(
    d.rows.map((r) => r.subject),
    ['Draft B'],
  );
  await mail.send({
    to: [{ address: 'sam@outside.test' }],
    subject: 'Draft B',
    text: 'b',
    draftUid: two.uid,
  });
  d = await mail.list({ folder: 'Drafts' });
  assert.equal(d.rows.length, 0);
});

test('read, star, move and delete', async () => {
  const uid = (await inbox({ query: 'visit' })).rows[0].uid;
  await mail.flag({ folder: 'INBOX', uids: [uid], seen: false, flagged: false });
  let row = (await inbox({ query: 'visit' })).rows[0];
  assert.equal(row.seen, false);
  assert.equal(row.flagged, false);
  await mail.move({ folder: 'INBOX', uids: [uid], target: 'Projects' });
  assert.equal((await inbox({ query: 'visit' })).rows.length, 0);
  row = (await mail.list({ folder: 'Projects' })).rows[0];
  assert.equal(row.subject, 'Site visit schedule for January');
  assert.equal((await mail.remove({ folder: 'Projects', uids: [row.uid] })).permanent, false);
  const t = await mail.list({ folder: 'Trash' });
  assert.equal(t.rows.length, 1);
  assert.equal((await mail.remove({ folder: 'Trash', uids: [t.rows[0].uid] })).permanent, true);
  assert.equal((await mail.list({ folder: 'Trash' })).rows.length, 0);
});

test('reconnects after the connection drops', async () => {
  mail.main.close();
  assert.ok((await inbox()).rows.length);
});

test('usual folders exist after sign-in', async () => {
  assert.deepEqual(
    (await mail.folders()).filter((f) => f.role).map((f) => f.role),
    ['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash'],
  );
});

test('sorting, attachment filter and detailed search', async () => {
  const old = await inbox({ sort: 'oldest' });
  assert.equal(old.rows[0].subject, 'Older notice 60');
  assert.equal(
    (await inbox({ sort: 'oldest', offset: 50 })).rows.some((r) => r.uid === old.rows[0].uid),
    false,
  );
  const subj = (await inbox({ sort: 'subject', limit: 200 })).rows.map((r) => r.subject);
  assert.ok(subj.indexOf('Product news') < subj.indexOf('Question about the invoice'));
  assert.deepEqual(
    (await inbox({ filter: 'files' })).rows.map((r) => r.subject),
    ['Presupuesto año 2027'],
  );
  assert.deepEqual(
    (await inbox({ adv: { from: 'sam', subject: 'invoice' } })).rows.map((r) => r.subject),
    ['Question about the invoice'],
  );
  assert.equal((await inbox({ adv: { from: 'sam', before: '2020-01-01' } })).rows.length, 0);
});

test('conversation links the reply in Sent to the original', async () => {
  const row = (await inbox({ query: 'line 3' })).rows[0];
  await mail.send({
    to: [{ address: 'sam@outside.test' }],
    subject: `Re: ${row.subject}`,
    text: 'Checked',
    inReplyTo: row.messageId,
    references: [row.messageId],
  });
  const t = await mail.thread({ folder: 'INBOX', view: await mail.read({ folder: 'INBOX', uid: row.uid }) });
  assert.deepEqual(
    t.map((m) => [m.folder, m.subject]),
    [['Sent', 'Re: Question about the invoice']],
  );
  assert.ok((await mail.searchAll({ query: 'invoice' })).some((r) => r.folder === 'Sent'));
});

test('undo brings a deleted message back', async () => {
  const row = (await inbox({ query: 'Older notice 7' })).rows.find((r) => r.subject === 'Older notice 7');
  const r = await mail.remove({ folder: 'INBOX', uids: [row.uid] });
  await mail.undoMove({ from: 'INBOX', to: r.target, messageIds: [row.messageId] });
  assert.ok((await inbox({ query: 'Older notice 7' })).rows.some((x) => x.subject === 'Older notice 7'));
});

test('folders: nested create, rename, delete keeps the mail', async () => {
  const p = await mail.createFolder('Clients');
  await mail.createFolder('North', p);
  await assert.rejects(mail.createFolder('a.b'), /can't contain/);
  await assert.rejects(mail.deleteFolder({ path: 'Clients' }), /inside it first/);
  await assert.rejects(mail.deleteFolder({ path: 'Sent' }), /needed by the app/);
  assert.equal(await mail.renameFolder({ path: 'Clients.North', name: 'South' }), 'Clients.South');
  const uid = (await inbox({ query: 'Older notice 9' })).rows.find((r) => r.subject === 'Older notice 9').uid;
  await mail.move({ folder: 'INBOX', uids: [uid], target: 'Clients.South' });
  await mail.deleteFolder({ path: 'Clients.South' });
  assert.ok((await mail.list({ folder: 'Trash' })).rows.some((r) => r.subject === 'Older notice 9'));
  assert.ok(!(await mail.folders()).some((f) => f.path === 'Clients.South'));
});

test('rules file new mail, and a missing folder leaves it in the inbox', async () => {
  mail.rules = [
    { field: 'subject', text: 'payroll', action: 'move', target: 'Projects' },
    { field: 'from', text: 'pat@', action: 'move', target: 'Nowhere' },
  ];
  srv.deliver('Payroll December');
  srv.deliver('Plain note');
  for (
    let i = 0;
    i < 40 && !(await mail.list({ folder: 'Projects' })).rows.some((r) => r.subject === 'Payroll December');
    i++
  )
    await new Promise((r) => setTimeout(r, 100));
  assert.ok((await mail.list({ folder: 'Projects' })).rows.some((r) => r.subject === 'Payroll December'));
  const left = (await inbox()).rows.map((r) => r.subject);
  assert.ok(left.includes('Plain note'));
  assert.ok(!left.includes('Payroll December'));
  mail.rules = [];
});

test('mark all read, importance and emptying Junk', async () => {
  await mail.markAllRead({ folder: 'INBOX' });
  assert.equal((await inbox({ filter: 'unread' })).rows.length, 0);
  await mail.send({ to: [{ address: USER }], subject: 'Urgent one', text: 'x', important: true });
  const row = (await inbox({ query: 'Urgent one' })).rows[0];
  assert.equal((await mail.read({ folder: 'INBOX', uid: row.uid })).important, true);
  await mail.move({ folder: 'INBOX', uids: [row.uid], role: 'junk' });
  await mail.emptyFolder({ role: 'junk' });
  assert.equal((await mail.list({ folder: 'Junk' })).rows.length, 0);
  await assert.rejects(mail.emptyFolder({ role: 'inbox' }), /Only Trash and Junk/);
});

test('outbox: keeps scheduled mail, retries only when nothing was sent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kir-out-'));
  let mode = 'offline';
  const sent = [];
  const send = async (d) => {
    if (mode === 'offline') throw Object.assign(new Error('down'), { neverSent: true });
    if (mode === 'refused') throw new Error('refused');
    sent.push(d);
    return { warnings: [] };
  };
  let o = new Outbox(dir, USER, send, () => {});
  o.add(
    {
      to: [{ address: 'a@x.test' }],
      subject: 'Later',
      attachments: [{ name: 'f', data: new Uint8Array([1, 2]) }],
    },
    { sendAt: Date.now() + 3600e3 },
  );
  await o.tick();
  assert.equal(o.list()[0].state, 'waiting');
  assert.equal(sent.length, 0);
  o.close();
  o = new Outbox(dir, USER, send, () => {}); // restart
  const { id } = o.list()[0];
  await o.deliver(id);
  assert.equal(o.list()[0].state, 'waiting');
  mode = 'refused';
  await o.deliver(id);
  assert.equal(o.list()[0].state, 'failed');
  await o.tick();
  assert.equal(o.list()[0].state, 'failed');
  mode = 'ok';
  await o.deliver(id);
  assert.equal(o.list().length, 0);
  assert.deepEqual([...sent[0].attachments[0].data], [1, 2]);
  assert.equal(new Outbox(dir, 'other@x.test', send, () => {}).list().length, 0);
  o.close();
  fs.rmSync(dir, { recursive: true });
});

test('an unreachable sending server is safe to retry', async () => {
  const bad = new MailService({ ...account(), smtp: { host: '127.0.0.1', port: 1, tls: 'none' } });
  await assert.rejects(bad.send({ to: [{ address: 'a@x.test' }], text: 'x' }), (e) => e.neverSent === true);
  await bad.close();
});

test('Thunderbird mail merges into the same folders', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kir-tb-')),
    dir = path.join(root, 'p1', 'Mail', 'host'),
    stateFile = path.join(root, 'state.json');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(root, 'p1', 'prefs.js'),
    `user_pref("mail.server.server1.userName", "${USER}");\nuser_pref("mail.server.server1.type", "pop3");\nuser_pref("mail.server.server1.directory-rel", "[ProfD]Mail/host");\n`,
  );
  const msg = (s, status, body, date = new Date(), id = s) =>
    `From - Mon Jan 01 00:00:00 2026\r\nX-Mozilla-Status: ${status}\r\nFrom: A <a@x.test>\r\nTo: ${USER}\r\nMessage-ID: <${id}@tb.test>\r\nSubject: ${s}\r\nDate: ${date.toUTCString().replace('GMT', '+0000')}\r\n\r\n${body}\r\n\r\n`;
  const file = path.join(dir, 'Inbox'),
    days = (n) => new Date(Date.now() - n * 864e5);
  let text =
    msg('TB newest', '0000', 'first\r\n>From here on', new Date(Date.now() + 1000)) +
    msg('TB deleted', '0009', 'x') +
    msg('TB middle', '0005', 'needle in body', days(20)) +
    `From - x\r\nX-Mozilla-Status: 0001\r\nFrom: Sam <sam@outside.test>\r\nMessage-ID: <invoice@outside.test>\r\nSubject: Question about the invoice\r\nDate: ${days(0).toUTCString()}\r\n\r\ncopy\r\n\r\n`;
  for (let i = 0; i < 70; i++) text += msg(`TB old ${i}`, '0001', 'old', days(300 + i));
  fs.writeFileSync(file, text);
  fs.writeFileSync(path.join(dir, 'Clients'), msg('TB client', '0001', 'x', days(2)));
  const was = fs.readFileSync(file);
  const tb = () => new Mailbox(mail, new ThunderbirdArchive(root, USER, stateFile));
  let box = tb();
  const serverTotal = (await mail.list({ folder: 'INBOX' })).total;
  let f = (await box.folders()).find((x) => x.role === 'inbox');
  assert.equal(f.total, serverTotal + 73);
  assert.ok(f.unread >= 1);
  // go through all pages
  const seen = [];
  let cursor,
    more = true;
  while (more) {
    const p = await box.list({ folder: 'INBOX', cursor });
    seen.push(...p.rows);
    ({ cursor, more } = p);
  }
  assert.equal(seen[0].subject, 'TB newest');
  assert.ok(!seen.some((r) => r.subject === 'TB deleted'));
  assert.equal(new Set(seen.map((r) => `${r.folder}${r.uid}`)).size, seen.length);
  assert.equal(seen.filter((r) => r.subject.startsWith('TB old')).length, 70);
  assert.equal(
    seen.filter((r) => r.subject === 'Question about the invoice').length,
    1,
    'a message in both places shows once',
  );
  assert.equal(seen.length, serverTotal + 72);
  const at = (n) => seen.findIndex((r) => r.subject === n);
  assert.ok(at('TB middle') < at('Older notice 60') && at('Older notice 60') < at('TB old 69'));
  const s2 = [];
  cursor = undefined;
  more = true;
  while (more) {
    const p = await box.list({ folder: 'INBOX', cursor, sort: 'oldest' });
    s2.push(...p.rows);
    ({ cursor, more } = p);
  }
  assert.equal(s2[0].subject, 'TB old 69');
  assert.equal(s2.length, seen.length);
  const top = seen[0];
  assert.match((await box.archive.read(top)).text, /^From here on/m);
  assert.deepEqual(
    (await box.list({ folder: 'INBOX', query: 'needle' })).rows.map((r) => r.subject),
    ['TB middle'],
  );
  assert.ok(
    (await box.list({ folder: 'INBOX', filter: 'unread' })).rows.some((r) => r.subject === 'TB newest'),
  );
  // still there after a restart, mbox untouched
  await box.flag({ folder: top.folder, uids: [top.uid], seen: true, flagged: true });
  const r = await box.remove({ folder: top.folder, uids: [top.uid] });
  assert.equal(r.target, 'Trash');
  box = tb();
  let t = (await box.list({ folder: 'Trash' })).rows.find((x) => x.uid === top.uid);
  assert.equal(t.flagged, true);
  assert.equal(t.seen, true);
  await box.undoMove({ folder: top.folder, uids: [top.uid], from: 'INBOX', to: 'Trash', messageIds: [] });
  assert.equal((await box.list({ folder: 'INBOX' })).rows[0].uid, top.uid);
  await box.move({ folder: top.folder, uids: [top.uid], target: 'Projects' });
  assert.ok((await box.list({ folder: 'Projects' })).rows.some((x) => x.uid === top.uid));
  const next = await box.renameFolder({ path: 'Projects', name: 'Work' });
  assert.ok((await box.list({ folder: next })).rows.some((x) => x.uid === top.uid));
  await box.remove({ folder: top.folder, uids: [top.uid] });
  assert.equal((await box.remove({ folder: top.folder, uids: [top.uid] })).permanent, true);
  assert.ok(!(await box.list({ folder: 'Trash' })).rows.some((x) => x.uid === top.uid));
  assert.ok((await box.folders()).some((x) => x.name === 'Clients'));
  assert.ok((await box.list({ folder: 'Clients' })).rows.some((x) => x.subject === 'TB client'));
  await assert.rejects(
    box.archive.read({ folder: 'tb:C:\\Windows\\win.ini', uid: 'x' }),
    /could not be found/,
  );
  assert.ok(was.equals(fs.readFileSync(file)));
  fs.rmSync(root, { recursive: true });
});
