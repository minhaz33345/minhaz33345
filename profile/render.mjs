import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const ROOT = new URL('../', import.meta.url);
const file = (path) => new URL(path, ROOT);
const config = JSON.parse(await readFile(file('profile/config.json'), 'utf8'));
const fonts = {
  400: await readFile(file('profile/fonts/JetBrainsMono-Regular.ttf')),
  700: await readFile(file('profile/fonts/JetBrainsMono-Bold.ttf')),
};

// ---------- small helpers ----------
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const num = (n) => n.toLocaleString('en-US');
const clip = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const chunk = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
const day = (iso, year = true) => new Date(`${iso}T00:00:00Z`)
  .toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year && { year: 'numeric' }), timeZone: 'UTC' });
const mix = (a, b) => `#${[1, 3, 5].map((i) => Math.round((parseInt(a.slice(i, i + 2), 16) + parseInt(b.slice(i, i + 2), 16)) / 2).toString(16).padStart(2, '0')).join('')}`;
const sevenShades = ([, a, b, c, d]) => [a, mix(a, b), b, mix(b, c), c, mix(c, d), d];

function random(seed) {
  let a = createHash('sha1').update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wrap(text, max, limit) {
  const lines = [''];
  for (const word of text.split(/\s+/)) {
    const last = lines.at(-1);
    if (!last) lines[lines.length - 1] = word;
    else if (last.length + word.length < max) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  if (lines.length > limit) lines.splice(limit - 1, lines.length, clip(lines.slice(limit - 1).join(' '), max));
  return lines;
}

// ---------- 5x7 pixel font, one base-32 digit per row ----------
const GLYPHS = {
  A: 'ehhvhhh', B: 'uhhuhhu', C: 'ehggghe', D: 'uhhhhhu', E: 'vgguggv', F: 'vgguggg', G: 'ehgnhhf', H: 'hhhvhhh',
  I: 'e44444e', J: '72222ic', K: 'hikokih', L: 'ggggggv', M: 'hrllhhh', N: 'hhpljhh', O: 'ehhhhhe', P: 'uhhuggg',
  Q: 'ehhhlid', R: 'uhhukih', S: 'fgge11u', T: 'v444444', U: 'hhhhhhe', V: 'hhhhha4', W: 'hhhllla', X: 'hha4ahh',
  Y: 'hha4444', Z: 'v1248gv', 0: 'ehjlphe', 1: '4c4444e', 2: 'eh1248v', 3: 'v2421he', 4: '26aiv22', 5: 'vgu11he',
  6: '68guhhe', 7: 'v124888', 8: 'ehhehhe', 9: 'ehhf12c', ' ': '0000000', '-': '000v000', '.': '00000cc', _: '000000v',
};

function pixels(word) {
  const plain = word.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'D').toUpperCase();
  const cells = [];
  let col = 0;
  for (const char of plain) {
    if (!GLYPHS[char]) continue;
    [...GLYPHS[char]].forEach((digit, row) => {
      for (let bit = 0; bit < 5; bit += 1) if (parseInt(digit, 32) & (16 >> bit)) cells.push([col + bit, row]);
    });
    col += 6;
  }
  return { cells, width: Math.max(0, col - 1) };
}

// ---------- icons ----------
const LINE_ICONS = {
  linkedin: '<path d="M3 8h18v12H3zM9 8V4h6v4M3 13h18"/>',
  email: '<path d="M3 5h18v14H3zM3 6l9 7 9-7"/>',
  code: '<path d="M8 6l-6 6 6 6M16 6l6 6-6 6"/>',
};

function icon(name, x, y, size, color) {
  const brand = simpleIcons[`si${name.charAt(0).toUpperCase()}${name.slice(1)}`];
  const shape = brand
    ? `<path d="${brand.path}" fill="${color}"/>`
    : `<g fill="none" stroke="${color}" stroke-width="2" stroke-linecap="square">${LINE_ICONS[name] ?? LINE_ICONS.code}</g>`;
  return `<g transform="translate(${x} ${y}) scale(${size / 24})">${shape}</g>`;
}

// ---------- card ----------
const MOTION = {
  pop: ['opacity:0;transform:scale(.2)', 'opacity:1;transform:scale(1.18)'],
  fade: ['opacity:0'],
  drop: ['opacity:0;transform:translateY(-48px)', 'opacity:1;transform:translateY(4px)'],
  flip: ['opacity:0;transform:scaleX(0)', 'opacity:1;transform:scaleX(1.08)'],
};
const fontCache = new Map();

async function fontFace(weight, chars) {
  const key = weight + chars;
  if (!fontCache.has(key)) {
    const woff2 = await subsetFont(fonts[weight], chars, { targetFormat: 'woff2', noLayoutClosure: true });
    fontCache.set(key, `@font-face{font-family:jbm;font-weight:${weight};src:url(data:font/woff2;base64,${woff2.toString('base64')}) format("woff2")}`);
  }
  return fontCache.get(key);
}

class Card {
  constructor(theme, width, height, period = 12) {
    Object.assign(this, { t: theme, width, height, period, body: [], base: [], motion: [] });
    this.frames = new Map();
    this.chars = { 400: new Set(), 700: new Set() };
  }

  add(...parts) { this.body.push(...parts); }

  pct(seconds) { return +(Math.min(seconds / this.period, 0.88) * 100).toFixed(2); }

  // Shared timeline: each element appears at its own moment, everything clears together.
  anim(kind, at) {
    const name = `${kind.slice(0, 2)}${Math.round(at * 20)}`;
    if (!this.frames.has(name)) {
      const [hidden, peak] = MOTION[kind];
      const middle = peak ? `${this.pct(at + 0.22)}%{${peak}}` : '';
      this.frames.set(name, `.${name}{animation:${name} ${this.period}s ease-out infinite}@keyframes ${name}{0%,${this.pct(at)}%{${hidden}}${middle}${this.pct(at + 0.4)}%,92%{opacity:1;transform:none}96%,100%{${hidden}}}`);
    }
    return `a ${name}`;
  }

  square(x, y, size, fill, { cls, rx = size * 0.22, extra = '' } = {}) {
    return `<rect x="${+x.toFixed(2)}" y="${+y.toFixed(2)}" width="${+size.toFixed(2)}" height="${+size.toFixed(2)}" rx="${+rx.toFixed(1)}" fill="${fill}"${cls ? ` class="${cls}"` : ''}${extra}/>`;
  }

  text(x, y, value, { size = 20, bold = false, fill = this.t.text, anchor, cls } = {}) {
    for (const char of String(value)) this.chars[bold ? 700 : 400].add(char);
    return `<text x="${x}" y="${y}" font-size="${+size.toFixed(1)}" fill="${fill}"${bold ? ' font-weight="700"' : ''}${anchor ? ` text-anchor="${anchor}"` : ''}${cls ? ` class="${cls}"` : ''}>${esc(value)}</text>`;
  }

  sampleLabel() {
    this.add(
      `<rect x="${this.width - 158}" y="20" width="136" height="30" rx="6" fill="none" stroke="${this.t.muted}" stroke-dasharray="4 4"/>`,
      this.text(this.width - 90, 40, 'Sample data', { size: 16, fill: this.t.muted, anchor: 'middle' }),
    );
  }

  async svg(label) {
    const faces = [];
    for (const [weight, set] of Object.entries(this.chars)) {
      if (set.size) faces.push(await fontFace(weight, [...set].sort().join('')));
    }
    const { width: w, height: h, t } = this;
    const css = `${faces.join('')}text{font-family:jbm,monospace;font-variant-ligatures:none}.a{transform-box:fill-box;transform-origin:center}${this.base.join('')}@media (prefers-reduced-motion:no-preference){${[...this.frames.values(), ...this.motion].join('')}}`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}"><style>${css}</style><rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="18" fill="${t.card}" stroke="${t.border}" stroke-width="2"/>${this.body.join('')}</svg>\n`;
  }
}

