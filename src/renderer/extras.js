'use strict';
// contacts, groups and rules dialogs
function saveContact({ name, address }, was) {
  if (was && was.toLowerCase() !== address.toLowerCase()) contacts.delete(was.toLowerCase());
  const k = address.toLowerCase(),
    c = contacts.get(k) || { address, n: 1 };
  contacts.set(k, { ...c, name: (name || '').trim(), address, saved: true });
  storeContacts();
}
const saveGroups = async (groups) => {
  state.settings = await kir.call('saveSettings', { groups });
};

const people_ = { picked: new Set(), query: '' };
function openContacts() {
  people_.picked.clear();
  people_.query = '';
  $('#contactSearch').value = '';
  editContact(null);
  drawContacts();
  $('#contactsDialog').showModal();
  $('#contactSearch').focus();
}
function drawContacts() {
  const q = people_.query.toLowerCase(),
    box = $('#contactList');
  box.replaceChildren();
  const groups = state.settings.groups.filter((g) => g.name.toLowerCase().includes(q));
  for (const g of groups) {
    const d = document.createElement('div');
    d.className = 'person';
    d.innerHTML = `<span class="avatar groupmark">${icon('people')}</span><span class="grow"><b>${esc(g.name)}</b><small>${esc(g.members.map(who).join(', '))}</small></span><button class="icon" data-x="write" title="Write to group">${icon('pen')}</button><button class="icon" data-x="drop" title="Delete group">${icon('trash')}</button>`;
    d.onclick = guard(async (e) => {
      const b = e.target.closest('[data-x]');
      if (!b) return;
      if (b.dataset.x === 'write') {
        $('#contactsDialog').close();
        newMessage({ to: g.members });
      } else {
        await saveGroups(state.settings.groups.filter((x) => x !== g));
        drawContacts();
      }
    });
    box.append(d);
  }
  const list = [...contacts.values()]
    .filter((c) => `${c.name} ${c.address}`.toLowerCase().includes(q))
    .sort((a, b) => who(a).localeCompare(who(b)));
  for (const c of list.slice(0, 400)) {
    const d = document.createElement('div'),
      k = c.address.toLowerCase();
    d.className = 'person';
    d.innerHTML = `<input type="checkbox" aria-label="Select ${esc(who(c))}" ${people_.picked.has(k) ? 'checked' : ''}>${avatar(c)}<button class="grow plain"><b>${esc(who(c))}</b><small>${esc(c.address)}</small></button><button class="icon" data-x="write" title="Write">${icon('pen')}</button><button class="icon" data-x="drop" title="Delete contact">${icon('trash')}</button>`;
    d.querySelector('input').onchange = (e) => {
      if (e.target.checked) people_.picked.add(k);
      else people_.picked.delete(k);
      drawPicked();
    };
    d.querySelector('.plain').onclick = () => editContact(c);
    d.querySelector('[data-x=write]').onclick = () => {
      $('#contactsDialog').close();
      newMessage({ to: [{ name: c.name, address: c.address }] });
    };
    d.querySelector('[data-x=drop]').onclick = () => {
      contacts.delete(k);
      people_.picked.delete(k);
      storeContacts();
      drawContacts();
    };
    box.append(d);
  }
  if (!list.length && !groups.length)
    box.innerHTML = `<div class="empty">${q ? 'No contacts match.' : 'People you write to appear here.'}</div>`;
  drawPicked();
}
const pickedPeople = () =>
  [...people_.picked]
    .map((k) => contacts.get(k))
    .filter(Boolean)
    .map(({ name, address }) => ({ name, address }));
function drawPicked() {
  const n = people_.picked.size;
  $('#contactPicked').hidden = !n;
  $('#contactCount').textContent = `${n} selected`;
}
function editContact(c) {
  const f = $('#contactForm').elements;
  f.namedItem('name').value = c ? c.name : '';
  f.address.value = c ? c.address : '';
  f.address.dataset.was = c ? c.address : '';
  $('#contactSave').textContent = c ? 'Save changes' : 'Add contact';
  $('#contactNew').hidden = !c;
  if (c) f.namedItem('name').focus();
}
$('#contactSearch').oninput = (e) => {
  people_.query = e.target.value.trim();
  drawContacts();
};
$('#contactNew').onclick = () => editContact(null);
$('#contactForm').onsubmit = (e) => {
  e.preventDefault();
  const f = e.target.elements,
    address = f.address.value.trim();
  if (!validEmail(address)) {
    toast('Type a full email address.');
    return;
  }
  saveContact({ name: f.namedItem('name').value, address }, f.address.dataset.was);
  editContact(null);
  drawContacts();
};
$('#contactWrite').onclick = () => {
  const to = pickedPeople();
  $('#contactsDialog').close();
  newMessage({ to });
};
$('#contactGroup').onclick = guard(async () => {
  const members = pickedPeople(),
    name = await ask('Save as group', 'Group name', '', 'Save');
  if (!name) return;
  await saveGroups([...state.settings.groups.filter((g) => g.name !== name), { name, members }]);
  people_.picked.clear();
  drawContacts();
});
const csvCell = (v) => {
  v = String(v || '');
  if (/^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return `"${v.replace(/"/g, '""')}"`;
};
$('#contactExport').onclick = guard(async () => {
  const text = [
    'Name,E-mail Address',
    ...[...contacts.values()].map((c) => `${csvCell(c.name)},${csvCell(c.address)}`),
  ].join('\r\n');
  if (await kir.call('saveText', { name: 'contacts.csv', text })) toast('Contacts exported.');
});
$('#contactImport').onclick = () => $('#contactFile').click();
$('#contactFile').onchange = guard(async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const rows = parseCsv((await file.text()).replace(/^\ufeff/, '')),
    head = (rows.shift() || []).map((h) => h.trim().toLowerCase());
  const mail = head.findIndex((h) => /e-?mail/.test(h) && !/type|label|display/.test(h)),
    full = head.findIndex((h) => h === 'name' || h === 'display name' || h === 'full name'),
    first = head.indexOf('first name'),
    last = head.indexOf('last name');
  if (mail < 0) {
    toast('That file has no email column. Export contacts as CSV and try again.');
    return;
  }
  let n = 0;
  for (const r of rows) {
    const address = (r[mail] || '').trim();
    if (!validEmail(address)) continue;
    saveContact({ name: (full >= 0 && r[full]) || [r[first], r[last]].filter(Boolean).join(' '), address });
    n++;
  }
  drawContacts();
  toast(`${n} ${n === 1 ? 'contact' : 'contacts'} imported.`);
});
function parseCsv(t) {
  const rows = [[]];
  let v = '',
    q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"' && t[i + 1] === '"') {
        v += '"';
        i++;
      } else if (c === '"') q = false;
      else v += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      rows.at(-1).push(v);
      v = '';
    } else if (c === '\n') {
      rows.at(-1).push(v.replace(/\r$/, ''));
      v = '';
      rows.push([]);
    } else v += c;
  }
  rows.at(-1).push(v);
  return rows.filter((r) => r.some(Boolean));
}

