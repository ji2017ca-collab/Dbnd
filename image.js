/**
 * image.js — Recurso Image (equivalente a Image de Godot 4).
 *
 * El almacenamiento interno es siempre RGBA8 (un Uint8ClampedArray de width*height*4),
 * lo que simplifica todos los algoritmos. El campo `format` conserva el formato lógico
 * solicitado por el usuario para el inspector y la serialización.
 *
 * En el navegador se usa un `<canvas>` para generar data URLs y decodificar imágenes
 * (PNG/JPG/WebP/SVG) mediante `Image`. En Node no hay DOM: la codificación PNG se hace
 * con un compresor propio (bloques deflate sin compresión) y la decodificación incluye
 * un inflate completo, de modo que el mismo archivo funciona en ambos entornos.
 */
import { Resource } from '../core/object.js';
import { ClassDB } from '../core/class_db.js';
import { Vector2, Vector2i, Color, Rect2, clamp } from '../core/variant.js';
import {
  read_file_async, write_file_async, to_bytes, bytes_to_base64,
  create_canvas, image_to_rgba, clamp_rect, rect_to_ints, color_to_rgba8, make_local_path,
} from './resource_utils.js';

// ── Formatos (mismos valores que Godot 4) ───────────────────
export const FORMAT_L8 = 0;
export const FORMAT_LA8 = 1;
export const FORMAT_R8 = 2;
export const FORMAT_RG8 = 3;
export const FORMAT_RGB8 = 4;
export const FORMAT_RGBA8 = 5;
export const FORMAT_RGBA4444 = 6;
export const FORMAT_RGB565 = 7;
export const FORMAT_RF = 8;
export const FORMAT_RGF = 9;
export const FORMAT_RGBF = 10;
export const FORMAT_RGBAF = 11;
export const FORMAT_RH = 12;
export const FORMAT_RGH = 13;
export const FORMAT_RGBH = 14;
export const FORMAT_RGBAH = 15;
export const FORMAT_RGBE9995 = 16;
export const FORMAT_DXT1 = 17;
export const FORMAT_DXT3 = 18;
export const FORMAT_DXT5 = 19;
export const FORMAT_RGTC_R = 20;
export const FORMAT_RGTC_RG = 21;
export const FORMAT_BPTC_RGBA = 22;
export const FORMAT_BPTC_RGBF = 23;
export const FORMAT_BPTC_RGBFU = 24;
export const FORMAT_ETC = 25;
export const FORMAT_ETC2_R11 = 26;
export const FORMAT_ETC2_R11S = 27;
export const FORMAT_ETC2_RG11 = 28;
export const FORMAT_ETC2_RG11S = 29;
export const FORMAT_ETC2_RGB8 = 30;
export const FORMAT_ETC2_RGBA8 = 31;
export const FORMAT_ETC2_RGB8A1 = 32;
export const FORMAT_MAX = 33;

export const INTERPOLATE_NEAREST = 0;
export const INTERPOLATE_BILINEAR = 1;
export const INTERPOLATE_CUBIC = 2;
export const INTERPOLATE_TRILINEAR = 3;
export const INTERPOLATE_LANCZOS = 4;

export const COMPRESS_SOURCE = 0;
export const COMPRESS_FASTLZ = 1;
export const COMPRESS_ZSTD = 2;
export const COMPRESS_ZLIB = 3;
export const COMPRESS_BROTLI = 4;
export const COMPRESS_MAX = 5;

