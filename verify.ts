// verify.ts — independent read-back validation for the finished entry.png.
//
// Re-reads the bytes just written to disk and checks them from scratch, so
// a bug in the encoder cannot silently validate its own in-memory buffer.
// Never writes to the PNG; it only reads it and reports statistics.
// Throws an Error on the first failed check.

import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

const EXPECTED_WIDTH = 1024;
const EXPECTED_HEIGHT = 1024;
const EXPECTED_BIT_DEPTH = 8;
const EXPECTED_COLOUR_TYPE = 2; // truecolour RGB, no alpha

// A pixel counts as paper when every channel is close to white. The page
// background is an off-white newsprint tone, so the threshold sits below
// pure white but above any printed ink or illustration colour.
const PAPER_CHANNEL_MIN = 235;

// A pixel counts as dark ink when every channel is clearly dark: body
// text, rules, headlines and the darkest parts of the illustration.
const DARK_CHANNEL_MAX = 96;

// Sanity bounds for the finished page. A real newspaper page is mostly
// paper but carries a lot of ink; anything outside these bounds means the
// file is blank, truncated, or otherwise not the page we meant to draw.
const MIN_NON_PAPER_PIXELS = 10_000;
const MIN_DARK_INK_PIXELS = 1_000; // dark-ink pixels (text, rules, headlines)
const MIN_DARK_INK_VALUES = 3; // distinct dark shades (flat palettes use few)

export interface PngStats {
  bytes: number; // total size of the file on disk
  chunks: number; // chunks found while walking the file (including IEND)
  nonPaper: number; // pixels that are not paper: ink, rules, illustrations
  darkInk: number; // distinct dark-ink RGB values seen
  darkPixels: number; // total pixels that count as dark ink
}

// CRC-32 (IEEE 802.3, polynomial 0xEDB88320), built from scratch so this
// module does not depend on the encoder's own checksum helper.
const CRC_TABLE: Uint32Array = buildCrcTable();

function buildCrcTable(): Uint32Array {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
}

