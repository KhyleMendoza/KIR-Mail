'use strict';
const $ = (s) => document.querySelector(s);
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const size = (n) =>
  n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`;
const cleanHtml = (h) =>
  DOMPurify.sanitize(h, {
    FORBID_TAGS: [
      'form',
      'input',
      'button',
      'select',
      'textarea',
      'style',
      'link',
      'meta',
      'base',
      'iframe',
      'object',
      'embed',
      'video',
      'audio',
    ],
    FORBID_ATTR: ['id', 'class', 'srcset'],
  });

// key = folder + uid, since search results can be from different folders
const state = {
  account: null,
  settings: {},
  folders: [],
  outbox: 0,
  folder: null,
  rows: [],
  ordered: [],
  more: false,
  total: 0,
  filter: '',
  query: '',
  adv: null,
  everywhere: false,
  sort: 'newest',
  open: null,
  openRow: null,
  picked: new Set(),
  anchor: null,
  loadId: 0,
  openId: 0,
  changes: 0,
  busy: 0,
  cache: new Map(),
};
const OUTBOX = { path: 'outbox:', name: 'Outbox', role: 'outbox', selectable: true };
// r.folder is where it's stored (tb: for Thunderbird), r.at is where it's shown
const placeOf = (r) => (r && (r.at || r.folder)) || '';
const viewOnly = (r) => !r || r.folder === OUTBOX.path;
const darkNow = matchMedia('(prefers-color-scheme: dark)');
const folderInfo = (p = state.folder) => [...state.folders, OUTBOX].find((f) => f.path === p) || {};
const rowFor = (key) =>
  state.rows.find((r) => r.key === key) ||
  (state.openRow && state.openRow.key === key ? state.openRow : undefined);
const byRole = (role) => state.folders.find((f) => f.role === role);

// helpers
function toast(text, action, fn, ms = 5000) {
  const t = document.createElement('div');
  t.className = 'toast';
  const s = document.createElement('span');
  s.textContent = text;
  t.append(s);
  if (action) {
    const b = document.createElement('button');
    b.textContent = action;
    b.onclick = () => {
      t.remove();
      fn();
    };
    t.append(b);
  }
  $('#toasts').append(t);
  while ($('#toasts').children.length > 3) $('#toasts').firstChild.remove();
  setTimeout(() => t.remove(), ms);
  return t;
}
const guard =
  (fn) =>
  async (...a) => {
    try {
      return await fn(...a);
    } catch (e) {
      toast(e.message);
      return undefined;
    }
  };

function promptBox({ title, label, value, ok, type = 'text' }) {
  return new Promise((res) => {
    const d = $('#promptDialog'),
      input = $('#promptInput');
    $('#promptTitle').textContent = title;
    $('#promptLabel').textContent = label || '';
    $('#promptOk').textContent = ok;
    input.type = type;
    input.parentElement.hidden = !label;
    input.value = value || '';
    d.returnValue = '';
    d.onclose = () => res(d.returnValue === 'ok' ? (label ? input.value.trim() : true) : null);
    d.showModal();
    (label ? input : $('#promptOk')).focus();
  });
}
const ask = (title, label, value, ok, type) => promptBox({ title, label, value, ok, type });
const confirmBox = (title, ok) => promptBox({ title, ok });

// place is the button that opened it, or [x, y] for right click
let menuOwner = null;
function closeMenu(refocus) {
  $('#menu').hidden = true;
  if (!menuOwner) return;
  menuOwner.classList.remove('menuopen');
  menuOwner.setAttribute('aria-expanded', 'false');
  if (refocus) menuOwner.focus();
  menuOwner = null;
}
function showMenu(place, items) {
  const m = $('#menu'),
    owner = place instanceof Element ? place : null;
  if (owner && owner === menuOwner && !m.hidden) {
    closeMenu();
    return;
  }
  closeMenu();
  const list = document.createElement('div');
  list.className = 'items';
  for (const i of items.filter(Boolean)) {
    const b = document.createElement('button');
    b.role = 'menuitem';
    b.innerHTML = i.color ? `<i class="swatch" style="background:${i.color}"></i>` : icon(i.icon);
    b.append(i.label);
    b.onclick = () => {
      closeMenu();
      i.run();
    };
    list.append(b);
  }
  m.replaceChildren(list);
  m.className = 'menu';
  m.hidden = false;
  const w = m.offsetWidth,
    h = m.offsetHeight,
    keep = (v, max) => Math.max(8, Math.min(v, max - 8));
  if (owner) {
    const r = owner.getBoundingClientRect(),
      gap = 7,
      below = r.bottom + gap + h <= innerHeight - 8 || r.top < innerHeight - r.bottom;
    const x = keep(r.left + w <= innerWidth - 8 ? r.left : r.right - w, innerWidth - w);
    list.style.maxHeight = `${(below ? innerHeight - r.bottom : r.top) - gap - 18}px`;
    m.style.left = `${x}px`;
    m.style.top = `${below ? r.bottom + gap : r.top - gap - m.offsetHeight}px`;
    m.classList.add(below ? 'under' : 'over');
    m.style.setProperty('--tip', `${r.left + r.width / 2 - x}px`);
    menuOwner = owner;
    owner.classList.add('menuopen');
    owner.setAttribute('aria-expanded', 'true');
  } else {
    m.style.left = `${keep(place[0], innerWidth - w)}px`;
    m.style.top = `${keep(place[1], innerHeight - h)}px`;
  }
  if (list.firstChild) list.firstChild.focus({ preventScroll: true });
}
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#menu') && !(menuOwner && menuOwner.contains(e.target))) closeMenu();
});
addEventListener('resize', () => closeMenu());
$('#menu').addEventListener('keydown', (e) => {
  const all = [...$('#menu').querySelectorAll('button')],
    at = all.indexOf(document.activeElement);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    all[(at + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length].focus();
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    closeMenu(true);
  }
});

function avatar(p) {
  const { text, color } = initials(p);
  return `<span class="avatar" style="background:${color}" aria-hidden="true">${esc(text)}</span>`;
}
const who = (p) => (p ? p.name || p.address : '(unknown)');
const time = (d) => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const midnight = (off = 0) => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + off);
  return d.getTime();
};
function shortDate(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  if (ms >= midnight() && ms < midnight(1)) return time(d);
  if (ms >= midnight(-6) && ms < midnight()) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString(
    [],
    d.getFullYear() === new Date().getFullYear()
      ? { month: 'short', day: 'numeric' }
      : { year: 'numeric', month: 'short', day: 'numeric' },
  );
}
function dayGroup(ms) {
  if (ms >= midnight(1)) return 'Upcoming';
  if (ms >= midnight()) return 'Today';
  if (ms >= midnight(-1)) return 'Yesterday';
  if (ms >= midnight(-6)) return 'Earlier this week';
  return new Date(ms).toLocaleDateString([], { month: 'long', year: 'numeric' });
}

// contacts
const contacts = new Map();
function rememberContacts(list, weight = 1) {
  for (const p of list || []) {
    const k = p.address.toLowerCase(),
      c = contacts.get(k) || { name: '', address: p.address, n: 0 };
    c.n += weight;
    if (p.name && !c.saved) c.name = p.name;
    contacts.set(k, c);
  }
  storeContacts();
}
function storeContacts() {
  try {
    localStorage.setItem(
      'contacts',
      JSON.stringify(
        [...contacts.values()]
          .sort((a, b) => (b.saved ? 1 : 0) - (a.saved ? 1 : 0) || b.n - a.n)
          .slice(0, 3000),
      ),
    );
  } catch {}
}
function findContacts(q, used) {
  q = q.trim().toLowerCase();
  if (!q) return [];
  const groups = (state.settings.groups || []).filter((g) => g.name.toLowerCase().includes(q)).slice(0, 3);
  return [
    ...groups,
    ...[...contacts.values()]
      .filter(
        (c) =>
          (c.address.toLowerCase().includes(q) || c.name.toLowerCase().includes(q)) &&
          !used.some((u) => u.address.toLowerCase() === c.address.toLowerCase()),
      )
      .sort((a, b) => (b.saved ? 1e6 : 0) + b.n - (a.saved ? 1e6 : 0) - a.n)
      .slice(0, 6)
      .map(({ name, address }) => ({ name, address })),
  ];
}

// folders
let folderSig = '';
const loadFolders = async () => {
  state.folders = await kir.call('folders');
  drawFolders();
};
function folderButton(f) {
  const b = document.createElement('button');
  b.className = `folder${f.path === state.folder ? ' on' : ''}`;
  b.title = f.name;
  b.disabled = !f.selectable;
  b.style.paddingLeft = `${10 + (f.depth || 0) * 14}px`;
  if (f.path === state.folder) b.setAttribute('aria-current', 'true');
  const n = f === OUTBOX ? state.outbox : f.role === 'drafts' ? f.total : f.unread;
  b.innerHTML = `${icon(f.role || 'folder')}<span class="label">${esc(f.name)}</span>${n ? `<span class="n">${n}</span>` : ''}`;
  b.onclick = () => openFolder(f.path);
  if (!f.archive && f !== OUTBOX) {
    b.ondragover = (e) => {
      if (e.dataTransfer.types.includes('text/kir')) {
        e.preventDefault();
        b.classList.add('drop');
      }
    };
    b.ondragleave = () => b.classList.remove('drop');
    b.ondrop = (e) => {
      e.preventDefault();
      b.classList.remove('drop');
      moveTo(JSON.parse(e.dataTransfer.getData('text/kir')), f);
    };
    b.oncontextmenu = (e) => {
      e.preventDefault();
      folderMenu(f, [e.clientX, e.clientY]);
    };
  }
  return b;
}
function folderMenu(f, place) {
  const run = (fn) =>
    guard(async () => {
      await fn();
      await loadFolders();
    });
  showMenu(place, [
    { icon: 'read', label: 'Mark all as read', run: () => markAllRead(f) },
    f.role !== 'trash' &&
      f.role !== 'junk' && {
        icon: 'plus',
        label: 'New folder inside',
        run: run(async () => {
          const name = await ask(`New folder in ${f.name}`, 'Folder name', '', 'Create');
          if (name) await kir.call('createFolder', { name, parent: f.path });
        }),
      },
    !f.role && {
      icon: 'pen',
      label: 'Rename',
      run: run(async () => {
        const name = await ask('Rename folder', 'Folder name', f.name, 'Rename');
        if (!name || name === f.name) return;
        const next = await kir.call('renameFolder', { path: f.path, name });
        await fixRules(f.path, next);
        if (state.folder === f.path) await openFolder(next);
      }),
    },
    !f.role && {
      icon: 'trash',
      label: 'Delete folder',
      run: run(async () => {
        if (
          !(await confirmBox(`Delete the folder “${f.name}”? Its messages move to Trash.`, 'Delete folder'))
        )
          return;
        await kir.call('deleteFolder', { path: f.path });
        if (state.folder === f.path) await openFolder(byRole('inbox').path);
      }),
    },
    (f.role === 'trash' || f.role === 'junk') && {
      icon: 'trash',
      label: `Empty ${f.name}`,
      run: () => emptyFolder(f),
    },
  ]);
}
function drawFolders() {
  const sig = JSON.stringify([state.folder, state.outbox, state.folders]);
  if (sig === folderSig) return;
  folderSig = sig;
  const box = $('#folders'),
    top = $('.side').scrollTop;
  box.replaceChildren();
  state.folders.filter((f) => f.role).forEach((f) => box.append(folderButton(f)));
  if (state.outbox || state.folder === OUTBOX.path) box.append(folderButton(OUTBOX));
  const head = document.createElement('div');
  head.className = 'sidehead';
  head.innerHTML = `<span>Folders</span><button class="icon" title="New folder">${icon('plus')}</button>`;
  head.lastChild.onclick = guard(async () => {
    const name = await ask('New folder', 'Folder name', '', 'Create');
    if (name) {
      await kir.call('createFolder', { name });
      await loadFolders();
    }
  });
  box.append(head);
  state.folders.filter((f) => !f.role).forEach((f) => box.append(folderButton(f)));
  $('.side').scrollTop = top;
  $('#markAll').hidden = state.folder === OUTBOX.path || searching() || !folderInfo().unread;
  const inbox = byRole('inbox'),
    n = inbox ? inbox.unread : 0;
  document.title = n ? `(${n}) KIR Mail` : 'KIR Mail';
  if (drawFolders.badge !== n) {
    drawFolders.badge = n;
    kir.call('badge', { count: n, image: n ? badgeImage(n) : null }).catch(() => {});
  }
}
function badgeImage(n) {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d');
  g.fillStyle = '#c62828';
  g.beginPath();
  g.arc(16, 16, 16, 0, 7);
  g.fill();
  g.fillStyle = '#fff';
  g.font = `bold ${n > 99 ? 14 : n > 9 ? 18 : 22}px "Segoe UI"`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(n > 99 ? '99+' : n, 16, 17);
  return c.toDataURL();
}
const emptyFolder = guard(async (f) => {
  if (await kir.call('emptyFolder', { role: f.role })) {
    state.cache.delete(f.path);
    if (f.path === state.folder) {
      closeMessage();
      await loadList();
    }
    await loadFolders();
    toast(`${f.name} emptied.`);
  }
});

// message list
const searching = () => !!(state.query || state.adv);
const plainView = () => !searching() && !state.filter && state.sort === 'newest';
function closeMessage() {
  state.open = null;
  state.openRow = null;
  state.message = null;
  state.openId++;
  drawReader();
}
function openFolder(path) {
  if (path !== state.folder) $('#list').scrollTop = 0;
  Object.assign(state, {
    folder: path,
    filter: '',
    query: '',
    adv: null,
    everywhere: false,
    sort: 'newest',
    anchor: null,
  });
  state.picked.clear();
  $('#search').value = '';
  $('#advForm').reset();
  $('#advPanel').hidden = true;
  $('#sort').value = 'newest';
  const known = state.cache.get(path);
  Object.assign(
    state,
    known ? { ...known, error: null, loading: false } : { rows: [], more: false, total: 0 },
  );
  drawFolders();
  closeMessage();
  if (known) drawList();
  return loadList({ quiet: !!known });
}
const withKeys = (rows, folder) =>
  rows.map((r) => ({ folder, ...r, key: `${r.folder || folder}\n${r.uid}` }));
const outboxRow = (o) => ({
  uid: o.id,
  from: [],
  to: o.to,
  cc: [],
  subject: o.subject,
  date: o.sendAt,
  seen: true,
  attachment: o.files.length > 0,
  item: o,
  preview:
    o.state === 'failed'
      ? `Not sent. ${o.error}`
      : o.state === 'sending'
        ? 'Sending now…'
        : o.error
          ? `Waiting for the server. ${o.error}`
          : `Goes out ${new Date(o.sendAt).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`,
});
async function fetchRows(extra) {
  const { folder } = state;
  if (folder === OUTBOX.path) {
    const l = await kir.call('outboxList');
    return { rows: l.map(outboxRow), more: false, total: l.length };
  }
  const q = { query: state.query || undefined, adv: state.adv || undefined };
  if (state.everywhere && searching()) {
    const rows = await kir.call('searchAll', q);
    return { rows, more: false, total: rows.length };
  }
  return kir.call('list', { folder, filter: state.filter || undefined, sort: state.sort, ...q, ...extra });
}
async function loadList({ quiet } = {}) {
  if (quiet && state.busy) return syncSoon(); // still saving a change, try again after
  const id = ++state.loadId,
    { folder, changes } = state;
  if (!quiet) {
    state.rows = [];
    state.loading = true;
    drawList();
  }
  try {
    const r = await fetchRows({ limit: quiet ? Math.min(1000, Math.max(50, state.rows.length)) : 50 });
    if (id !== state.loadId || folder !== state.folder) return undefined;
    if (changes !== state.changes) return syncSoon(); // stale
    const old = new Map(state.rows.map((x) => [x.key, x.preview]));
    const rows = withKeys(r.rows, folder);
    rows.forEach((x) => {
      x.preview ??= old.get(x.key);
    });
    Object.assign(state, { rows, more: r.more, total: r.total, cursor: r.cursor, error: null });
    for (const k of state.picked) if (!rowFor(k)) state.picked.delete(k);
    remember();
  } catch (e) {
    if (id !== state.loadId || quiet) return undefined;
    state.error = e.message;
  }
  state.loading = false;
  drawList();
  learn(state.rows);
  fillPreviews();
  return undefined;
}
function remember() {
  if (plainView() && state.folder !== OUTBOX.path)
    state.cache.set(state.folder, {
      rows: state.rows,
      more: state.more,
      total: state.total,
      cursor: state.cursor,
    });
}
const loadMore = guard(async () => {
  if (!state.more || state.loadingMore || state.busy) return;
  state.loadingMore = true;
  const id = state.loadId;
  try {
    const r = await fetchRows({ cursor: state.cursor });
    if (id !== state.loadId) return;
    const have = new Set(state.rows.map((x) => x.key)),
      fresh = withKeys(r.rows, state.folder).filter((x) => !have.has(x.key));
    state.rows = [...state.rows, ...fresh];
    state.more = r.more;
    state.cursor = r.cursor;
    remember();
    drawList();
    learn(fresh);
    fillPreviews();
  } finally {
    state.loadingMore = false;
  }
});
const learned = new Set();
function learn(rows) {
  const me = state.account.email.toLowerCase(),
    list = [];
  for (const r of rows) {
    if (learned.has(r.key) || r.item) continue;
    learned.add(r.key);
    list.push(...r.from, ...r.to, ...r.cc);
  }
  if (list.length)
    rememberContacts(
      list.filter((p) => p.address.toLowerCase() !== me && !/no-?reply|mailer-daemon/i.test(p.address)),
    );
}
async function fillPreviews() {
  const groups = Map.groupBy(
    state.rows.filter((r) => r.preview === undefined && !r.asked),
    (r) => r.folder,
  );
  for (const [folder, rows] of groups) {
    rows.forEach((r) => {
      r.asked = true;
    });
    try {
      const p = await kir.call('previews', { folder, uids: rows.map((r) => r.uid) });
      const keys = new Set(rows.map((r) => r.key));
      for (const r of state.rows) if (keys.has(r.key)) r.preview = p[r.uid] || '';
      for (const c of state.cache.values())
        for (const r of c.rows) if (keys.has(r.key)) r.preview = p[r.uid] || '';
      drawList();
    } catch {
      rows.forEach((r) => {
        r.asked = false;
      });
    }
  }
}

const isOutgoing = (r) => ['sent', 'drafts', 'outbox'].includes(folderInfo(placeOf(r)).role);
const drawn = new Map(); // reuse rows that didn't change, avoids flicker
function place(box, want) {
  let at = box.firstChild;
  for (const el of want) {
    if (el === at) at = at.nextSibling;
    else box.insertBefore(el, at);
  }
  while (at) {
    const next = at.nextSibling;
    at.remove();
    at = next;
  }
}
function drawList() {
  const box = $('#list'),
    f = folderInfo();
  $('#folderTitle').textContent = searching()
    ? state.everywhere
      ? 'Results in all folders'
      : `Results in ${f.name}`
    : f.name || '';
  $('#folderCount').textContent = state.loading
    ? ''
    : `${state.total} ${state.total === 1 ? 'message' : 'messages'}`;
  document.querySelectorAll('[data-filter]').forEach((b) => {
    b.classList.toggle('on', b.dataset.filter === state.filter);
    b.setAttribute('aria-pressed', b.dataset.filter === state.filter);
  });
  const outbox = state.folder === OUTBOX.path,
    wide = state.everywhere && searching();
  $('.filters').hidden = outbox || wide;
  $('#sort').hidden = outbox || wide;
  $('#scope').hidden = !searching() || outbox;
  $('#scope').textContent = state.everywhere ? `Search only ${f.name}` : 'Search all folders';
  $('#emptyFolder').hidden = !((f.role === 'trash' || f.role === 'junk') && !wide && state.rows.length);
  $('#emptyFolder').textContent = `Empty ${f.name}`;
  $('#markAll').hidden = outbox || searching() || !f.unread;
  drawBulk();
  watchMore.disconnect();
  if (!state.rows.length) {
    drawn.clear();
    box.replaceChildren(emptyNote(f));
    return;
  }
  const dated = state.sort === 'newest' || state.sort === 'oldest';
  const ordered =
    state.sort === 'newest'
      ? [...state.rows].sort((a, b) => (outbox ? a.date - b.date : b.date - a.date))
      : state.rows;
  state.ordered = ordered;
  const want = [],
    keep = new Set();
  let day;
  for (const r of ordered) {
    const g = dated && dayGroup(r.date);
    if (g && g !== day) {
      day = g;
      const k = `day:${g}`;
      let h = drawn.get(k);
      if (!h || keep.has(k)) {
        h = { el: document.createElement('div') };
        h.el.className = 'day';
        h.el.textContent = g;
        drawn.set(k, h);
      }
      keep.add(k);
      want.push(h.el);
    }
    const sel = state.picked.has(r.key) || (!state.picked.size && state.open === r.key);
    const sig = JSON.stringify([
      r.seen,
      r.flagged,
      r.answered,
      r.preview,
      r.subject,
      r.attachment,
      r.date,
      sel,
      wide,
      shortDate(r.date),
      r.item && r.item.state,
    ]);
    let d = drawn.get(r.key);
    if (!d || d.sig !== sig) {
      d = { el: drawRow(r, sel, wide), sig };
      drawn.set(r.key, d);
    }
    keep.add(r.key);
    want.push(d.el);
  }
  for (const k of drawn.keys()) if (!keep.has(k)) drawn.delete(k);
  if (state.more) {
    const m = document.createElement('div');
    m.className = 'more';
    m.textContent = 'Loading more…';
    want.push(m);
  }
  place(box, want);
  if (state.more) watchMore.observe(box.lastChild);
}
function emptyNote(f) {
  const e = document.createElement('div');
  e.className = 'empty';
  const pet = state.loading
    ? ''
    : petSvg({
        mood:
          state.error || searching()
            ? 'puzzled'
            : state.filter || f.role === 'trash' || f.role === 'junk'
              ? 'sleep'
              : 'happy',
      });
  if (state.loading) e.textContent = searching() ? 'Searching…' : 'Loading messages…';
  else if (state.error) {
    e.innerHTML = `<b>This folder could not be loaded</b><span>${esc(state.error)}</span><button>Try again</button>`;
    e.lastChild.onclick = () => loadList();
  } else if (searching()) {
    e.innerHTML = `<b>Nothing found${state.query ? ` for “${esc(state.query)}”` : ''}</b>${state.everywhere ? '' : `<span>Only ${esc(f.name)} was searched.</span><button>Search all folders</button>`}`;
    if (!state.everywhere) e.lastChild.onclick = () => $('#scope').click();
  } else if (state.filter)
    e.innerHTML = `<b>${{ unread: 'No unread messages', starred: 'No starred messages', files: 'No messages with files' }[state.filter]}</b>`;
  else e.innerHTML = `<b>${esc(f.name || 'This folder')} is empty</b>`;
  e.insertAdjacentHTML('afterbegin', pet);
  return e;
}
const watchMore = new IntersectionObserver(
  (e) => {
    if (e.some((x) => x.isIntersecting)) loadMore();
  },
  { root: $('#list'), rootMargin: '300px' },
);

function drawRow(r, sel, wide) {
  const el = document.createElement('div'),
    out = isOutgoing(r),
    p = out ? r.to[0] : r.from[0],
    { key } = r,
    locked = viewOnly(r);
  const name = out ? (r.to.length ? `To: ${r.to.map(who).join(', ')}` : '(no recipient)') : who(p);
  el.className = `row${r.seen ? '' : ' unread'}${sel ? ' on' : ''}${r.item && r.item.state === 'failed' ? ' failed' : ''}`;
  el.dataset.key = key;
  el.setAttribute('role', 'option');
  el.setAttribute('aria-selected', sel);
  el.innerHTML = `${avatar(p)}<span class="who">${esc(name)}</span><span class="when">${esc(shortDate(r.date))}</span>
    <span class="subj">${r.answered ? icon('reply') : ''}<span>${esc(r.subject || '(no subject)')}</span>${r.attachment ? icon('clip') : ''}${r.flagged ? `<i class="starred">${icon('star')}</i>` : ''}${wide ? `<em>${esc(folderInfo(placeOf(r)).name || '')}</em>` : ''}</span><span class="prev">${esc(r.preview || '')}</span>
    ${locked ? '' : `<span class="quick"><button class="icon" data-q="star" tabindex="-1" title="${r.flagged ? 'Remove star' : 'Star'}">${icon('star')}</button><button class="icon" data-q="seen" tabindex="-1" title="${r.seen ? 'Mark as unread' : 'Mark as read'}">${icon(r.seen ? 'unread' : 'read')}</button><button class="icon" data-q="archive" tabindex="-1" title="Archive">${icon('archive')}</button><button class="icon" data-q="del" tabindex="-1" title="Delete">${icon('trash')}</button></span>`}`;
  const chosen = () => (state.picked.has(key) ? [...state.picked] : [key]);
  el.draggable = r.folder !== OUTBOX.path;
  el.ondragstart = (e) => {
    e.dataTransfer.setData('text/kir', JSON.stringify(chosen()));
    e.dataTransfer.effectAllowed = 'copyMove';
  };
  el.onclick = (e) => {
    const now = rowFor(key),
      q = e.target.closest('[data-q]');
    if (!now) return;
    if (q) {
      ({
        star: () => setFlag([key], { flagged: !now.flagged }),
        seen: () => setFlag([key], { seen: !now.seen }),
        del: () => removeMessages([key]),
        archive: () => sendTo([key], 'archive'),
      })[q.dataset.q]();
      return;
    }
    if ((e.ctrlKey || e.shiftKey) && now.folder !== OUTBOX.path) {
      pick(key, e.shiftKey);
      return;
    }
    state.picked.clear();
    openMessage(key);
  };
  el.oncontextmenu = (e) => {
    e.preventDefault();
    const now = rowFor(key);
    if (now && now.folder !== OUTBOX.path) messageMenu(chosen(), now, [e.clientX, e.clientY]);
  };
  return el;
}
function messageMenu(keys, r, place) {
  const junk = folderInfo(placeOf(r)).role === 'junk';
  return showMenu(place, [
    {
      icon: r.seen ? 'unread' : 'read',
      label: r.seen ? 'Mark as unread' : 'Mark as read',
      run: () => setFlag(keys, { seen: !r.seen }),
    },
    {
      icon: 'star',
      label: r.flagged ? 'Remove star' : 'Star',
      run: () => setFlag(keys, { flagged: !r.flagged }),
    },
    { icon: 'archive', label: 'Archive', run: () => sendTo(keys, 'archive') },
    { icon: 'move', label: 'Move to…', run: () => moveMenu(keys, place) },
    {
      icon: junk ? 'inbox' : 'junk',
      label: junk ? 'Not junk' : 'Mark as junk',
      run: () => sendTo(keys, junk ? 'inbox' : 'junk'),
    },
    {
      icon: 'rule',
      label: 'Make a rule from this…',
      run: () => openRules({ field: 'from', text: (r.from[0] || {}).address || '' }),
    },
    { icon: 'trash', label: 'Delete', run: () => removeMessages(keys) },
  ]);
}
function pick(key, range) {
  if (!state.picked.size && state.open && rowFor(state.open)) state.picked.add(state.open);
  if (range && (state.anchor || state.open)) {
    const o = state.ordered.map((r) => r.key),
      a = Math.max(0, o.indexOf(state.anchor || state.open)),
      b = o.indexOf(key);
    o.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((k) => state.picked.add(k));
  } else if (state.picked.has(key)) state.picked.delete(key);
  else state.picked.add(key);
  state.anchor = key;
  drawList();
}
function drawBulk() {
  const b = $('#bulk'),
    n = state.picked.size;
  b.hidden = n < 1;
  if (!n) return;
  const tools = [
    ['read', 'Mark as read'],
    ['unread', 'Mark as unread'],
    ['archive', 'Archive'],
    ['junk', 'Mark as junk'],
    ['move', 'Move'],
    ['trash', 'Delete'],
  ];
  b.innerHTML = `<span class="grow">${n} selected</span>${[...tools, ['close', 'Clear selection']].map(([i, t]) => `<button class="icon" data-b="${i}" title="${t}">${icon(i)}</button>`).join('')}`;
  b.onclick = (e) => {
    const x = e.target.closest('[data-b]');
    if (!x) return;
    const keys = [...state.picked];
    ({
      read: () => setFlag(keys, { seen: true }),
      unread: () => setFlag(keys, { seen: false }),
      archive: () => sendTo(keys, 'archive'),
      junk: () => sendTo(keys, 'junk'),
      move: () => moveMenu(keys, x),
      trash: () => removeMessages(keys),
      close: () => {
        state.picked.clear();
        drawList();
      },
    })[x.dataset.b]();
  };
}

// actions
const count = (n) => (n === 1 ? 'Message' : `${n} messages`);
const groupRows = (keys) => {
  const m = Map.groupBy(
    keys.map(rowFor).filter((r) => r && !viewOnly(r)),
    (r) => `${r.folder}\n${placeOf(r)}`,
  );
  return [...m.values()].map((rows) => ({ rows, folder: rows[0].folder, place: placeOf(rows[0]) }));
};
async function working(fn) {
  state.busy++;
  state.changes++;
  try {
    return await fn();
  } finally {
    state.busy--;
    state.changes++;
  }
}
const markAllRead = guard(async (f) => {
  const { rows } = await kir.call('list', { folder: f.path, filter: 'unread', limit: 2000 }); // for undo
  if (!rows.length) {
    toast(`Everything in ${f.name} is already read.`);
    return;
  }
  const settle = async () => {
    state.cache.delete(f.path);
    await loadFolders();
    if (f.path === state.folder) await loadList({ quiet: true });
    if (state.message) drawBar();
  };
  await working(() => kir.call('markAllRead', { folder: f.path }));
  await settle();
  toast(
    `${count(rows.length)} marked as read.`,
    'Undo',
    guard(async () => {
      await working(async () => {
        for (const [folder, list] of Map.groupBy(rows, (r) => r.folder || f.path))
          await kir.call('flag', { folder, uids: list.map((r) => r.uid), seen: false });
      });
      await settle();
    }),
    8000,
  );
});
const setFlag = guard(async (keys, change) => {
  const groups = groupRows(keys),
    before = [];
  for (const { rows, place } of groups) {
    rows.forEach((r) => {
      before.push([r, { seen: r.seen, flagged: r.flagged }]);
      Object.assign(r, change);
    });
    if (change.seen !== undefined) {
      const f = folderInfo(place),
        n = before.filter(([r, o]) => rows.includes(r) && o.seen !== change.seen).length;
      f.unread = Math.max(0, (f.unread || 0) + (change.seen ? -n : n));
    }
  }
  drawFolders();
  drawList();
  if (keys.includes(state.open)) drawBar();
  try {
    await working(async () => {
      for (const { folder, rows } of groups)
        await kir.call('flag', { folder, uids: rows.map((r) => r.uid), ...change });
    });
  } catch (e) {
    before.forEach(([r, o]) => Object.assign(r, o));
    drawList();
    loadFolders().catch(() => {});
    throw e;
  }
});
function takeOut(keys) {
  const o = state.ordered.map((r) => r.key),
    i = o.indexOf(state.open),
    gone = new Set(keys);
  const next = gone.has(state.open)
    ? (o.slice(i + 1).find((k) => !gone.has(k)) ??
      o
        .slice(0, Math.max(0, i))
        .reverse()
        .find((k) => !gone.has(k)))
    : state.open;
  state.rows = state.rows.filter((r) => !gone.has(r.key));
  state.total = Math.max(0, state.total - keys.length);
  state.picked.clear();
  remember();
  if (next !== state.open) {
    if (next && keys.length === 1) openMessage(next);
    else closeMessage();
  }
  drawList();
}
const relocate = guard(async (keys, method, args, done) => {
  const groups = groupRows(keys);
  if (!groups.length) return;
  const back = [];
  let last;
  takeOut(keys);
  try {
    await working(async () => {
      for (const { folder, rows, place } of groups) {
        const uids = rows.map((r) => r.uid);
        last = await kir.call(method, { folder, uids, ...args });
        if (last.target && last.target !== place) {
          state.cache.delete(last.target);
          back.push({ folder, uids, from: place, to: last.target, messageIds: rows.map((r) => r.messageId) });
        }
      }
    });
    const canUndo =
      back.length && back.every((b) => b.folder.startsWith('tb:') || b.messageIds.every(Boolean));
    toast(
      done(last),
      canUndo ? 'Undo' : null,
      guard(async () => {
        await working(async () => {
          for (const b of back) {
            await kir.call('undoMove', b);
            state.cache.delete(b.from);
            state.cache.delete(b.to);
          }
        });
        await refresh();
      }),
      8000,
    );
  } catch (e) {
    toast(e.message);
    loadList({ quiet: true });
  }
  loadFolders().catch(() => {});
});
async function removeMessages(keys) {
  const rows = keys.map(rowFor).filter(Boolean);
  if (
    rows.some((r) => folderInfo(placeOf(r)).role === 'trash') &&
    !(await confirmBox(
      `Delete ${keys.length === 1 ? 'this message' : `${keys.length} messages`} for good? This can't be undone.`,
      'Delete',
    ))
  )
    return;
  relocate(keys, 'remove', {}, (r) =>
    r.permanent ? `${count(keys.length)} deleted.` : `${count(keys.length)} moved to Trash.`,
  );
}
const sendTo = (keys, role) => {
  const f = byRole(role),
    here = keys.filter((k) => placeOf(rowFor(k)) !== (f && f.path));
  if (here.length)
    relocate(
      here,
      'move',
      { role, target: f && f.path },
      () =>
        ({
          archive: `${count(here.length)} archived.`,
          junk: `${count(here.length)} moved to Junk.`,
          inbox: `${count(here.length)} moved to Inbox.`,
        })[role],
    );
};
function moveTo(keys, f) {
  const here = keys.filter((k) => placeOf(rowFor(k)) !== f.path);
  if (here.length)
    relocate(here, 'move', { target: f.path }, () => `${count(here.length)} moved to ${f.name}.`);
}
const targets = () => state.folders.filter((f) => f.selectable && !f.archive && f.role !== 'drafts');
function moveMenu(keys, place) {
  showMenu(
    place,
    targets()
      .filter((f) => f.path !== state.folder || state.everywhere)
      .map((f) => ({ icon: f.role || 'folder', label: f.name, run: () => moveTo(keys, f) })),
  );
}