// ---------- data ----------
function sampleData() {
  const next = random('sample-data');
  const today = new Date(new Date().toISOString().slice(0, 10));
  const length = 52 * 7 + today.getUTCDay() + 1;
  const days = Array.from({ length }, (_, i) => {
    const forced = (i >= 190 && i < 207) || i >= length - 5;
    const count = !forced && next() < 0.45 ? 0 : 1 + Math.floor(next() ** 2 * 11);
    return { date: new Date(+today - (length - 1 - i) * 864e5).toISOString().slice(0, 10), count, level: Math.min(4, Math.ceil(count / 3)) };
  });
  return {
    stats: { commits: 428, pullRequests: 36, issues: 14, stars: 9, repos: 12, followers: 7 },
    languages: [['TypeScript', 52], ['JavaScript', 27], ['CSS', 13], ['HTML', 6], ['Shell', 2]].map(([name, size]) => ({ name, size })),
    calendar: { total: days.reduce((sum, d) => sum + d.count, 0), days },
  };
}

const fetched = await readFile(file('profile/data/github.json'), 'utf8').then(JSON.parse).catch((error) => {
  if (error.code === 'ENOENT') return null;
  throw error;
});
const data = fetched ?? sampleData();
const isSample = !fetched;
const note = isSample ? ' (sample data)' : '';