// ═══════════════════════════════════════════════════════════
// CRC32 / ADLER32 / ZLIB (sin dependencias)
// ═══════════════════════════════════════════════════════════

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC32 de un bloque de bytes (usado por los chunks PNG). */
export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** ADLER32 requerido por el flujo zlib. */
export function adler32(bytes) {
  let a = 1, b = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

/** Comprime con bloques deflate "stored" (válido aunque no reduzca tamaño). */
function zlib_store(raw) {
  const blocks = Math.max(1, Math.ceil(raw.length / 65535));
  const out = new Uint8Array(2 + blocks * 5 + raw.length + 4);
  let o = 0;
  out[o++] = 0x78; // CMF: deflate, ventana 32K
  out[o++] = 0x01; // FLG: sin diccionario, nivel más rápido
  for (let b = 0; b < blocks; b++) {
    const start = b * 65535;
    const len = Math.min(65535, raw.length - start);
    out[o++] = b === blocks - 1 ? 1 : 0; // BFINAL + BTYPE=00
    out[o++] = len & 0xff; out[o++] = (len >> 8) & 0xff;
    out[o++] = (~len) & 0xff; out[o++] = ((~len) >> 8) & 0xff;
    out.set(raw.subarray(start, start + len), o);
    o += len;
  }
  const ad = adler32(raw);
  out[o++] = (ad >>> 24) & 0xff; out[o++] = (ad >>> 16) & 0xff;
  out[o++] = (ad >>> 8) & 0xff; out[o++] = ad & 0xff;
  return out.subarray(0, o);
}

// ── Inflate (RFC 1951) ──────────────────────────────────────

class BitReader {
  constructor(bytes, offset = 0) {
    this.bytes = bytes;
    this.pos = offset;
    this.bit = 0;
    this.overrun = false;
  }
  read_bit() {
    if (this.pos >= this.bytes.length) { this.overrun = true; return 0; }
    const b = (this.bytes[this.pos] >> this.bit) & 1;
    if (++this.bit === 8) { this.bit = 0; this.pos++; }
    return b;
  }
  read_bits(n) {
    let v = 0;
    for (let i = 0; i < n; i++) v |= this.read_bit() << i;
    return v;
  }
  align() { if (this.bit) { this.bit = 0; this.pos++; } }
  read_byte() {
    if (this.bit) this.align();
    if (this.pos >= this.bytes.length) { this.overrun = true; return 0; }
    return this.bytes[this.pos++];
  }
}

/** Tabla de Huffman canónica construida a partir de longitudes de código. */
function build_huffman(lengths) {
  const counts = new Uint16Array(16);
  let max = 0;
  for (let i = 0; i < lengths.length; i++) { counts[lengths[i]]++; if (lengths[i] > max) max = lengths[i]; }
  counts[0] = 0;
  const offsets = new Uint16Array(16);
  let total = 0;
  for (let i = 1; i <= 15; i++) { offsets[i] = total; total += counts[i]; }
  const symbols = new Uint16Array(total);
  for (let i = 0; i < lengths.length; i++) {
    if (lengths[i]) symbols[offsets[lengths[i]]++] = i;
  }
  return { counts, symbols, max };
}

function huffman_decode(br, h) {
  let code = 0, first = 0, index = 0;
  for (let len = 1; len <= h.max; len++) {
    code |= br.read_bit();
    const count = h.counts[len];
    if (code - first < count) return h.symbols[index + (code - first)];
    index += count;
    first = (first + count) << 1;
    code <<= 1;
  }
  return -1;
}

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CLEN_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

let _fixed_lit = null, _fixed_dist = null;
function fixed_tables() {
  if (!_fixed_lit) {
    const lit = new Uint8Array(288);
    for (let i = 0; i < 144; i++) lit[i] = 8;
    for (let i = 144; i < 256; i++) lit[i] = 9;
    for (let i = 256; i < 280; i++) lit[i] = 7;
    for (let i = 280; i < 288; i++) lit[i] = 8;
    _fixed_lit = build_huffman(lit);
    const dist = new Uint8Array(30).fill(5);
    _fixed_dist = build_huffman(dist);
  }
  return { lit: _fixed_lit, dist: _fixed_dist };
}

/** Descomprime un flujo zlib/deflate a bytes. */
export function zlib_inflate(input) {
  const bytes = to_bytes(input);
  const br = new BitReader(bytes);
  // Cabecera zlib (2 bytes): validamos CMF/FLG y saltamos el diccionario si existe.
  const cmf = br.read_byte(), flg = br.read_byte();
  if ((cmf & 0x0f) !== 8) throw new Error('zlib_inflate(): cabecera zlib no válida');
  if (flg & 0x20) br.pos += 4;
  const chunks = [];
  let total = 0;
  for (;;) {
    const final = br.read_bit();
    const type = br.read_bits(2);
    if (type === 0) {
      br.align();
      const len = br.read_byte() | (br.read_byte() << 8);
      br.read_byte(); br.read_byte();
      const chunk = new Uint8Array(len);
      for (let i = 0; i < len; i++) chunk[i] = br.read_byte();
      chunks.push(chunk); total += len;
    } else if (type === 1 || type === 2) {
      let lit, dist;
      if (type === 1) { const f = fixed_tables(); lit = f.lit; dist = f.dist; }
      else {
        const hlit = br.read_bits(5) + 257;
        const hdist = br.read_bits(5) + 1;
        const hclen = br.read_bits(4) + 4;
        const clens = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) clens[CLEN_ORDER[i]] = br.read_bits(3);
        const clh = build_huffman(clens);
        const lens = new Uint8Array(hlit + hdist);
        let i = 0;
        while (i < lens.length) {
          const sym = huffman_decode(br, clh);
          if (sym < 0) break;
          if (sym < 16) lens[i++] = sym;
          else if (sym === 16) {
            const prev = i > 0 ? lens[i - 1] : 0;
            const rep = 3 + br.read_bits(2);
            for (let k = 0; k < rep && i < lens.length; k++) lens[i++] = prev;
          } else if (sym === 17) {
            const rep = 3 + br.read_bits(3);
            i += rep;
          } else {
            const rep = 11 + br.read_bits(7);
            i += rep;
          }
        }
        lit = build_huffman(lens.subarray(0, hlit));
        dist = build_huffman(lens.subarray(hlit));
      }
      const out = [];
      for (;;) {
        const sym = huffman_decode(br, lit);
        if (sym < 0 || br.overrun) break;
        if (sym < 256) out.push(sym);
        else if (sym === 256) break;
        else {
          const li = sym - 257;
          if (li >= LENGTH_BASE.length) break;
          const len = LENGTH_BASE[li] + br.read_bits(LENGTH_EXTRA[li]);
          const ds = huffman_decode(br, dist);
          if (ds < 0) break;
          const d = DIST_BASE[ds] + br.read_bits(DIST_EXTRA[ds]);
          for (let k = 0; k < len; k++) out.push(out[out.length - d] || 0);
        }
      }
      const chunk = Uint8Array.from(out);
      chunks.push(chunk); total += chunk.length;
    } else {
      throw new Error('zlib_inflate(): tipo de bloque reservado');
    }
    if (final || br.overrun) break;
  }
  const result = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { result.set(c, off); off += c.length; }
  return result;
}

