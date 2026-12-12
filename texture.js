/**
 * texture.js — Texturas 2D: Texture2D, ImageTexture, CompressedTexture2D, AtlasTexture,
 * GradientTexture2D, NoiseTexture2D, AnimatedTexture y PlaceholderTexture2D.
 *
 * La carga acepta rutas `res://` (vía `globalThis.__fs`) o URLs (fetch). En el navegador
 * se aprovecha el decodificador nativo (PNG/JPG/WebP/SVG) creando un `<canvas>`; en Node
 * sólo se decodifican PNG, que es lo que necesitan las pruebas automatizadas.
 */
import { Resource, push_warning } from '../core/object.js';
import { ClassDB } from '../core/class_db.js';
import { Vector2, Vector2i, Color, Rect2, clamp } from '../core/variant.js';
import { Image, FORMAT_RGBA8, INTERPOLATE_BILINEAR } from './image.js';
import { Gradient } from './curve.js';
import {
  read_file_async, to_bytes, create_canvas, image_to_rgba, path_to_url,
  load_html_image, clamp_rect, rect_to_ints, make_local_path,
} from './resource_utils.js';
import { get_three_module, three_texture_from_canvas } from './three_bridge.js';

// Modos de repetición de GradientTexture2D
export const REPEAT_NONE = 0;
export const REPEAT = 1;
export const REPEAT_MIRROR = 2;
// Modos de relleno
export const FILL_LINEAR = 0;
export const FILL_RADIAL = 1;
export const FILL_SQUARE = 2;

/**
 * Carga una imagen desde `res://`, una URL relativa o una URL absoluta.
 * Devuelve `Image` o `null`.
 */
export async function load_image_from_path(path) {
  let bytes = null;
  const data = await read_file_async(path);
  if (data !== null && data !== undefined) bytes = to_bytes(data);
  if (!bytes && typeof fetch === 'function') {
    try {
      const res = await fetch(path_to_url(path));
      if (res.ok) bytes = new Uint8Array(await res.arrayBuffer());
    } catch (e) { /* la ruta no es accesible por HTTP */ }
  }
  if (!bytes || bytes.length === 0) {
    push_warning(`[Texture] no se encontró la imagen "${path}"`);
    return null;
  }
  if (bytes.length >= 8 && bytes[0] === 137 && bytes[1] === 80) {
    const img = new Image();
    img.load_from_buffer(bytes);
    img.resource_path = path;
    return img.is_empty() ? null : img;
  }
  return Image.__decode_with_dom(bytes, path);
}

// ═══════════════════════════════════════════════════════════
// TEXTURE2D
// ═══════════════════════════════════════════════════════════

export class Texture2D extends Resource {
  constructor(width = 0, height = 0) {
    super();
    this.__width = width | 0;
    this.__height = height | 0;
    this.__three = null;
    this.__three_dirty = true;
  }

  get_width() { return this.__width; }
  get_height() { return this.__height; }
  get_size() { return new Vector2(this.__width, this.__height); }
  /** Devuelve la Image subyacente (puede requerir carga asíncrona). */
  get_image() { return null; }
  has_alpha() { return true; }
  is_empty() { return this.__width <= 0 || this.__height <= 0; }

  /** Dibuja la textura en un CanvasItem (compatibilidad 2D). */
  draw(canvas_item, position, modulate = new Color(1, 1, 1, 1), transpose = false) {
    if (canvas_item && typeof canvas_item.draw_texture === 'function') {
      canvas_item.draw_texture(this, position, modulate);
    }
  }
  draw_rect(canvas_item, rect, tile, modulate = new Color(1, 1, 1, 1), transpose = false) {
    if (canvas_item && typeof canvas_item.draw_texture_rect === 'function') {
      canvas_item.draw_texture_rect(this, rect, tile, modulate, transpose);
    }
  }
  draw_rect_region(canvas_item, rect, src_rect, modulate = new Color(1, 1, 1, 1), transpose = false, clip_uv = true) {
    if (canvas_item && typeof canvas_item.draw_texture_rect_region === 'function') {
      canvas_item.draw_texture_rect_region(this, rect, src_rect, modulate, transpose, clip_uv);
    }
  }

  /** Canvas con la textura (para el renderer 2D). */
  __to_canvas() {
    const img = this.get_image();
    return img ? img.__to_canvas() : null;
  }