// ---------- photo ----------
async function faceCells(cells) {
  const input = await sharp(await readFile(file(config.photo.path))).rotate().flatten({ background: '#fff' }).png().toBuffer();
  const { width, height } = await sharp(input).metadata();
  const { x, y, size } = config.photo.crop;
  const left = Math.round(x * width);
  const top = Math.round(y * height);
  const side = Math.min(Math.round(size * Math.min(width, height)), width - left, height - top);
  const px = cells * 8;
  const raw = await sharp(input).extract({ left, top, width: side, height: side }).resize(px, px)
    .toColourspace('srgb').removeAlpha().raw().toBuffer();

  // Background = pixels close to the top corners' colour AND connected to the edge.
  const rgb = (i) => [raw[i * 3], raw[i * 3 + 1], raw[i * 3 + 2]];
  const corners = [0, px - 9].flatMap((cx) => Array.from({ length: 64 }, (_, k) => rgb((k >> 3) * px + cx + (k & 7))));
  const plain = [0, 1, 2].map((c) => corners.reduce((sum, p) => sum + p[c], 0) / corners.length);
  const background = new Uint8Array(px * px);
  const queue = [];
  const visit = (i) => {
    if (background[i] || Math.hypot(...rgb(i).map((v, c) => v - plain[c])) > 38) return;
    background[i] = 1;
    queue.push(i);
  };
  for (let k = 0; k < px; k += 1) [k, k * px, k * px + px - 1, (px - 1) * px + k].forEach(visit);
  while (queue.length) {
    const i = queue.pop();
    if (i % px) visit(i - 1);
    if (i % px < px - 1) visit(i + 1);
    if (i >= px) visit(i - px);
    if (i < px * (px - 1)) visit(i + px);
  }

  const luma = Array.from({ length: cells * cells }, (_, n) => {
    let sum = 0;
    let count = 0;
    for (let k = 0; k < 64; k += 1) {
      const i = (Math.floor(n / cells) * 8 + (k >> 3)) * px + (n % cells) * 8 + (k & 7);
      if (background[i]) continue;
      const [r, g, b] = rgb(i);
      sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
      count += 1;
    }
    return count >= 32 ? sum / count : null;
  });

  // Mostly rank (histogram equalisation) so skin tones spread over the shades and the eyes,
  // brows and lips separate from the cheeks; a little linear keeps the hair clearly darkest.
  const sorted = luma.filter((v) => v !== null).sort((a, b) => a - b);
  const low = sorted[Math.floor(sorted.length * 0.02)];
  const high = sorted[Math.floor(sorted.length * 0.98)];
  return luma.map((v) => (v === null ? null
    : 0.25 * Math.min(1, Math.max(0, (v - low) / (high - low || 1))) + 0.75 * (sorted.indexOf(v) / sorted.length)));
}