// ═══════════════════════════════════════════════════════════
// PNG: codificación
// ═══════════════════════════════════════════════════════════

function png_chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  dv.setUint32(8 + data.length, crc);
  return out;
}

/** Codifica píxeles RGBA8 como PNG. Devuelve un Uint8Array listo para guardar. */
export function encode_png_rgba(width, height, rgba) {
  const stride = width * 4;
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filtro None: el más rápido y siempre válido
    raw.set(rgba.subarray(y * stride, y * stride + stride), y * (stride + 1) + 1);
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8;  // profundidad de bits
  ihdr[9] = 6;  // RGBA
  ihdr[10] = 0; // compresión deflate
  ihdr[11] = 0; // filtro adaptativo
  ihdr[12] = 0; // sin entrelazado
  const idat = zlib_store(raw);
  const chunks = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    png_chunk('IHDR', ihdr),
    png_chunk('IDAT', idat),
    png_chunk('IEND', new Uint8Array(0)),
  ];
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

// ═══════════════════════════════════════════════════════════
// PNG: decodificación
// ═══════════════════════════════════════════════════════════

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decodifica un PNG de 8/16 bits (sin entrelazado) a RGBA8. */
export function decode_png_rgba(bytes) {
  const data = to_bytes(bytes);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (data[i] !== sig[i]) throw new Error('decode_png_rgba(): firma PNG incorrecta');
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let off = 8, width = 0, height = 0, depth = 8, colorType = 6, interlace = 0;
  let palette = null, trns = null;
  const idat = [];
  while (off + 8 <= data.length) {
    const len = dv.getUint32(off);
    const type = String.fromCharCode(data[off + 4], data[off + 5], data[off + 6], data[off + 7]);
    const body = data.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = dv.getUint32(off + 8);
      height = dv.getUint32(off + 12);
      depth = body[8]; colorType = body[9]; interlace = body[12];
    } else if (type === 'PLTE') palette = body.slice();
    else if (type === 'tRNS') trns = body.slice();
    else if (type === 'IDAT') idat.push(body.slice());
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (interlace !== 0) throw new Error('decode_png_rgba(): PNG entrelazado no soportado');
  if (depth !== 8 && depth !== 16) throw new Error(`decode_png_rgba(): profundidad ${depth} no soportada`);
  let idatLen = 0;
  for (const c of idat) idatLen += c.length;
  const compressed = new Uint8Array(idatLen);
  let io = 0;
  for (const c of idat) { compressed.set(c, io); io += c.length; }
  const raw = zlib_inflate(compressed);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`decode_png_rgba(): tipo de color ${colorType} no soportado`);
  const bpp = channels * (depth / 8);
  const stride = width * bpp;
  const out = new Uint8ClampedArray(width * height * 4);
  let prev = new Uint8Array(stride);
  let p = 0;
  const sample = (row, index, channel) => {
    if (depth === 8) return row[index * bpp + channel];
    return row[index * bpp + channel * 2]; // 16 bits: tomamos el byte alto
  };
  for (let y = 0; y < height; y++) {
    if (p >= raw.length) break;
    const filter = raw[p++];
    const row = new Uint8Array(stride);
    for (let i = 0; i < stride; i++) {
      const x = raw[p++] || 0;
      const a = i >= bpp ? row[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v;
      switch (filter) {
        case 0: v = x; break;
        case 1: v = x + a; break;
        case 2: v = x + b; break;
        case 3: v = x + ((a + b) >> 1); break;
        case 4: v = x + paeth(a, b, c); break;
        default: v = x;
      }
      row[i] = v & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (colorType === 6) {
        out[o] = sample(row, x, 0); out[o + 1] = sample(row, x, 1);
        out[o + 2] = sample(row, x, 2); out[o + 3] = sample(row, x, 3);
      } else if (colorType === 2) {
        out[o] = sample(row, x, 0); out[o + 1] = sample(row, x, 1);
        out[o + 2] = sample(row, x, 2); out[o + 3] = 255;
      } else if (colorType === 0) {
        const g = sample(row, x, 0);
        out[o] = g; out[o + 1] = g; out[o + 2] = g; out[o + 3] = 255;
      } else if (colorType === 4) {
        const g = sample(row, x, 0);
        out[o] = g; out[o + 1] = g; out[o + 2] = g; out[o + 3] = sample(row, x, 1);
      } else if (colorType === 3 && palette) {
        const idx = row[x];
        out[o] = palette[idx * 3] ?? 0;
        out[o + 1] = palette[idx * 3 + 1] ?? 0;
        out[o + 2] = palette[idx * 3 + 2] ?? 0;
        out[o + 3] = trns && idx < trns.length ? trns[idx] : 255;
      }
    }
    prev = row;
  }
  return { width, height, data: out };
}

