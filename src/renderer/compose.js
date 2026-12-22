'use strict';
const composers = new Set();
const validEmail = (s) => /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(s);
const MAX_BYTES = 14.5 * 1024 * 1024; // server limit is 20 MB after base64

function parseRecipients(text) {
  return text
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const m = s.match(/^"?([^"<]*)"?\s*<([^>]+)>$/);
      return m ? { name: m[1].trim(), address: m[2].trim() } : { name: '', address: s };
    });
}

class Composer {
  constructor(d = {}) {
    this.draftUid = d.draftUid || null;
    this.replyRef = d.replyRef || null;
    this.inReplyTo = d.inReplyTo;
    this.references = d.references;
    this.files = d.files || [];
    this.important = !!d.important;
    this.forward = !!d.forward;
    this.people = { to: [...(d.to || [])], cc: [...(d.cc || [])], bcc: [...(d.bcc || [])] };
    const el = (this.el = document.createElement('section'));
    el.className = 'composer';
    el.setAttribute('aria-label', 'New message');
    el.innerHTML = `
      <div class="chead"><b></b><button class="icon" data-a="min" title="Minimise">${icon('minimise')}</button><button class="icon" data-a="big" title="Full size">${icon('expand')}</button><button class="icon" data-a="close" title="Save draft and close">${icon('close')}</button></div>
      <div class="field"><span>To</span><div class="chips" data-f="to"><input aria-label="To" spellcheck="false"></div><button class="textbtn" data-a="cc">Cc/Bcc</button></div>
      <div class="field" data-cc hidden><span>Cc</span><div class="chips" data-f="cc"><input aria-label="Cc" spellcheck="false"></div></div>
      <div class="field" data-cc hidden><span>Bcc</span><div class="chips" data-f="bcc"><input aria-label="Bcc" spellcheck="false"></div></div>
      <div class="field"><span>Subject</span><input class="subject" aria-label="Subject"></div>
      <div class="files" hidden></div>
      <div class="editor" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Message body"></div>
      <div class="cfoot"><button class="primary" data-a="send" title="Send (Ctrl+Enter)">Send</button><button class="icon" data-a="later" title="Send later">${icon('clock')}</button>
        <button class="icon" data-a="attach" title="Attach files">${icon('clip')}</button><button class="icon" data-a="image" title="Insert picture">${icon('image')}</button><button class="icon" data-a="text" title="Text colour and size">${icon('text')}</button>
        ${[
          ['bold', 'Bold'],
          ['italic', 'Italic'],
          ['underline', 'Underline'],
          ['bullets', 'Bulleted list'],
          ['numbers', 'Numbered list'],
          ['link', 'Add link'],
          ['clear', 'Clear formatting'],
        ]
          .map(([c, t]) => `<button class="icon" data-c="${c}" title="${t}">${icon(c)}</button>`)
          .join('')}
        <span class="state" aria-live="polite"></span><button class="icon" data-a="options" title="More options">${icon('more')}</button><button class="icon" data-a="discard" title="Discard draft">${icon('trash')}</button></div>
      <input type="file" multiple hidden><input type="file" class="pics" accept="image/*" multiple hidden>`;
    this.$ = (s) => el.querySelector(s);
    this.subject = this.$('.subject');
    this.editor = this.$('.editor');
    this.state = this.$('.state');
    this.subject.value = d.subject || '';
    this.editor.innerHTML = cleanHtml(d.html || '');
    for (const f of ['to', 'cc', 'bcc']) this.setupChips(f);
    if (this.people.cc.length || this.people.bcc.length) this.showCc();
    this.renderFiles();
    this.title();
    this.dirty = !!d.dirty;

    el.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.a) this.action(b.dataset.a, b);
      else if (b.dataset.c) this.format(b.dataset.c);
    });
    this.$('.chead').addEventListener('dblclick', (e) => {
      if (!e.target.closest('button')) this.action('big');
    });
    this.$('.cfoot').addEventListener('mousedown', (e) => {
      if (e.target.closest('[data-c], [data-a=text], [data-a=image]')) e.preventDefault();
    }); // don't lose the text selection
    this.subject.addEventListener('input', () => {
      this.title();
      this.touch();
    });
    this.editor.addEventListener('input', () => this.touch());
    this.editor.addEventListener('paste', (e) => {
      const items = [...e.clipboardData.files];
      e.preventDefault();
      const html = e.clipboardData.getData('text/html');
      if (html) document.execCommand('insertHTML', false, cleanHtml(html));
      else if (items.length && items.every((f) => f.type.startsWith('image/'))) this.addPictures(items);
      else if (items.length) this.addFiles(items);
      else document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
    });
    this.$('input[type=file]').addEventListener('change', (e) => {
      this.addFiles([...e.target.files]);
      e.target.value = '';
    });
    this.$('.pics').addEventListener('change', (e) => {
      this.addPictures([...e.target.files]);
      e.target.value = '';
    });
    el.addEventListener('dragover', (e) => {
      if (e.dataTransfer.types.includes('Files')) {
        e.preventDefault();
        el.classList.add('dropping');
      }
    });
    el.addEventListener('dragleave', () => el.classList.remove('dropping'));
    el.addEventListener('drop', (e) => {
      el.classList.remove('dropping');
      if (e.dataTransfer.files.length) {
        e.preventDefault();
        this.addFiles([...e.dataTransfer.files]);
      }
    });
    el.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.key === 'Enter') {
        e.preventDefault();
        this.action('send');
      }
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        this.action('close');
      }
    });
    document.getElementById('composers').prepend(el);
    composers.add(this);
    if (composers.size > 1) for (const c of composers) if (c !== this) c.el.classList.add('small');
    if (!this.people.to.length) this.$('[data-f=to] input').focus();
    else {
      this.editor.focus();
      getSelection().collapse(this.editor.firstElementChild || this.editor, 0);
      this.editor.scrollTop = 0;
    }
  }

  title() {
    this.$('.chead b').textContent =
      `${this.important ? 'Important: ' : ''}${this.subject.value.trim() || 'New message'}`;
  }
  showCc() {
    this.el.querySelectorAll('[data-cc]').forEach((x) => {
      x.hidden = false;
    });
    this.$('[data-a=cc]').hidden = true;
  }

  setupChips(f) {
    const box = this.$(`[data-f=${f}]`),
      input = box.querySelector('input');
    let menu = null,
      at = 0,
      hits = [];
    const shut = () => {
      if (menu) menu.remove();
      menu = null;
      hits = [];
    };
    const render = () => {
      box.querySelectorAll('.chip').forEach((c) => c.remove());
      this.people[f].forEach((p, i) => {
        const c = document.createElement('span');
        c.className = `chip${validEmail(p.address) ? '' : ' bad'}`;
        c.title = p.address;
        c.innerHTML = `<span></span><button type="button" aria-label="Remove">${icon('close')}</button>`;
        c.firstChild.textContent = p.name || p.address;
        c.lastChild.onclick = (e) => {
          e.stopPropagation();
          this.people[f].splice(i, 1);
          render();
          this.touch();
        };
        input.before(c);
      });
    };
    const add = (list) => {
      for (const p of list)
        if (!this.people[f].some((x) => x.address.toLowerCase() === p.address.toLowerCase()))
          this.people[f].push(p);
      input.value = '';
      shut();
      render();
      this.touch();
      box.scrollTop = box.scrollHeight;
    };
    this[`commit_${f}`] = () => {
      if (input.value.trim()) add(parseRecipients(input.value));
    };
    const draw = () => {
      [...menu.children].forEach((b, i) => b.classList.toggle('on', i === at));
    };
    input.addEventListener('input', () => {
      if (/[,;]\s*$/.test(input.value)) return this[`commit_${f}`]();
      shut();
      hits = findContacts(input.value, this.people[f]);
      if (!hits.length) return;
      at = 0;
      menu = document.createElement('div');
      menu.className = 'suggest';
      hits.forEach((h) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = h.members
          ? `${h.name}  (group of ${h.members.length})`
          : h.name
            ? `${h.name}  ${h.address}`
            : h.address;
        b.onmousedown = (e) => {
          e.preventDefault();
          add(h.members || [h]);
        };
        menu.append(b);
      });
      box.parentElement.append(menu);
      draw();
    });
    input.addEventListener('keydown', (e) => {
      if (menu && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        at = (at + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length;
        draw();
      } else if (menu && (e.key === 'Enter' || e.key === 'Tab') && !e.ctrlKey) {
        e.preventDefault();
        add(hits[at].members || [hits[at]]);
      } else if (menu && e.key === 'Escape') {
        e.preventDefault();
        shut();
      } else if (e.key === 'Enter' && !e.ctrlKey) {
        e.preventDefault();
        this[`commit_${f}`]();
      } else if (e.key === 'Backspace' && !input.value && this.people[f].length) {
        this.people[f].pop();
        render();
        this.touch();
      }
    });
    input.addEventListener('paste', (e) => {
      const t = e.clipboardData.getData('text/plain');
      if (/[,;\n]/.test(t)) {
        e.preventDefault();
        add(parseRecipients(t));
      }
    });
    input.addEventListener('blur', () => {
      this[`commit_${f}`]();
      shut();
    });
    render();
  }

  // menu takes the focus, put the selection back
  keepPlace() {
    const sel = getSelection(),
      range = sel.rangeCount && this.editor.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
    return (fn) => () => {
      this.editor.focus();
      if (range) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
      fn();
      this.touch();
    };
  }

  async addPictures(list) {
    this.editor.focus();
    for (const f of list) {
      if (!/^image\/(png|jpe?g|gif|webp|bmp)$/.test(f.type)) {
        toast(`${f.name} is not a picture that email can show.`);
        continue;
      }
      if (f.size > 5 * 1048576) {
        toast(`${f.name} is over 5 MB. Attach it as a file instead.`);
        continue;
      }
      const url = await new Promise((res) => {
        const r = new FileReader();
        r.onload = () => res(r.result);
        r.readAsDataURL(f);
      });
      this.editor.focus();
      document.execCommand(
        'insertHTML',
        false,
        `<img src="${url}" alt="${esc(f.name)}" style="max-width:100%"><br>`,
      );
    }
    this.touch();
  }

  textMenu(place) {
    const at = this.keepPlace(),
      run = (cmd, v) =>
        at(() => {
          document.execCommand('styleWithCSS', false, true);
          document.execCommand(cmd, false, v);
        });
    showMenu(
      place,
      [
        ['Small', 2],
        ['Normal', 3],
        ['Large', 5],
      ]
        .map(([label, v]) => ({ icon: 'text', label, run: run('fontSize', v) }))
        .concat(
          [
            ['Black', '#1c2321'],
            ['Red', '#c0392b'],
            ['Orange', '#b9650a'],
            ['Green', '#1e7d4f'],
            ['Blue', '#2459a8'],
            ['Purple', '#7a3e9d'],
          ].map(([label, color]) => ({ color, label, run: run('foreColor', color) })),
        ),
    );
  }

  options(place) {
    const at = this.keepPlace(),
      list = state.settings.templates;
    showMenu(place, [
      {
        icon: 'junk',
        label: this.important ? 'Not important' : 'Mark as important',
        run: () => {
          this.important = !this.important;
          this.title();
          this.touch();
        },
      },
      ...list.map((t) => ({
        icon: 'drafts',
        label: `Insert “${t.name}”`,
        run: at(() => document.execCommand('insertHTML', false, cleanHtml(t.html))),
      })),
      {
        icon: 'plus',
        label: 'Save text as template…',
        run: guard(async () => {
          if (!this.editor.innerText.trim()) {
            toast('Write the text first, then save it as a template.');
            return;
          }
          const name = await ask('Save as template', 'Template name', this.subject.value.trim(), 'Save');
          if (!name) return;
          const clone = this.editor.cloneNode(true);
          clone.querySelectorAll('blockquote').forEach((q) => q.remove());
          state.settings = await kir.call('saveSettings', {
            templates: [
              ...state.settings.templates.filter((t) => t.name !== name),
              { name, html: clone.innerHTML },
            ],
          });
          toast(`Template “${name}” saved.`);
        }),
      },
      list.length && {
        icon: 'trash',
        label: 'Delete a template…',
        run: () =>
          showMenu(
            place,
            state.settings.templates.map((t) => ({
              icon: 'trash',
              label: `Delete “${t.name}”`,
              run: guard(async () => {
                state.settings = await kir.call('saveSettings', {
                  templates: state.settings.templates.filter((o) => o.name !== t.name),
                });
                toast('Template deleted.');
              }),
            })),
          ),
      },
    ]);
  }

  laterMenu(place) {
    const day = (n, h) => {
      const d = new Date();
      d.setDate(d.getDate() + n);
      d.setHours(h, 0, 0, 0);
      return d;
    };
    const monday = (8 - new Date().getDay()) % 7 || 7,
      show = (d) => d.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
    const picks = [
      ['In one hour', new Date(Date.now() + 36e5)],
      ['Tomorrow morning', day(1, 8)],
      ['Monday morning', day(monday, 8)],
    ];
    showMenu(place, [
      ...picks.map(([t, d]) => ({
        icon: 'clock',
        label: `${t}, ${show(d)}`,
        run: () => this.send(d.getTime()),
      })),
      {
        icon: 'clock',
        label: 'Pick date and time…',
        run: async () => {
          const d = day(1, 8),
            local = new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
          const v = await ask('Send later', 'Date and time', local, 'Schedule', 'datetime-local');
          if (v) this.send(new Date(v).getTime());
        },
      },
    ]);
  }

  // says "attached" but there's no attachment
  forgotFile() {
    if (this.files.length) return false;
    const c = this.editor.cloneNode(true);
    c.querySelectorAll('blockquote').forEach((q) => q.remove());
    return (
      !this.forward && /\b(attach(ed|ment|ments|ing)?|enclosed|nakalakip|naka-?attach)\b/i.test(c.textContent)
    );
  }

  async format(c) {
    this.editor.focus();
    if (c === 'link') {
      const sel = getSelection(),
        range = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
      let url = await ask('Add link', 'Web address', '', 'Add');
      if (!url) return;
      if (!/^(https?:|mailto:)/i.test(url)) url = `https://${url}`;
      this.editor.focus();
      if (range) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
      if (sel.isCollapsed)
        document.execCommand('insertHTML', false, cleanHtml(`<a href="${esc(url)}">${esc(url)}</a>`));
      else document.execCommand('createLink', false, url);
    } else
      document.execCommand(
        { bullets: 'insertUnorderedList', numbers: 'insertOrderedList', clear: 'removeFormat' }[c] || c,
      );
    this.touch();
  }

  async addFiles(list) {
    let total = this.files.reduce((n, f) => n + f.data.length, 0);
    for (const f of list) {
      total += f.size;
      if (total > MAX_BYTES) {
        toast(`${f.name} was not added. The mail server accepts about 14 MB of files per message.`);
        break;
      }
      try {
        this.files.push({ name: f.name, type: f.type, data: new Uint8Array(await f.arrayBuffer()) });
      } catch {
        toast(`${f.name} could not be read. Folders can't be attached.`);
      }
    }
    this.renderFiles();
    this.touch();
  }

  renderFiles() {
    const box = this.$('.files');
    box.hidden = !this.files.length;
    box.replaceChildren();
    this.files.forEach((f, i) => {
      const x = document.createElement('div');
      x.className = 'file';
      x.innerHTML = `<span class="name"></span><small>${size(f.data.length)}</small><button class="icon" type="button" aria-label="Remove attachment">${icon('close')}</button>`;
      x.firstChild.textContent = f.name;
      x.lastChild.onclick = (e) => {
        e.stopPropagation();
        this.files.splice(i, 1);
        this.renderFiles();
        this.touch();
      };
      box.append(x);
    });
  }

  data() {
    return {
      ...this.people,
      subject: this.subject.value.trim(),
      html: `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px">${this.editor.innerHTML}</div>`,
      text: this.editor.innerText,
      attachments: this.files,
      important: this.important,
      inReplyTo: this.inReplyTo,
      references: this.references,
      replyRef: this.replyRef,
      draftUid: this.draftUid,
    };
  }

  touch() {
    this.dirty = true;
    this.state.textContent = '';
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.save().catch(() => {}), 8000);
  }

  // one save at a time, each replaces the previous draft
  save() {
    clearTimeout(this.timer);
    this.saving = (this.saving || Promise.resolve())
      .catch(() => {})
      .then(async () => {
        if (!this.dirty || this.gone) return;
        this.dirty = false;
        this.state.textContent = 'Saving…';
        try {
          this.draftUid = (await kir.call('saveDraft', this.data())).uid;
          this.state.textContent = this.dirty ? '' : 'Draft saved';
        } catch (e) {
          this.dirty = true;
          this.state.textContent = 'Draft not saved';
          throw e;
        }
      });
    return this.saving;
  }

  remove() {
    this.gone = true;
    clearTimeout(this.timer);
    this.el.remove();
    composers.delete(this);
  }

  async action(a, b) {
    if (a === 'later') this.laterMenu(b);
    if (a === 'text') this.textMenu(b);
    if (a === 'options') this.options(b);
    if (a === 'image') this.$('.pics').click();
    if (a === 'min') {
      this.el.classList.remove('big');
      this.el.classList.toggle('small');
    }
    if (a === 'big') {
      this.el.classList.remove('small');
      this.el.classList.toggle('big');
    }
    if (a === 'cc') {
      this.showCc();
      this.$('[data-f=cc] input').focus();
    }
    if (a === 'attach') this.$('input[type=file]').click();
    if (a === 'close') {
      try {
        await this.save();
        if (this.draftUid && !this.gone) toast('Saved in Drafts.');
        this.remove();
      } catch (e) {
        toast(`The draft was not saved, so it stays open. ${e.message}`);
      }
    }
    if (a === 'discard') {
      await (this.saving || Promise.resolve()).catch(() => {});
      const uid = this.draftUid,
        keep = { ...this.data(), files: this.files, dirty: true, draftUid: null };
      this.remove();
      if (uid) kir.call('discardDraft', { uid }).catch((e) => toast(e.message));
      toast('Draft discarded.', 'Undo', () => new Composer(keep));
    }
    if (a === 'send') this.send();
  }

  async send(sendAt) {
    if (this.sending) return;
    ['to', 'cc', 'bcc'].forEach((f) => this[`commit_${f}`]());
    const all = [...this.people.to, ...this.people.cc, ...this.people.bcc];
    const bad = all.find((p) => !validEmail(p.address));
    if (!all.length) {
      toast('Add at least one recipient.');
      return this.$('[data-f=to] input').focus();
    }
    if (bad) return toast(`"${bad.address}" is not a full email address.`);
    if (!this.subject.value.trim() && !(await confirmBox('Send without a subject?', 'Send anyway')))
      return this.subject.focus();
    if (
      this.forgotFile() &&
      !(await confirmBox('You mention an attachment, but no file is attached.', 'Send anyway'))
    )
      return undefined;
    if (sendAt && !(sendAt > Date.now())) return toast('Pick a time in the future.');
    this.sending = true;
    clearTimeout(this.timer);
    await (this.saving || Promise.resolve()).catch(() => {});
    const draft = this.data();
    if (sendAt) {
      try {
        await kir.call('schedule', { draft, sendAt });
        this.remove();
        rememberContacts(all, 5);
        toast(
          `Scheduled for ${new Date(sendAt).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}. Keep KIR Mail open then.`,
          'Open Outbox',
          () => openFolder(OUTBOX.path),
          8000,
        );
      } catch (e) {
        this.sending = false;
        toast(e.message);
      }
      return undefined;
    }
    try {
      const { id } = await kir.call('queueSend', { draft });
      this.remove();
      rememberContacts(all, 5);
      const reopen = () => new Composer({ ...draft, files: draft.attachments, dirty: true });
      outgoing.set(id, reopen);
      const wait = state.settings.undoSeconds;
      const t = toast(
        wait ? `Sending in ${wait}…` : 'Sending…',
        wait ? 'Undo' : null,
        async () => {
          if (await kir.call('undoSend', { id })) {
            clearInterval(tick);
            outgoing.delete(id);
            outgoingToast.delete(id);
            reopen();
          } else toast('Too late to undo. The message is already on its way.');
        },
        180000,
      );
      outgoingToast.set(id, t);
      let left = wait;
      const tick = setInterval(() => {
        left -= 1;
        if (left > 0) {
          t.firstChild.textContent = `Sending in ${left}…`;
          return;
        }
        clearInterval(tick);
        t.firstChild.textContent = 'Sending…';
        const b = t.querySelector('button');
        if (b) b.remove();
      }, 1000);
      if (!wait) clearInterval(tick);
    } catch (e) {
      this.sending = false;
      toast(e.message);
    }
    return undefined;
  }
}

const outgoing = new Map(),
  outgoingToast = new Map();
function sendFinished({ id, ok, error, warnings, queued }) {
  const t = outgoingToast.get(id);
  if (t) t.remove();
  const reopen = outgoing.get(id);
  outgoing.delete(id);
  outgoingToast.delete(id);
  if (!ok) {
    toast(`Not sent. ${error}`, null, null, 15000);
    if (reopen) reopen();
  } else if (queued)
    toast(
      'The server can’t be reached. Your message is in the Outbox and goes out when the server is back.',
      'Open Outbox',
      () => openFolder(OUTBOX.path),
      10000,
    );
  else if (warnings.length) toast(warnings.join(' '), null, null, 15000);
  else toast('Message sent.');
}