const face = await faceCells(40);

// ---------- 1. header ----------
function header(t) {
  const c = new Card(t, 1280, 420, 14);
  const shades = sevenShades(t.squares);
  const diagonals = new Map();
  const put = (map, key, item) => map.set(key, [...(map.get(key) ?? []), item]);

  face.forEach((v, i) => {
    const x = i % 40;
    const y = Math.floor(i / 40);
    const fill = v === null ? t.squares[0] : shades[Math.min(6, Math.floor((t.dark ? v : 1 - v) * 7))];
    put(diagonals, (x + y) >> 1, c.square(32 + x * 9, 30 + y * 9, 8, fill));
  });
  for (const [d, cells] of diagonals) c.add(`<g class="${c.anim('fade', 0.1 + d * 0.05)}">${cells.join('')}</g>`);

  const { cells: name, width } = pixels(config.name);
  const cols = Math.max(34, width + 4);
  const pitch = 816 / cols;
  const x0 = 432;
  const y0 = 44;
  const start = Math.floor((cols - width) / 2);
  const next = random(`grid-${config.name}`);
  const graph = new Map();
  for (let y = 0; y < 11; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      const level = [0, 0, 0, 1, 1, 2, 2, 3, 4][Math.floor(next() * 9)];
      put(graph, (x + y) >> 1, c.square(x0 + x * pitch, y0 + y * pitch, pitch - 3, t.squares[level]));
    }
  }
  c.base.push('.dim{opacity:.28}');
  c.motion.push(`.dim{animation:dim 14s linear infinite}@keyframes dim{0%,${c.pct(2.4)}%{opacity:1}${c.pct(3.4)}%,92%{opacity:.28}96%,100%{opacity:1}}`);
  c.add(`<g class="dim">${[...graph].map(([d, list]) => `<g class="${c.anim('fade', 0.1 + d * 0.05)}">${list.join('')}</g>`).join('')}</g>`);

  const lit = name.map(([x, y]) => [x0 + (start + x) * pitch, y0 + (y + 2) * pitch, x]);
  c.add(...lit.map(([x, y, col]) => c.square(x, y, pitch - 3, t.accent, { cls: c.anim('pop', 2.4 + (col / width) * 1.6) })));

  c.add(`<defs><clipPath id="name">${lit.map(([x, y]) => c.square(x, y, pitch - 3, '#000')).join('')}</clipPath><linearGradient id="light"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".8"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><g clip-path="url(#name)"><rect class="sweep" x="${x0 - 200}" y="${y0}" width="180" height="${11 * pitch}" fill="url(#light)"/></g>`);
  c.motion.push(`.sweep{animation:sweep 14s linear infinite}@keyframes sweep{0%,33%{transform:none}46%{transform:translateX(1040px)}46.1%,62%{transform:none}75%,100%{transform:translateX(1040px)}}`);

  let y = y0 + 11 * pitch + 38;
  for (const line of wrap(config.role, 68, 2)) {
    c.add(c.text(x0, y, line, { cls: c.anim('fade', 3.6) }));
    y += 28;
  }
  c.add(c.square(x0, y - 6, 14, t.accent, { cls: c.anim('pop', 4) }),
    c.text(x0 + 24, y + 7, config.location, { fill: t.muted, cls: c.anim('fade', 4) }));
  return c;
}