// ═══════════════════════════════════════════════════════════
// IMAGE
// ═══════════════════════════════════════════════════════════

export class Image extends Resource {
  constructor(width = 0, height = 0, mipmaps = false, format = FORMAT_RGBA8) {
    super();
    this.resource_name = '';
    this.width = 0;
    this.height = 0;
    this.format = format;
    this.has_mipmaps = !!mipmaps;
    this.__data = new Uint8ClampedArray(0);
    this.__canvas_cache = null;
    this.__dirty = true;
    this.resource_path = '';
    if (width > 0 && height > 0) this.create(width, height, mipmaps, format);
  }

  // ── Creación ──────────────────────────────────────────────
  /** Crea una imagen vacía (transparente). */
  create(width, height, use_mipmaps = false, format = FORMAT_RGBA8) {
    this.width = Math.max(0, Math.trunc(width));
    this.height = Math.max(0, Math.trunc(height));
    this.has_mipmaps = !!use_mipmaps;
    this.format = format;
    this.__data = new Uint8ClampedArray(this.width * this.height * 4);
    this.__invalidate();
    return 0;
  }
  /** Alias de create (Godot 4: create_empty). */
  create_empty(width, height, use_mipmaps = false, format = FORMAT_RGBA8) {
    return this.create(width, height, use_mipmaps, format);
  }
  /** Crea desde un buffer RGBA8 existente. */
  create_from_data(width, height, use_mipmaps, format, data) {
    this.width = Math.max(0, Math.trunc(width));
    this.height = Math.max(0, Math.trunc(height));
    this.has_mipmaps = !!use_mipmaps;
    this.format = format;
    const src = to_bytes(data);
    this.__data = new Uint8ClampedArray(this.width * this.height * 4);
    this.__data.set(src.subarray(0, Math.min(src.length, this.__data.length)));
    this.__invalidate();
    return 0;
  }
  __invalidate() { this.__canvas_cache = null; this.__dirty = true; this.emit_changed(); }

  // ── Consultas ─────────────────────────────────────────────
  get_width() { return this.width; }
  get_height() { return this.height; }
  get_size() { return new Vector2i(this.width, this.height); }
  get_format() { return this.format; }
  has_mipmaps_data() { return this.has_mipmaps; }
  is_empty() { return this.width <= 0 || this.height <= 0 || this.__data.length === 0; }
  get_data() { return new Uint8Array(this.__data); }

