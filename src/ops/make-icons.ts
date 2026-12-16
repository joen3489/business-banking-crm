/**
 * `node src/ops/make-icons.ts` writes the Home Screen icons into src/http/static/icons/.
 * A tiny PNG writer and a bank glyph drawn from rectangles and one triangle; no image library.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';

const BRAND_BLUE: Rgb = [31, 90, 168];
const WHITE: Rgb = [255, 255, 255];
const SAMPLES = 4;

type Rgb = readonly [number, number, number];
type Box = readonly [left: number, top: number, right: number, bottom: number];

/** The glyph in a unit square: pediment, entablature, four columns and a base. */
const BOXES: Box[] = [
  [0.2, 0.41, 0.8, 0.47],
  [0.24, 0.5, 0.33, 0.72],
  [0.38, 0.5, 0.47, 0.72],
  [0.53, 0.5, 0.62, 0.72],
  [0.67, 0.5, 0.76, 0.72],
  [0.18, 0.74, 0.82, 0.8],
];

function inTriangle(x: number, y: number): boolean {
  const top = 0.2;
  const base = 0.39;
  if (y < top || y > base) {
    return false;
  }
  const half = 0.3 * ((y - top) / (base - top));
  return Math.abs(x - 0.5) <= half;
}

function inGlyph(x: number, y: number): boolean {
  return (
    inTriangle(x, y) ||
    BOXES.some(([left, top, right, bottom]) => x >= left && x <= right && y >= top && y <= bottom)
  );
}

/** Fraction of the pixel covered by the glyph, from a grid of samples; `scale` shrinks it for maskable icons. */
function coverage(px: number, py: number, size: number, scale: number): number {
  let hits = 0;
  for (let sy = 0; sy < SAMPLES; sy += 1) {
    for (let sx = 0; sx < SAMPLES; sx += 1) {
      const x = (px + (sx + 0.5) / SAMPLES) / size;
      const y = (py + (sy + 0.5) / SAMPLES) / size;
      hits += inGlyph((x - 0.5) / scale + 0.5, (y - 0.5) / scale + 0.5) ? 1 : 0;
    }
  }
  return hits / (SAMPLES * SAMPLES);
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const check = Buffer.alloc(4);
  check.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, check]);
}

export function drawIcon(size: number, scale = 1): Buffer {
  const rows: Buffer[] = [];
  for (let py = 0; py < size; py += 1) {
    const row = Buffer.alloc(1 + size * 3);
    for (let px = 0; px < size; px += 1) {
      const share = coverage(px, py, size, scale);
      BRAND_BLUE.forEach((channel, index) => {
        row[1 + px * 3 + index] = Math.round(channel + ((WHITE[index] ?? 0) - channel) * share);
      });
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const ICONS: [file: string, size: number, scale: number][] = [
  ['icon-180.png', 180, 1],
  ['icon-192.png', 192, 1],
  ['icon-512.png', 512, 1],
  ['icon-maskable-512.png', 512, 0.78],
];

if (import.meta.main) {
  const folder = join(import.meta.dirname, '..', 'http', 'static', 'icons');
  mkdirSync(folder, { recursive: true });
  for (const [file, size, scale] of ICONS) {
    writeFileSync(join(folder, file), drawIcon(size, scale));
  }
  console.log(`Wrote ${ICONS.length} icons to ${folder}`);
}
