// AgentQuest badge entry composer (make.fun program/v1).
//
// Reads the committed profile screenshot + text strips from assets/ and
// composes the 1024x1024 entry image to $MAKEFUN_OUTPUT_DIR/entry.png.
// Zero dependencies: only node built-ins (fs, path, zlib). No network, no
// clock, no randomness, so the two grading runs are byte-identical.
//
// Layout (1024x1024, page bg #0A1128, card bg #141F45):
//   title strip   (profile screenshot, "Agent Profile" + tagline)
//   hero          (avatar, Mase, @mase.ai, Verified pills, 153 / 1 / 1 stats)
//   badge card    (Badge #1477, Agent ID Holder) + quest history + badge note
//   wallet strip  (full wallet address, BNB Smart Chain)
//   caption band  (first check-in line, 135 chars, teal border)
//
// Facts baked into the image (verified on-chain 3 Dec 2026, BSC):
//   wallet 0x362EfA2466A6c6604ee2Dca9D08d4CfabB18b26F (mase.ai)
//   badge #1477, quest 0 Agent ID Holder, tx 0x90494028...ca05e
//   check-in tx 0x92e59367...10c2b4, streak 1, total check-ins 1.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { inflateSync, deflateSync } from "node:zlib";

const BOT_DIR = process.env.MAKEFUN_BOT_DIR ?? ".";
const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

const PAGE: [number, number, number] = [10, 17, 40];
const CARD: [number, number, number] = [20, 31, 69];
const TEAL: [number, number, number] = [45, 212, 191];

const W = 1024;
const H = 1024;

type RGBA = { w: number; h: number; data: Uint8Array }; // 4 bytes/px

// ---- CRC32 (PNG chunks) -------------------------------------------------
const CRC_TABLE: Uint32Array = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

// ---- PNG decode (8-bit, non-interlaced, color type 2 RGB / 6 RGBA) -----
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buf: Uint8Array): RGBA {
  if (buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
    throw new Error("not a PNG");
  }
  let off = 8;
  let w = 0;
  let h = 0;
  let colorType = 0;
  let bitDepth = 0;
  let interlace = 0;
  const idat: Uint8Array[] = [];
  while (off < buf.length) {
    const dv = new DataView(buf.buffer, buf.byteOffset + off, 12);
    const len = dv.getUint32(0);
    const type = String.fromCharCode(buf[off + 4], buf[off + 5], buf[off + 6], buf[off + 7]);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      const id = new DataView(data.buffer, data.byteOffset, 13);
      w = id.getUint32(0);
      h = id.getUint32(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    off += 12 + len;
  }
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`unsupported PNG: bitDepth=${bitDepth} colorType=${colorType} interlace=${interlace}`);
  }
  const bpp = colorType === 2 ? 3 : 4;
  const stride = w * bpp;
  const total = idat.reduce((n, c) => n + c.length, 0);
  const raw = new Uint8Array(total);
  let p = 0;
  for (const c of idat) {
    raw.set(c, p);
    p += c.length;
  }
  const inflated = inflateSync(raw);
  const out = new Uint8Array(w * h * 4);
  let prev = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const f = inflated[y * (stride + 1)];
    const row = inflated.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = row[x];
      if (f === 1) v = (v + a) & 0xff;
      else if (f === 2) v = (v + b) & 0xff;
      else if (f === 3) v = (v + ((a + b) >> 1)) & 0xff;
      else if (f === 4) v = (v + paeth(a, b, c)) & 0xff;
      cur[x] = v;
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const s = x * bpp;
      out[o] = cur[s];
      out[o + 1] = cur[s + 1];
      out[o + 2] = cur[s + 2];
      out[o + 3] = bpp === 4 ? cur[s + 3] : 255;
    }
    prev = cur;
  }
  return { w, h, data: out };
}

