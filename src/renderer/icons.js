'use strict';
const ICONS = {
  bell: '<path d="M6 17V11a6 6 0 0 1 12 0v6l1.500 1.500h-15zM10 21h4M12 5V3"/>',
  belloff:
    '<path d="M6 17v-6c0-1 .2-2 .7-2.800M9.500 5.500A6 6 0 0 1 18 11v4M16 18.500H4.500L6 17M10 21h4M4 4l16 16"/>',
  outbox: '<path d="M4 14v5h16v-5M12 15V4M7 9l5-5 5 5"/>',
  more: '<path d="M5 12h.1M12 12h.1M19 12h.1" stroke-width="3"/>',
  print: '<path d="M7 9V4h10v5M7 17H4V9h16v8h-3M7 14h10v6H7z"/>',
  person: '<circle cx="12" cy="8" r="4"/><path d="M4 20c1-4 4-6 8-6s7 2 8 6"/>',
  people:
    '<circle cx="9" cy="8" r="3.500"/><path d="M2.500 19c.7-3.500 3-5 6.500-5s5.800 1.500 6.500 5M16 5a3.500 3.500 0 0 1 0 6.500M18 14.500c2 .7 3.100 2.200 3.500 4.500"/>',
  rule: '<path d="M4 5h16l-6 8v6l-4-2v-4z"/>',
  code: '<path d="m8 7-5 5 5 5M16 7l5 5-5 5"/>',
  palette: '<path d="M12 3a9 9 0 0 0 0 18zM12 3a9 9 0 0 1 0 18"/>',
  clock: '<circle cx="12" cy="12" r="8.500"/><path d="M12 7v5l3.500 2"/>',
  image: '<path d="M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.500 9h.1"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  tune: '<path d="M4 7h16M7 12h10M10 17h4"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.3-4L4 9M4 4v5h5M4 13a8 8 0 0 0 14.3 4L20 15M20 20v-5h-5"/>',
  settings:
    '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  pen: '<path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4"/>',
  inbox: '<path d="M4 13 6.5 5h11L20 13v6H4zM4 13h4.5l1.5 3h4l1.5-3H20"/>',
  drafts: '<path d="M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h4"/>',
  sent: '<path d="M21 3 10 14M21 3l-7 18-4-7-7-4z"/>',
  archive: '<path d="M3 4h18v4H3zM5 8v12h14V8M10 12h4"/>',
  junk: '<path d="M12 3 2.5 20h19zM12 10v4M12 17v.5"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>',
  folder: '<path d="M3 6h6l2 2h10v11H3z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  star: '<path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1.1 5.9L12 16.9l-5.3 2.8 1.1-5.9L3.500 9.700l5.900-.8z"/>',
  clip: '<path d="m20 11-8.500 8.500a5 5 0 0 1-7-7L13 4a3.500 3.500 0 0 1 5 5l-8.500 8.500a1.800 1.800 0 0 1-2.500-2.500L15 7"/>',
  reply: '<path d="M10 5 4 11l6 6M4 11h9a7 7 0 0 1 7 7v1"/>',
  replyall: '<path d="M7 5 1.500 11 7 17M13 5l-5.500 6L13 17M7.500 11H15a7 7 0 0 1 7 7v1"/>',
  forward: '<path d="m14 5 6 6-6 6M20 11h-9a7 7 0 0 0-7 7v1"/>',
  move: '<path d="M3 6h6l2 2h10v11H3zM9 13.500h6M12.500 11l2.500 2.500-2.500 2.500"/>',
  unread: '<path d="M3 6h18v13H3zM3 7l9 7 9-7"/>',
  read: '<path d="M3 10v10h18V10l-9-6zM3 10l9 6 9-6"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  expand: '<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>',
  minimise: '<path d="M5 18h14"/>',
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
  bold: '<path d="M7 4h6a4 4 0 0 1 0 8H7zM7 12h7a4 4 0 0 1 0 8H7z"/>',
  italic: '<path d="M10 4h8M6 20h8M14 4l-4 16"/>',
  underline: '<path d="M7 4v7a5 5 0 0 0 10 0V4M6 20h12"/>',
  bullets: '<path d="M9 6h11M9 12h11M9 18h11M4.500 6h.1M4.500 12h.1M4.500 18h.1"/>',
  numbers: '<path d="M10 6h10M10 12h10M10 18h10M4 4.500 5.500 4v5M4 14h2.500L4 18h2.500"/>',
  link: '<path d="M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 6 6l1-1"/>',
  clear: '<path d="M6 5h12M12 5l-2 14M4 4l16 16"/>',
};
const icon = (n) => `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[n] || ''}</svg>`;

// colored circle with the sender's initials
const COLORS = ['#0d6758', '#8a4b1f', '#3d5a98', '#7a3e6d', '#4d6b1e', '#a03a3a', '#2c6e8a', '#6b5b1a'];
function initials(p) {
  const s = (p && (p.name || p.address)) || '?';
  const words = s
    .replace(/[^\p{L}\p{N} ]/gu, ' ')
    .trim()
    .split(/\s+/);
  let h = 0;
  for (const c of (p && p.address) || s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return {
    text: ((words[0] || '?')[0] + (words.length > 1 ? words.at(-1)[0] : '')).toUpperCase(),
    color: COLORS[h % COLORS.length],
  };
}
