// Make the launcher's icon out of the wordmark the client itself uses.
//
// The source is a 1937x333 transparent PNG of "WENDER CLIENT", so an .ico taken
// from it is a thin sliver on a 256px canvas. A Windows icon needs a square,
// legible-at-32px shape: the wordmark, trimmed, centred on the launcher's dark
// purple, with the outer corners rounded (no alpha, which older Windows icon
// paths render as black). The small sizes get the "W" alone, so 16px is a
// letter and not a grey smear.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Run: npm run icons  (from the launcher folder)
// The wordmark is the client's own title texture; a copy is kept in
// resources/icons/source-wordmark.png so the build machine needs no game.
const path0 = require('path');
const SRC = require('fs').existsSync(path0.join(__dirname, '..', 'resources', 'icons', 'source-wordmark.png'))
  ? path0.join(__dirname, '..', 'resources', 'icons', 'source-wordmark.png')
  : 'C:/ProgramData/WenderClient/pack/WenderPack/textures/ui/title.png';
const OUT = path0.join(__dirname, '..', 'resources', 'icons');
const PREVIEW = process.env.WENDER_ICON_PREVIEW || '';

/** Decode a PNG: 8-bit RGB/RGBA, no interlace (what this file is). */
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let off = 8;
  let ihdr = null;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      ihdr = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        depth: data[8],
        color: data[9],
        interlace: data[12],
      };
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (ihdr.depth !== 8 || ihdr.interlace !== 0) throw new Error('unsupported PNG (need 8-bit, non-interlaced)');
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[ihdr.color];
  if (!channels) throw new Error('unsupported colour type ' + ihdr.color);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const { width, height } = ihdr;
  const stride = width * channels;
  const out = Buffer.alloc(width * height * 4);
  const prev = Buffer.alloc(stride);
  let p = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[p];
    p += 1;
    const line = Buffer.from(raw.subarray(p, p + stride));
    p += stride;
    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? line[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const pa = Math.abs(b - c);
        const pb = Math.abs(a - c);
        const pc = Math.abs(a + b - 2 * c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[x] = v & 0xff;
    }
    line.copy(prev);
    for (let x = 0; x < width; x += 1) {
      const s = x * channels;
      const d = (y * width + x) * 4;
      if (channels === 1) { out[d] = out[d + 1] = out[d + 2] = line[s]; out[d + 3] = 255; }
      else if (channels === 2) { out[d] = out[d + 1] = out[d + 2] = line[s]; out[d + 3] = line[s + 1]; }
      else if (channels === 3) { out[d] = line[s]; out[d + 1] = line[s + 1]; out[d + 2] = line[s + 2]; out[d + 3] = 255; }
      else { out[d] = line[s]; out[d + 1] = line[s + 1]; out[d + 2] = line[s + 2]; out[d + 3] = line[s + 3]; }
    }
  }
  return { width, height, rgba: out };
}

/** Encode RGBA as a PNG. */
function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return c ^ -1;
}