// ---------- 2. about ----------
function about(t) {
  const c = new Card(t, 1280, 104 + config.about.length * 56);
  c.add(c.text(40, 50, '$ git log --graph --oneline', { size: 22, fill: t.muted }));
  config.about.forEach(({ message, date }, i) => {
    const y = 108 + i * 56;
    const at = 0.3 + i * 0.6;
    c.add(c.square(40, y - 15, 18, i ? t.squares[2] : t.accent, { cls: c.anim('pop', at) }));
    if (i < config.about.length - 1) {
      for (let k = 0; k < 4; k += 1) c.add(c.square(46, y + 7 + k * 8.5, 6, t.squares[2], { cls: c.anim('pop', at + 0.15 + k * 0.1) }));
    }
    const parts = [c.text(80, y, createHash('sha1').update(message).digest('hex').slice(0, 7), { fill: t.accent })];
    let x = 176;
    if (i === 0) {
      parts.push(c.text(x, y, '(HEAD -> main)', { bold: true, fill: t.accent }));
      x += 180;
    }
    const room = Math.floor((1240 - x - date.length * 12 - 24) / 12);
    parts.push(c.text(x, y, clip(message, room)), c.text(1240, y, date, { fill: t.muted, anchor: 'end' }));
    c.add(`<g class="${c.anim('fade', at + 0.1)}">${parts.join('')}</g>`);
  });
  return c;
}

// ---------- 3. stack ----------
function stack(t) {
  const size = 136;
  const step = size + 16;
  const c = new Card(t, 1280, 100 + Math.ceil(config.stack.length / 8) * step);
  c.add(c.text(40, 50, '$ ls stack/', { size: 22, fill: t.muted }));
  config.stack.forEach(({ name, icon: logo }, i) => {
    const x = 40 + (i % 8) * step;
    const y = 76 + Math.floor(i / 8) * step;
    c.add(`<g class="${c.anim('flip', 0.3 + i * 0.14)}">${c.square(x, y, size, t.squares[0], { rx: 14 })}${icon(logo, x + 40, y + 24, 56, t.text)}${c.text(x + size / 2, y + size - 20, name, { size: Math.min(17, 124 / (name.length * 0.6)), anchor: 'middle' })}</g>`);
  });
  return c;
}

// ---------- 4. stats ----------
const STATS = [['commits', 'commits'], ['pullRequests', 'PRs'], ['issues', 'issues'], ['stars', 'stars'], ['repos', 'repos']];

function stats(t) {
  const c = new Card(t, 630, 430);
  c.add(c.text(40, 50, 'stats', { size: 26, bold: true }),
    c.text(40, 78, `public, all time, log scale, ${num(data.stats.followers)} followers`, { size: 16, fill: t.muted }));
  STATS.forEach(([key, label], col) => {
    const value = data.stats[key];
    const levels = value > 0 ? Math.min(10, Math.ceil(Math.log10(value + 1) * 3)) : 0;
    const cx = 95 + col * 110;
    for (let i = 0; i < Math.max(levels, 1); i += 1) {
      const fill = t.squares[levels ? Math.min(4, 1 + Math.floor(i / 3)) : 0];
      const y = 374 - (i + 1) * 26;
      c.add(`<g class="${c.anim('drop', 0.3 + col * 0.25 + i * 0.14)}">${c.square(cx - 26, y, 24, fill)}${c.square(cx + 2, y, 24, fill)}</g>`);
    }
    c.add(c.text(cx, 374 - Math.max(levels, 1) * 26 - 10, num(value), { size: 24, bold: true, anchor: 'middle', cls: c.anim('fade', 0.6 + col * 0.25 + levels * 0.14) }),
      c.text(cx, 404, label, { size: 18, fill: t.muted, anchor: 'middle' }));
  });
  if (isSample) c.sampleLabel();
  return c;
}

// ---------- 5. languages ----------
function languageShares() {
  const total = data.languages.reduce((sum, l) => sum + l.size, 0);
  if (!total) return [];
  const top = data.languages.slice(0, 4);
  const rest = total - top.reduce((sum, l) => sum + l.size, 0);
  const list = [...top, ...(rest ? [{ name: 'Other', size: rest }] : [])]
    .map((l) => ({ name: l.name, exact: (l.size / total) * 100, percent: Math.floor((l.size / total) * 100) }));
  const missing = 100 - list.reduce((sum, l) => sum + l.percent, 0);
  [...list].sort((a, b) => (b.exact % 1) - (a.exact % 1)).slice(0, missing).forEach((l) => { l.percent += 1; });
  return list;
}
const shares = languageShares();