  // ── Píxeles ───────────────────────────────────────────────
  get_pixel(x, y) {
    const xi = Math.trunc(x), yi = Math.trunc(y);
    if (xi < 0 || yi < 0 || xi >= this.width || yi >= this.height) return new Color(0, 0, 0, 0);
    const o = (yi * this.width + xi) * 4;
    return new Color(this.__data[o] / 255, this.__data[o + 1] / 255, this.__data[o + 2] / 255, this.__data[o + 3] / 255);
  }
  get_pixelv(point) { return this.get_pixel(point.x, point.y); }
  set_pixel(x, y, color) {
    const xi = Math.trunc(x), yi = Math.trunc(y);
    if (xi < 0 || yi < 0 || xi >= this.width || yi >= this.height) return;
    const [r, g, b, a] = color_to_rgba8(color);
    const o = (yi * this.width + xi) * 4;
    this.__data[o] = r; this.__data[o + 1] = g; this.__data[o + 2] = b; this.__data[o + 3] = a;
    this.__invalidate();
  }
  set_pixelv(point, color) { this.set_pixel(point.x, point.y, color); }

  /** Rellena toda la imagen con un color. */
  fill(color) {
    const [r, g, b, a] = color_to_rgba8(color);
    for (let i = 0; i < this.__data.length; i += 4) {
      this.__data[i] = r; this.__data[i + 1] = g; this.__data[i + 2] = b; this.__data[i + 3] = a;
    }
    this.__invalidate();
  }

  /** Rellena un rectángulo (con recorte a los límites). */
  fill_rect(rect, color) {
    const r = clamp_rect(rect, this.width, this.height);
    const [cr, cg, cb, ca] = color_to_rgba8(color);
    for (let y = r.y; y < r.y + r.h; y++) {
      for (let x = r.x; x < r.x + r.w; x++) {
        const o = (y * this.width + x) * 4;
        this.__data[o] = cr; this.__data[o + 1] = cg; this.__data[o + 2] = cb; this.__data[o + 3] = ca;
      }
    }
    this.__invalidate();
  }

  // ── Copia entre imágenes ──────────────────────────────────
  /** Copia un rectángulo de otra imagen sin mezclar (sobrescribe). */
  blit_rect(src, src_rect, dst) {
    if (!(src instanceof Image) || src.is_empty()) return;
    const s = rect_to_ints(src_rect);
    const dx = Math.trunc(dst.x), dy = Math.trunc(dst.y);
    for (let y = 0; y < s.h; y++) {
      const sy = s.y + y, ty = dy + y;
      if (sy < 0 || sy >= src.height || ty < 0 || ty >= this.height) continue;
      for (let x = 0; x < s.w; x++) {
        const sx = s.x + x, tx = dx + x;
        if (sx < 0 || sx >= src.width || tx < 0 || tx >= this.width) continue;
        const so = (sy * src.width + sx) * 4, to = (ty * this.width + tx) * 4;
        this.__data[to] = src.__data[so];
        this.__data[to + 1] = src.__data[so + 1];
        this.__data[to + 2] = src.__data[so + 2];
        this.__data[to + 3] = src.__data[so + 3];
      }
    }
    this.__invalidate();
  }

  /** Copia usando una máscara: sólo se escriben píxeles donde la máscara tiene alpha. */
  blit_rect_mask(src, mask, src_rect, dst) {
    if (!(src instanceof Image) || src.is_empty()) return;
    const s = rect_to_ints(src_rect);
    const dx = Math.trunc(dst.x), dy = Math.trunc(dst.y);
    for (let y = 0; y < s.h; y++) {
      for (let x = 0; x < s.w; x++) {
        const sx = s.x + x, sy = s.y + y;
        const tx = dx + x, ty = dy + y;
        if (sx < 0 || sy < 0 || sx >= src.width || sy >= src.height) continue;
        if (tx < 0 || ty < 0 || tx >= this.width || ty >= this.height) continue;
        const m = mask instanceof Image ? mask.get_pixel(sx, sy) : new Color(1, 1, 1, 1);
        if (m.a <= 0.0) continue;
        const so = (sy * src.width + sx) * 4, to = (ty * this.width + tx) * 4;
        this.__data[to] = src.__data[so];
        this.__data[to + 1] = src.__data[so + 1];
        this.__data[to + 2] = src.__data[so + 2];
        this.__data[to + 3] = Math.round(src.__data[so + 3] * m.a);
      }
    }
    this.__invalidate();
  }

