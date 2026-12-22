'use strict';
// UI tests with the real window. usage: node test/ui.js <screenshot folder> <1|2|3|4>
const { _electron } = require('playwright-core');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { start, USER, PASS } = require('./server');

const shots = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), 'kir-shots-'));
const root = path.join(__dirname, '..');
const part = process.argv[3];
let step = 'start';
const ok = (s) => {
  console.log(`ok  ${s}`);
  step = `after: ${s}`;
};

(async () => {
  let srv = await start();
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'kir-ui-'));
  const tb = path.join(data, 'tb'),
    box = path.join(tb, 'p', 'Mail', 'h');
  fs.mkdirSync(box, { recursive: true });
  fs.writeFileSync(
    path.join(tb, 'p', 'prefs.js'),
    `user_pref("mail.server.server1.userName", "${USER}");\nuser_pref("mail.server.server1.type", "pop3");\nuser_pref("mail.server.server1.directory-rel", "[ProfD]Mail/h");\n`,
  );
  fs.writeFileSync(
    path.join(box, 'Inbox'),
    `From - x\r\nX-Mozilla-Status: ${process.argv[3] === '4' ? '0000' : '0001'}\r\nFrom: "Old Friend" <old@example.test>\r\nTo: ${USER}\r\nSubject: Saved by Thunderbird\r\nMessage-ID: <tb1@example.test>\r\nDate: ${new Date(Date.now() - 3 * 3600e3).toUTCString()}\r\n\r\nKept on this PC.\r\n\r\n`,
  );
  const env = { ...process.env, KIRMAIL_USERDATA: path.join(data, 'app'), KIRMAIL_THUNDERBIRD: tb };
  const launch = async (...more) => {
    const app = await _electron.launch({
      args: [...(process.env.KIRMAIL_EXE ? [] : [root]), ...more],
      env,
      executablePath: process.env.KIRMAIL_EXE || undefined,
    });
    const p = await app.firstWindow();
    p.setDefaultTimeout(8000);
    p.on('pageerror', (e) => {
      console.log('PAGE ERROR', e.message);
      process.exitCode = 1;
    });
    p.on('console', (m) => {
      if (m.type() === 'error') console.log('console:', m.text());
    });
    return { app, p };
  };
  let { app, p } = await launch();
  const shot = (n) => p.screenshot({ path: path.join(shots, `${n}.png`) });
  const row = (t) => p.locator('.row', { hasText: t }).first();
  try {
    await p.waitForSelector('#signinForm');
    await shot('1-signin');
    await p.fill('[name=name] >> nth=0', 'Alex Test');
    await p.fill('[name=email]', USER);
    await p.fill('[name=pass]', 'wrong');
    await p.locator('#signinForm details').evaluate((d) => (d.open = true));
    for (const [k, v] of [
      ['imapHost', '127.0.0.1'],
      ['imapPort', srv.imapPort],
      ['smtpHost', '127.0.0.1'],
      ['smtpPort', srv.smtpPort],
    ])
      await p.fill(`[name=${k}]`, String(v));
    await p.click('#signinButton');
    await p.waitForSelector('#signinError:not([hidden])');
    ok('wrong password shows an error');
    await p.fill('[name=pass]', PASS);
    await p.click('#signinButton');
    await row('Question about the invoice').waitFor();
    ok('signs in and lists the inbox');
    await p.locator('.prev', { hasText: 'Could you check line 3' }).waitFor();
    ok('previews load');
    await row('Saved by Thunderbird').waitFor();
    assert.equal(await p.locator('.sidehead', { hasText: 'From Thunderbird' }).count(), 0);
    ok('Thunderbird mail is merged into the Inbox');
    for (const n of ['Drafts', 'Sent', 'Archive', 'Junk', 'Trash'])
      await p.locator('.folder', { hasText: n }).first().waitFor();
    ok('usual folders are there');

    const body = p.frameLocator('#reader iframe');
    if (!part || part === '1') {
      await row('Product news').click();
      await p.waitForSelector('#reader iframe');
      await body.locator('h1').waitFor();
      assert.equal(await p.evaluate(() => window.hacked), undefined);
      assert.ok(await p.isVisible('#reader .notice'));
      await p.waitForFunction(() => document.querySelector('#reader iframe').offsetHeight > 80);
      ok('HTML mail opens safely, web pictures hidden');
      await p.waitForFunction(() => !document.querySelector('.row.on').classList.contains('unread'));
      ok('opening marks it read');
      await shot('2-reading');

      await row('Presupuesto año 2027').click();
      await p.locator('.file', { hasText: 'budget.pdf' }).waitFor();
      ok('attachment is listed');

      await row('Site visit').click();
      await body.locator('text=January 14').waitFor();
      await p.click('#reader .bar [data-r=replyall]');
      await p.waitForSelector('.composer');
      assert.equal(await p.locator('.composer [data-f=cc] .chip').count(), 2);
      assert.equal(await p.inputValue('.composer .subject'), 'Re: Site visit schedule for January');
      await p.locator('.composer .editor').pressSequentially('We will be there.');
      await p.locator('.composer [data-f=to] input').pressSequentially('sam@');
      await p.locator('.suggest button').first().waitFor();
      await p.keyboard.press('Enter');
      assert.equal(await p.locator('.composer [data-f=to] .chip').count(), 2);
      ok('reply all fills people in, address suggestions work');
      await p.setInputFiles('.composer input[type=file] >> nth=0', {
        name: 'plan.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('the plan'),
      });
      await p.locator('.composer .file').waitFor();
      await shot('3-compose');
      await p.click('.composer [data-a=send]');
      await p.locator('.toast button', { hasText: 'Undo' }).click();
      await p.waitForSelector('.composer');
      assert.equal(srv.outbox.length, 0);
      assert.match(await p.innerText('.composer .editor'), /We will be there/);
      ok('undo brings the message back unsent');
      await p.keyboard.press('Control+Enter');
      await p.locator('.toast', { hasText: 'Message sent' }).waitFor({ timeout: 12000 });
      assert.equal(srv.outbox.length, 1);
      assert.ok(srv.outbox[0].to.includes('sam@outside.test'));
      assert.match(srv.outbox[0].data, /In-Reply-To: <visit@example\.test>/);
      assert.match(srv.outbox[0].data, /plan\.txt/);
      ok('reply goes out with its attachment and thread link');

      await p.locator('.folder', { hasText: 'Sent' }).first().click();
      await row('Re: Site visit').waitFor();
      ok('Sent keeps a copy');
    }
    if (!part || part === '2') {
      if (part !== '2') {
        await p.locator('.folder', { hasText: 'Inbox' }).first().click();
        await row('Question about').waitFor();
      }
      srv.deliver('Live from outside');
      await row('Live from outside').waitFor();
      ok('new outside mail appears by itself');
      assert.equal(
        await p.evaluate(() => {
          const el = document.querySelector('.row:nth-child(4)');
          el.mark = 1;
          return kir
            .call('folders')
            .then(
              () =>
                new Promise((r) => {
                  syncSoon();
                  setTimeout(r, 900);
                }),
            )
            .then(() => el.isConnected && el.mark);
        }),
        1,
      );
      ok('syncing leaves unchanged rows alone');
      await p.fill('#search', 'budget');
      await p.waitForFunction(() => document.querySelectorAll('.row').length === 1);
      ok('search works');
      await p.focus('#search');
      await p.keyboard.press('Escape');
      await row('Live from outside').waitFor();
      await row('Live from outside').click();
      await p.waitForSelector('#reader .bar');
      await p.keyboard.press('Delete');
      await p.locator('.toast', { hasText: 'moved to Trash' }).waitFor();
      assert.equal(await p.locator('.row', { hasText: 'Live from outside' }).count(), 0);
      ok('delete moves to Trash');
      await p.locator('.list').evaluate((l) => {
        l.scrollTop = l.scrollHeight;
      });
      await p.locator('.row', { hasText: 'Older notice 60' }).first().waitFor({ state: 'attached' });
      ok('scrolling loads older mail');
      await p.locator('.list').evaluate((l) => {
        l.scrollTop = 0;
      });
      await row('Saved by Thunderbird').click();
      await body.locator('text=Kept on this PC').waitFor();
      await p.keyboard.press('s');
      await p.locator('.row.on .starred').waitFor();
      await p.keyboard.press('Delete');
      await p.locator('.toast', { hasText: 'moved to Trash' }).last().waitFor();
      await p.locator('.toast', { hasText: 'moved to Trash' }).last().locator('button').click();
      await row('Saved by Thunderbird').waitFor();
      assert.equal(
        await p.locator('.row', { hasText: 'Saved by Thunderbird' }).locator('.starred').count(),
        1,
      );
      ok('Thunderbird mail can be starred, deleted and brought back');

      await p.locator('.folder', { hasText: 'Inbox' }).first().click();
      await row('Question about').waitFor();
      await p.emulateMedia({ colorScheme: 'dark' });
      await row('Question about').click();
      await body.locator('text=line 3').waitFor();
      await shot('5-dark');
      await p.click('#composeButton');
      await p.fill('.composer .subject', 'Unfinished thought');
      const visible = () =>
          app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()
              .find((w) => w.webContents.getURL().endsWith('index.html'))
              .isVisible(),
          ),
        shut = () =>
          app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()
              .find((w) => w.webContents.getURL().endsWith('index.html'))
              .close(),
          );
      await app.evaluate(() => {
        global.pops = [];
      });
      await shut();
      assert.equal(await visible(), false);
      srv.deliver('While hidden');
      for (let i = 0; i < 60 && (await app.evaluate(() => global.pops.length)) < 2; i++)
        await p.waitForTimeout(100);
      assert.deepEqual(await app.evaluate(() => global.pops.map((x) => x.body)), [
        'It keeps checking for new mail. Click the cat near the clock to open it.',
        'While hidden',
      ]);
      ok('closing keeps it running near the clock, with notifications');
      const other = () => {
        const e = process.env.KIRMAIL_EXE || require('electron');
        return new Promise((r) =>
          require('node:child_process').execFile(
            e,
            [...(process.env.KIRMAIL_EXE ? [] : [root]), ...arguments_],
            { env, timeout: 20000 },
            r,
          ),
        );
      };
      let arguments_ = [];
      await other();
      for (let i = 0; i < 30 && !(await visible()); i++) await p.waitForTimeout(100);
      assert.equal(await visible(), true);
      ok('opening it again shows the window');
      const gone = app.waitForEvent('close', { timeout: 15000 });
      arguments_ = ['--quit'];
      const err = await other();
      await gone;
      assert.ok(!err, String(err));
      ok('the installer can close it');
      ({ app, p } = await launch());
      await row('Question about').waitFor();
      ok('stays signed in after restart');
      assert.ok(!fs.readFileSync(path.join(data, 'app', 'account.json'), 'utf8').includes(PASS));
      ok('saved password is encrypted');
      await p.locator('.folder', { hasText: 'Drafts' }).first().click();
      await row('Unfinished thought').click();
      await p.waitForSelector('.composer');
      assert.equal(await p.inputValue('.composer .subject'), 'Unfinished thought');
      ok('open draft was saved on close and reopens');
      // start with no network
      const ended = app.waitForEvent('close', { timeout: 15000 });
      await app.evaluate(({ app: a }) => {
        setTimeout(() => a.quit(), 50);
      });
      await ended;
      const ports = { imapPort: srv.imapPort, smtpPort: srv.smtpPort };
      await srv.stop();
      ({ app, p } = await launch('--hidden'));
      await p.locator('#waiting:not([hidden])').waitFor();
      await shot('20-waiting');
      assert.equal(
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()
            .find((w) => w.webContents.getURL().endsWith('index.html'))
            .isVisible(),
        ),
        false,
      );
      srv = await start(ports);
      await row('Question about').waitFor({ timeout: 12000 });
      assert.equal(await p.locator('#waiting').isVisible(), false);
      ok('starts hidden, waits for the network, then opens the mail');
    }
    const menu = (t) => p.locator('#menu button', { hasText: t }).first(),
      toasted = (t) => p.locator('.toast', { hasText: t }).last().waitFor();
    if (!part || part === '3') {
      // dark mode
      await p.emulateMedia({ colorScheme: 'dark' });
      const bright = async (sel) => {
        const b = await p.locator(sel).first().screenshot();
        return app.evaluate(({ nativeImage }, d) => {
          const m = nativeImage
            .createFromBuffer(Buffer.from(d, 'base64'))
            .resize({ width: 60, height: 60 })
            .toBitmap();
          let n = 0;
          for (let i = 0; i < m.length; i += 4) if (m[i] + m[i + 1] + m[i + 2] > 600) n++;
          return n / (m.length / 4);
        }, b.toString('base64'));
      };
      await row('Question about').click();
      await body.locator('text=line 3').waitFor();
      assert.ok((await bright('#reader')) < 0.1, 'plain message is dark');
      await row('Product news').click();
      await body.locator('h1').waitFor();
      await p.waitForTimeout(300);
      assert.ok((await bright('#reader')) < 0.1, 'designed message is dark');
      await shot('6-dark-html');
      await p.click('#reader [data-r=more]');
      await menu('Show original colours').click();
      await p.waitForTimeout(300);
      assert.ok((await bright('#reader > .paper')) > 0.7);
      ok('messages are dark, original colours on request');
      await row('Site visit').click();
      await body.locator('text=January 14').waitFor();
      await p.click('#reader .bar [data-r=reply]');
      await p.waitForSelector('.composer');
      assert.ok((await bright('.composer')) < 0.12, 'composer is dark');
      // compose extras
      await p.keyboard.type('See attached plan.');
      await p.click('.composer [data-a=text]');
      await menu('Red').click();
      await p.keyboard.type(' Red words');
      assert.match(await p.innerHTML('.composer .editor'), /rgb\(192, 57, 43\)/);
      assert.equal(
        await p.evaluate(() => getComputedStyle(document.querySelector('.editor [style*="192, 57"]')).color),
        'rgb(255, 138, 122)',
      );
      await shot('7-dark-compose');
      await p.click('.composer [data-a=options]');
      await menu('Save text as template').click();
      await p.fill('#promptInput', 'Plan note');
      await p.click('#promptOk');
      await toasted('Template');
      // menus should be right next to their button
      const attached = async (btn) => {
        const [m, b] = [await p.locator('#menu').boundingBox(), await p.locator(btn).boundingBox()];
        const gap = Math.max(b.y - (m.y + m.height), m.y - (b.y + b.height));
        assert.ok(gap >= 0 && gap <= 10, `${btn}: menu is ${gap}px from its button`);
        assert.ok(m.x <= b.x + b.width && m.x + m.width >= b.x, `${btn}: menu is beside its button`);
      };
      for (const b of [
        '.composer [data-a=text]',
        '.composer [data-a=later]',
        '#openBell',
        '#reader [data-r=more]',
        '#reader [data-r=move]',
      ]) {
        await p.locator(b).click();
        await attached(b);
        await p.keyboard.press('Escape');
        assert.equal(await p.locator('#menu').isVisible(), false);
      }
      await p.click('.composer [data-a=options]');
      await attached('.composer [data-a=options]');
      await shot('19-menu');
      await p.click('.composer [data-a=options]');
      assert.equal(await p.locator('#menu').isVisible(), false);
      ok('menus are attached to their buttons');
      await p.click('.composer [data-a=options]');
      await menu('Mark as important').click();
      await p.click('.composer [data-a=later]');
      await menu('Tomorrow morning').click();
      await p.locator('#promptTitle', { hasText: 'mention an attachment' }).waitFor();
      await p.click('#promptOk');
      await toasted('Scheduled for');
      await p.locator('.folder', { hasText: 'Outbox' }).click();
      await row('Re: Site visit').click();
      await p.locator('[data-o=now]').waitFor();
      assert.equal(srv.outbox.length, 0);
      await shot('8-outbox');
      await p.click('[data-o=now]');
      await toasted('was sent');
      assert.equal(srv.outbox.length, 1);
      assert.match(srv.outbox[0].data, /Importance: High/i);
      ok('templates, reminder, importance, send later and Outbox');
      await p.locator('.folder', { hasText: 'Inbox' }).first().click();
      await row('Site visit').click();
      await p.locator('.thread details').waitFor();
      await p.locator('.thread summary').click();
      await p.frameLocator('.thread iframe').locator('text=Red words').waitFor();
      await shot('9-conversation');
      ok('conversation shows the reply');
    }
    if (!part || part === '4') {
      await p.emulateMedia({ colorScheme: 'dark' });
      // notifications
      await app.evaluate(({ BrowserWindow }) => {
        global.pops = [];
        BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().endsWith('index.html')).isFocused =
          () => false;
      });
      const pops = () => app.evaluate(() => global.pops),
        popped = async (n) => {
          for (let i = 0; i < 60 && (await pops()).length < n; i++) await p.waitForTimeout(100);
          assert.equal((await pops()).length, n);
        };
      await p.locator('.reader .pet-happy').waitFor();
      srv.deliver('Ping one');
      await popped(1);
      let bubble;
      for (let i = 0; i < 50 && !bubble; i++) {
        bubble = app.windows().find((w) => w.url().endsWith('popup.html'));
        await p.waitForTimeout(100);
      }
      const card = bubble.locator('.card', { hasText: 'Ping one' });
      await card.waitFor();
      const box = await app.evaluate(({ BrowserWindow, screen }) => {
        const w = BrowserWindow.getAllWindows().find((x) => x.getTitle() === 'KIR Mail notification');
        const { x, y, width, height } = w.getBounds();
        const a = screen.getPrimaryDisplay().workArea;
        return {
          visible: w.isVisible(),
          top: w.isAlwaysOnTop(),
          focused: w.isFocused(),
          right: a.x + a.width - x - width,
          bottom: a.y + a.height - y - height,
        };
      });
      assert.deepEqual(box, { visible: true, top: true, focused: false, right: 8, bottom: 8 });
      await p.waitForTimeout(300);
      await bubble.screenshot({ path: path.join(shots, '21-popup.png') });
      await card.locator('.preview', { hasText: 'Just arrived.' }).waitFor();
      assert.equal(await card.locator('.addr').innerText(), 'pat@outside.test');
      await card.locator('button', { hasText: 'Mark as read' }).click();
      await p.locator('.row:not(.unread)', { hasText: 'Ping one' }).waitFor();
      ok('own pop-up shows the email in the corner and marks it read');
      assert.equal((await pops())[0].body, 'Ping one');
      await p.click('#openBell');
      await shot('16-bell');
      await menu('Pause for 1 hour').click();
      await p.locator('#quietNote', { hasText: 'Paused until' }).waitFor();
      await p.locator('.reader .pet-sleep').waitFor();
      await shot('17-paused');
      srv.deliver('Ping two');
      await row('Ping two').waitFor();
      await p.waitForTimeout(500);
      await popped(1);
      await p.click('#openBell');
      await menu('Turn notifications back on').click();
      await popped(2);
      assert.equal((await pops())[1].title, '1 new message');
      assert.equal(await p.locator('#quietNote').isVisible(), false);
      await p.click('#openSettings');
      await p.check('[name=quietHours]');
      const hm = (ms) => new Date(Date.now() + ms).toTimeString().slice(0, 5);
      await p.fill('[name=quietFrom]', hm(-3600e3));
      await p.fill('[name=quietTo]', hm(3600e3));
      await p.uncheck('[name=notifySound]');
      await p.click('#testNotify');
      await popped(3);
      assert.equal((await pops())[2].silent, true);
      assert.equal(await p.locator('#testNote').isVisible(), false);
      await shot('18-notify-settings');
      await p.click('#settingsForm .primary');
      await p.locator('#quietNote', { hasText: 'Quiet hours until' }).waitFor();
      srv.deliver('Ping three');
      await row('Ping three').waitFor();
      await p.waitForTimeout(500);
      await popped(3);
      await p.click('#openSettings');
      await p.uncheck('[name=quietHours]');
      await p.uncheck('[name=notifyDetails]');
      await p.click('#settingsForm .primary');
      await popped(4);
      srv.deliver('Secret subject');
      await popped(5);
      await row('Secret subject').waitFor();
      assert.ok(!JSON.stringify((await pops())[4]).includes('Secret'));
      ok('notifications, pause and quiet hours');
      srv.deliver('Ping four');
      await popped(6);
      await row('Ping four').waitFor();
      const again = app.windows().find((w) => w.url().endsWith('popup.html'));
      await again.locator('.card').last().click();
      await p.locator('#reader h1', { hasText: 'Ping four' }).waitFor();
      ok('clicking the pop-up opens the message');
      // mark all read
      const unread = () => p.locator('.row.unread').count(),
        had = await unread();
      assert.ok(had >= 3);
      await shot('15-markall');
      await p.click('#markAll');
      await toasted('marked as read');
      await p.waitForFunction(() => !document.querySelector('.row.unread'));
      assert.equal(await p.locator('#markAll').isVisible(), false);
      await p.locator('.toast', { hasText: 'marked as read' }).last().locator('button').click();
      await p.waitForFunction((n) => document.querySelectorAll('.row.unread').length === n, had);
      await p.locator('#markAll').waitFor();
      ok('mark all read, and undo');
      // folders and rules
      await p.click('.sidehead button');
      await p.fill('#promptInput', 'Invoices');
      await p.click('#promptOk');
      await p.locator('.folder', { hasText: 'Invoices' }).waitFor();
      await row('Question about').click({ button: 'right' });
      await menu('Make a rule').click();
      await p.selectOption('#ruleForm [name=field]', 'subject');
      await p.fill('#ruleForm [name=text]', 'invoice');
      await p.selectOption('#ruleForm [name=target]', 'Invoices');
      await p.click('#ruleForm .primary');
      await p.locator('#ruleList .person').waitFor();
      await shot('10-rules');
      await p.click('#runRules');
      await toasted('sorted');
      await p.click('#rulesDialog [data-close]');
      srv.deliver('New invoice 88');
      await p.locator('.folder', { hasText: 'Invoices' }).click();
      await row('New invoice 88').waitFor({ timeout: 10000 });
      await row('Question about').waitFor();
      await p.locator('.folder', { hasText: 'Invoices' }).click({ button: 'right' });
      await menu('Rename').click();
      await p.fill('#promptInput', 'Billing');
      await p.click('#promptOk');
      await p.locator('.folder', { hasText: 'Billing' }).waitFor();
      await row('New invoice 88').waitFor();
      assert.equal(await p.evaluate(() => state.settings.rules[0].target), 'Billing');
      ok('folders and rules, and rules follow a renamed folder');
      // search and sorting
      await p.fill('#search', 'invoice');
      await p.click('#scope');
      await p.locator('.row em', { hasText: 'Billing' }).first().waitFor();
      await p.click('#openAdv');
      await p.fill('#advForm [name=from]', 'jos');
      await p.fill('#search', '');
      await p.check('#advForm [name=files]');
      await p.check('#advForm [name=everywhere]');
      await shot('11-search');
      await p.click('#advForm .primary');
      await row('Presupuesto').waitFor();
      assert.equal(await p.locator('.row').count(), 1);
      ok('search all folders and detailed search');
      await p.locator('.folder', { hasText: 'Inbox' }).first().click();
      await p.selectOption('#sort', 'oldest');
      await p.locator('.row').first().filter({ hasText: 'Older notice 60' }).waitFor();
      ok('sorting');
      // contacts and groups
      await p.click('#openContacts');
      await p.fill('#contactForm [name=name]', 'Mia Tan');
      await p.fill('#contactForm [name=address]', 'mia@outside.test');
      await p.click('#contactSave');
      await p.fill('#contactSearch', '@outside');
      await p.locator('#contactList .person', { hasText: 'Mia Tan' }).waitFor();
      const outside = await p.locator('#contactList .person').count();
      assert.ok(outside >= 2);
      for (const c of await p.locator('#contactList input').all()) await c.check();
      await p.click('#contactGroup');
      await p.fill('#promptInput', 'Partners');
      await p.click('#promptOk');
      await p.fill('#contactSearch', '');
      await p.locator('#contactList', { hasText: 'Partners' }).waitFor();
      await shot('12-contacts');
      await p.click('#contactsDialog [data-close]');
      await p.keyboard.press('c');
      await p.locator('.composer [data-f=to] input').pressSequentially('partn');
      await p.locator('.suggest button', { hasText: `group of ${outside}` }).waitFor();
      await p.keyboard.press('Enter');
      assert.equal(await p.locator('.composer [data-f=to] .chip').count(), outside);
      await p.click('.composer [data-a=discard]');
      ok('contacts and groups');
      // save as
      await p.selectOption('#sort', 'newest');
      await row('Product news').click();
      await body.locator('h1').waitFor();
      const out = path.join(data, 'm.pdf');
      await app.evaluate(({ dialog }, f) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: f });
      }, out);
      await p.click('#reader [data-r=more]');
      await menu('Save as PDF').click();
      await toasted('PDF saved');
      assert.equal(fs.readFileSync(out).subarray(0, 5).toString(), '%PDF-');
      const eml = path.join(data, 'm.eml');
      await app.evaluate(({ dialog }, f) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: f });
      }, eml);
      await p.click('#reader [data-r=more]');
      await menu('Save as email file').click();
      await toasted('Message saved');
      assert.match(fs.readFileSync(eml, 'latin1'), /Subject: Product news/);
      ok('saves as PDF and email file');
      // layout
      await p.click('#openSettings');
      await p.selectOption('#settingsForm [name=pane]', 'bottom');
      await p.selectOption('#settingsForm [name=density]', 'compact');
      await shot('13-settings');
      await p.click('#settingsForm .primary');
      await p.locator('#app.bottom.compact').waitFor();
      await p.waitForTimeout(500);
      await shot('14-bottom');
      ok('layout settings');
    }
  } catch (e) {
    console.log(`FAILED ${step}\n${e.message}`);
    await shot('failed').catch(() => {});
    process.exitCode = 1;
  }
  const closed = await Promise.race([
    app.close().then(
      () => true,
      () => true,
    ),
    new Promise((r) => setTimeout(r, 12000)),
  ]);
  if (!closed) {
    console.log('FAILED app did not close');
    process.exitCode = 1;
    app.process().kill();
  }
  await srv.stop();
  try {
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch {}
  process.exit();
})();