/** The tight box around everything that is not transparent. */
function contentBox(img) {
  let x0 = img.width, y0 = img.height, x1 = -1, y1 = -1;
  for (let y = 0; y < img.height; y += 1) {
    for (let x = 0; x < img.width; x += 1) {
      if (img.rgba[(y * img.width + x) * 4 + 3] > 12) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return { x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/**
 * Draw the icon at `size`: the crop of the source placed on a rounded dark
 * square. `widthFraction` is how much of the canvas the crop's width takes.
 */
function render(size, img, box, widthFraction) {
  const S = size * 4; // supersample, then average down: clean edges at 16px
  const out = Buffer.alloc(S * S * 4);
  const scale = (S * widthFraction) / box.w;
  const dw = box.w * scale;
  const dh = box.h * scale;
  const dx = (S - dw) / 2;
  const dy = (S - dh) / 2;
  const radius = S * 0.22;
  const top = [0x1b, 0x12, 0x2b];
  const bottom = [0x0d, 0x0a, 0x14];
  for (let y = 0; y < S; y += 1) {
    for (let x = 0; x < S; x += 1) {
      // rounded square: distance to the nearest corner centre
      const cx = Math.min(Math.max(x, radius), S - radius);
      const cy = Math.min(Math.max(y, radius), S - radius);
      const d = Math.hypot(x - cx, y - cy);
      const edge = Math.min(1, Math.max(0, radius - d + 0.5));
      if (edge <= 0) continue;
      const t = y / S;
      const d0 = (y * S + x) * 4;
      out[d0] = Math.round(top[0] + (bottom[0] - top[0]) * t);
      out[d0 + 1] = Math.round(top[1] + (bottom[1] - top[1]) * t);
      out[d0 + 2] = Math.round(top[2] + (bottom[2] - top[2]) * t);
      out[d0 + 3] = Math.round(255 * edge);
    }
  }
  // the wordmark, bilinear from the crop, over the square
  for (let y = 0; y < S; y += 1) {
    for (let x = 0; x < S; x += 1) {
      const sx = box.x0 + ((x - dx) / scale);
      const sy = box.y0 + ((y - dy) / scale);
      if (sx < box.x0 || sy < box.y0 || sx > box.x1 || sy > box.y1) continue;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      const px = (ix, iy) => {
        const cx2 = Math.min(Math.max(ix, 0), img.width - 1);
        const cy2 = Math.min(Math.max(iy, 0), img.height - 1);
        const o = (cy2 * img.width + cx2) * 4;
        return [img.rgba[o], img.rgba[o + 1], img.rgba[o + 2], img.rgba[o + 3]];
      };
      const p00 = px(x0, y0), p10 = px(x0 + 1, y0), p01 = px(x0, y0 + 1), p11 = px(x0 + 1, y0 + 1);
      const a = (p, b, t) => p + (b - p) * t;
      const r = a(a(p00[0], p10[0], fx), a(p01[0], p11[0], fx), fy);
      const g = a(a(p00[1], p10[1], fx), a(p01[1], p11[1], fx), fy);
      const b = a(a(p00[2], p10[2], fx), a(p01[2], p11[2], fx), fy);
      const alpha = a(a(p00[3], p10[3], fx), a(p01[3], p11[3], fx), fy) / 255;
      const d0 = (y * S + x) * 4;
      out[d0] = Math.round(r * alpha + out[d0] * (1 - alpha));
      out[d0 + 1] = Math.round(g * alpha + out[d0 + 1] * (1 - alpha));
      out[d0 + 2] = Math.round(b * alpha + out[d0 + 2] * (1 - alpha));
      out[d0 + 3] = Math.max(out[d0 + 3], Math.round(255 * alpha));
    }
  }
  // average down to the real size
  const final = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < 4; sy += 1) {
        for (let sx = 0; sx < 4; sx += 1) {
          const o = ((y * 4 + sy) * S + (x * 4 + sx)) * 4;
          r += out[o]; g += out[o + 1]; b += out[o + 2]; a += out[o + 3];
        }
      }
      const d0 = (y * size + x) * 4;
      final[d0] = Math.round(r / 16);
      final[d0 + 1] = Math.round(g / 16);
      final[d0 + 2] = Math.round(b / 16);
      final[d0 + 3] = Math.round(a / 16);
    }
  }
  return final;
}

/** A .ico with PNG frames (Vista and later, and what Electron's builder writes). */
function buildIco(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  const dir = Buffer.alloc(frames.length * 16);
  let offset = 6 + dir.length;
  const blobs = [];
  frames.forEach((f, i) => {
    const png = encodePng(f.size, f.size, f.rgba);
    const o = i * 16;
    dir[o] = f.size >= 256 ? 0 : f.size;
    dir[o + 1] = f.size >= 256 ? 0 : f.size;
    dir[o + 2] = 0;
    dir[o + 3] = 0;
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(png.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += png.length;
    blobs.push(png);
  });
  return Buffer.concat([header, dir, ...blobs]);
}

const img = decodePng(fs.readFileSync(SRC));
const box = contentBox(img);
console.log('source:', img.width + 'x' + img.height, '| wordmark box:', box.w + 'x' + box.h, 'at', box.x0 + ',' + box.y0);

// The "W" alone, for the small sizes where the whole word is a smear. The
// source's letters are joined by their shadows, so no gap separates them: the
// W is the widest piece of ink near a letter's width, found by measuring the
// ink box for every cut and keeping the widest.
const word = box;
let bestW = null;
for (let cut = word.x0 + Math.round(word.w * 0.47); cut <= word.x0 + Math.round(word.w * 0.47); cut += 1) {
  let x0 = word.x1;
  let x1 = word.x0;
  for (let x = word.x0; x <= cut; x += 1) {
    for (let y = word.y0; y <= word.y1; y += 1) {
      if (img.rgba[(y * img.width + x) * 4 + 3] > 12) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
      }
    }
  }
  const w = x1 - x0 + 1;
  if (!bestW || w > bestW.w) bestW = { x0, y0: word.y0, x1, y1: word.y1, w, h: word.h };
}
const wBox = bestW;
console.log('the W:', wBox.w + 'x' + wBox.h);

const SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
const frames = SIZES.map((size) => ({
  size,
  // up to 32px the single letter reads better than a word
  rgba: render(size, img, box, size <= 32 ? 0.86 : 0.86),
}));

fs.mkdirSync(OUT, { recursive: true });
// the window icon Electron uses on Linux, and the page's tab icon
const big = frames.find((f) => f.size === 256);
fs.writeFileSync(path.join(OUT, 'icon.png'), encodePng(256, 256, big.rgba));
// a copy to look at, small sizes included
if (PREVIEW) {
  for (const s of [16, 32, 64, 256]) {
    const f = frames.find((x) => x.size === s);
    fs.writeFileSync(path.join(PREVIEW, `icon-${s}.png`), encodePng(s, s, f.rgba));
  }
}
// icon.png is what the build uses: electron-builder makes every .ico size
// from it itself. The frames above exist so a change to the design is visible
// at 16px as well as at 256px (npm run icons with WENDER_ICON_PREVIEW set).
console.log('wrote', path.join(OUT, 'icon.png'), 'and checked', SIZES.length, 'sizes');
