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
// resources/icons/icon-source.png so the build machine needs no game.
const path0 = require('path');
// The icon the upload put in resources/icons is the source now; the client's
// own title texture is the fallback on a machine without it.
const SRC = require('fs').existsSync(path0.join(__dirname, '..', 'resources', 'icons', 'icon-source.png'))
  ? path0.join(__dirname, '..', 'resources', 'icons', 'icon-source.png')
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
function contentBox(img, bg) {
  let x0 = img.width, y0 = img.height, x1 = -1, y1 = -1;
  for (let y = 0; y < img.height; y += 1) {
    for (let x = 0; x < img.width; x += 1) {
      const o = (y * img.width + x) * 4;
      const solid = img.rgba[o + 3] > 12;
      // a flat background is not artwork: skip pixels close to its colour
      const same = bg && Math.abs(img.rgba[o] - bg[0]) + Math.abs(img.rgba[o + 1] - bg[1]) + Math.abs(img.rgba[o + 2] - bg[2]) < 30;
      if (solid && !same) {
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
// the background colour: the source's own top-left pixel
const bgPixel = [img.rgba[0], img.rgba[1], img.rgba[2]];
const box = contentBox(img, bgPixel);
console.log('source:', img.width + 'x' + img.height, '| background:', '#' + bgPixel.map((v) => v.toString(16).padStart(2, '0')).join(''), '| artwork box:', box.w + 'x' + box.h, 'at', box.x0 + ',' + box.y0);

// A square icon: the artwork as it is, padded to a square with the colour of
// its own background (the upload's flat grey, or the launcher's dark purple
// when the source has no background), then the corners rounded off.
const square = Math.max(box.w, box.h);
const pad = Math.round(square * 0.08); // breathing room, as an app icon has
const canvasSize = square + pad * 2;
const art = {
  width: canvasSize,
  height: canvasSize,
  rgba: Buffer.alloc(canvasSize * canvasSize * 4),
};
// the background: the source's corner pixel, if the upload has one
// The artwork's grey is a placeholder from the upload; the launcher's own dark
// purple is what an icon of Wender Client should sit on. WENDER_ICON_BG=source
// keeps the upload's colour instead.
const corner = process.env.WENDER_ICON_BG === 'source' && img.rgba[3] > 200 ? bgPixel : [0x1b, 0x12, 0x2b];
for (let i = 0; i < canvasSize * canvasSize; i += 1) {
  art.rgba[i * 4] = corner[0];
  art.rgba[i * 4 + 1] = corner[1];
  art.rgba[i * 4 + 2] = corner[2];
  art.rgba[i * 4 + 3] = 255;
}
const dropBackground = process.env.WENDER_ICON_BG !== 'source';
const offX = Math.round((canvasSize - box.w) / 2);
const offY = Math.round((canvasSize - box.h) / 2);
for (let y = 0; y < box.h; y += 1) {
  for (let x = 0; x < box.w; x += 1) {
    const s0 = ((box.y0 + y) * img.width + (box.x0 + x)) * 4;
    const d0 = ((offY + y) * canvasSize + (offX + x)) * 4;
    const a = img.rgba[s0 + 3] / 255;
    if (a === 0) continue;
    // The upload's grey - the flat background and the soft glow around the
    // letters - is a placeholder, not the lettering. Only purple ink is copied,
    // so the icon sits on one colour and stays legible at 32px.
    if (dropBackground) {
      const r = img.rgba[s0];
      const g = img.rgba[s0 + 1];
      const bl = img.rgba[s0 + 2];
      const ink = (bl - g) / 255; // 0 for grey, high for the purple
      if (ink < 0.12) continue;
    }
    const w = dropBackground ? Math.min(1, Math.max(0, ((img.rgba[s0 + 2] - img.rgba[s0 + 1]) / 255 - 0.08) / 0.22)) : a;
    art.rgba[d0] = Math.round(img.rgba[s0] * w + art.rgba[d0] * (1 - w));
    art.rgba[d0 + 1] = Math.round(img.rgba[s0 + 1] * w + art.rgba[d0 + 1] * (1 - w));
    art.rgba[d0 + 2] = Math.round(img.rgba[s0 + 2] * w + art.rgba[d0 + 2] * (1 - w));
  }
}
// rounded corners: Windows draws an .ico as a square, so the corners are
// clipped to a rounded square here instead of left as a hard box
const radius = canvasSize * 0.19;
for (let y = 0; y < canvasSize; y += 1) {
  for (let x = 0; x < canvasSize; x += 1) {
    const cx = Math.min(Math.max(x, radius), canvasSize - radius);
    const cy = Math.min(Math.max(y, radius), canvasSize - radius);
    if (Math.hypot(x - cx, y - cy) > radius) art.rgba[(y * canvasSize + x) * 4 + 3] = 0;
  }
}

const SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
const frames = SIZES.map((size) => ({ size, rgba: render(size, art, { x0: 0, y0: 0, x1: canvasSize - 1, y1: canvasSize - 1, w: canvasSize, h: canvasSize }, 1) }));

// The icon the build uses. electron-builder makes every .ico size from this
// one, so it has to be the artwork and nothing else - not the uploaded canvas
// with its grey box around it.
const big = frames[frames.length - 1];
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'icon.png'), encodePng(256, 256, big.rgba));

// A look at the small sizes, when asked for one: an icon is judged at 16px.
if (PREVIEW) {
  for (const f of frames) {
    fs.writeFileSync(path.join(PREVIEW, `icon-${f.size}.png`), encodePng(f.size, f.size, f.rgba));
  }
}

console.log('wrote', path.join(OUT, 'icon.png'), 'and checked', SIZES.length, 'sizes');
