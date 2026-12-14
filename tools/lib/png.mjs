// Minimal PNG reader/writer, enough to paint an opaque rectangle over a region
// of a screenshot without a dependency on an image library.
//
// Supported: 8-bit greyscale, greyscale+alpha, RGB and RGBA, non-interlaced —
// what headless Chromium's `Page.captureScreenshot` emits. Anything else throws
// rather than guessing. Ancillary chunks are carried through untouched (the
// privacy gate reads their text payloads; see tools/lib/redact.mjs).
//
//   const image = readPng(buffer);       // { width, height, channels, data }
//   fillRect(image, rect, [r, g, b]);    // in place
//   const bytes = writePng(image);       // re-encoded, filter type 0 rows

import { deflateSync, inflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let c = -1;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** Every chunk of a PNG file, in order, with its payload decoded. */
export function readChunks(buffer) {
  if (!buffer.subarray(0, 8).equals(SIGNATURE)) throw new Error("not a PNG file");
  const chunks = [];
  let offset = 8;
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    chunks.push({ type, data });
    if (type === "IEND") break;
    offset += length + 12;
  }
  return chunks;
}

const CHANNELS = { 0: 1, 4: 2, 2: 3, 6: 4 };

/** An 8-bit, non-interlaced PNG as `{ width, height, channels, data, chunks }`. */
export function readPng(buffer) {
  const chunks = readChunks(buffer);
  const header = chunks.find((chunk) => chunk.type === "IHDR");
  if (!header) throw new Error("PNG without an IHDR chunk");
  const width = header.data.readUInt32BE(0);
  const height = header.data.readUInt32BE(4);
  const bitDepth = header.data[8];
  const colourType = header.data[9];
  const interlace = header.data[12];
  const channels = CHANNELS[colourType];
  if (bitDepth !== 8 || !channels) throw new Error(`unsupported PNG: bit depth ${bitDepth}, colour type ${colourType}`);
  if (interlace !== 0) throw new Error("unsupported PNG: interlaced");

  const raw = inflateSync(Buffer.concat(chunks.filter((chunk) => chunk.type === "IDAT").map((chunk) => chunk.data)));
  const stride = width * channels;
  const data = Buffer.alloc(stride * height);
  let previous = Buffer.alloc(stride);
  let offset = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[offset];
    offset += 1;
    const row = Buffer.from(raw.subarray(offset, offset + stride));
    offset += stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? row[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;
      switch (filter) {
        case 0:
          break;
        case 1:
          row[x] = (row[x] + left) & 0xff;
          break;
        case 2:
          row[x] = (row[x] + up) & 0xff;
          break;
        case 3:
          row[x] = (row[x] + ((left + up) >> 1)) & 0xff;
          break;
        case 4: {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          row[x] = (row[x] + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft)) & 0xff;
          break;
        }
        default:
          throw new Error(`unknown PNG filter ${filter}`);
      }
    }
    row.copy(data, y * stride);
    previous = row;
  }
  return { width, height, channels, data, chunks };
}

/** Replace a rectangle with one opaque colour (alpha forced opaque). */
export function fillRect(image, rect, [r, g, b]) {
  const { width, height, channels, data } = image;
  const left = Math.max(0, Math.floor(rect.left));
  const top = Math.max(0, Math.floor(rect.top));
  const right = Math.min(width, Math.ceil(rect.left + rect.width));
  const bottom = Math.min(height, Math.ceil(rect.top + rect.height));
  for (let y = top; y < bottom; y += 1) {
    for (let x = left; x < right; x += 1) {
      const at = (y * width + x) * channels;
      data[at] = r;
      if (channels >= 3) {
        data[at + 1] = g;
        data[at + 2] = b;
      }
      if (channels === 2 || channels === 4) data[at + channels - 1] = 255;
    }
  }
  return { left, top, width: right - left, height: bottom - top };
}

/** The pixel at `(x, y)` as `[r, g, b]` (greyscale repeated). */
export function pixelAt(image, x, y) {
  const { width, channels, data } = image;
  const at = (y * width + x) * channels;
  if (channels <= 2) return [data[at], data[at], data[at]];
  return [data[at], data[at + 1], data[at + 2]];
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** Re-encode: IHDR and ancillary chunks as they were, one IDAT of filter-0 rows. */
export function writePng(image) {
  const { width, height, channels, data } = image;
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = image.chunks.find((entry) => entry.type === "IHDR")?.data[9] ?? (channels === 4 ? 6 : 2);
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  const kept = image.chunks.filter((entry) => !["IHDR", "IDAT", "IEND"].includes(entry.type));
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    ...kept.map((entry) => chunk(entry.type, entry.data)),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Text payloads of the ancillary chunks that can carry metadata (tEXt/iTXt/zTXt). */
export function textChunks(buffer) {
  const entries = [];
  for (const { type, data } of readChunks(buffer)) {
    if (type === "tEXt") entries.push({ type, text: data.toString("latin1") });
    else if (type === "iTXt") entries.push({ type, text: data.subarray(data.indexOf(0) + 3).toString("utf8") });
    else if (type === "zTXt") {
      const keywordEnd = data.indexOf(0);
      try {
        entries.push({ type, text: inflateSync(data.subarray(keywordEnd + 2)).toString("utf8") });
      } catch {
        entries.push({ type, text: "" });
      }
    }
  }
  return entries;
}