// rules
const FIELDS = {
  from: 'the sender',
  to: 'the recipients',
  subject: 'the subject',
  any: 'sender, recipients or subject',
};
const ACTIONS = {
  move: 'move to',
  star: 'add a star',
  read: 'mark as read',
  archive: 'archive it',
  junk: 'move to Junk',
  trash: 'move to Trash',
};
const folderName = (p) => (state.folders.find((f) => f.path === p) || {}).name;
const saveRules = async (rules) => {
  state.settings = await kir.call('saveSettings', { rules });
  drawRules();
};
async function fixRules(from, to) {
  if (state.settings.rules.some((r) => r.target === from))
    state.settings = await kir.call('saveSettings', {
      rules: state.settings.rules.map((r) => (r.target === from ? { ...r, target: to } : r)),
    });
}
function openRules(start = {}) {
  const f = $('#ruleForm').elements;
  f.target.replaceChildren(
    ...state.folders
      .filter((x) => x.selectable && !x.archive && x.role !== 'inbox' && x.role !== 'drafts')
      .map((x) => new Option(x.name, x.path)),
  );
  f.field.value = start.field || 'from';
  f.text.value = start.text || '';
  f.action.value = 'move';
  f.target.hidden = false;
  drawRules();
  if (!$('#rulesDialog').open) $('#rulesDialog').showModal();
  f.text.focus();
}
function drawRules() {
  const box = $('#ruleList');
  box.replaceChildren();
  if (!state.settings.rules.length)
    box.innerHTML =
      '<p class="muted">No rules yet. Rules sort new mail as it arrives while KIR Mail is open, and catch up on unread mail when it starts.</p>';
  state.settings.rules.forEach((r, i) => {
    const d = document.createElement('div');
    d.className = 'person';
    const lost = r.action === 'move' && !folderName(r.target);
    d.innerHTML = `<input type="checkbox" aria-label="Rule is on" ${r.on === false ? '' : 'checked'}><span class="grow">If ${FIELDS[r.field]} contains <b>${esc(r.text)}</b>, ${ACTIONS[r.action]}${r.action === 'move' ? ` <b>${esc(folderName(r.target) || 'a deleted folder')}</b>` : ''}${lost ? '<small class="error">This rule does nothing until its folder exists.</small>' : ''}</span><button class="icon" title="Delete rule">${icon('trash')}</button>`;
    d.firstChild.onchange = guard((e) =>
      saveRules(state.settings.rules.map((x, n) => (n === i ? { ...x, on: e.target.checked } : x))),
    );
    d.lastChild.onclick = guard(() => saveRules(state.settings.rules.filter((_, n) => n !== i)));
    box.append(d);
  });
}
$('#ruleForm').elements.action.onchange = (e) => {
  $('#ruleForm').elements.target.hidden = e.target.value !== 'move';
};
$('#ruleForm').onsubmit = guard(async (e) => {
  e.preventDefault();
  const f = e.target.elements,
    text = f.text.value.trim();
  if (!text) return;
  await saveRules([
    ...state.settings.rules,
    {
      field: f.field.value,
      text,
      action: f.action.value,
      target: f.action.value === 'move' ? f.target.value : undefined,
    },
  ]);
  f.text.value = '';
});
$('#runRules').onclick = guard(async () => {
  const { matched } = await kir.call('runRules');
  state.cache.clear();
  await refresh();
  toast(matched ? `${count(matched)} sorted.` : 'No messages in the Inbox match.');
});
$('#openRulesButton').onclick = () => {
  $('#settingsDialog').close('cancel');
  openRules();
};
$('#openKeys').onclick = () => {
  $('#settingsDialog').close('cancel');
  $('#keysDialog').showModal();
};