function languages(t) {
  const c = new Card(t, 630, 430);
  c.add(c.text(40, 50, 'languages', { size: 26, bold: true }),
    c.text(40, 76, 'by code size in public repos', { size: 16, fill: t.muted }));
  const color = (i) => (shares[i].name === 'Other' ? t.muted : t.squares[4 - i]);
  const owner = shares.flatMap((l, i) => Array(l.percent).fill(i));
  for (let n = 0; n < 100; n += 1) {
    const x = 40 + (n % 10) * 31;
    const y = 94 + Math.floor(n / 10) * 31;
    c.add(c.square(x, y, 27, t.squares[0]));
    if (owner.length) c.add(c.square(x, y, 27, color(owner[n]), { cls: c.anim('pop', 0.3 + n * 0.028) }));
  }
  shares.forEach((l, i) => {
    if (!l.percent) return;
    const y = 122 + i * 46;
    c.add(`<g class="${c.anim('fade', 1 + i * 0.4)}">${c.square(378, y - 15, 18, color(i))}${c.text(406, y, clip(l.name, 12), { size: 18 })}${c.text(590, y, `${l.percent}%`, { size: 18, anchor: 'end', fill: t.muted })}</g>`);
  });
  if (!shares.length) c.add(c.text(378, 122, 'No code yet', { size: 18, fill: t.muted }));
  if (isSample) c.sampleLabel();
  return c;
}

// ---------- 6. streak ----------
function streaks(days) {
  let longest = { length: 0, start: 0 };
  let run = 0;
  days.forEach((d, i) => {
    run = d.count ? run + 1 : 0;
    if (run && run >= longest.length) longest = { length: run, start: i - run + 1 };
  });
  let end = days.length - 1;
  if (end >= 0 && !days[end].count) end -= 1; // today is not over yet
  let start = end;
  while (start >= 0 && days[start].count) start -= 1;
  return { longest, current: { length: end - start, start: start + 1 } };
}

const { days } = data.calendar;
const { longest, current } = streaks(days);
const range = ({ length, start }) => {
  if (!length) return 'none yet';
  const [from, to] = [days[start].date, days[start + length - 1].date];
  return length === 1 ? day(from) : `${day(from, from.slice(0, 4) !== to.slice(0, 4))} to ${day(to)}`;
};
const plural = (n) => `${num(n)} ${n === 1 ? 'day' : 'days'}`;