  /** Mezcla alpha "over" de un rectángulo de otra imagen. */
  blend_rect(src, src_rect, dst) {
    if (!(src instanceof Image) || src.is_empty()) return;
    const s = rect_to_ints(src_rect);
    const dx = Math.trunc(dst.x), dy = Math.trunc(dst.y);
    for (let y = 0; y < s.h; y++) {
      for (let x = 0; x < s.w; x++) {
        const sx = s.x + x, sy = s.y + y;
        const tx = dx + x, ty = dy + y;
        if (sx < 0 || sy < 0 || sx >= src.width || sy >= src.height) continue;
        if (tx < 0 || ty < 0 || tx >= this.width || ty >= this.height) continue;
        const so = (sy * src.width + sx) * 4, to = (ty * this.width + tx) * 4;
        const sa = src.__data[so + 3] / 255, da = this.__data[to + 3] / 255;
        const oa = sa + da * (1 - sa);
        if (oa <= 0) { this.__data[to + 3] = 0; continue; }
        for (let c = 0; c < 3; c++) {
          this.__data[to + c] = Math.round((src.__data[so + c] * sa + this.__data[to + c] * da * (1 - sa)) / oa);
        }
        this.__data[to + 3] = Math.round(oa * 255);
      }
    }
    this.__invalidate();
  }

  copy_from(src) {
    if (!(src instanceof Image)) return;
    this.width = src.width; this.height = src.height;
    this.format = src.format; this.has_mipmaps = src.has_mipmaps;
    this.__data = new Uint8ClampedArray(src.__data);
    this.__invalidate();
  }

