'use strict';
// local IMAP + SMTP server for testing, same limits as hMail (no MOVE, no UIDPLUS)
const hoodiecrow = require('hoodiecrow-imap');
const { SMTPServer } = require('smtp-server');

const USER = 'alex@example.test',
  PASS = 'test-only';
const raw = (h, body) =>
  `${Object.entries(h)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\r\n')}\r\n\r\n${body}`.replace(/\r?\n/g, '\r\n');
const ago = (hours) => new Date(Date.now() - hours * 3600e3).toUTCString().replace('GMT', '+0000');
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC';

function messages() {
  const m = [];
  for (let i = 60; i > 0; i--) {
    m.push({
      raw: raw(
        {
          From: `"Records ${i}" <records${i}@example.test>`,
          To: USER,
          Subject: `Older notice ${i}`,
          Date: ago(200 + i * 12),
          'Message-ID': `<old${i}@example.test>`,
          'Content-Type': 'text/plain; charset=utf-8',
        },
        `This is older notice number ${i}.`,
      ),
      flags: ['\\Seen'],
    });
  }
  m.push({
    raw: raw(
      {
        From: '"Dana Cruz" <dana@example.test>',
        To: `Alex <${USER}>, "Lee Park" <lee@example.test>`,
        Cc: 'team@example.test',
        Subject: 'Site visit schedule for January',
        Date: ago(50),
        'Message-ID': '<visit@example.test>',
        'Content-Type': 'text/plain; charset=utf-8',
      },
      'Hi Alex,\n\nThe site visit is set for January 14 at 9:00. Please confirm who is joining from your side.\n\nThe plan is at https://example.com/plan\n\nThanks,\nDana',
    ),
    flags: ['\\Seen', '\\Flagged'],
  });
  m.push({
    raw: raw(
      {
        From: '=?UTF-8?B?Sm9zw6kgUmV5ZXM=?= <jose@example.test>',
        To: USER,
        Subject: '=?UTF-8?Q?Presupuesto_a=C3=B1o_2027?=',
        Date: ago(26),
        'Message-ID': '<budget@example.test>',
        'MIME-Version': '1.0',
        'Content-Type': 'multipart/mixed; boundary=b1',
      },
      `--b1\nContent-Type: text/plain; charset=utf-8\nContent-Transfer-Encoding: base64\n\n${Buffer.from('Attached is the budget. Señal clara: approve by Friday.').toString('base64')}\n--b1\nContent-Type: application/pdf; name="budget.pdf"\nContent-Disposition: attachment; filename="budget.pdf"\nContent-Transfer-Encoding: base64\n\n${Buffer.from('%PDF-1.4 test').toString('base64')}\n--b1--\n`,
    ),
    flags: [],
  });
  m.push({
    raw: raw(
      {
        From: 'Newsletter <news@example.test>',
        To: USER,
        Subject: 'Product news',
        Date: ago(5),
        'Message-ID': '<news@example.test>',
        'MIME-Version': '1.0',
        'Content-Type': 'multipart/related; boundary=r1',
      },
      `--r1\nContent-Type: text/html; charset=utf-8\n\n<html><head><style>h1{color:#0a6}</style></head><body><h1>What is new</h1><p>Three updates this week.</p><img src="cid:pic1" width="40" height="40"><img src="https://tracker.example.test/pixel.png"><script>parent.hacked=1</script><img src=x onerror="parent.hacked=2"><a href="https://example.com/read">Read more</a></body></html>\n--r1\nContent-Type: image/png\nContent-ID: <pic1>\nContent-Disposition: inline\nContent-Transfer-Encoding: base64\n\n${PNG}\n--r1--\n`,
    ),
    flags: [],
  });
  m.push({
    raw: raw(
      {
        From: '"Sam Ortiz" <sam@outside.test>',
        To: USER,
        Subject: 'Question about the invoice',
        Date: ago(1),
        'Message-ID': '<invoice@outside.test>',
        'Content-Type': 'text/plain; charset=utf-8',
      },
      'Hello,\n\nCould you check line 3 of the invoice? The quantity looks off.\n\nSam',
    ),
    flags: [],
  });
  return m;
}

async function start({ imapPort = 0, smtpPort = 0 } = {}) {
  const imap = hoodiecrow({
    plugins: ['IDLE', 'NAMESPACE', 'SORT', 'QUOTA'],
    users: { [USER]: { password: PASS } },
    storage: {
      INBOX: { messages: messages() },
      '': { separator: '.', folders: { Drafts: {}, Sent: {}, Projects: { messages: [] } } },
    },
  });
  await new Promise((r) => imap.listen(imapPort, '127.0.0.1', r));
  const outbox = [];
  const smtp = new SMTPServer({
    authMethods: ['LOGIN', 'PLAIN'],
    allowInsecureAuth: true,
    disabledCommands: ['STARTTLS'],
    size: 20000000,
    logger: false,
    onAuth: (a, _s, cb) =>
      a.username === USER && a.password === PASS
        ? cb(null, { user: a.username })
        : cb(new Error('Invalid login')),
    onRcptTo: (a, _s, cb) =>
      a.address.startsWith('nobody@')
        ? cb(Object.assign(new Error('Unknown user'), { responseCode: 550 }))
        : cb(),
    onData(stream, session, cb) {
      const chunks = [];
      stream
        .on('data', (c) => chunks.push(c))
        .on('end', () => {
          const data = Buffer.concat(chunks).toString('latin1');
          const to = session.envelope.rcptTo.map((r) => r.address);
          outbox.push({ to, data });
          if (to.includes(USER)) imap.appendMessage('INBOX', [], false, data);
          cb();
        });
    },
  });
  await new Promise((r) => smtp.listen(smtpPort, '127.0.0.1', r));
  const port = (s) => (s.server || s).address().port;
  return {
    outbox,
    imap,
    imapPort: port(imap),
    smtpPort: port(smtp),
    USER,
    PASS,
    deliver: (subject) =>
      imap.appendMessage(
        'INBOX',
        [],
        false,
        raw(
          {
            From: '"Pat Outside" <pat@outside.test>',
            To: USER,
            Subject: subject,
            Date: ago(0),
            'Message-ID': `<${Date.now()}@outside.test>`,
            'Content-Type': 'text/plain',
          },
          'Just arrived.',
        ),
      ),
    stop: () =>
      new Promise((r) => {
        smtp.close(() => {});
        try {
          imap.close(() => {});
        } catch {}
        setTimeout(r, 100);
      }),
  };
}
module.exports = { start, USER, PASS };
if (require.main === module)
  start({ imapPort: 11143, smtpPort: 11025 }).then((s) =>
    console.log(`IMAP ${s.imapPort}, SMTP ${s.smtpPort}`),
  );