function streak(t) {
  const c = new Card(t, 1280, 300, 14);
  const offset = days.length ? new Date(`${days[0].date}T00:00:00Z`).getUTCDay() : 0;
  const cols = Math.max(1, Math.ceil((days.length + offset) / 7));
  const pitch = Math.min(17, 901 / cols);
  const place = (i) => [40 + Math.floor((i + offset) / 7) * pitch, 98 + ((i + offset) % 7) * pitch];
  c.add(c.text(40, 44, 'contributions', { size: 26, bold: true }),
    c.text(260, 44, 'longest streak outlined', { size: 16, fill: t.muted }));

  const weeks = Map.groupBy(days.map((d, i) => ({ ...d, i })), (d) => Math.floor((d.i + offset) / 7));
  for (const [week, list] of weeks) {
    c.add(`<g class="${c.anim('fade', 0.2 + week * 0.04)}">${list.map((d) => c.square(...place(d.i), pitch - 4, t.squares[d.level])).join('')}</g>`);
  }
  let lastLabel = -40;
  days.forEach((d, i) => {
    const [x] = place(i);
    if (d.date.endsWith('-01') && x - lastLabel > 40) {
      c.add(c.text(x, 86, day(d.date).slice(0, 3), { size: 14, fill: t.muted }));
      lastLabel = x;
    }
  });
  const gap = Math.min(0.2, 4 / (longest.length || 1));
  for (let k = 0; k < longest.length; k += 1) {
    c.add(c.square(...place(longest.start + k), pitch - 4, t.squares[4], { cls: c.anim('pop', 2.8 + k * gap), extra: ` stroke="${t.text}" stroke-width="1.5"` }));
  }
  c.add(c.text(40, 252, 'less', { size: 15, fill: t.muted }),
    ...t.squares.map((fill, i) => c.square(88 + i * 18, 240, 13, fill)),
    c.text(186, 252, 'more', { size: 15, fill: t.muted }));

  const rows = [
    [num(data.calendar.total), 'contributions', days.length ? `${day(days[0].date)} to ${day(days.at(-1).date)}` : 'none yet'],
    [plural(current.length), 'current streak', range(current)],
    [plural(longest.length), 'longest streak', range(longest)],
  ];
  rows.forEach(([value, label, dates], i) => {
    const y = 80 + i * 78;
    c.add(`<g class="${c.anim('fade', 1.6 + i * 0.5)}">${c.text(976, y, value, { size: 30, bold: true, fill: t.accent })}${c.text(976, y + 22, label, { size: 16 })}${c.text(976, y + 42, dates, { size: 14, fill: t.muted })}</g>`);
  });
  if (isSample) c.sampleLabel();
  return c;
}

// ---------- 7. projects ----------
function projectsHeading(t) {
  const c = new Card(t, 1280, 110);
  c.add(...pixels('PROJECTS').cells.map(([x, y]) => c.square(40 + x * 8, 27 + y * 8, 6.5, t.accent, { cls: c.anim('pop', 0.2 + x * 0.04) })));
  c.add(c.text(1240, 62, '$ ls ~/projects', { size: 22, fill: t.muted, anchor: 'end' }));
  return c;
}

const ARROW = [[1, 0], [2, 0], [3, 0], [4, 0], [4, 1], [4, 2], [4, 3], [3, 1], [2, 2], [1, 3], [0, 4]];

function project(t, p) {
  const c = new Card(t, 630, 250);
  c.add(...ARROW.map(([x, y], i) => c.square(560 + x * 8, 28 + y * 8, 6.5, t.accent, { cls: c.anim('pop', 0.2 + i * 0.07) })));
  c.add(c.text(32, 56, p.name, { size: Math.min(28, 500 / (p.name.length * 0.6)), bold: true, cls: c.anim('fade', 0.3) }));
  wrap(p.description, 52, 3).forEach((line, i) => c.add(c.text(32, 96 + i * 28, line, { size: 18, fill: t.muted, cls: c.anim('fade', 0.7 + i * 0.25) })));
  let x = 32;
  p.tags.forEach((tag, i) => {
    const w = tag.length * 9.6 + 24;
    if (x + w > 598) return;
    c.add(`<g class="${c.anim('pop', 1.5 + i * 0.2)}"><rect x="${x}" y="170" width="${w}" height="32" rx="7" fill="${t.squares[0]}"/>${c.text(x + 12, 192, tag, { size: 16 })}</g>`);
    x += w + 10;
  });
  c.add(c.square(32, 217, 16, config.languageColors[p.language] ?? t.accent, { cls: c.anim('pop', 2.2) }),
    c.text(58, 231, p.language, { size: 17, cls: c.anim('fade', 2.3) }));
  return c;
}

// ---------- 8. links ----------
function link(t, { label, icon: logo }) {
  const c = new Card(t, 300, 96, 10);
  const x = (300 - (46 + label.length * 15.6)) / 2;
  c.add(`<g class="${c.anim('pop', 0.2)}">${icon(logo, x, 24, 32, t.accent)}</g>`,
    c.text(x + 46, 50, label, { size: 26, bold: true, cls: c.anim('fade', 0.4) }));
  for (let i = 0; i < 14; i += 1) c.add(c.square(55 + i * 14, 70, 8, t.squares[1 + Math.floor(i / 3.5)], { cls: c.anim('pop', 0.6 + i * 0.1) }));
  return c;
}

