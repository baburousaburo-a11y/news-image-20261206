// THE SUNDAY GLOBE — one-page newspaper for Sunday 6 December 2026.
// Node 22, standard library only. Draws the front page pixel by pixel and
// writes it to /output/entry.png (or $MAKEFUN_OUTPUT_DIR). Deterministic:
// the same bytes on every run. No network, no clock, no randomness.
//
// Stories (from the day's reporting, 6 December 2026):
//   Lead: former Army Maj. Nidal Hasan executed by firing squad at Fort
//         Hood, Texas, for the 2009 massacre that killed 13 people — the
//         first US military execution in 65 years.
//   Pakistan: militants storm a Barrick gold mine camp in Balochistan;
//         eight hostages die, including Australian and South African
//         nationals; all gunmen killed.
//   China: a truck fire in the Jikeng tunnel in Fujian kills 26.
//   Ukraine: Britain's spy chief says over 600,000 Russian troops have
//         been killed since the invasion began.
//   Also: Democrats win 258 House seats; Trump names Mike Waltz press
//         secretary; TSMC adds $100bn to its US plans as Nvidia slides;
//         Gaza tents flood; Gukesh draws game 8; henna joins UNESCO list.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { verifyPNG } from './verify.ts';

// ------------------------------------------------------------------ canvas

const W = 1024;
const H = 1024;

type RGB = [number, number, number];

const PAPER: RGB = [250, 246, 235];
const INK: RGB = [22, 22, 22];
const RED: RGB = [163, 18, 18];
const GREY: RGB = [96, 96, 96];
const WHITE: RGB = [255, 255, 255];

const pxbuf = new Uint8Array(W * H * 3);

function px(x: number, y: number, c: RGB): void {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 3;
  pxbuf[i] = c[0];
  pxbuf[i + 1] = c[1];
  pxbuf[i + 2] = c[2];
}

function rect(x: number, y: number, w: number, h: number, c: RGB): void {
  const x0 = Math.max(0, x);
  const y0 = Math.max(0, y);
  const x1 = Math.min(W, x + w);
  const y1 = Math.min(H, y + h);
  for (let yy = y0; yy < y1; yy++) {
    let i = (yy * W + x0) * 3;
    for (let xx = x0; xx < x1; xx++) {
      pxbuf[i] = c[0];
      pxbuf[i + 1] = c[1];
      pxbuf[i + 2] = c[2];
      i += 3;
    }
  }
}

function hline(x: number, y: number, w: number, c: RGB): void {
  rect(x, y, w, 1, c);
}

function vline(x: number, y: number, h: number, c: RGB): void {
  rect(x, y, 1, h, c);
}

/** Bresenham segment, drawn thick as discs when width > 1. */
function seg(x0: number, y0: number, x1: number, y1: number, c: RGB, width = 1): void {
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  let x = x0;
  let y = y0;
  const r = Math.floor(width / 2);
  for (;;) {
    if (width <= 1) px(x, y, c);
    else disc(x, y, r, c);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      x += sx;
    }
    if (e2 < dx) {
      err += dx;
      y += sy;
    }
  }
}

function disc(cx: number, cy: number, r: number, c: RGB): void {
  for (let dy = -r; dy <= r; dy++) {
    const dx = Math.floor(Math.sqrt(r * r - dy * dy));
    hline(cx - dx, cy + dy, dx * 2 + 1, c);
  }
}

function ellipse(cx: number, cy: number, rx: number, ry: number, c: RGB): void {
  for (let dy = -ry; dy <= ry; dy++) {
    const t = 1 - (dy * dy) / (ry * ry);
    if (t < 0) continue;
    const dx = Math.floor(rx * Math.sqrt(t));
    hline(cx - dx, cy + dy, dx * 2 + 1, c);
  }
}