  /** Textura THREE (CanvasTexture) o `null` sin Three.js. */
  __to_three(opts = {}) {
    if (this.__three && !this.__three_dirty) return this.__three;
    const canvas = this.__to_canvas();
    this.__three = three_texture_from_canvas(canvas, opts);
    this.__three_dirty = false;
    return this.__three;
  }
  __invalidate_three() { this.__three_dirty = true; }

  /** Carga genérica: devuelve una ImageTexture. */
  static async load(path) {
    const img = await load_image_from_path(path);
    if (!img) return null;
    const tex = new ImageTexture();
    tex.create_from_image(img);
    tex.resource_path = path;
    return tex;
  }
}

ClassDB.register_class(Texture2D, {
  name: 'Texture2D',
  base: 'Resource',
  category: 'Recursos',
  icon: 'texture',
  abstract: true,
  properties: [],
  brief: 'Textura 2D base.',
});

// ═══════════════════════════════════════════════════════════
// IMAGETEXTURE
// ═══════════════════════════════════════════════════════════

export class ImageTexture extends Texture2D {
  constructor() {
    super();
    this.__image = null;
  }

  /** Crea la textura a partir de una Image. */
  create_from_image(image) {
    if (!(image instanceof Image)) { push_warning('[ImageTexture] create_from_image requiere una Image'); return; }
    this.__image = image;
    this.__width = image.get_width();
    this.__height = image.get_height();
    this.__invalidate_three();
    this.emit_changed();
  }

  /** Alias de create_from_image (Godot: set_image). */
  set_image(image) { this.create_from_image(image); }
  update(image) {
    if (image instanceof Image) this.create_from_image(image);
    else { this.__invalidate_three(); this.emit_changed(); }
  }

  get_image() { return this.__image; }
  has_alpha() {
    if (!this.__image) return false;
    const data = this.__image.__data;
    for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true;
    return false;
  }

  static create_from_image(image) {
    const t = new ImageTexture();
    t.create_from_image(image);
    return t;
  }
}

ClassDB.register_class(ImageTexture, {
  name: 'ImageTexture',
  base: 'Texture2D',
  category: 'Recursos',
  icon: 'texture',
  properties: [],
  brief: 'Textura creada a partir de una Image en memoria.',
});

// ═══════════════════════════════════════════════════════════
// COMPRESSEDTEXTURE2D
// ═══════════════════════════════════════════════════════════

export class CompressedTexture2D extends Texture2D {
  constructor() {
    super();
    this.__image = null;
    this.__path = '';
    this.__loading = null;
    this.__ready = false;
    this.__failed = false;
  }

  /** Carga diferida: la textura existe al instante y se rellena en cuanto hay imagen. */
  load_from_file(path) {
    this.__path = path;
    this.resource_path = path;
    this.__ready = false;
    this.__loading = load_image_from_path(path).then((img) => {
      if (!img) { this.__failed = true; return this; }
      this.__image = img;
      this.__width = img.get_width();
      this.__height = img.get_height();
      this.__ready = true;
      this.__invalidate_three();
      this.emit_changed();
      return this;
    });
    return this.__loading;
  }

  static async load(path) {
    const tex = new CompressedTexture2D();
    await tex.load_from_file(path);
    return tex;
  }

  is_ready() { return this.__ready; }
  has_failed() { return this.__failed; }
  /** Promesa que se resuelve cuando la imagen está decodificada. */
  when_ready() { return this.__loading || Promise.resolve(this); }

  get_image() { return this.__image; }
  get_size() {
    if (this.__image) return new Vector2(this.__width, this.__height);
    return new Vector2(this.__width, this.__height);
  }
}

ClassDB.register_class(CompressedTexture2D, {
  name: 'CompressedTexture2D',
  base: 'Texture2D',
  category: 'Recursos',
  icon: 'texture',
  properties: [
    { name: 'resource_path', type: 'String', default: '' },
  ],
  brief: 'Textura cargada desde archivo (PNG/JPG/WebP/SVG).',
});

// ═══════════════════════════════════════════════════════════
// ATLASTEXTURE
// ═══════════════════════════════════════════════════════════

export class AtlasTexture extends Texture2D {
  constructor() {
    super();
    this.atlas = null;
    this.region = new Rect2(0, 0, 0, 0);
    this.margin = new Rect2(0, 0, 0, 0);
    this.filter_clip = false;
  }