// ---------- 9. footer ----------
function footer(t) {
  const c = new Card(t, 1280, 180);
  c.add(c.text(40, 52, '$ git push origin main', { size: 24, cls: c.anim('fade', 0.2) }));
  for (let i = 0; i < 48; i += 1) {
    c.add(c.square(41 + i * 25, 76, 21, t.squares[0]),
      c.square(41 + i * 25, 76, 21, t.squares[1 + Math.floor(i / 12)], { cls: c.anim('pop', 0.8 + i * 0.055) }));
  }
  c.add(c.text(40, 144, 'Everything up-to-date', { size: 24, bold: true, fill: t.accent, cls: c.anim('fade', 3.8) }));
  return c;
}

// ---------- write cards and README ----------
const shareText = shares.map((l) => `${l.name} ${l.percent}%`).join(', ') || 'none yet';
const rows = [
  [{ name: 'header', alt: `${config.name}. ${config.role} ${config.location}`, draw: header }],
  [{ name: 'about', alt: `About, newest first: ${config.about.map((a) => `${a.message} (${a.date})`).join('; ')}`, draw: about }],
  [{ name: 'stack', alt: `Stack: ${config.stack.map((s) => s.name).join(', ')}`, draw: stack }],
  [
    { name: 'stats', width: '49%', alt: `GitHub stats${note}: ${STATS.map(([k, label]) => `${num(data.stats[k])} ${label}`).join(', ')}`, draw: stats },
    { name: 'languages', width: '49%', alt: `Languages${note}: ${shareText}`, draw: languages },
  ],
  [{ name: 'streak', alt: `Contributions${note}: ${num(data.calendar.total)} in the last year, current streak ${plural(current.length)}, longest streak ${plural(longest.length)}`, draw: streak }],
  [{ name: 'projects', alt: 'Projects', draw: projectsHeading }],
  ...chunk(config.projects.map((p) => ({ name: `project-${slug(p.name)}`, width: '49%', href: p.url, alt: `${p.name}: ${p.description} ${p.language}, ${p.tags.join(', ')}`, draw: (t) => project(t, p) })), 2),
  ...chunk(config.links.map((l) => ({ name: `link-${slug(l.label)}`, width: '23%', href: l.url, alt: l.label, draw: (t) => link(t, l) })), 4),
  [{ name: 'footer', alt: 'git push origin main: Everything up-to-date', draw: footer }],
];

await mkdir(file('profile/cards/'), { recursive: true });
const written = new Set();
for (const card of rows.flat()) {
  for (const mode of ['light', 'dark']) {
    const theme = { ...config.colors[mode], dark: mode === 'dark' };
    theme.accent = theme.squares[theme.dark ? 4 : 3];
    const filename = `${card.name}-${mode}.svg`;
    await writeFile(file(`profile/cards/${filename}`), await card.draw(theme).svg(card.alt));
    written.add(filename);
  }
}
for (const old of await readdir(file('profile/cards/'))) {
  if (old.endsWith('.svg') && !written.has(old)) await unlink(file(`profile/cards/${old}`));
}

const tag = ({ name, alt, width = '100%', href }) => {
  const picture = `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg"><img src="profile/cards/${name}-light.svg" width="${width}" alt="${esc(alt)}"></picture>`;
  return href ? `<a href="${esc(href)}">${picture}</a>` : picture;
};
await writeFile(file('README.md'), `<!-- Generated by profile/render.mjs. Edit profile/config.json instead. -->\n\n${rows.map((row) => `<p align="center">\n  ${row.map(tag).join('\n  ')}\n</p>`).join('\n\n')}\n`);
console.log(`Rendered ${written.size} cards from ${isSample ? 'sample' : 'fetched'} data.`);
