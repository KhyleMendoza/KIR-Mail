'use strict';
// the KIR Mail cat, a fat orange puspin :)
const petSvg = (() => {
  const C = {
    fur: '#ee9d4f',
    body: '#e28c3d',
    light: '#f9c488',
    dark: '#b8642a',
    cream: '#fdebd0',
    ink: '#2b1812',
    eye: '#d8e58a',
    nose: '#a8432f',
    paper: '#fffdf6',
    back: '#e9d9b6',
    fold: '#d3c19c',
    seal: '#c93f2c',
    green: '#0e6f5f',
    deep: '#094c41',
    butter: '#f6d98b',
    sky: '#a9d3d6',
  };
  const line = (d, c, w) =>
    `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
  const shape = (d, c, w = 0) =>
    `<path d="${d}" fill="${c}" stroke="${c}" stroke-width="${w}" stroke-linejoin="round"/>`;
  const oval = (x, y, rx, ry, c) => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${c}"/>`;
  const put = (x, y, s, turn, art) =>
    `<g transform="translate(${x} ${y}) rotate(${turn}) scale(${s})">${art}</g>`;

  // letters drawn as paths so we don't need a font
  const GLYPH = {
    K: ['M0 0V100M58 2L4 58M24 40L62 100', 62],
    I: ['M0 0V100', 0],
    R: ['M0 100V0H28a28 28 0 0 1 0 56H0M30 56L60 100', 60],
    M: ['M0 100V0L38 58L76 0V100', 76],
    A: ['M0 100L34 0L68 100M13 66H55', 68],
    L: ['M0 0V100H48', 48],
  };
  function word(text, cx, cy, h, c, w = 20) {
    let x = 0,
      art = '';
    for (const ch of text) {
      if (ch === ' ') {
        x += 34;
        continue;
      }
      const [d, wide] = GLYPH[ch];
      art += `<g transform="translate(${x} 0)">${line(d, c, w)}</g>`;
      x += wide + w + 16;
    }
    const s = h / 100,
      total = x - w - 16;
    return `<g transform="translate(${cx - (total * s) / 2} ${cy - h / 2}) scale(${s})">${art}</g>`;
  }

  function head({ sleep = false, cap = false, letter = false, look = 0, badge = 'KIR', small = false } = {}) {
    const eye = (x) =>
      sleep
        ? line(`M${x - 28} 10q28 22 56 0`, C.ink, 9)
        : `<circle cx="${x}" cy="10" r="35" fill="${C.eye}"/><circle cx="${x + look}" cy="${12 - look / 2}" r="${look ? 20 : 28}" fill="${C.ink}"/><circle cx="${x + look - 9}" cy="${1 - look / 3}" r="${look ? 7 : 9}" fill="${C.paper}"/>`;
    return `
      ${shape('M-149 8-130-132q3-14 16-8l80 46z', C.fur, 14)}${shape('M149 8l-11-74-22-10 18-14-4-42q-3-14-16-8l-80 46z', C.fur, 14)}
      ${shape('M-114-58l-3-54 42 27z', C.dark, 8)}${shape('M112-54l2-14-14-9 10-26-36 20z', C.dark, 8)}
      ${shape('M-156 14C-156-66-94-106 0-106S156-66 156 14c0 76-68 106-156 106S-156 90-156 14z', C.fur)}
      ${cap ? '' : line('M0-94v32M-34-90l6 24M34-90l-6 24', C.dark, 14)}
      ${line('M-146 22l24 3M-142 48l24-2M146 22l-24 3M142 48l-24-2', C.dark, 12)}
      <g class="pet-eyes">${eye(-72)}${eye(72)}</g>
      ${oval(-21, 58, 32, 25, C.cream)}${oval(21, 58, 32, 25, C.cream)}${oval(0, 70, 27, 19, C.cream)}
      ${letter ? put(0, 118, 1, -6, `${shape('M-92-46h184v112H-92z', C.paper, 8)}${line('M-90-42L0 22 90-42', C.fold, 8)}<circle cy="22" r="15" fill="${C.seal}"/>`) + oval(-20, 60, 30, 21, C.cream) + oval(20, 60, 30, 21, C.cream) : `<path d="M11 65h13l-6 14z" fill="#fff" stroke="${C.ink}" stroke-width="3" stroke-linejoin="round"/>`}
      ${line(letter ? 'M0 46v8M-24 60q14 10 24-6 10 16 24 6' : 'M0 46v9M-30 58q18 18 30-3 12 21 30 3', C.ink, 7)}
      ${shape('M-10 36q10-5 20 0 0 7-10 12-10-5-10-12z', C.nose, 5)}
      ${cap ? `${shape('M-100-76c-10-70 34-98 100-98S110-146 100-76z', C.green)}${shape('M-112-74Q0-108 112-74q4 24-14 24Q0-72-98-50q-18 0-14-24z', C.deep)}${word(badge, 0, badge === 'K' ? -126 : -127, badge === 'K' ? 66 : small ? 58 : 44, C.butter, badge === 'K' ? 26 : 22)}` : ''}`;
  }

  const paw = (x, y, turn = 0) =>
    put(x, y, 1, turn, `${oval(0, 0, 36, 28, C.light)}${line('M-11 8v12M11 8v12', C.dark, 6)}`);
  const sole = (x, y, turn) =>
    put(
      x,
      y,
      1,
      turn,
      `${oval(0, 0, 38, 34, C.light)}${oval(0, 10, 16, 12, C.dark)}<circle cx="-18" cy="-9" r="6.500" fill="${C.dark}"/><circle cy="-17" r="6.500" fill="${C.dark}"/><circle cx="18" cy="-9" r="6.500" fill="${C.dark}"/>`,
    );
  const blob = shape(
    'M256 214c124 0 206 106 206 190 0 72-86 88-206 88S50 476 50 404c0-84 82-190 206-190z',
    C.body,
  );
  const stripes = line('M66 366l32 7M60 402h32M446 366l-32 7M452 402h-32', C.dark, 13);
  const tail = (d, tip) => line(d, C.body, 32) + line(tip, C.dark, 32);

  // inside the envelope
  const stuffed = (look) => `
    ${shape('M62 318V300L226 150q30-24 60 0l164 150v18z', C.back, 16)}
    ${tail('M428 348c66-12 70-88 40-132', 'M468 216l16-32')}
    ${put(256, 218, 1.03, look ? 5 : -4, head({ cap: true, look }))}
    ${line('M52 302q204 58 408 0c18 52 20 118 4 160q-6 20-28 20H76q-22 0-28-20c-16-42-14-108 4-160z', C.back, 7)}${shape('M52 302q204 58 408 0c18 52 20 118 4 160q-6 20-28 20H76q-22 0-28-20c-16-42-14-108 4-160z', C.paper)}
    ${paw(122, 330, -8)}${paw(390, 330, 8)}
    ${word('MAIL', 256, 408, 74, C.green, 23)}
    ${sole(98, 474, -16)}${sole(414, 474, 16)}`;
  const scenes = {
    happy: () => stuffed(0),
    puzzled: () => stuffed(13),
    mail: () => `
      ${tail('M428 462c54 2 58-38 42-70', 'M470 392l14-30')}${blob}${stripes}
      ${oval(256, 424, 116, 62, C.light)}${sole(142, 466, -14)}${sole(370, 466, 14)}
      ${put(256, 208, 1.08, -4, head({ cap: true, letter: true }))}`,
    sleep: () => `
      ${shape('M58 354c-14-92 74-150 198-150s212 58 198 150z', C.body)}${line('M432 268l-28 14M446 302l-30 8', C.dark, 13)}
      ${line('M50 350h412v122q0 14-14 14H64q-14 0-14-14z', C.back, 7)}${shape('M50 350h412v122q0 14-14 14H64q-14 0-14-14z', C.paper)}${line('M50 350h412', C.fold, 9)}
      ${word('KIR MAIL', 232, 431, 54, C.green, 22)}
      ${tail('M418 340c52 6 56 52 42 84', 'M460 424l-16 26')}
      ${put(222, 222, 1.1, -5, head({ sleep: true }))}${paw(142, 350, -4)}${paw(290, 346, 4)}`,
  };

  // close-up for small icons
  const closeUp = (badge) => `
    ${put(256, 284, 1.5, -3, head({ cap: true, badge, small: true }))}
    ${shape('M5 436q251 44 502 0a108 108 0 0 1-103 76H108A108 108 0 0 1 5 436z', C.paper)}
    ${put(104, 448, 1.3, -6, paw(0, 0))}${put(408, 448, 1.3, 6, paw(0, 0))}`;

  return ({ mood = 'happy', tile = false, small = false } = {}) =>
    `<svg class="pet pet-${mood}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" fill="none" aria-hidden="true">${tile ? `<rect width="512" height="512" rx="108" fill="${C.sky}"/>` : ''}${small ? closeUp(small === 'K' ? 'K' : 'KIR') : tile ? `<g transform="translate(22 27) scale(.91)">${scenes[mood]()}</g>` : scenes[mood]()}</svg>`;
})();
if (typeof module !== 'undefined') module.exports = { petSvg };