  set_atlas(texture) { this.atlas = texture; this.__refresh_size(); }
  get_atlas() { return this.atlas; }
  set_region(rect) { this.region = rect.clone(); this.__refresh_size(); }
  get_region() { return this.region.clone(); }
  set_margin(rect) { this.margin = rect.clone(); this.__refresh_size(); }
  get_margin() { return this.margin.clone(); }

  __refresh_size() {
    const r = this.region.grow_individual(this.margin.position.x, this.margin.position.y, this.margin.size.x, this.margin.size.y);
    this.__width = Math.max(0, Math.trunc(r.size.x));
    this.__height = Math.max(0, Math.trunc(r.size.y));
    this.__invalidate_three();
    this.emit_changed();
  }

  get_image() {
    const base = this.atlas?.get_image?.();
    if (!base) return null;
    const r = this.region.grow_individual(this.margin.position.x, this.margin.position.y, this.margin.size.x, this.margin.size.y);
    return base.get_region(r);
  }

  __to_canvas() {
    const base = this.atlas?.__to_canvas?.();
    if (!base) return null;
    const w = Math.max(1, this.__width), h = Math.max(1, this.__height);
    const c = create_canvas(w, h);
    if (!c) return null;
    const r = this.region.grow_individual(this.margin.position.x, this.margin.position.y, this.margin.size.x, this.margin.size.y);
    c.ctx.drawImage(base, r.position.x, r.position.y, r.size.x, r.size.y, 0, 0, w, h);
    return c.canvas;
  }
}

ClassDB.register_class(AtlasTexture, {
  name: 'AtlasTexture',
  base: 'Texture2D',
  category: 'Recursos',
  icon: 'atlas',
  properties: [
    { name: 'atlas', type: 'Resource', default: null },
    { name: 'region', type: 'Rect2', default: () => new Rect2() },
    { name: 'margin', type: 'Rect2', default: () => new Rect2() },
    { name: 'filter_clip', type: 'bool', default: false },
  ],
  brief: 'Región de otra textura usada como textura independiente.',
});

// ═══════════════════════════════════════════════════════════
// GRADIENTTEXTURE2D
// ═══════════════════════════════════════════════════════════

export class GradientTexture2D extends Texture2D {
  constructor() {
    super(64, 64);
    this.gradient = new Gradient();
    this.width = 64;
    this.height = 64;
    this.use_hdr = false;
    this.fill = FILL_LINEAR;
    this.fill_from = new Vector2(0, 0);
    this.fill_to = new Vector2(1, 0);
    this.repeat = REPEAT_NONE;
    this.__image = null;
  }

  set_gradient(g) { this.gradient = g; this.update(); }
  get_gradient() { return this.gradient; }
  set_width(w) { this.width = Math.max(1, Math.trunc(w)); this.update(); }
  set_height(h) { this.height = Math.max(1, Math.trunc(h)); this.update(); }

  /** Regenera la imagen a partir del gradiente. */
  update() {
    const w = Math.max(1, Math.trunc(this.width));
    const h = Math.max(1, Math.trunc(this.height));
    const img = new Image(w, h, false, FORMAT_RGBA8);
    const fx = this.fill_from.x, fy = this.fill_from.y;
    const tx = this.fill_to.x, ty = this.fill_to.y;
    const dx = tx - fx, dy = ty - fy;
    const len2 = dx * dx + dy * dy || 1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const u = w > 1 ? x / (w - 1) : 0;
        const v = h > 1 ? y / (h - 1) : 0;
        let t;
        if (this.fill === FILL_RADIAL) {
          const rx = u - fx, ry = v - fy;
          const radius = Math.sqrt(len2);
          t = radius > 1e-6 ? Math.sqrt(rx * rx + ry * ry) / radius : 0;
        } else if (this.fill === FILL_SQUARE) {
          const rx = Math.abs(u - fx), ry = Math.abs(v - fy);
          const radius = Math.max(Math.abs(dx), Math.abs(dy)) || 1;
          t = Math.max(rx, ry) / radius;
        } else {
          t = ((u - fx) * dx + (v - fy) * dy) / len2;
        }
        t = this.__apply_repeat(t);
        img.set_pixel(x, y, this.gradient ? this.gradient.sample(clamp(t, 0, 1)) : new Color(1, 1, 1, 1));
      }
    }
    this.__image = img;
    this.__width = w; this.__height = h;
    this.__invalidate_three();
    this.emit_changed();
  }

  __apply_repeat(t) {
    if (this.repeat === REPEAT) return t - Math.floor(t);
    if (this.repeat === REPEAT_MIRROR) {
      const m = ((t % 2) + 2) % 2;
      return m > 1 ? 2 - m : m;
    }
    return clamp(t, 0, 1);
  }

  get_image() { if (!this.__image) this.update(); return this.__image; }
  get_size() { return new Vector2(this.width, this.height); }
  get_width() { return Math.trunc(this.width); }
  get_height() { return Math.trunc(this.height); }
}