function poly(pts: Array<[number, number]>, c: RGB): void {
  let minY = H;
  let maxY = 0;
  for (const [, y] of pts) {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  for (let y = Math.max(0, minY); y <= Math.min(H - 1, maxY); y++) {
    const xs: number[] = [];
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i]!;
      const [x1, y1] = pts[(i + 1) % pts.length]!;
      if ((y0 <= y && y1 > y) || (y1 <= y && y0 > y)) {
        xs.push(Math.round(x0 + ((y - y0) * (x1 - x0)) / (y1 - y0)));
      }
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      hline(xs[k]!, y, xs[k + 1]! - xs[k]!, c);
    }
  }
}

// ------------------------------------------------------------------ 5x7 type
// Glyphs as 7 rows of 5 bits (bit 4 = leftmost). All copy is set in caps.

const GLYPHS: Record<string, number[]> = {
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x02, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  '0': [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  '1': [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  '2': [0x0e, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1f],
  '3': [0x1f, 0x02, 0x04, 0x02, 0x01, 0x11, 0x0e],
  '4': [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  '5': [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  '6': [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  '7': [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  '8': [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  '9': [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  ' ': [0, 0, 0, 0, 0, 0, 0],
  '.': [0, 0, 0, 0, 0, 0x0c, 0x0c],
  ',': [0, 0, 0, 0, 0x0c, 0x04, 0x08],
  ':': [0, 0x0c, 0x0c, 0, 0x0c, 0x0c, 0],
  ';': [0, 0x0c, 0x0c, 0, 0x0c, 0x04, 0x08],
  '!': [0x04, 0x04, 0x04, 0x04, 0x04, 0, 0x04],
  '?': [0x0e, 0x11, 0x01, 0x02, 0x04, 0, 0x04],
  '-': [0, 0, 0, 0x0e, 0, 0, 0],
  "'": [0x04, 0x04, 0x08, 0, 0, 0, 0],
  '(': [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
  ')': [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
  '/': [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
  '&': [0x0c, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0d],
  $: [0x04, 0x0f, 0x14, 0x0e, 0x05, 0x1e, 0x04],
  '%': [0x19, 0x1a, 0x02, 0x04, 0x08, 0x0b, 0x13],
  '+': [0, 0x04, 0x04, 0x1f, 0x04, 0x04, 0],
  '=': [0, 0, 0x1f, 0, 0x1f, 0, 0],
  _: [0, 0, 0, 0, 0, 0, 0x1f],
  '#': [0x0a, 0x0a, 0x1f, 0x0a, 0x1f, 0x0a, 0x0a],
  '•': [0, 0, 0x04, 0x0e, 0x0e, 0x04, 0],
};

const EMPTY_GLYPH = [0, 0, 0, 0, 0, 0, 0];

function measure(text: string, scale: number): number {
  return text.length * 6 * scale - scale;
}

function text(x: number, y: number, s: string, scale: number, c: RGB): void {
  let cx = x;
  for (const ch of s) {
    const g = GLYPHS[ch] ?? EMPTY_GLYPH;
    for (let row = 0; row < 7; row++) {
      const bits = g[row]!;
      for (let col = 0; col < 5; col++) {
        if (bits & (1 << (4 - col))) rect(cx + col * scale, y + row * scale, scale, scale, c);
      }
    }
    cx += 6 * scale;
  }
}

function textC(cx: number, y: number, s: string, scale: number, c: RGB): void {
  text(cx - Math.floor(measure(s, scale) / 2), y, s, scale, c);
}

/** Greedy word wrap to lines that fit maxWidth at scale. */
function wrap(s: string, maxWidth: number, scale: number): string[] {
  const words = s.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const word of words) {
    const trial = cur === '' ? word : `${cur} ${word}`;
    if (measure(trial, scale) <= maxWidth || cur === '') cur = trial;
    else {
      lines.push(cur);
      cur = word;
    }
  }
  if (cur !== '') lines.push(cur);
  return lines;
}

function para(x: number, y: number, s: string, maxWidth: number, scale: number, c: RGB, pitch: number): number {
  const lines = wrap(s, maxWidth, scale);
  lines.forEach((ln, i) => text(x, y + i * pitch, ln, scale, c));
  return y + lines.length * pitch;
}

// ------------------------------------------------------------------ PNG out

const CRC_TABLE: Uint32Array = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(d: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < d.length; i++) c = CRC_TABLE[(c ^ d[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** Truecolour RGB PNG. Each row uses the cheapest of None/Sub/Up filtering. */
function encodePNG(): Uint8Array {
  const raw = new Uint8Array(H * (1 + W * 3));
  const prev = new Uint8Array(W * 3);
  for (let y = 0; y < H; y++) {
    const rowStart = y * W * 3;
    const outStart = y * (1 + W * 3);
    const row = pxbuf.subarray(rowStart, rowStart + W * 3);
    const score = [0, 0, 0];
    for (let i = 0; i < row.length; i++) {
      const sub = (row[i]! - (i >= 3 ? row[i - 3]! : 0)) & 0xff;
      const up = (row[i]! - prev[i]!) & 0xff;
      const signed = (b: number): number => (b >= 128 ? b - 256 : b);
      score[0]! += Math.abs(signed(row[i]!));
      score[1]! += Math.abs(signed(sub));
      score[2]! += Math.abs(signed(up));
    }
    const f = score.indexOf(Math.min(score[0]!, score[1]!, score[2]!));
    raw[outStart] = f;
    for (let i = 0; i < row.length; i++) {
      let val: number;
      if (f === 1) val = (row[i]! - (i >= 3 ? row[i - 3]! : 0)) & 0xff;
      else if (f === 2) val = (row[i]! - prev[i]!) & 0xff;
      else val = row[i]!;
      raw[outStart + 1 + i] = val;
    }
    prev.set(row);
  }
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, W);
  iv.setUint32(4, H);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const idat = deflateSync(raw, { level: 9 });
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array(0))];
  const total = parts.reduce((s, p) => s + p.length, 0);
  const png = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    png.set(p, at);
    at += p.length;
  }
  return png;
}

// ------------------------------------------------------------------ scenes

const M = 30;
const PW = W - M * 2; // 964
const GOLD: RGB = [242, 193, 78];
const ORANGE: RGB = [232, 110, 30];
const DAWN_TOP: RGB = [64, 72, 104];
const DAWN_MID: RGB = [120, 96, 110];
const DAWN_LOW: RGB = [205, 120, 80];
const DAWN_PALE: RGB = [244, 180, 120];
const NIGHT: RGB = [36, 38, 44];
const BARRACK: RGB = [56, 58, 66];

/** Lead art: dawn over Fort Hood, the flag at half-mast, thirteen stars. */
function drawLeadArt(x: number, y: number, w: number, h: number): void {
  const horizon = y + 148;
  const bands: RGB[] = [DAWN_TOP, DAWN_MID, DAWN_LOW, DAWN_PALE];
  for (let i = 0; i < bands.length; i++) {
    rect(x, y + Math.floor(148 * (i / bands.length)), w, Math.ceil(148 / bands.length) + 1, bands[i]!);
  }
  // Low sun, half-risen.
  disc(x + 790, y + 108, 30, [250, 220, 160]);
  disc(x + 790, y + 108, 22, [252, 232, 180]);
  // Birds.
  seg(x + 120, y + 34, x + 132, y + 28, NIGHT, 2);
  seg(x + 132, y + 28, x + 144, y + 34, NIGHT, 2);
  seg(x + 180, y + 52, x + 190, y + 47, NIGHT, 2);
  seg(x + 190, y + 47, x + 200, y + 52, NIGHT, 2);
  seg(x + 620, y + 26, x + 630, y + 21, NIGHT, 2);
  seg(x + 630, y + 21, x + 640, y + 26, NIGHT, 2);
  // Ground silhouette.
  rect(x, horizon, w, h - 148, NIGHT);
  // Barracks row.
  rect(x + 520, horizon - 26, 120, 26, BARRACK);
  rect(x + 660, horizon - 34, 150, 34, BARRACK);
  rect(x + 830, horizon - 22, 110, 22, BARRACK);
  for (let i = 0; i < 5; i++) rect(x + 536 + i * 20, horizon - 18, 6, 8, [250, 220, 160]);
  for (let i = 0; i < 6; i++) rect(x + 676 + i * 22, horizon - 24, 6, 8, [250, 220, 160]);
  // Watchtower on the left.
  seg(x + 96, horizon, x + 108, horizon - 52, BARRACK, 4);
  seg(x + 132, horizon, x + 120, horizon - 52, BARRACK, 4);
  rect(x + 92, horizon - 66, 44, 16, BARRACK);
  poly(
    [
      [x + 86, horizon - 66],
      [x + 114, horizon - 82],
      [x + 142, horizon - 66],
    ],
    BARRACK,
  );
  // Flagpole with the flag at half-mast.
  const poleX = x + 430;
  vline(poleX, y + 26, horizon - y - 26, [205, 205, 205]);
  disc(poleX, y + 24, 4, GOLD);
  const flagY = y + 58;
  for (let s = 0; s < 7; s++) {
    rect(poleX + 2, flagY + s * 5, 66, 5, s % 2 === 0 ? [178, 34, 34] : [240, 240, 240]);
  }
  rect(poleX + 2, flagY, 28, 19, [40, 60, 110]);
  for (let r = 0; r < 2; r++) {
    for (let cIdx = 0; cIdx < 4; cIdx++) {
      disc(poleX + 7 + cIdx * 6, flagY + 5 + r * 9, 1, WHITE);
    }
  }
  // Thirteen small stars along the base, one for each life lost in 2009.
  for (let i = 0; i < 13; i++) {
    const sx = x + 60 + i * 72;
    const sy = y + h - 22;
    hline(sx - 4, sy, 9, GOLD);
    vline(sx, sy - 4, 9, GOLD);
  }
}

/** Mine camp in the mountains: ridge, dark adit, headframe. */
function drawMineArt(x: number, y: number, w: number, h: number): void {
  rect(x, y, w, h, [214, 228, 216]);
  poly(
    [
      [x, y + h],
      [x + 70, y + 16],
      [x + 140, y + 42],
      [x + 210, y + 10],
      [x + w, y + 52],
      [x + w, y + h],
    ],
    [70, 96, 78],
  );
  poly(
    [
      [x + 58, y + 26],
      [x + 70, y + 16],
      [x + 84, y + 28],
    ],
    WHITE,
  );
  poly(
    [
      [x + 200, y + 20],
      [x + 210, y + 10],
      [x + 222, y + 22],
    ],
    WHITE,
  );
  // Adit entrance.
  rect(x + 96, y + 48, 56, h - 48, [24, 24, 28]);
  ellipse(x + 124, y + 48, 28, 12, [24, 24, 28]);
  disc(x + 112, y + 62, 3, GOLD);
  disc(x + 136, y + 62, 3, GOLD);
  // Headframe.
  seg(x + 208, y + h - 4, x + 238, y + 12, [52, 58, 64], 4);
  seg(x + 268, y + h - 4, x + 238, y + 12, [52, 58, 64], 4);
  hline(x + 222, y + 26, 32, [52, 58, 64]);
  disc(x + 238, y + 12, 4, [52, 58, 64]);
  // Rail out of the adit.
  seg(x + 96, y + h - 8, x + 20, y + h - 8, [52, 58, 64], 2);
  seg(x + 96, y + h - 16, x + 20, y + h - 16, [52, 58, 64], 2);
}

/** Tunnel blaze: concrete portal, flames inside, smoke above. */
function drawTunnelArt(x: number, y: number, w: number, h: number): void {
  rect(x, y, w, h, [220, 224, 230]);
  rect(x, y, w, h, [122, 130, 140]);
  // Portal.
  rect(x + 92, y + 26, 122, h - 26, [30, 32, 36]);
  ellipse(x + 153, y + 26, 61, 18, [30, 32, 36]);
  // Flames.
  poly(
    [
      [x + 112, y + h],
      [x + 122, y + 52],
      [x + 138, y + 62],
      [x + 150, y + 40],
      [x + 164, y + 60],
      [x + 180, y + 48],
      [x + 194, y + h],
    ],
    ORANGE,
  );
  poly(
    [
      [x + 128, y + h],
      [x + 138, y + 62],
      [x + 150, y + 50],
      [x + 162, y + 64],
      [x + 176, y + h],
    ],
    GOLD,
  );
  // Smoke.
  disc(x + 140, y + 12, 12, [150, 150, 150]);
  disc(x + 168, y + 8, 9, [160, 160, 160]);
  disc(x + 188, y + 16, 7, [150, 150, 150]);
  // Road.
  rect(x, y + h - 10, w, 10, [60, 64, 70]);
  for (let i = 0; i < 6; i++) rect(x + 12 + i * 48, y + h - 6, 22, 2, WHITE);
}

/** Casualty chart: rising bars, the last in red, 600,000 named. */
function drawChartArt(x: number, y: number, w: number, h: number): void {
  rect(x, y, w, h, [226, 228, 232]);
  text(x + 168, y + 8, '600,000', 2, RED);
  const base = y + h - 12;
  const heights = [14, 22, 30, 40];
  for (let i = 0; i < 4; i++) {
    const bx = x + 34 + i * 56;
    rect(bx, base - heights[i]!, 34, heights[i]!, i === 3 ? RED : [70, 110, 160]);
  }
  vline(x + 22, y + 10, h - 22, INK);
  hline(x + 22, base, w - 44, INK);
  // Poppies above the first bar, clear of the bars and the figure.
  disc(x + 34, y + 12, 5, [200, 40, 40]);
  disc(x + 50, y + 20, 4, [200, 40, 40]);
  disc(x + 64, y + 10, 4, [200, 40, 40]);
}

// ------------------------------------------------------------------ the page

function rule(y: number): void {
  hline(M, y, PW, INK);
}

function drawPage(): void {
  rect(0, 0, W, H, PAPER);
  // Frame.
  rect(10, 10, W - 20, 3, INK);
  rect(10, H - 13, W - 20, 3, INK);
  rect(10, 10, 3, H - 20, INK);
  rect(W - 13, 10, 3, H - 20, INK);

  // Masthead.
  textC(W / 2, 34, 'THE SUNDAY GLOBE', 7, INK);
  hline(M, 94, PW, INK);
  hline(M, 98, PW, INK);
  textC(W / 2, 112, 'SUNDAY, 6 DECEMBER 2026', 3, INK);
  textC(W / 2, 142, "THE WORLD'S NEWS IN ONE PAGE", 2, GREY);

  // Lead story.
  textC(W / 2, 172, 'UNITED STATES - LEAD STORY', 2, RED);
  text(M, 196, 'FIRING SQUAD EXECUTES', 6, INK);
  text(M, 244, 'FORT HOOD KILLER', 6, INK);
  drawLeadArt(M, 300, PW, 208);
  para(
    M,
    522,
    'FORMER ARMY MAJOR NIDAL HASAN WAS EXECUTED BY FIRING SQUAD AT FORT HOOD, TEXAS, FOR THE 2009 MASSACRE THAT KILLED 13 PEOPLE. THE FIRST US MILITARY EXECUTION IN 65 YEARS.',
    PW,
    2,
    INK,
    19,
  );
  rule(594);

  // Second row: three stories with pictures.
  const cols = [M, M + 329, M + 658];
  const colW = 306;
  const arts = [drawMineArt, drawTunnelArt, drawChartArt];
  const labels = ['BALOCHISTAN, PAKISTAN', 'FUJIAN, CHINA', 'LONDON'];
  const heads: Array<[string, string]> = [
    ['EIGHT DIE IN', 'MINE ATTACK'],
    ['TUNNEL BLAZE', 'KILLS 26'],
    ['600,000 KILLED', 'IN UKRAINE WAR'],
  ];
  const decks = [
    'MILITANTS STORMED A GOLD MINE CAMP IN BALOCHISTAN. EIGHT HOSTAGES DIED. ALL THE GUNMEN WERE KILLED.',
    'A TRUCK CAUGHT FIRE IN THE JIKENG TUNNEL IN FUJIAN. TWENTY-SIX PEOPLE WERE KILLED IN THE BLAZE.',
    "BRITAIN'S SPY CHIEF SAID MORE THAN 600,000 RUSSIAN TROOPS HAVE BEEN KILLED SINCE THE INVASION BEGAN.",
  ];
  for (let i = 0; i < 3; i++) {
    const x = cols[i]!;
    arts[i]!(x, 610, colW, 82);
    text(x, 698, labels[i]!, 1, GREY);
    text(x, 714, heads[i]![0], 3, INK);
    text(x, 740, heads[i]![1], 3, INK);
    para(x, 768, decks[i]!, colW, 2, INK, 17);
  }
  rule(848);

  // Third row: three short stories, text only.
  const shorts: Array<[string, string]> = [
    [
      'DEMOCRATS WIN 258 HOUSE SEATS',
      'THE LARGEST HOUSE MAJORITY SINCE 1992, AFTER A WIN IN NORTH CAROLINA.',
    ],
    [
      'WALTZ NAMED PRESS SECRETARY',
      'TRUMP PICKS UN AMBASSADOR MIKE WALTZ FOR THE JOB FROM JANUARY 1.',
    ],
    [
      'TSMC ADDS $100BN US INVESTMENT',
      "TAIWAN'S CHIPMAKER ADDS $100BN TO ITS US PLANS AS NVIDIA SHARES SLIDE 7.7%.",
    ],
  ];
  for (let i = 0; i < 3; i++) {
    const x = cols[i]!;
    const end = para(x, 862, shorts[i]![0], colW, 2, INK, 17);
    para(x, end + 4, shorts[i]![1], colW, 2, GREY, 16);
  }

  // Footer strip.
  rect(M, 966, PW, 30, INK);
  textC(W / 2, 972, 'ALSO: GAZA TENTS FLOOD • GUKESH DRAWS GAME 8 • HENNA JOINS UNESCO LIST', 2, WHITE);
}

// ------------------------------------------------------------------ entry

/**
 * Read the written file back and verify its PNG structure: signature, IHDR
 * dimensions and every chunk's CRC. The bytes on disk must be exactly the
 * bytes the encoder produced; a mismatch fails the run instead of shipping
 * a corrupt image to the gate.
 */
function verifyWrittenPNG(path: string, expected: Uint8Array): void {
  const back = readFileSync(path);
  if (back.length !== expected.length || !back.equals(expected)) {
    throw new Error(`written ${path} differs from the encoded bytes`);
  }
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!sig.every((v, i) => back[i] === v)) throw new Error('PNG signature mismatch');
  let at = 8;
  let sawIEND = false;
  while (at + 8 <= back.length) {
    const len = back.readUInt32BE(at);
    const type = back.subarray(at + 4, at + 8).toString('latin1');
    if (at + 12 + len > back.length) throw new Error(`truncated ${type} chunk`);
    const stored = back.readUInt32BE(at + 8 + len);
    const actual = crc32(back.subarray(at + 4, at + 8 + len));
    if (stored !== actual) throw new Error(`CRC mismatch in ${type} chunk`);
    if (type === 'IHDR') {
      const w = back.readUInt32BE(at + 8);
      const h = back.readUInt32BE(at + 12);
      if (w !== W || h !== H) throw new Error(`IHDR is ${w}x${h}, expected ${W}x${H}`);
    }
    if (type === 'IEND') sawIEND = true;
    at += 12 + len;
  }
  if (!sawIEND || at !== back.length) throw new Error('PNG does not end cleanly at IEND');
}

function main(): void {
  const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  mkdirSync(outDir, { recursive: true });
  drawPage();
  const png = encodePNG();
  const outPath = join(outDir, 'entry.png');
  writeFileSync(outPath, png);
  verifyPNG(outPath);
  if (png.length > 1048576) {
    console.error(`entry.png is ${png.length} bytes, over the 1 MiB gate cap`);
    process.exitCode = 1;
  } else {
    verifyWrittenPNG(outPath, png);
    console.error(`wrote ${outPath}: ${W}x${H} PNG, ${png.length} bytes (read-back verified)`);
  }
}

main();