// reading
// preload the next and previous message
function fetchNearby(key) {
  clearTimeout(fetchNearby.timer);
  fetchNearby.timer = setTimeout(() => {
    const at = state.ordered.findIndex((r) => r.key === key);
    if (at < 0) return;
    for (const r of [state.ordered[at + 1], state.ordered[at - 1], state.ordered[at + 2]])
      if (r && !r.item && r.size < 2e6)
        kir.call('prefetch', { folder: r.folder, uid: r.uid }).catch(() => {});
  }, 120);
}
async function openMessage(key, given) {
  const row = given || rowFor(key),
    id = ++state.openId;
  if (!row) return;
  if (folderInfo(placeOf(row)).role === 'drafts') {
    editDraft(row);
    return;
  }
  Object.assign(state, { open: key, openRow: row, message: null, original: false });
  if (!given) state.anchor = key;
  drawList();
  const d = drawn.get(key);
  if (d) d.el.scrollIntoView({ block: 'nearest' });
  if (row.item) {
    drawOutboxItem(row.item);
    return;
  }
  // only show loading if it takes a while
  const slow = setTimeout(
    () => {
      if (id === state.openId) drawReader(true);
    },
    $('#reader .bar') ? 180 : 0,
  );
  try {
    const m = await kir.call('read', { folder: row.folder, uid: row.uid });
    if (id !== state.openId) return;
    clearTimeout(slow);
    state.message = m;
    drawReader();
    fetchNearby(key);
    if (!row.seen && !viewOnly(row)) setFlag([key], { seen: true });
    if (!viewOnly(row))
      kir.call('thread', { folder: row.folder, uid: row.uid }).then(
        (t) => {
          if (id === state.openId) drawThread(t);
        },
        () => {},
      );
  } catch (e) {
    clearTimeout(slow);
    if (id === state.openId)
      $('#reader').innerHTML =
        `<div class="empty">${petSvg({ mood: 'puzzled' })}<b>This message could not be opened</b><span>${esc(e.message)}</span></div>`;
  }
}
function drawBar() {
  const old = $('#reader .bar');
  if (!old) return;
  const r = rowFor(state.open) || {},
    a = viewOnly(r);
  const b = (act, ic, label, words) =>
    `<button data-r="${act}" ${words ? '' : 'class="icon"'} title="${label}">${icon(ic)}${words ? `<span>${label}</span>` : ''}</button>`;
  old.innerHTML =
    b('reply', 'reply', 'Reply', 1) +
    b('replyall', 'replyall', 'Reply all', 1) +
    b('forward', 'forward', 'Forward', 1) +
    '<span class="grow"></span>' +
    (a
      ? ''
      : b('star', 'star', r.flagged ? 'Remove star' : 'Star') +
        b('unread', r.seen ? 'unread' : 'read', r.seen ? 'Mark as unread' : 'Mark as read') +
        b('archive', 'archive', 'Archive') +
        b('move', 'move', 'Move to…') +
        b('trash', 'trash', 'Delete')) +
    b('more', 'more', 'More');
  if (r.flagged && !a) old.querySelector('[data-r=star]').classList.add('starred');
}
const people = (l) => l.map((p) => (p.name ? `${p.name} <${p.address}>` : p.address)).join(', ');
const longDate = (ms) =>
  ms
    ? new Date(ms).toLocaleString([], {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : '';
function drawReader(loading) {
  const box = $('#reader'),
    m = state.message;
  if (!state.open) {
    box.innerHTML = `<div class="empty">${petSvg({ mood: state.quiet ? 'sleep' : 'happy' })}<b>Select a message to read it</b><span>Press C to write a new one, or ? to see all shortcuts.</span></div>`;
    return;
  }
  if (loading || !m) {
    box.innerHTML = '<div class="empty">Opening…</div>';
    return;
  }
  const from = m.from[0],
    files = m.attachments.filter((a) => !a.inline),
    ref = { folder: state.openRow.folder, uid: state.openRow.uid };
  const web = m.unsubscribe && /^https:/i.test(m.unsubscribe.url || '') ? m.unsubscribe.url : null;
  box.innerHTML = `<div class="bar"></div><div class="head"><h1>${m.important ? '<span class="tag">Important</span> ' : ''}${esc(m.subject || '(no subject)')}</h1><div class="from">${avatar(from)}<div><div><b>${esc(who(from))}</b> ${from && from.name ? `<span class="addr">${esc(from.address)}</span>` : ''} ${web || (m.unsubscribe && m.unsubscribe.mail) ? '<button class="textbtn unsub">Unsubscribe</button>' : ''}</div><div class="addr">To: ${esc(people(m.to) || '(hidden)')}</div>${m.cc.length ? `<div class="addr">Cc: ${esc(people(m.cc))}</div>` : ''}${m.bcc.length ? `<div class="addr">Bcc: ${esc(people(m.bcc))}</div>` : ''}</div><div class="when">${esc(longDate(m.date))}</div></div></div>
    <div class="notice" hidden><span class="grow">Pictures from the web are hidden, because senders can use them to see when you read a message.</span><button data-i="once">Show pictures</button><button class="textbtn" data-i="always">Always for this sender</button></div>
    <div class="files" ${files.length ? '' : 'hidden'}>${files.map((a) => `<div class="file" data-n="${a.index}">${icon('clip')}<button class="name" title="Open ${esc(a.name)}">${esc(a.name)}</button><small>${size(a.size)}</small><button class="icon save" title="Save">${icon('download')}</button></div>`).join('')}${files.length > 1 ? '<button class="textbtn saveall">Save all</button>' : ''}</div>
    <div class="paper"><iframe sandbox="allow-same-origin" title="Message content"></iframe></div>
    <div class="foot"><button data-r="reply">${icon('reply')}Reply</button><button data-r="forward">${icon('forward')}Forward</button></div><div class="thread" hidden></div>`;
  box.scrollTop = 0;
  drawBar();
  state.pictures = !!(from && state.settings.trusted.includes(from.address.toLowerCase()));
  renderBody(m, $('#reader > .paper'), $('#reader .notice'));
  box.querySelectorAll('.file').forEach((f) => {
    const a = m.attachments[+f.dataset.n],
      one = { ...ref, index: a.index, name: a.name };
    f.querySelector('.name').onclick = guard(() => kir.call('openAttachment', one));
    f.querySelector('.save').onclick = guard(async () => {
      if (await kir.call('saveAttachment', one)) toast(`${a.name} saved.`);
    });
  });
  const all = box.querySelector('.saveall');
  if (all)
    all.onclick = guard(async () => {
      const n = await kir.call('saveAll', {
        ...ref,
        files: files.map(({ index, name }) => ({ index, name })),
      });
      if (n) toast(`${n} files saved.`);
    });
  const un = box.querySelector('.unsub');
  if (un)
    un.onclick = guard(async () => {
      if (!web)
        newMessage({ to: [{ name: '', address: m.unsubscribe.mail.split('?')[0] }], subject: 'unsubscribe' });
      else if (await confirmBox(`Open ${new URL(web).host} in your browser to unsubscribe?`, 'Open page'))
        await kir.call('openLink', { url: web });
    });
  box.querySelectorAll('[data-i]').forEach((b) => {
    b.onclick = guard(async () => {
      state.pictures = true;
      renderBody(m, $('#reader > .paper'), $('#reader .notice'));
      if (b.dataset.i === 'always' && from)
        state.settings = await kir.call('saveSettings', {
          trusted: [...state.settings.trusted, from.address.toLowerCase()],
        });
    });
  });
}
function drawThread(list) {
  const box = $('#reader .thread');
  if (!box || !list.length) return;
  box.hidden = false;
  box.innerHTML = `<h2>${list.length === 1 ? '1 other message' : `${list.length} other messages`} in this conversation</h2>`;
  for (const t of list) {
    const d = document.createElement('details');
    d.innerHTML = `<summary>${avatar(t.from[0])}<b>${esc(who(t.from[0]))}</b><span class="muted grow">${esc(folderInfo(placeOf(t)).name || '')}</span><span class="muted">${esc(longDate(t.date))}</span></summary><div class="paper"><iframe sandbox="allow-same-origin" title="Message content"></iframe></div><button class="textbtn">Open this message</button>`;
    d.ontoggle = guard(async () => {
      if (!d.open || d.done) return;
      d.done = true;
      renderBody(
        await kir.call('read', { folder: t.folder, uid: t.uid }),
        d.querySelector('.paper'),
        null,
        !!t.from[0] && state.settings.trusted.includes(t.from[0].address.toLowerCase()),
      );
    });
    d.lastChild.onclick = () =>
      openMessage(
        `${t.folder}\n${t.uid}`,
        rowFor(`${t.folder}\n${t.uid}`) || { ...t, key: `${t.folder}\n${t.uid}`, to: [], cc: [], seen: true },
      );
    box.append(d);
  }
}
function drawOutboxItem(o) {
  const box = $('#reader');
  box.innerHTML = `<div class="bar"><button data-o="now">${icon('sent')}<span>Send now</span></button><button data-o="edit">${icon('pen')}<span>Edit</span></button><span class="grow"></span><button class="icon" data-o="drop" title="Delete">${icon('trash')}</button></div><div class="head"><h1>${esc(o.subject || '(no subject)')}</h1><div class="addr muted">To: ${esc(people(o.to))}</div></div><div class="notice"><span class="grow">${esc(outboxRow(o).preview)}${o.state === 'waiting' ? ' KIR Mail must be open at that time.' : ''}</span></div><pre class="plaintext"></pre>`;
  box.querySelector('pre').textContent = o.text + (o.files.length ? `\n\nFiles: ${o.files.join(', ')}` : '');
  box.querySelectorAll('[data-o]').forEach((b) => {
    b.onclick = guard(async () => {
      if (b.dataset.o === 'now') {
        const r = await kir.call('outboxSend', { id: o.id });
        if (r) outboxResult(r);
      }
      if (b.dataset.o === 'edit') {
        const d = await kir.call('outboxTake', { id: o.id });
        new Composer({ ...d, files: d.attachments, dirty: true });
      }
      if (b.dataset.o === 'drop') {
        if (!(await confirmBox('Delete this message without sending it?', 'Delete'))) return;
        const d = await kir.call('outboxTake', { id: o.id });
        toast('Message deleted.', 'Undo', () => new Composer({ ...d, files: d.attachments, dirty: true }));
      }
      closeMessage();
      loadList({ quiet: true });
    });
  });
}
const outboxResult = (r) => {
  toast(
    r.ok
      ? [`“${r.subject || '(no subject)'}” was sent.`, ...r.warnings].join(' ')
      : `“${r.subject || '(no subject)'}” was not sent. ${r.error}`,
    r.ok ? null : 'Open Outbox',
    () => openFolder(OUTBOX.path),
    r.ok ? 5000 : 15000,
  );
  if (r.ok) syncSoon();
};

const cleanMail = (h) =>
  DOMPurify.sanitize(h || '', {
    WHOLE_DOCUMENT: true,
    FORBID_TAGS: [
      'form',
      'input',
      'button',
      'select',
      'textarea',
      'link',
      'meta',
      'base',
      'iframe',
      'object',
      'embed',
      'video',
      'audio',
    ],
    ADD_TAGS: ['style'],
  });
const mailCsp = (pictures) =>
  `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:${pictures ? ' http: https:' : ''}; font-src data:">`;
// sanitized and put in a sandboxed iframe, remote images are blocked unless allowed
function renderBody(m, paper, notice, pictures = state.pictures) {
  const frame = paper.querySelector('iframe'),
    html = cleanMail(m.html);
  const dark = darkNow.matches && state.settings.darkMail && !state.original;
  if (notice)
    notice.hidden =
      pictures ||
      !(
        /(?:src|background)\s*=\s*["']?\s*(?:https?:)?\/\//i.test(html) ||
        /url\(\s*["']?\s*(?:https?:)?\/\//i.test(html)
      );
  paper.className = `paper${dark ? ' plain' : ''}`;
  const ink = dark ? ['dark', '#e8edeb', '#5fc2ad', '#3c4643'] : ['light', '#1c2321', '#0d6758', '#d9deda'];
  const head = `${mailCsp(pictures)}<style>html{color-scheme:${ink[0]}}html,body{background:none${dark ? '!important' : ''}}body{margin:0;font:14px/1.5 "Segoe UI",Arial,sans-serif;color:${ink[1]};overflow-wrap:anywhere}body>p:first-child{margin-top:0}img{max-width:100%;height:auto}a{color:${ink[2]}}pre{white-space:pre-wrap}blockquote{margin:8px 0;padding-left:12px;border-left:3px solid ${ink[3]}}</style>${pictures ? '' : '<style>img:not([src^="data:"]){visibility:hidden}</style>'}`;
  frame.onload = () => {
    const d = frame.contentDocument;
    if (!d || !d.body) return;
    const fit = () => {
      const top = $('#reader').scrollTop;
      frame.style.height = '0';
      frame.style.height = `${Math.max(d.documentElement.scrollHeight, d.body.scrollHeight) + (d.documentElement.scrollWidth > frame.clientWidth ? 18 : 2)}px`;
      $('#reader').scrollTop = top;
    };
    if (dark && !m.isPlain) darken(d);
    fit();
    d.querySelectorAll('img').forEach((i) => {
      i.addEventListener('load', fit);
      i.addEventListener('error', fit);
    });
    if (frame.sizer) frame.sizer.disconnect();
    frame.lastWidth = frame.clientWidth;
    frame.sizer = new ResizeObserver(() => {
      if (frame.clientWidth !== frame.lastWidth) {
        frame.lastWidth = frame.clientWidth;
        fit();
      }
    });
    frame.sizer.observe(frame);
    d.querySelectorAll('a[href]').forEach((a) => {
      a.title = a.getAttribute('href');
    });
    d.addEventListener(
      'click',
      guard(async (e) => {
        const a = e.target.closest && e.target.closest('a[href]');
        if (!a) return;
        e.preventDefault();
        const url = a.getAttribute('href').trim();
        if (/^mailto:/i.test(url)) {
          const u = new URL(url);
          newMessage({
            to: parseRecipients(decodeURIComponent(u.pathname)),
            subject: u.searchParams.get('subject') || '',
          });
        } else if (/^(https?|tel):/i.test(url)) await kir.call('openLink', { url });
      }),
    );
    d.addEventListener('keydown', shortcuts);
    d.addEventListener('mousedown', () => closeMenu());
  };
  frame.srcdoc = html.replace(/<head[^>]*>/i, (h) => h + head);
}
// dark mode for html mails: flip light backgrounds and dark text, keep the hue
function darken(d) {
  const parse = (c) => {
    const n = (c.match(/[\d.]+/g) || []).map(Number);
    return n.length < 3 || n[3] === 0 ? null : n;
  };
  const hsl = ([r, g, b]) => {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b),
      min = Math.min(r, g, b),
      l = (max + min) / 2,
      x = max - min;
    if (!x) return [0, 0, l];
    return [
      60 * (max === r ? ((g - b) / x + 6) % 6 : max === g ? (b - r) / x + 2 : (r - g) / x + 4),
      x / (1 - Math.abs(2 * l - 1)),
      l,
    ];
  };
  const css = (h, sat, l) => `hsl(${h.toFixed(0)} ${(sat * 100).toFixed(0)}% ${(l * 100).toFixed(0)}%)`;
  // read everything first, then write
  const work = [...d.body.querySelectorAll('*')].slice(0, 6000).map((el) => {
    const c = d.defaultView.getComputedStyle(el);
    return [
      el,
      parse(c.backgroundColor),
      parse(c.color),
      parseFloat(c.borderTopWidth) || parseFloat(c.borderBottomWidth) ? parse(c.borderBottomColor) : null,
    ];
  });
  for (const [el, bg, ink, line] of work) {
    if (bg) {
      const [h, sat, l] = hsl(bg);
      if (l > 0.45)
        el.style.setProperty(
          'background-color',
          l > 0.97 ? 'transparent' : css(h, Math.min(sat, 0.45), 0.15 + (1 - l) * 0.3),
          'important',
        );
    }
    if (ink) {
      const [h, sat, l] = hsl(ink);
      if (l < 0.62)
        el.style.setProperty(
          'color',
          css(h, Math.min(sat, 0.75), sat < 0.15 ? 0.92 - l * 0.35 : 0.68),
          'important',
        );
    }
    if (line) {
      const [h, sat, l] = hsl(line);
      if (l > 0.45) el.style.setProperty('border-color', css(h, Math.min(sat, 0.3), 0.3), 'important');
    }
  }
}
darkNow.addEventListener('change', () => {
  if (state.message) drawReader();
});
const printable = (m) =>
  cleanMail(m.html)
    .replace(
      /<head[^>]*>/i,
      (h) =>
        `${h}<meta charset="utf-8">${mailCsp(state.pictures)}<style>body{font:13px/1.5 "Segoe UI",Arial,sans-serif;margin:0}img{max-width:100%}pre{white-space:pre-wrap}</style>`,
    )
    .replace(
      /<body[^>]*>/i,
      (b) =>
        `${b}<h2 style="margin:0 0 8px;font:600 18px Segoe UI,Arial">${esc(m.subject || '(no subject)')}</h2><div style="color:#444;border-bottom:1px solid #bbb;padding-bottom:10px;margin-bottom:14px">From: ${esc(people(m.from))}<br>To: ${esc(people(m.to))}${m.cc.length ? `<br>Cc: ${esc(people(m.cc))}` : ''}<br>Date: ${esc(longDate(m.date))}</div>`,
    );
function moreMenu(place) {
  const m = state.message,
    r = state.openRow,
    from = m.from[0],
    ref = { folder: r.folder, uid: r.uid },
    junk = folderInfo(placeOf(r)).role === 'junk';
  showMenu(place, [
    darkNow.matches &&
      state.settings.darkMail && {
        icon: 'palette',
        label: state.original ? 'Show in dark colours' : 'Show original colours',
        run: () => {
          state.original = !state.original;
          renderBody(m, $('#reader > .paper'), $('#reader .notice'));
        },
      },
    { icon: 'print', label: 'Print…', run: guard(() => kir.call('print', { html: printable(m) })) },
    {
      icon: 'drafts',
      label: 'Save as PDF…',
      run: guard(async () => {
        if (await kir.call('print', { html: printable(m), pdf: true, name: m.subject || 'message' }))
          toast('PDF saved.');
      }),
    },
    {
      icon: 'download',
      label: 'Save as email file…',
      run: guard(async () => {
        if (await kir.call('saveMessage', { ...ref, name: m.subject })) toast('Message saved.');
      }),
    },
    from && {
      icon: 'person',
      label: 'Add sender to contacts',
      run: () => {
        saveContact({ ...from });
        toast(`${who(from)} is in your contacts.`);
      },
    },
    !viewOnly(r) &&
      from && {
        icon: 'rule',
        label: 'Make a rule for this sender…',
        run: () => openRules({ field: 'from', text: from.address }),
      },
    !viewOnly(r) && {
      icon: junk ? 'inbox' : 'junk',
      label: junk ? 'Not junk' : 'Mark as junk',
      run: () => sendTo([state.open], junk ? 'inbox' : 'junk'),
    },
    {
      icon: 'code',
      label: 'View message source',
      run: guard(async () => {
        $('#sourceText').textContent = await kir.call('viewSource', ref);
        $('#sourceDialog').showModal();
      }),
    },
  ]);
}

// writing
const signature = () =>
  state.settings.signature
    ? `<br><br><div>${esc(state.settings.signature).replace(/\n/g, '<br>')}</div>`
    : '';
const newMessage = (d = {}) => new Composer({ html: signature() && `<div><br></div>${signature()}`, ...d });
const prefix = (p, s) => (new RegExp(`^${p}:`, 'i').test(s) ? s : `${p}: ${s}`);
const respond = guard(async (kind) => {
  const m = state.message;
  if (!m) return;
  const ref = { folder: state.openRow.folder, uid: state.openRow.uid },
    me = state.account.email.toLowerCase(),
    when = m.date ? new Date(m.date).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '';
  const quoted = cleanHtml(m.html || '');
  if (kind === 'forward') {
    const files = [];
    for (const a of m.attachments.filter((x) => !x.inline))
      files.push({
        name: a.name,
        type: a.type,
        data: await kir.call('attachmentData', { ...ref, index: a.index }),
      });
    return new Composer({
      forward: true,
      subject: prefix('Fwd', m.subject),
      files,
      references: [...m.references, m.messageId].filter(Boolean),
      html: `<div><br></div>${signature()}<br><div>---------- Forwarded message ----------<br>From: ${esc(people(m.from))}<br>Date: ${esc(when)}<br>Subject: ${esc(m.subject)}<br>To: ${esc(people(m.to))}</div><br>${quoted}`,
    });
  }
  const mine = m.from[0] && m.from[0].address.toLowerCase() === me;
  const to = mine ? m.to : m.replyTo.length ? m.replyTo : m.from;
  const skip = new Set([me, ...to.map((p) => p.address.toLowerCase())]);
  const others =
    kind === 'replyall'
      ? [...(mine ? [] : m.to), ...m.cc].filter((p) => {
          const k = p.address.toLowerCase();
          if (skip.has(k)) return false;
          skip.add(k);
          return true;
        })
      : [];
  return new Composer({
    to,
    cc: others,
    subject: prefix('Re', m.subject),
    inReplyTo: m.messageId,
    references: [...m.references, m.messageId].filter(Boolean),
    replyRef: ref.folder.startsWith('tb:') ? null : ref,
    html: `<div><br></div>${signature()}<br><div>On ${esc(when)}, ${esc(who(m.from[0]))} wrote:</div><blockquote>${quoted}</blockquote>`,
  });
});
const editDraft = guard(async (row) => {
  const { uid } = row;
  const open = [...composers].find((c) => c.draftUid === uid);
  if (open) {
    open.el.classList.remove('small');
    return open.editor.focus();
  }
  const ref = { folder: row.folder, uid },
    m = await kir.call('read', ref),
    files = [];
  for (const a of m.attachments.filter((x) => !x.inline))
    files.push({
      name: a.name,
      type: a.type,
      data: await kir.call('attachmentData', { ...ref, index: a.index }),
    });
  return new Composer({
    to: m.to,
    cc: m.cc,
    bcc: m.bcc,
    subject: m.subject,
    html: m.html,
    files,
    important: m.important,
    draftUid: row.folder.startsWith('tb:') ? null : uid,
    inReplyTo: m.inReplyTo,
    references: m.references,
  });
});
function readerAction(a, el) {
  const r = rowFor(state.open),
    key = state.open;
  if (!r || !state.message) return;
  if (['reply', 'replyall', 'forward'].includes(a)) respond(a);
  else if (a === 'more') moreMenu(el || $('#reader [data-r=more]'));
  else if (a === 'star') setFlag([key], { flagged: !r.flagged });
  else if (a === 'unread') setFlag([key], { seen: !r.seen });
  else if (a === 'trash') removeMessages([key]);
  else if (a === 'archive' || a === 'junk') sendTo([key], a);
  else if (a === 'move') moveMenu([key], el || $('#reader [data-r=move]'));
}

// keyboard shortcuts
const SHORTCUTS = [
  ['C or N', 'New message'],
  ['R', 'Reply'],
  ['A', 'Reply all'],
  ['F', 'Forward'],
  ['J or Down', 'Next message'],
  ['K or Up', 'Previous message'],
  ['E', 'Archive'],
  ['Delete', 'Delete'],
  ['S', 'Star'],
  ['U', 'Mark as read or unread'],
  ['Shift+U', 'Mark all as read'],
  ['!', 'Mark as junk'],
  ['Ctrl+P', 'Print'],
  ['/', 'Search'],
  ['Ctrl+A', 'Select all shown'],
  ['Ctrl+click, Shift+click', 'Select several'],
  ['F5', 'Check for mail'],
  ['Ctrl+Enter', 'Send'],
  ['Esc', 'Close or clear'],
];
function step(n) {
  if (!state.rows.length) return;
  const o = state.ordered,
    i = o.findIndex((r) => r.key === state.open),
    r = o[Math.max(0, Math.min(o.length - 1, i < 0 ? 0 : i + n))];
  if (r && r.key !== state.open) {
    state.picked.clear();
    openMessage(r.key);
  }
}
function shortcuts(e) {
  if ($('#app').hidden || document.querySelector('dialog[open]') || e.target.closest?.('.composer')) return;
  if (e.key === 'Escape') {
    closeMenu();
    $('#advPanel').hidden = true;
    if (e.target.id === 'search') {
      e.target.value = '';
      runSearch();
      e.target.blur();
    } else if (state.picked.size) {
      state.picked.clear();
      drawList();
    }
    return;
  }
  if (e.target.closest?.('input, textarea, select, #menu')) return;
  if (e.ctrlKey && e.key === 'n') {
    e.preventDefault();
    newMessage();
    return;
  }
  if (e.ctrlKey && e.key === 'p') {
    e.preventDefault();
    if (state.message) guard(() => kir.call('print', { html: printable(state.message) }))();
    return;
  }
  if (e.ctrlKey && e.key === 'a' && state.folder !== OUTBOX.path) {
    e.preventDefault();
    state.rows.forEach((r) => state.picked.add(r.key));
    drawList();
    return;
  }
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  const bulk = (one, many) => () => {
    if (state.picked.size) many([...state.picked]);
    else readerAction(one);
  };
  const run = {
    j: () => step(1),
    ArrowDown: () => step(1),
    k: () => step(-1),
    ArrowUp: () => step(-1),
    c: () => newMessage(),
    n: () => newMessage(),
    r: () => readerAction('reply'),
    a: () => readerAction('replyall'),
    f: () => readerAction('forward'),
    s: () => readerAction('star'),
    u: () => readerAction('unread'),
    U: () => {
      if (state.folder !== OUTBOX.path) markAllRead(folderInfo());
    },
    e: bulk('archive', (k) => sendTo(k, 'archive')),
    '!': bulk('junk', (k) => sendTo(k, 'junk')),
    Delete: bulk('trash', removeMessages),
    '/': () => $('#search').focus(),
    '?': () => $('#keysDialog').showModal(),
    F5: refresh,
  }[e.key];
  if (run) {
    e.preventDefault();
    run();
  }
}
document.addEventListener('keydown', shortcuts);

// events
const refresh = guard(async () => {
  await loadFolders();
  await loadList({ quiet: true });
});
let syncTimer;
const syncSoon = (wait = 350) => {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    loadFolders().catch(() => {});
    if (!(state.everywhere && searching())) loadList({ quiet: true });
  }, wait);
};
function runSearch() {
  state.query = $('#search').value.trim();
  if (!searching()) state.everywhere = false;
  state.picked.clear();
  closeMessage();
  loadList();
}
let searchTimer;
$('#search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    if ($('#search').value.trim() !== state.query) runSearch();
  }, 500);
});
$('#search').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    clearTimeout(searchTimer);
    runSearch();
  }
});
document.querySelectorAll('[data-filter]').forEach((b) => {
  b.onclick = () => {
    state.filter = b.dataset.filter;
    state.picked.clear();
    loadList();
  };
});
$('#composeButton').onclick = () => newMessage();
$('#refresh').onclick = refresh;
$('#markAll').onclick = () => markAllRead(folderInfo());
$('#emptyFolder').onclick = () => emptyFolder(folderInfo());
$('#sort').onchange = (e) => {
  state.sort = e.target.value;
  state.picked.clear();
  $('#list').scrollTop = 0;
  loadList();
};
$('#scope').onclick = () => {
  state.everywhere = !state.everywhere;
  state.picked.clear();
  closeMessage();
  loadList();
};
$('#openAdv').onclick = () => {
  $('#advPanel').hidden = !$('#advPanel').hidden;
  if (!$('#advPanel').hidden) $('#advForm').elements.from.focus();
};
$('#advForm').onsubmit = (e) => {
  e.preventDefault();
  const f = e.target.elements,
    adv = {};
  for (const k of ['from', 'to', 'subject', 'since', 'before'])
    if (f[k].value.trim()) adv[k] = f[k].value.trim();
  if (f.files.checked) adv.files = true;
  state.adv = Object.keys(adv).length ? adv : null;
  state.everywhere = f.everywhere.checked;
  $('#advPanel').hidden = true;
  runSearch();
};
$('#advClear').onclick = () => {
  $('#advForm').reset();
  state.adv = null;
  state.everywhere = false;
  $('#advPanel').hidden = true;
  $('#search').value = '';
  runSearch();
};
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#advPanel, #openAdv')) $('#advPanel').hidden = true;
});
$('#openContacts').onclick = () => openContacts();
document.querySelectorAll('dialog [data-close]').forEach((b) => {
  b.onclick = () => b.closest('dialog').close();
});
$('#keysList').innerHTML = SHORTCUTS.map(([k, t]) => `<dt><kbd>${esc(k)}</kbd></dt><dd>${esc(t)}</dd>`).join(
  '',
);
$('#reader').addEventListener('click', (e) => {
  const b = e.target.closest('[data-r]');
  if (b) readerAction(b.dataset.r, b);
});
$('#split').onpointerdown = (e) => {
  const s = e.currentTarget;
  s.setPointerCapture(e.pointerId);
  s.classList.add('drag');
  s.onpointermove = (m) => {
    const w = Math.max(
      260,
      Math.min(innerWidth - 640, m.clientX - $('.listpane').getBoundingClientRect().left),
    );
    if (state.settings.pane === 'bottom') {
      const h = Math.max(
        160,
        Math.min(innerHeight - 260, m.clientY - $('.listpane').getBoundingClientRect().top),
      );
      $('#app').style.setProperty('--listh', `${h}px`);
    } else {
      $('#app').style.setProperty('--listw', `${w}px`);
      localStorage.setItem('listw', w);
    }
  };
  s.onpointerup = () => {
    s.onpointermove = null;
    s.classList.remove('drag');
  };
};
if (localStorage.getItem('listw'))
  $('#app').style.setProperty('--listw', `${localStorage.getItem('listw')}px`);