ClassDB.register_class(GradientTexture2D, {
  name: 'GradientTexture2D',
  base: 'Texture2D',
  category: 'Recursos',
  icon: 'gradient',
  properties: [
    { name: 'gradient', type: 'Resource', default: null },
    { name: 'width', type: 'int', default: 64 },
    { name: 'height', type: 'int', default: 64 },
    { name: 'use_hdr', type: 'bool', default: false },
    { name: 'fill', type: 'int', default: FILL_LINEAR },
    { name: 'fill_from', type: 'Vector2', default: () => new Vector2(0, 0) },
    { name: 'fill_to', type: 'Vector2', default: () => new Vector2(1, 0) },
    { name: 'repeat', type: 'int', default: REPEAT_NONE },
  ],
  brief: 'Textura generada a partir de un Gradient.',
});

// ═══════════════════════════════════════════════════════════
// RUIDO
// ═══════════════════════════════════════════════════════════

export const NOISE_TYPE_SIMPLEX = 0;
export const NOISE_TYPE_SIMPLEX_SMOOTH = 1;
export const NOISE_TYPE_CELLULAR = 2;
export const NOISE_TYPE_PERLIN = 3;
export const NOISE_TYPE_VALUE_CUBIC = 4;
export const NOISE_TYPE_VALUE = 5;

export const FRACTAL_NONE = 0;
export const FRACTAL_FBM = 1;
export const FRACTAL_RIDGED = 2;
export const FRACTAL_PING_PONG = 3;

/** Hash determinista de coordenadas enteras (base del ruido de valor). */
function hash2(ix, iy, seed) {
  let h = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177) | 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967295;
}

function fade(t) { return t * t * t * (t * (t * 6 - 15) + 10); }

/** Ruido de valor 2D en [0,1] con envoltura opcional (seamless). */
function value_noise2(x, y, seed, period = 0) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const wrap = (v) => period > 0 ? ((v % period) + period) % period : v;
  const v00 = hash2(wrap(ix), wrap(iy), seed);
  const v10 = hash2(wrap(ix + 1), wrap(iy), seed);
  const v01 = hash2(wrap(ix), wrap(iy + 1), seed);
  const v11 = hash2(wrap(ix + 1), wrap(iy + 1), seed);
  const ux = fade(fx), uy = fade(fy);
  const a = v00 + (v10 - v00) * ux;
  const b = v01 + (v11 - v01) * ux;
  return a + (b - a) * uy;
}

/** Gradiente pseudoaleatorio por vértice (Perlin). */
function grad2(ix, iy, seed, dx, dy) {
  const angle = hash2(ix, iy, seed) * Math.PI * 2;
  return Math.cos(angle) * dx + Math.sin(angle) * dy;
}

function perlin_noise2(x, y, seed, period = 0) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const wrap = (v) => period > 0 ? ((v % period) + period) % period : v;
  const x0 = wrap(ix), x1 = wrap(ix + 1), y0 = wrap(iy), y1 = wrap(iy + 1);
  const n00 = grad2(x0, y0, seed, fx, fy);
  const n10 = grad2(x1, y0, seed, fx - 1, fy);
  const n01 = grad2(x0, y1, seed, fx, fy - 1);
  const n11 = grad2(x1, y1, seed, fx - 1, fy - 1);
  const ux = fade(fx), uy = fade(fy);
  const a = n00 + (n10 - n00) * ux;
  const b = n01 + (n11 - n01) * ux;
  return (a + (b - a) * uy) * 1.414; // normalizado a ~[-1,1]
}

/** Ruido celular: distancia al punto de característica más cercano. */
function cellular_noise2(x, y, seed, period = 0) {
  const ix = Math.floor(x), iy = Math.floor(y);
  let best = 8;
  const wrap = (v) => period > 0 ? ((v % period) + period) % period : v;
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const cx = ix + ox, cy = iy + oy;
      const jx = hash2(wrap(cx), wrap(cy), seed);
      const jy = hash2(wrap(cx), wrap(cy), seed + 91);
      const dx = cx + jx - x, dy = cy + jy - y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < best) best = d;
    }
  }
  return clamp(best, 0, 1) * 2 - 1;
}