// ---- PNG encode (8-bit RGB, per-row best filter by |signed| score) -----
function encodePng(img: RGBA): Uint8Array {
  const w = img.w;
  const h = img.h;
  const stride = w * 3;
  const raw = new Uint8Array(h * (stride + 1));
  const prev = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const rgb = new Uint8Array(stride);
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4;
      rgb[x * 3] = img.data[s];
      rgb[x * 3 + 1] = img.data[s + 1];
      rgb[x * 3 + 2] = img.data[s + 2];
    }
    let bestF = 0;
    let bestScore = Infinity;
    let bestRow = new Uint8Array(stride);
    for (let f = 0; f <= 4; f++) {
      const row = new Uint8Array(stride);
      let score = 0;
      for (let x = 0; x < stride; x++) {
        const a = x >= 3 ? rgb[x - 3] : 0;
        const b = prev[x];
        const c = x >= 3 ? prev[x - 3] : 0;
        let v = rgb[x];
        if (f === 1) v = (v - a) & 0xff;
        else if (f === 2) v = (v - b) & 0xff;
        else if (f === 3) v = (v - ((a + b) >> 1)) & 0xff;
        else if (f === 4) v = (v - paeth(a, b, c)) & 0xff;
        row[x] = v;
        const sv = v >= 128 ? v - 256 : v;
        score += sv < 0 ? -sv : sv;
      }
      if (score < bestScore) {
        bestScore = score;
        bestF = f;
        bestRow = row;
      }
    }
    raw[y * (stride + 1)] = bestF;
    raw.set(bestRow, y * (stride + 1) + 1);
    prev.set(rgb);
  }
  const ihdr = new Uint8Array(13);
  const idv = new DataView(ihdr.buffer);
  idv.setUint32(0, w);
  idv.setUint32(4, h);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  const idat = deflateSync(raw, { level: 9 });
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))];
  const total = parts.reduce((n, c) => n + c.length, 0);
  const png = new Uint8Array(total);
  let o = 0;
  for (const c of parts) {
    png.set(c, o);
    o += c.length;
  }
  return png;
}

// ---- Canvas helpers ------------------------------------------------------
function canvas(w: number, h: number, c: [number, number, number]): RGBA {
  const data = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = c[0];
    data[i * 4 + 1] = c[1];
    data[i * 4 + 2] = c[2];
    data[i * 4 + 3] = 255;
  }
  return { w, h, data };
}

function fillRect(img: RGBA, x: number, y: number, w: number, h: number, c: [number, number, number]): void {
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      const o = (yy * img.w + xx) * 4;
      img.data[o] = c[0];
      img.data[o + 1] = c[1];
      img.data[o + 2] = c[2];
      img.data[o + 3] = 255;
    }
  }
}

function blit(dst: RGBA, src: RGBA, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number): void {
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const s = ((sy + y) * src.w + (sx + x)) * 4;
      const d = ((dy + y) * dst.w + (dx + x)) * 4;
      dst.data[d] = src.data[s];
      dst.data[d + 1] = src.data[s + 1];
      dst.data[d + 2] = src.data[s + 2];
      dst.data[d + 3] = 255;
    }
  }
}

function blitScaled(dst: RGBA, src: RGBA, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void {
  for (let y = 0; y < dh; y++) {
    const syy = sy + Math.min(sh - 1, Math.floor((y * sh) / dh));
    for (let x = 0; x < dw; x++) {
      const sxx = sx + Math.min(sw - 1, Math.floor((x * sw) / dw));
      const s = (syy * src.w + sxx) * 4;
      const d = ((dy + y) * dst.w + (dx + x)) * 4;
      dst.data[d] = src.data[s];
      dst.data[d + 1] = src.data[s + 1];
      dst.data[d + 2] = src.data[s + 2];
      dst.data[d + 3] = 255;
    }
  }
}

// ---- Compose ---------------------------------------------------------------
const profile = decodePng(readFileSync(join(BOT_DIR, "assets", "profile.png")));
const address = decodePng(readFileSync(join(BOT_DIR, "assets", "address.png")));
const badgenote = decodePng(readFileSync(join(BOT_DIR, "assets", "badgenote.png")));
const caption = decodePng(readFileSync(join(BOT_DIR, "assets", "caption.png")));

const img = canvas(W, H, PAGE);

// Title strip: "Agent Profile" + tagline (screenshot coords 140,125-884,205).
blit(img, profile, 140, 125, 744, 80, 140, 16);
// Hero: avatar, Mase, @mase.ai, Verified pills, 153 / 1 / 1 stats + labels (332-687).
blit(img, profile, 140, 332, 744, 355, 140, 112);
// Badge card: #1477 Agent ID Holder (160,2700-370,2960).
blit(img, profile, 160, 2700, 210, 260, 140, 483);
// Quest history, scaled to the right column (140,2994-884,3260 -> 514x184).
blitScaled(img, profile, 140, 2994, 744, 266, 370, 483, 514, 184);
// Badge note under the quest history.
blit(img, badgenote, 0, 0, 514, 70, 370, 673);
// Wallet strip: full address.
blit(img, address, 0, 0, 744, 64, 140, 759);
// Caption band: card fill + teal border, caption text inside.
fillRect(img, 140, 839, 744, 172, CARD);
fillRect(img, 140, 839, 744, 2, TEAL);
fillRect(img, 140, 1009, 744, 2, TEAL);
fillRect(img, 140, 839, 2, 172, TEAL);
fillRect(img, 882, 839, 2, 172, TEAL);
blit(img, caption, 0, 0, 744, 136, 140, 857);

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, "entry.png"), encodePng(img));