const quietEnd = (t) => {
  const d = new Date(t),
    day = new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0);
  return `${day > 36e5 ? `${day < 47 * 36e5 ? 'tomorrow' : d.toLocaleDateString([], { weekday: 'long' })} ` : ''}${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
};
function drawQuiet(q) {
  state.quiet = q;
  const off = !state.settings.notify,
    b = $('#openBell'),
    note = $('#quietNote');
  b.innerHTML = icon(q || off ? 'belloff' : 'bell');
  b.classList.toggle('quieted', !!q || off);
  const words = off
    ? 'Notifications are off'
    : !q
      ? ''
      : q.reason === 'hours'
        ? `Quiet hours until ${quietEnd(q.until)}`
        : q.until
          ? `Paused until ${quietEnd(q.until)}`
          : 'Notifications paused';
  b.title = words || 'Notifications';
  note.textContent = words;
  note.hidden = !words;
  if (!state.open) drawReader();
}
const pause = guard(async (how) => {
  const r = await kir.call('pause', { how });
  state.settings = { ...state.settings, pausedUntil: r.settings.pausedUntil, notify: r.settings.notify };
  drawQuiet(r.quiet);
  toast(
    how !== 'resume'
      ? 'Notifications paused. Mail still arrives, and you get one summary afterwards.'
      : r.quiet
        ? 'It is still quiet hours, so nothing pops up yet.'
        : 'Notifications are back on.',
  );
});
$('#openBell').onclick = $('#quietNote').onclick = () => {
  const paused = state.quiet && state.quiet.reason === 'paused',
    on = state.settings.notify;
  showMenu(
    $('#openBell'),
    [
      (paused || !on) && { icon: 'bell', label: 'Turn notifications back on', run: () => pause('resume') },
      on && { icon: 'clock', label: 'Pause for 1 hour', run: () => pause('hour') },
      on && { icon: 'clock', label: 'Pause until tomorrow, 8:00 AM', run: () => pause('tomorrow') },
      on &&
        !(paused && !state.quiet.until) && {
          icon: 'belloff',
          label: 'Pause until I turn it back on',
          run: () => pause('forever'),
        },
      {
        icon: 'settings',
        label: 'Quiet hours and sounds…',
        run: () => {
          $('#openSettings').click();
          $('#notifySet').scrollIntoView();
        },
      },
    ].filter(Boolean),
  );
};
const TOGGLES = [
  'darkMail',
  'showThunderbird',
  'notify',
  'notifyDetails',
  'notifySound',
  'ownPopup',
  'quietHours',
  'quietWeekends',
  'closeToTray',
];
const notifyRows = () => {
  const f = $('#settingsForm').elements;
  document.querySelectorAll('#notifySet .sub').forEach((x) => {
    x.hidden = !f.notify.checked || (x.classList.contains('quiet') && !f.quietHours.checked);
  });
};
$('#notifySet').onchange = notifyRows;
$('#testNotify').onclick = guard(async () => {
  const f = $('#settingsForm').elements;
  await kir.call('testNotification', { sound: f.notifySound.checked, own: f.ownPopup.checked });
  $('#testNote').hidden = f.ownPopup.checked;
});
$('#openSettings').onclick = () => {
  const f = $('#settingsForm');
  $('#accountLine').textContent = `Signed in as ${state.account.email}`;
  f.elements.namedItem('name').value = state.account.name;
  f.elements.signature.value = state.settings.signature;
  f.elements.theme.value = state.settings.theme;
  f.elements.undoSeconds.value = String(state.settings.undoSeconds);
  for (const k of ['density', 'pane']) f.elements[k].value = state.settings[k];
  for (const k of [...TOGGLES, 'startWithWindows']) f.elements[k].checked = state.settings[k];
  f.elements.quietFrom.value = state.settings.quietFrom;
  f.elements.quietTo.value = state.settings.quietTo;
  $('#testNote').hidden = true;
  notifyRows();
  $('#startRow').hidden = !state.packaged;
  $('#settingsDialog').returnValue = '';
  $('#settingsDialog').showModal();
};
$('#settingsDialog').onclose = guard(async () => {
  if ($('#settingsDialog').returnValue !== 'save') return;
  const f = $('#settingsForm').elements;
  state.settings = await kir.call('saveSettings', {
    signature: f.signature.value.trim(),
    theme: f.theme.value,
    undoSeconds: +f.undoSeconds.value,
    density: f.density.value,
    pane: f.pane.value,
    ...Object.fromEntries(TOGGLES.map((k) => [k, f[k].checked])),
    quietFrom: f.quietFrom.value || '18:00',
    quietTo: f.quietTo.value || '08:00',
    ...(state.packaged && f.startWithWindows.checked !== state.settings.startWithWindows
      ? { startWithWindows: f.startWithWindows.checked }
      : {}),
  });
  applyLook();
  drawQuiet(state.quiet);
  if (state.message) drawReader();
  state.cache.clear();
  refresh();
  if (f.namedItem('name').value.trim() !== state.account.name) {
    state.account.name = f.namedItem('name').value.trim();
    await kir.call('setName', { name: state.account.name });
  }
  toast('Settings saved.');
});
$('#signOut').onclick = guard(async () => {
  for (const c of [...composers]) {
    await c.save();
    c.remove();
  }
  $('#settingsDialog').close();
  await kir.call('signOut');
  location.reload();
});

kir.on((name, data) => {
  if (name === 'sendResult') {
    sendFinished(data);
    if (data.ok) syncSoon();
  }
  if (name === 'closing')
    Promise.all([...composers].map((c) => c.save().catch(() => {}))).finally(() => kir.call('readyToClose'));
  if ($('#app').hidden) return;
  if (name === 'changed' && (data.folders || data.folder === state.folder || data.folder === 'INBOX'))
    syncSoon(700);
  if (name === 'status') $('#offline').hidden = data.online;
  if (name === 'openMessage') openFolder(data.folder).then(() => openMessage(`${data.folder}\n${data.uid}`));
  if (name === 'compose') newMessage();
  if (name === 'quiet')
    kir.call('start').then((b) => {
      state.settings = b.settings;
      drawQuiet(b.quiet);
    });
  if (name === 'outbox') {
    state.outbox = data;
    drawFolders();
    if (state.folder === OUTBOX.path) loadList({ quiet: true });
  }
  if (name === 'outboxResult') outboxResult(data);
});

function applyLook() {
  $('#app').classList.toggle('bottom', state.settings.pane === 'bottom');
  $('#app').classList.toggle('compact', state.settings.density === 'compact');
  $('#split').setAttribute('aria-orientation', state.settings.pane === 'bottom' ? 'horizontal' : 'vertical');
}
async function enter(account) {
  state.account = account;
  try {
    JSON.parse(localStorage.getItem('contacts') || '[]').forEach((c) =>
      contacts.set(c.address.toLowerCase(), c),
    );
  } catch {}
  $('#signin').hidden = true;
  $('#app').hidden = false;
  drawReader();
  applyLook();
  state.outbox = (await kir.call('outboxList')).length;
  await loadFolders();
  await openFolder(byRole('inbox').path);
  setInterval(syncSoon, 90000);
}
function showSignIn(boot, error) {
  const f = $('#signinForm').elements,
    a = boot.account || { ...boot.defaults, ...boot.suggested };
  f.namedItem('name').value = a.name || '';
  f.email.value = a.email || '';
  f.user.value = a.user && a.user !== a.email ? a.user : '';
  for (const k of ['imap', 'smtp']) {
    f[`${k}Host`].value = a[k].host;
    f[`${k}Port`].value = a[k].port;
    f[`${k}Tls`].value = a[k].tls;
  }
  $('#signinForm details').open = !a.imap.host || !a.smtp.host;
  $('#rememberRow').hidden = !boot.canRemember;
  $('#signinError').textContent = error || '';
  $('#signinError').hidden = !error;
  $('#signin').hidden = false;
  (a.email ? f.pass : f.namedItem('name')).focus();
}
$('#signinForm').onsubmit = async (e) => {
  e.preventDefault();
  const f = e.target.elements,
    b = $('#signinButton'),
    err = $('#signinError');
  b.disabled = true;
  b.textContent = 'Signing in…';
  err.hidden = true;
  const side = (k) => ({
    host: f[`${k}Host`].value.trim(),
    port: +f[`${k}Port`].value,
    tls: f[`${k}Tls`].value,
  });
  try {
    const account = await kir.call('signIn', {
      email: f.email.value,
      name: f.namedItem('name').value,
      user: f.user.value,
      pass: f.pass.value,
      imap: side('imap'),
      smtp: side('smtp'),
      remember: f.remember.checked,
    });
    f.pass.value = '';
    await enter(account);
  } catch (x) {
    err.textContent = x.message;
    err.hidden = false;
    $('#app').hidden = true;
    $('#signin').hidden = false;
  } finally {
    b.disabled = false;
    b.textContent = 'Sign in';
  }
};
// at Windows startup the network might not be ready yet, keep trying
async function resume(boot) {
  for (;;) {
    try {
      const r = await kir.call('resume');
      if (!r.offline) {
        $('#waiting').hidden = true;
        await enter(r);
        return;
      }
      $('#waitingWhy').textContent = r.offline;
      $('#waiting').hidden = false;
    } catch (e) {
      $('#waiting').hidden = true;
      $('#app').hidden = true;
      showSignIn(boot, e.message);
      return;
    }
    const next = await new Promise((done) => {
      const t = setTimeout(done, 5000);
      $('#tryNow').onclick = () => {
        clearTimeout(t);
        done();
      };
      $('#waitingSignIn').onclick = () => {
        clearTimeout(t);
        done('signin');
      };
    });
    if (next) {
      $('#waiting').hidden = true;
      showSignIn(boot);
      return;
    }
  }
}
(async () => {
  document.querySelectorAll('[data-icon]').forEach((x) => {
    x.innerHTML = icon(x.dataset.icon);
  });
  document.querySelectorAll('[data-pet]').forEach((x) => {
    x.innerHTML = petSvg(x.dataset.pet === 'tile' ? { tile: true, small: true } : { mood: x.dataset.pet });
  });
  const boot = await kir.call('start');
  state.settings = boot.settings;
  state.packaged = boot.packaged;
  drawQuiet(boot.quiet);
  if (!boot.hasPassword) return showSignIn(boot);
  return resume(boot);
})();