  // ── Transformaciones ─────────────────────────────────────
  /** Cambia el tamaño con interpolación por vecino más cercano o bilineal. */
  resize(width, height, interpolation = INTERPOLATE_BILINEAR) {
    const nw = Math.max(1, Math.trunc(width)), nh = Math.max(1, Math.trunc(height));
    if (this.width <= 0 || this.height <= 0) { this.create(nw, nh); return; }
    if (nw === this.width && nh === this.height) return;
    const out = new Uint8ClampedArray(nw * nh * 4);
    const sx = this.width / nw, sy = this.height / nh;
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        const o = (y * nw + x) * 4;
        if (interpolation === INTERPOLATE_NEAREST) {
          const px = Math.min(this.width - 1, Math.floor((x + 0.5) * sx));
          const py = Math.min(this.height - 1, Math.floor((y + 0.5) * sy));
          const so = (py * this.width + px) * 4;
          out[o] = this.__data[so]; out[o + 1] = this.__data[so + 1];
          out[o + 2] = this.__data[so + 2]; out[o + 3] = this.__data[so + 3];
        } else {
          // Bilineal con muestreo en el centro del píxel destino
          const fx = clamp((x + 0.5) * sx - 0.5, 0, this.width - 1);
          const fy = clamp((y + 0.5) * sy - 0.5, 0, this.height - 1);
          const x0 = Math.floor(fx), y0 = Math.floor(fy);
          const x1 = Math.min(this.width - 1, x0 + 1), y1 = Math.min(this.height - 1, y0 + 1);
          const tx = fx - x0, ty = fy - y0;
          for (let c = 0; c < 4; c++) {
            const a = this.__data[(y0 * this.width + x0) * 4 + c];
            const b = this.__data[(y0 * this.width + x1) * 4 + c];
            const d = this.__data[(y1 * this.width + x0) * 4 + c];
            const e = this.__data[(y1 * this.width + x1) * 4 + c];
            out[o + c] = Math.round((a * (1 - tx) + b * tx) * (1 - ty) + (d * (1 - tx) + e * tx) * ty);
          }
        }
      }
    }
    this.width = nw; this.height = nh;
    this.__data = out;
    this.__invalidate();
  }

  flip_x() {
    const w = this.width, h = this.height;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w >> 1; x++) {
        const a = (y * w + x) * 4, b = (y * w + (w - 1 - x)) * 4;
        for (let c = 0; c < 4; c++) { const t = this.__data[a + c]; this.__data[a + c] = this.__data[b + c]; this.__data[b + c] = t; }
      }
    }
    this.__invalidate();
  }

  flip_y() {
    const w = this.width, h = this.height, row = w * 4;
    for (let y = 0; y < h >> 1; y++) {
      const a = y * row, b = (h - 1 - y) * row;
      for (let i = 0; i < row; i++) { const t = this.__data[a + i]; this.__data[a + i] = this.__data[b + i]; this.__data[b + i] = t; }
    }
    this.__invalidate();
  }

  /** Rota 90° en sentido horario (direction=1) o antihorario (direction=0). */
  rotate_90(direction) {
    const w = this.width, h = this.height;
    const out = new Uint8ClampedArray(w * h * 4);
    const clockwise = direction === 1 || direction === CLOCKWISE;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const nx = clockwise ? h - 1 - y : y;
        const ny = clockwise ? x : w - 1 - x;
        const so = (y * w + x) * 4, no = (ny * h + nx) * 4;
        out[no] = this.__data[so]; out[no + 1] = this.__data[so + 1];
        out[no + 2] = this.__data[so + 2]; out[no + 3] = this.__data[so + 3];
      }
    }
    this.width = h; this.height = w;
    this.__data = out;
    this.__invalidate();
  }

  /** Recorta la imagen a las esquinas superiores izquierdas indicadas. */
  crop(width, height) {
    const nw = Math.max(0, Math.min(this.width, Math.trunc(width)));
    const nh = Math.max(0, Math.min(this.height, Math.trunc(height)));
    const out = new Uint8ClampedArray(nw * nh * 4);
    for (let y = 0; y < nh; y++) out.set(this.__data.subarray(y * this.width * 4, (y * this.width + nw) * 4), y * nw * 4);
    this.width = nw; this.height = nh; this.__data = out;
    this.__invalidate();
  }

  /** Marca mipmaps (la generación real se delega al renderer, que puede usar WebGL). */
  generate_mipmaps(renormalize = false) {
    this.has_mipmaps = true;
    this.__mipmaps = [];
    let level = this;
    for (let i = 0; i < 12 && (level.width > 1 || level.height > 1); i++) {
      const copy = new Image();
      copy.copy_from(level);
      copy.resize(Math.max(1, level.width >> 1), Math.max(1, level.height >> 1), INTERPOLATE_BILINEAR);
      this.__mipmaps.push(copy);
      level = copy;
    }
    return 0;
  }
  clear_mipmaps() { this.has_mipmaps = false; this.__mipmaps = []; }
  get_mipmap_count() { return this.__mipmaps ? this.__mipmaps.length : 0; }

  /** Rectángulo mínimo que contiene píxeles no transparentes. */
  get_used_rect() {
    let minX = this.width, minY = this.height, maxX = -1, maxY = -1;
    for (let y = 0; y < this.height; y++) {
      for (let x = 0; x < this.width; x++) {
        if (this.__data[(y * this.width + x) * 4 + 3] > 0) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return new Rect2();
    return new Rect2(new Vector2(minX, minY), new Vector2(maxX - minX + 1, maxY - minY + 1));
  }

  /** Devuelve una nueva Image recortada a `rect`. */
  get_region(rect) {
    const r = clamp_rect(rect, this.width, this.height);
    const out = new Image(r.w, r.h, false, this.format);
    for (let y = 0; y < r.h; y++) {
      const so = ((r.y + y) * this.width + r.x) * 4;
      out.__data.set(this.__data.subarray(so, so + r.w * 4), y * r.w * 4);
    }
    return out;
  }

  /** Convierte el formato lógico (siempre guardamos RGBA8). */
  convert(format) {
    this.format = format;
    if (format === FORMAT_RGB8) {
      for (let i = 3; i < this.__data.length; i += 4) this.__data[i] = 255;
    }
    this.__invalidate();
    return 0;
  }

  // ── Canvas / HTML ────────────────────────────────────────
  /** Devuelve un canvas con la imagen dibujada (o null en Node). */
  __to_canvas() {
    if (this.__canvas_cache && !this.__dirty) return this.__canvas_cache;
    const c = create_canvas(this.width, this.height);
    if (!c) return null;
    const imgData = c.ctx.createImageData(this.width, this.height);
    imgData.data.set(this.__data);
    c.ctx.putImageData(imgData, 0, 0);
    this.__canvas_cache = c.canvas;
    this.__dirty = false;
    return c.canvas;
  }

  /** Convierte a data URL PNG (canvas en navegador, codificador propio en Node). */
  to_data_url() {
    const canvas = this.__to_canvas();
    if (canvas && typeof canvas.toDataURL === 'function') {
      try { return canvas.toDataURL('image/png'); } catch (e) { /* canvas contaminado: seguimos con el codificador */ }
    }
    const png = encode_png_rgba(this.width, this.height, this.__data);
    return 'data:image/png;base64,' + bytes_to_base64(png);
  }

  /** Serializa la imagen a bytes PNG. */
  save_png_to_buffer() {
    return encode_png_rgba(this.width, this.height, this.__data);
  }

  /** Guarda en disco vía `__fs.write_file`. Devuelve 0 si se programó la escritura. */
  save_png(path) {
    const bytes = this.save_png_to_buffer();
    if (path === undefined || path === null) {
      // Sin ruta: Godot abre un diálogo; aquí usamos una ruta local temporal
      path = make_local_path('image');
    }
    try {
      write_file_async(path, bytes).catch(e => console.error('[Image] save_png:', e));
      this.resource_path = path;
      return 0;
    } catch (e) {
      console.error('[Image] save_png:', e);
      return 1;
    }
  }

  /** Sustituye los píxeles desde un canvas/ImageData existente. */
  set_data_from_image_data(imageData) {
    this.width = imageData.width;
    this.height = imageData.height;
    this.__data = new Uint8ClampedArray(imageData.data);
    this.__invalidate();
  }

  // ── Carga ─────────────────────────────────────────────────
  /** Carga desde bytes (PNG; otros formatos requieren DOM). */
  load_from_buffer(bytes) {
    try {
      const decoded = decode_png_rgba(bytes);
      this.width = decoded.width;
      this.height = decoded.height;
      this.__data = decoded.data;
      this.format = FORMAT_RGBA8;
      this.__invalidate();
      return 0;
    } catch (e) {
      console.warn('[Image] no se pudo decodificar el buffer:', e.message);
      return 1;
    }
  }
  static create_from_buffer(bytes) {
    const img = new Image();
    return img.load_from_buffer(bytes) === 0 ? img : null;
  }

  /** Carga asíncrona desde una ruta o URL (usa canvas cuando existe DOM). */
  static async load(path) {
    const data = await read_file_async(path);
    const img = new Image();
    img.resource_path = path;
    if (data === null) {
      // Sin sistema de archivos: intentamos fetch/carga por URL en el navegador
      return Image.load_from_url(path);
    }
    const bytes = to_bytes(data);
    if (bytes.length >= 8 && bytes[0] === 137 && bytes[1] === 80) {
      img.load_from_buffer(bytes);
      return img;
    }
    return Image.__decode_with_dom(bytes, path, img);
  }

  /** Decodifica bytes usando el DOM (JPG/WebP/SVG) si está disponible. */
  static async __decode_with_dom(bytes, path, img = new Image()) {
    if (typeof Blob === 'undefined' || !globalThis.Image) {
      console.warn('[Image] sin DOM no se pueden decodificar formatos distintos de PNG:', path);
      return null;
    }
    const ext = String(path).split('.').pop().toLowerCase();
    const mime = ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png';
    const blob = new Blob([bytes], { type: mime });
    const url = URL.createObjectURL(blob);
    try {
      const { load_html_image } = await import('./resource_utils.js');
      const html = await load_html_image(url);
      if (!html) return null;
      const rgba = image_to_rgba(html);
      if (!rgba) return null;
      img.width = rgba.width; img.height = rgba.height;
      img.__data = rgba.data;
      img.format = FORMAT_RGBA8;
      img.__invalidate();
      return img;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /** Carga mediante una URL (usa el decodificador nativo del navegador). */
  static async load_from_url(url) {
    const { load_html_image } = await import('./resource_utils.js');
    const html = await load_html_image(url);
    if (!html) return null;
    const rgba = image_to_rgba(html);
    if (!rgba) return null;
    const img = new Image();
    img.resource_path = url;
    img.width = rgba.width; img.height = rgba.height;
    img.__data = rgba.data;
    return img;
  }

  to_string() { return `Image(${this.width}x${this.height}, format=${this.format})`; }
}

// Direcciones de rotación (Godot: CLOCKWISE=0, COUNTERCLOCKWISE=1)
export const CLOCKWISE = 0;
export const COUNTERCLOCKWISE = 1;

ClassDB.register_class(Image, {
  name: 'Image',
  base: 'Resource',
  category: 'Recursos',
  icon: 'image',
  properties: [
    { name: 'width', type: 'int', default: 0 },
    { name: 'height', type: 'int', default: 0 },
    { name: 'format', type: 'int', default: FORMAT_RGBA8 },
    { name: 'has_mipmaps', type: 'bool', default: false },
  ],
  brief: 'Imagen RGBA en memoria con carga/guardado PNG.',
});

/** Nombres de formato para el inspector. */
export function get_format_name(format) {
  const names = ['L8', 'LA8', 'R8', 'RG8', 'RGB8', 'RGBA8', 'RGBA4444', 'RGB565', 'RF', 'RGF', 'RGBF', 'RGBAF', 'RH', 'RGH', 'RGBH', 'RGBAH', 'RGBE9995', 'DXT1', 'DXT3', 'DXT5', 'RGTC_R', 'RGTC_RG', 'BPTC_RGBA', 'BPTC_RGBF', 'BPTC_RGBFU', 'ETC', 'ETC2_R11', 'ETC2_R11S', 'ETC2_RG11', 'ETC2_RG11S', 'ETC2_RGB8', 'ETC2_RGBA8', 'ETC2_RGB8A1'];
  return names[format] || 'RGBA8';
}
