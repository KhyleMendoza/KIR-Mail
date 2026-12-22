'use strict';
const cards = document.querySelector('#cards');
const SHOW_FOR = 12000;

const el = (name, text, tag = 'div') => {
  const x = document.createElement(tag);
  x.className = name;
  if (text) x.textContent = text;
  return x;
};
const resize = () => popup.height(cards.children.length ? cards.offsetHeight : 0);
function remove(card) {
  clearTimeout(card.timer);
  card.remove();
  resize();
}

function mailBody({ from, subject, preview, attachment }) {
  const { text, color } = initials(from);
  const badge = el('avatar', text);
  badge.style.background = color;
  const info = el('text');
  const name = el('from');
  name.append(el('name', (from && (from.name || from.address)) || '(unknown)', 'b'));
  if (from && from.name) name.append(el('addr', from.address, 'span'));
  info.append(name, el('subject', subject || '(no subject)'));
  if (preview) info.append(el('preview', preview));
  if (attachment) {
    const file = el('file');
    file.innerHTML = icon('clip');
    file.append('Has an attachment');
    info.append(file);
  }
  return [badge, info];
}

function listBody({ title, list }) {
  const info = el('text');
  info.append(el('subject', title));
  for (const m of list.slice(0, 3)) {
    const line = el('line');
    line.append(
      el('', (m.from && (m.from.name || m.from.address)) || '(unknown)', 'b'),
      ` ${m.subject || '(no subject)'}`,
    );
    info.append(line);
  }
  if (list.length > 3) info.append(el('preview', `and ${list.length - 3} more`));
  return [info];
}

function plainBody({ title, body }) {
  const info = el('text');
  info.append(el('subject', title), el('preview', body));
  return [info];
}

popup.on((item) => {
  const { id, mail, list, canRead, sound } = item;
  const card = el('card');
  const act = (name) => (e) => {
    e.stopPropagation();
    popup.act(id, name);
    remove(card);
  };

  const head = el('head');
  const logo = new Image();
  logo.src = '../../build/icon.png';
  logo.alt = '';
  const close = el('close', '×', 'button');
  close.title = 'Close';
  close.onclick = (e) => {
    e.stopPropagation();
    remove(card);
  };
  head.append(logo, el('app', 'KIR Mail', 'span'));
  if (item.isMail) head.append(el('tag', 'New email', 'span'));
  const now = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  head.append(el('time', now, 'span'), close);

  const main = el('main');
  main.append(...(mail ? mailBody(mail) : list ? listBody(item) : plainBody(item)));
  card.append(head, main);

  if (item.isMail) {
    const actions = el('actions');
    const open = el('primary', mail ? 'Open email' : 'Open KIR Mail', 'button');
    open.onclick = act('open');
    actions.append(open);
    if (canRead) {
      const read = el('', 'Mark as read', 'button');
      read.onclick = act('read');
      actions.append(read);
    }
    card.append(actions);
  }
  card.onclick = act('open');

  // stays open while the mouse is on it
  const start = () => {
    card.timer = setTimeout(() => remove(card), SHOW_FOR);
  };
  card.onmouseenter = () => clearTimeout(card.timer);
  card.onmouseleave = start;
  start();

  cards.append(card);
  while (cards.children.length > 3) {
    clearTimeout(cards.firstChild.timer);
    cards.firstChild.remove();
  }
  resize();
  if (sound) new Audio(sound).play().catch(() => {});
});