/** Recurso de ruido base. */
export class Noise extends Resource {
  get_noise_2d(x, y) { return 0; }
  get_noise_2dv(v) { return this.get_noise_2d(v.x, v.y); }
  get_noise_3d(x, y, z) { return 0; }
  get_noise_3dv(v) { return this.get_noise_3d(v.x, v.y, v.z); }
  get_image(width, height, invert = false, in_3d_space = false, normalize = true) {
    const img = new Image(width, height, false, FORMAT_RGBA8);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let n = this.get_noise_2d(x, y);
        if (invert) n = -n;
        const g = clamp((n + 1) * 0.5, 0, 1);
        img.set_pixel(x, y, new Color(g, g, g, 1));
      }
    }
    return img;
  }
}
ClassDB.register_class(Noise, {
  name: 'Noise',
  base: 'Resource',
  category: 'Recursos',
  icon: 'noise',
  abstract: true,
  properties: [],
  brief: 'Generador de ruido base.',
});

export class FastNoiseLite extends Noise {
  constructor() {
    super();
    this.noise_type = NOISE_TYPE_PERLIN;
    this.seed = 0;
    this.frequency = 0.01;
    this.offset = new Vector3(0, 0, 0);
    this.fractal_type = FRACTAL_FBM;
    this.fractal_octaves = 5;
    this.fractal_lacunarity = 2;
    this.fractal_gain = 0.5;
    this.fractal_weighted_strength = 0;
    this.fractal_ping_pong_strength = 2;
    this.cellular_distance_function = 1;
    this.cellular_jitter = 1;
    this.cellular_return_type = 0;
    this.domain_warp_enabled = false;
    this.domain_warp_type = 0;
    this.domain_warp_amplitude = 30;
    this.domain_warp_frequency = 0.05;
    this.domain_warp_fractal_type = 0;
    this.domain_warp_fractal_octaves = 5;
    this.__period = 0;
  }

  __base(x, y, z = 0) {
    const fx = x * this.frequency + this.offset.x;
    const fy = y * this.frequency + this.offset.y;
    switch (this.noise_type) {
      case NOISE_TYPE_VALUE: return value_noise2(fx, fy, this.seed, this.__period) * 2 - 1;
      case NOISE_TYPE_VALUE_CUBIC: return value_noise2(fx, fy, this.seed, this.__period) * 2 - 1;
      case NOISE_TYPE_CELLULAR: return cellular_noise2(fx, fy, this.seed, this.__period);
      case NOISE_TYPE_SIMPLEX:
      case NOISE_TYPE_SIMPLEX_SMOOTH:
      case NOISE_TYPE_PERLIN:
      default: return perlin_noise2(fx, fy, this.seed, this.__period);
    }
  }

  get_noise_2d(x, y) {
    let amp = 1, freq = 1, sum = 0, norm = 0;
    if (this.fractal_type === FRACTAL_NONE) return clamp(this.__base(x, y), -1, 1);
    const octaves = Math.max(1, Math.trunc(this.fractal_octaves));
    for (let i = 0; i < octaves; i++) {
      let n = this.__base(x * freq, y * freq);
      if (this.fractal_type === FRACTAL_RIDGED) n = 1 - Math.abs(n);
      else if (this.fractal_type === FRACTAL_PING_PONG) n = Math.abs(n * this.fractal_ping_pong_strength - 1) * 2 - 1;
      sum += n * amp;
      norm += amp;
      amp *= this.fractal_gain;
      freq *= this.fractal_lacunarity;
    }
    return clamp(sum / (norm || 1), -1, 1);
  }

  get_noise_3d(x, y, z) {
    // Aproximación 3D: combinación de dos planos desfasados
    return clamp((this.get_noise_2d(x + z * 0.7, y) + this.get_noise_2d(x, y + z * 0.7)) * 0.5, -1, 1);
  }
}