function crc32(buf: Buffer, start: number, end: number): number {
  let crc = 0xffffffff;
  for (let i = start; i < end; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Small helpers for reading big-endian fields out of the raw bytes.
function readU32BE(buf: Buffer, offset: number): number {
  return (
    ((buf[offset] << 24) |
      (buf[offset + 1] << 16) |
      (buf[offset + 2] << 8) |
      buf[offset + 3]) >>>
    0
  );
}

function readAscii(buf: Buffer, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(buf[offset + i]);
  }
  return out;
}

function fail(message: string): never {
  throw new Error(`verifyPNG: ${message}`);
}

// Chunk walk: validates structure and CRCs, collects the IDAT payloads and
// the IHDR fields, and insists the file ends with exactly one IEND chunk.
interface WalkResult {
  width: number;
  height: number;
  bitDepth: number;
  colourType: number;
  chunks: number;
  idat: Buffer[];
}

function walkChunks(buf: Buffer): WalkResult {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < signature.length; i += 1) {
    if (buf[i] !== signature[i]) {
      fail(`bad PNG signature byte ${i}: got 0x${buf[i].toString(16)}`);
    }
  }

  let offset = 8;
  let chunks = 0;
  let sawIHDR = false;
  let sawIEND = false;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colourType = 0;
  const idat: Buffer[] = [];

  while (offset < buf.length) {
    if (offset + 8 > buf.length) {
      fail(`truncated chunk header at offset ${offset}`);
    }
    const length = readU32BE(buf, offset);
    const type = readAscii(buf, offset + 4, 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) {
      fail(`chunk ${type} at offset ${offset} runs past end of file`);
    }

    const storedCrc = readU32BE(buf, dataEnd);
    const actualCrc = crc32(buf, offset + 4, dataEnd);
    if (storedCrc !== actualCrc) {
      fail(`CRC mismatch in ${type} at offset ${offset}: stored 0x${storedCrc.toString(16)}, computed 0x${actualCrc.toString(16)}`);
    }

    chunks += 1;

    if (type === 'IHDR') {
      if (sawIHDR) fail('duplicate IHDR chunk');
      if (length !== 13) fail(`IHDR length is ${length}, expected 13`);
      sawIHDR = true;
      width = readU32BE(buf, dataStart);
      height = readU32BE(buf, dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colourType = buf[dataStart + 9];
      if (buf[dataStart + 10] !== 0) fail(`unsupported compression method ${buf[dataStart + 10]}`);
      if (buf[dataStart + 11] !== 0) fail(`unsupported filter method ${buf[dataStart + 11]}`);
      if (buf[dataStart + 12] !== 0) fail(`interlaced PNG not supported (method ${buf[dataStart + 12]})`);
    } else if (type === 'IDAT') {
      if (!sawIHDR) fail('IDAT chunk appears before IHDR');
      if (sawIEND) fail('IDAT chunk appears after IEND');
      idat.push(buf.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      if (length !== 0) fail(`IEND length is ${length}, expected 0`);
      sawIEND = true;
      offset = dataEnd + 4;
      break;
    }

    offset = dataEnd + 4;
  }

  if (!sawIHDR) fail('missing IHDR chunk');
  if (!sawIEND) fail('missing IEND chunk');
  if (offset !== buf.length) {
    fail(`trailing bytes after IEND: file ends at ${buf.length}, IEND ends at ${offset}`);
  }
  if (idat.length === 0) fail('no IDAT chunks found');

  return { width, height, bitDepth, colourType, chunks, idat };
}

// Pixel statistics over the inflated scanlines. Each row starts with one
// filter byte followed by width * 3 bytes of RGB data. Rows may use any of
// the five PNG filter types, so each row is unfiltered into a reconstructed
// buffer first and the statistics are computed over the true pixels.
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function scanlineStats(raw: Buffer, width: number, height: number): PngStats {
  const rowBytes = 1 + width * 3;
  const expectedLength = rowBytes * height;
  if (raw.length !== expectedLength) {
    fail(`inflated IDAT length is ${raw.length}, expected ${expectedLength} (${height} rows x ${rowBytes} bytes)`);
  }

  // Unfilter every row into the true pixel bytes.
  const recon = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowBytes;
    const filterType = raw[rowStart];
    if (filterType < 0 || filterType > 4) {
      fail(`invalid filter type ${filterType} on row ${y}`);
    }
    const dst = y * width * 3;
    const up = y > 0 ? dst - width * 3 : -1;
    for (let i = 0; i < width * 3; i += 1) {
      const v = raw[rowStart + 1 + i];
      const a = i >= 3 ? recon[dst + i - 3] : 0;
      const b = up >= 0 ? recon[up + i] : 0;
      const c = up >= 0 && i >= 3 ? recon[up + i - 3] : 0;
      let pred = 0;
      if (filterType === 1) pred = a;
      else if (filterType === 2) pred = b;
      else if (filterType === 3) pred = (a + b) >> 1;
      else if (filterType === 4) pred = paeth(a, b, c);
      recon[dst + i] = (v + pred) & 0xff;
    }
  }

  let nonPaper = 0;
  let darkPixels = 0;
  const darkValues = new Set<number>();
  for (let p = 0; p < recon.length; p += 3) {
    const r = recon[p];
    const g = recon[p + 1];
    const b = recon[p + 2];
    const isPaper =
      r >= PAPER_CHANNEL_MIN && g >= PAPER_CHANNEL_MIN && b >= PAPER_CHANNEL_MIN;
    if (!isPaper) {
      nonPaper += 1;
      if (r <= DARK_CHANNEL_MAX && g <= DARK_CHANNEL_MAX && b <= DARK_CHANNEL_MAX) {
        darkPixels += 1;
        darkValues.add((r << 16) | (g << 8) | b);
      }
    }
  }

  return { bytes: 0, chunks: 0, nonPaper, darkInk: darkValues.size, darkPixels };
}

export function verifyPNG(path: string): PngStats {
  const buf = readFileSync(path);
  if (buf.length < 8 + 12 + 12) {
    fail(`file is only ${buf.length} bytes, too small to be a PNG`);
  }

  const walked = walkChunks(buf);

  if (walked.width !== EXPECTED_WIDTH || walked.height !== EXPECTED_HEIGHT) {
    fail(`dimensions are ${walked.width}x${walked.height}, expected ${EXPECTED_WIDTH}x${EXPECTED_HEIGHT}`);
  }
  if (walked.bitDepth !== EXPECTED_BIT_DEPTH) {
    fail(`bit depth is ${walked.bitDepth}, expected ${EXPECTED_BIT_DEPTH}`);
  }
  if (walked.colourType !== EXPECTED_COLOUR_TYPE) {
    fail(`colour type is ${walked.colourType}, expected ${EXPECTED_COLOUR_TYPE}`);
  }

  const compressed = Buffer.concat(walked.idat);
  let raw: Buffer;
  try {
    raw = inflateSync(compressed);
  } catch (err) {
    fail(`IDAT inflate failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  const stats = scanlineStats(raw, walked.width, walked.height);

  if (stats.nonPaper < MIN_NON_PAPER_PIXELS) {
    fail(`only ${stats.nonPaper} non-paper pixels, expected at least ${MIN_NON_PAPER_PIXELS} — image looks blank`);
  }
  if (stats.nonPaper >= walked.width * walked.height) {
    fail('no paper pixels at all — image looks corrupt');
  }
  if (stats.darkPixels < MIN_DARK_INK_PIXELS) {
    fail(`only ${stats.darkPixels} dark-ink pixels, expected at least ${MIN_DARK_INK_PIXELS} — text may be missing`);
  }
  if (stats.darkInk < MIN_DARK_INK_VALUES) {
    fail(`only ${stats.darkInk} distinct dark-ink values, expected at least ${MIN_DARK_INK_VALUES} — text may be missing`);
  }

  return {
    bytes: buf.length,
    chunks: walked.chunks,
    nonPaper: stats.nonPaper,
    darkInk: stats.darkInk,
    darkPixels: stats.darkPixels,
  };
}
