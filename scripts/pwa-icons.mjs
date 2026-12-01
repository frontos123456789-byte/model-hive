import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'web', 'public');
const ink = [0x15, 0x13, 0x10, 255];
const paper = [0xf4, 0xef, 0xe6, 255];
const accent = [0xe2, 0x72, 0x4a, 255];

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([length, typeBuf, data, crc]);
}

function png(width, height, pixel) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * (width * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixel(x, y, width, height);
      const index = row + 1 + x * 4;
      raw[index] = r;
      raw[index + 1] = g;
      raw[index + 2] = b;
      raw[index + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const compressed = deflateSync(raw);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', compressed),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function pointInPolygon(x, y, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const xi = points[i][0];
    const yi = points[i][1];
    const xj = points[j][0];
    const yj = points[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function hexagon(cx, cy, radius) {
  return Array.from({ length: 6 }, (_, index) => {
    const angle = -Math.PI / 2 + (index * Math.PI) / 3;
    return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
  });
}

function iconPixel(maskable) {
  return (x, y, width, height) => {
    const cx = (width - 1) / 2;
    const cy = (height - 1) / 2;
    const scale = maskable ? 0.34 : 0.42;
    const outer = hexagon(cx, cy, width * scale);
    const inner = hexagon(cx, cy, width * scale * 0.46);
    if (pointInPolygon(x, y, inner)) return maskable ? paper : ink;
    if (pointInPolygon(x, y, outer)) return accent;
    return maskable ? accent : ink;
  };
}

function writePng(path, size, maskable) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, png(size, size, iconPixel(maskable)));
}

writePng(join(root, 'icons', 'icon-192.png'), 192, false);
writePng(join(root, 'icons', 'icon-512.png'), 512, false);
writePng(join(root, 'icons', 'icon-maskable-512.png'), 512, true);
writePng(join(root, 'apple-touch-icon.png'), 180, false);
const faviconPng = png(32, 32, iconPixel(false));
writeFileSync(join(root, 'favicon-32.png'), faviconPng);
const header = Buffer.alloc(22);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(1, 4);
header[6] = 32;
header[7] = 32;
header[8] = 0;
header[9] = 0;
header.writeUInt16LE(1, 10);
header.writeUInt16LE(32, 12);
header.writeUInt32LE(faviconPng.length, 14);
header.writeUInt32LE(22, 18);
writeFileSync(join(root, 'favicon.ico'), Buffer.concat([header, faviconPng]));
console.log('wrote PWA icons');