ClassDB.register_class(FastNoiseLite, {
  name: 'FastNoiseLite',
  base: 'Noise',
  category: 'Recursos',
  icon: 'noise',
  properties: [
    { name: 'noise_type', type: 'int', default: NOISE_TYPE_PERLIN },
    { name: 'seed', type: 'int', default: 0 },
    { name: 'frequency', type: 'float', default: 0.01 },
    { name: 'offset', type: 'Vector3', default: () => new Vector3() },
    { name: 'fractal_type', type: 'int', default: FRACTAL_FBM },
    { name: 'fractal_octaves', type: 'int', default: 5 },
    { name: 'fractal_lacunarity', type: 'float', default: 2 },
    { name: 'fractal_gain', type: 'float', default: 0.5 },
    { name: 'domain_warp_enabled', type: 'bool', default: false },
    { name: 'domain_warp_amplitude', type: 'float', default: 30 },
    { name: 'domain_warp_frequency', type: 'float', default: 0.05 },
  ],
  brief: 'Ruido Perlin/valor/celular configurable.',
});

// ═══════════════════════════════════════════════════════════
// NOISETEXTURE2D
// ═══════════════════════════════════════════════════════════

export class NoiseTexture2D extends Texture2D {
  constructor() {
    super(256, 256);
    this.width = 256;
    this.height = 256;
    this.invert = false;
    this.in_3d_space = false;
    this.generate_mipmaps = true;
    this.seamless = false;
    this.seamless_blend_skirt = 0.1;
    this.as_normal_map = false;
    this.bump_strength = 8;
    this.normalize = true;
    this.color_ramp = null;
    this.noise = new FastNoiseLite();
    this.__image = null;
  }

  set_noise(n) { this.noise = n; this.__image = null; }
  get_noise() { return this.noise; }
  set_color_ramp(g) { this.color_ramp = g; this.__image = null; }

  /** Genera (o devuelve cacheada) la imagen de ruido. */
  get_image() {
    if (this.__image) return this.__image;
    const w = Math.max(1, Math.trunc(this.width));
    const h = Math.max(1, Math.trunc(this.height));
    const img = new Image(w, h, false, FORMAT_RGBA8);
    const height = new Float32Array(w * h);
    const period = this.seamless ? Math.max(2, Math.round(w * this.noise.frequency)) : 0;
    if (this.noise && 'frequency' in this.noise) this.noise.__period = period;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let n = this.noise ? this.noise.get_noise_2d(x, y) : 0;
        if (this.invert) n = -n;
        height[y * w + x] = n;
        let color;
        if (this.color_ramp) color = this.color_ramp.sample(clamp((n + 1) * 0.5, 0, 1));
        else { const g = clamp((n + 1) * 0.5, 0, 1); color = new Color(g, g, g, 1); }
        img.set_pixel(x, y, color);
      }
    }
    if (this.as_normal_map) this.__apply_normal_map(img, height, w, h);
    if (this.generate_mipmaps) img.generate_mipmaps();
    this.__image = img;
    this.__width = w; this.__height = h;
    this.__invalidate_three();
    return img;
  }

  __apply_normal_map(img, height, w, h) {
    const strength = this.bump_strength;
    const at = (x, y) => height[((y + h) % h) * w + ((x + w) % w)];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
        const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
        const nx = -dx, ny = -dy, nz = 1;
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        img.set_pixel(x, y, new Color(
          nx / len * 0.5 + 0.5,
          ny / len * 0.5 + 0.5,
          nz / len * 0.5 + 0.5, 1));
      }
    }
  }

  get_size() { return new Vector2(this.width, this.height); }
  get_width() { return Math.trunc(this.width); }
  get_height() { return Math.trunc(this.height); }
}

ClassDB.register_class(NoiseTexture2D, {
  name: 'NoiseTexture2D',
  base: 'Texture2D',
  category: 'Recursos',
  icon: 'noise',
  properties: [
    { name: 'width', type: 'int', default: 256 },
    { name: 'height', type: 'int', default: 256 },
    { name: 'invert', type: 'bool', default: false },
    { name: 'in_3d_space', type: 'bool', default: false },
    { name: 'generate_mipmaps', type: 'bool', default: true },
    { name: 'seamless', type: 'bool', default: false },
    { name: 'seamless_blend_skirt', type: 'float', default: 0.1 },
    { name: 'as_normal_map', type: 'bool', default: false },
    { name: 'bump_strength', type: 'float', default: 8 },
    { name: 'normalize', type: 'bool', default: true },
    { name: 'color_ramp', type: 'Resource', default: null },
    { name: 'noise', type: 'Resource', default: null },
  ],
  brief: 'Textura de ruido procedural.',
});

// ═══════════════════════════════════════════════════════════
// ANIMATEDTEXTURE
// ═══════════════════════════════════════════════════════════

export class AnimatedTexture extends Texture2D {
  constructor() {
    super();
    this.__frames = new Map();
    this.frame_count = 1;
    this.fps = 4;
    this.speed_scale = 1;
    this.oneshot = false;
    this.pause = false;
    this.current_frame = 0;
    this.__time = 0;
  }

  set_frame_texture(frame, texture) {
    if (frame < 0 || frame >= 256) return;
    if (texture) this.__frames.set(frame, texture); else this.__frames.delete(frame);
    this.__refresh_size();
    this.emit_changed();
  }
  get_frame_texture(frame) { return this.__frames.get(frame) || null; }

  set_frame_count(n) { this.frame_count = clamp(Math.trunc(n), 1, 256); }
  get_frame_count() { return this.frame_count; }

  __refresh_size() {
    const t = this.get_frame_texture(this.current_frame) || this.__frames.values().next().value;
    if (t) { this.__width = t.get_width(); this.__height = t.get_height(); }
    this.__invalidate_three();
  }

  /** Avanza el tiempo de animación (lo llama el árbol de escena o el renderer). */
  __advance(delta) {
    if (this.pause) return;
    const count = Math.max(1, this.frame_count);
    this.__time += delta * this.speed_scale * this.fps;
    if (this.oneshot) {
      const last = count - 1;
      this.current_frame = Math.min(last, Math.floor(this.__time));
      if (this.current_frame >= last) this.__time = last;
    } else {
      this.current_frame = Math.floor(this.__time) % count;
    }
  }

  set_current_frame(frame) {
    this.current_frame = clamp(Math.trunc(frame), 0, Math.max(0, this.frame_count - 1));
    this.__refresh_size();
    this.emit_changed();
  }
  get_current_frame() { return this.current_frame; }

  get_image() {
    const t = this.get_frame_texture(this.current_frame) || this.get_frame_texture(0);
    return t ? t.get_image() : null;
  }

  __to_canvas() {
    const t = this.get_frame_texture(this.current_frame) || this.get_frame_texture(0);
    return t ? t.__to_canvas() : null;
  }
}

ClassDB.register_class(AnimatedTexture, {
  name: 'AnimatedTexture',
  base: 'Texture2D',
  category: 'Recursos',
  icon: 'texture',
  properties: [
    { name: 'frame_count', type: 'int', default: 1 },
    { name: 'fps', type: 'float', default: 4 },
    { name: 'speed_scale', type: 'float', default: 1 },
    { name: 'oneshot', type: 'bool', default: false },
    { name: 'pause', type: 'bool', default: false },
    { name: 'current_frame', type: 'int', default: 0 },
  ],
  brief: 'Textura animada por frames.',
});

// ═══════════════════════════════════════════════════════════
// PLACEHOLDERTEXTURE2D
// ═══════════════════════════════════════════════════════════

export class PlaceholderTexture2D extends Texture2D {
  constructor() {
    super(64, 64);
    this.size = new Vector2(64, 64);
    this.__image = null;
  }
  set_size(s) { this.size = s.clone(); this.__width = s.x; this.__height = s.y; this.__image = null; }
  get_size() { return this.size.clone(); }
  get_width() { return Math.trunc(this.size.x); }
  get_height() { return Math.trunc(this.size.y); }
  /** Godot devuelve null; aquí generamos una imagen transparente para que el renderer no falle. */
  get_image() {
    if (!this.__image) this.__image = new Image(Math.max(1, this.get_width()), Math.max(1, this.get_height()));
    return this.__image;
  }
}

ClassDB.register_class(PlaceholderTexture2D, {
  name: 'PlaceholderTexture2D',
  base: 'Texture2D',
  category: 'Recursos',
  icon: 'texture',
  properties: [
    { name: 'size', type: 'Vector2', default: () => new Vector2(64, 64) },
  ],
  brief: 'Textura de relleno mientras se carga el recurso real.',
});

/** Crea una textura simple de color (útil para pruebas y placeholders). */
export function make_color_texture(color, width = 8, height = 8) {
  const img = new Image(width, height);
  img.fill(color);
  const tex = new ImageTexture();
  tex.create_from_image(img);
  tex.resource_path = make_local_path('color_texture');
  return tex;
}

export { Image, Gradient, Vector2i };
