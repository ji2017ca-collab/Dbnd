/**
 * font.js — Fuentes: Font (base), FontFile (archivo TTF/OTF/WOFF) y SystemFont.
 *
 * La medición de texto usa un canvas 2D cuando hay DOM (`measureText`). En Node se usa
 * una tabla de anchos aproximada, suficiente para el editor headless y las pruebas.
 * La carga real de un archivo de fuente utiliza la API `FontFace` del navegador; en Node
 * los bytes se conservan y la familia cae en una fuente del sistema.
 */
import { Resource, push_warning } from '../core/object.js';
import { ClassDB } from '../core/class_db.js';
import { Vector2, clamp } from '../core/variant.js';
import { read_file_async, to_bytes, get_extension, create_canvas, bytes_to_base64 } from './resource_utils.js';

export const HORIZONTAL_ALIGNMENT_LEFT = 0;
export const HORIZONTAL_ALIGNMENT_CENTER = 1;
export const HORIZONTAL_ALIGNMENT_RIGHT = 2;
export const HORIZONTAL_ALIGNMENT_FILL = 3;

export const FONT_BOLD = 1;
export const FONT_ITALIC = 2;
export const FONT_FIXED_WIDTH = 4;

// Tabla aproximada de anchos relativos al tamaño de fuente (sin DOM)
const CHAR_WIDTHS = {
  ' ': 0.28, '!': 0.28, '"': 0.36, '#': 0.56, '$': 0.56, '%': 0.89, '&': 0.67, "'": 0.19,
  '(': 0.33, ')': 0.33, '*': 0.39, '+': 0.58, ',': 0.28, '-': 0.33, '.': 0.28, '/': 0.28,
  ':': 0.28, ';': 0.28, '<': 0.58, '=': 0.58, '>': 0.58, '?': 0.56, '@': 1.02,
  '[': 0.33, '\\': 0.28, ']': 0.33, '^': 0.47, '_': 0.5, '`': 0.33,
  '{': 0.33, '|': 0.26, '}': 0.33, '~': 0.58,
};

function approximate_char_width(ch) {
  if (CHAR_WIDTHS[ch] !== undefined) return CHAR_WIDTHS[ch];
  const code = ch.codePointAt(0);
  if (code >= 48 && code <= 57) return 0.56;           // dígitos
  if (code >= 65 && code <= 90) return 0.66;           // mayúsculas
  if (code >= 97 && code <= 122) return 0.52;          // minúsculas
  if (code > 0x2e80) return 1.0;                        // CJK y emoji
  return 0.55;
}

/** Contexto de canvas compartido para medir texto (se crea de forma perezosa). */
let _measure_ctx = null;
let _measure_failed = false;
function get_measure_context() {
  if (_measure_ctx || _measure_failed) return _measure_ctx;
  const c = create_canvas(8, 8);
  if (!c) { _measure_failed = true; return null; }
  _measure_ctx = c.ctx;
  return _measure_ctx;
}

// ═══════════════════════════════════════════════════════════
// FONT
// ═══════════════════════════════════════════════════════════

export class Font extends Resource {
  constructor() {
    super();
    /** @type {Font[]} */
    this.fallbacks = [];
    this.__measure_cache = new Map();
    this.__family = 'sans-serif';
    this.__weight = 400;
    this.__italic = false;
    this.__fixed_width = false;
  }

  set_fallbacks(list) { this.fallbacks = (list || []).slice(); }
  get_fallbacks() { return this.fallbacks.slice(); }
  add_fallback(font) { if (font && !this.fallbacks.includes(font)) this.fallbacks.push(font); }
  remove_fallback(font) {
    const i = this.fallbacks.indexOf(font);
    if (i >= 0) this.fallbacks.splice(i, 1);
  }

  /** Cadena CSS `font` lista para `ctx.font`. */
  __css_font(size, weight = this.__weight, italic = this.__italic) {
    const style = italic ? 'italic ' : '';
    return `${style}${weight} ${Math.max(1, size)}px ${this.__css_family()}`;
  }

  __css_family() {
    const fam = String(this.__family || 'sans-serif');
    return /[\s]/.test(fam) && !fam.startsWith('"') ? `"${fam}"` : fam;
  }

  __font_name() { return this.__family; }

  /** Ancho de un texto en píxeles para el tamaño indicado. */
  __measure_text(text, font_size) {
    text = String(text ?? '');
    if (text.length === 0) return 0;
    const key = `${font_size}|${text}`;
    const cached = this.__measure_cache.get(key);
    if (cached !== undefined) return cached;
    let width = 0;
    const ctx = get_measure_context();
    if (ctx) {
      try {
        ctx.font = this.__css_font(font_size);
        width = ctx.measureText(text).width;
      } catch (e) { width = 0; }
    }
    if (!width) {
      // Aproximación sin DOM: suma de anchos por carácter
      for (const ch of text) width += approximate_char_width(ch) * font_size;
    }
    if (this.__measure_cache.size > 4096) this.__measure_cache.clear();
    this.__measure_cache.set(key, width);
    return width;
  }

  /** Tamaño de un texto de una línea. */
  get_string_size(text, alignment = HORIZONTAL_ALIGNMENT_LEFT, width = -1, font_size = 16) {
    const w = this.__measure_text(text, font_size);
    return new Vector2(w, this.get_height(font_size));
  }

  /** Tamaño de un texto multilínea (respeta `\n`). */
  get_multiline_string_size(text, alignment = HORIZONTAL_ALIGNMENT_LEFT, width = -1, font_size = 16, max_lines = -1) {
    const lines = String(text ?? '').split('\n');
    const count = max_lines > 0 ? Math.min(lines.length, max_lines) : lines.length;
    let maxW = 0;
    for (let i = 0; i < count; i++) maxW = Math.max(maxW, this.__measure_text(lines[i], font_size));
    return new Vector2(maxW, this.get_height(font_size) * count);
  }

  /** Alto de línea (ascendente + descendente). */
  get_height(font_size = 16) { return Math.ceil(font_size * 1.2); }
  get_ascent(font_size = 16) { return Math.ceil(font_size * 0.8); }
  get_descent(font_size = 16) { return Math.ceil(font_size * 0.2); }
  get_underline_position(font_size = 16) { return Math.ceil(font_size * 0.1); }
  get_underline_thickness(font_size = 16) { return Math.max(1, Math.round(font_size / 14)); }

  get_char_size(char, font_size = 16) {
    return new Vector2(this.__measure_text(char, font_size), this.get_height(font_size));
  }

  /** Devuelve el índice de carácter más cercano a una posición X. */
  get_char_indices_from_text(text, font_size = 16) {
    const out = [];
    let acc = 0;
    for (const ch of String(text ?? '')) { out.push(acc); acc += this.__measure_text(ch, font_size); }
    return out;
  }

  /** Dibuja texto en un CanvasItem usando el renderer 2D. */
  draw_string(canvas_item, pos, text, alignment = HORIZONTAL_ALIGNMENT_LEFT, width = -1, font_size = 16, modulate = null) {
    if (canvas_item && typeof canvas_item.draw_string === 'function') {
      canvas_item.draw_string(this, pos, text, alignment, width, font_size, modulate);
    }
  }

  has_char(ch) { return String(ch ?? '').length > 0; }
  get_supported_chars() { return ''; }

  is_fixed_width() { return this.__fixed_width; }
  set_fixed_width(v) { this.__fixed_width = !!v; }
}

ClassDB.register_class(Font, {
  name: 'Font',
  base: 'Resource',
  category: 'Recursos',
  icon: 'font',
  abstract: true,
  properties: [
    { name: 'fallbacks', type: 'Array', default: () => [] },
  ],
  brief: 'Fuente base para medir y dibujar texto.',
});

// ═══════════════════════════════════════════════════════════
// FONTFILE
// ═══════════════════════════════════════════════════════════

export class FontFile extends Font {
  constructor() {
    super();
    this.antialiasing = 1;
    this.disable_embedded_bitmaps = true;
    this.generate_mipmaps = true;
    this.allow_system_fallback = true;
    this.force_autohinter = false;
    this.hinting = 1;
    this.subpixel_positioning = 1;
    this.multichannel_signed_distance_field = false;
    this.msdf_pixel_range = 8;
    this.msdf_size = 32;
    this.oversampling = 0;
    this.fixed_size = 0;
    this.fixed_size_scale_mode = 0;
    this.opentype_features = {};
    this.font_name = '';
    this.font_style_name = '';
    this.font_weight = 400;
    this.font_stretch = 100;
    this.style_flags = 0;
    this.__data = null;
    this.__loaded_family = '';
    this.__font_face = null;
  }

  /** Estilo binario como en Godot (negrita/cursiva/ancho fijo). */
  set_font_style(flags) {
    this.style_flags = flags;
    this.__weight = (flags & FONT_BOLD) ? 700 : this.font_weight;
    this.__italic = (flags & FONT_ITALIC) !== 0;
    this.__fixed_width = (flags & FONT_FIXED_WIDTH) !== 0;
    this.__measure_cache.clear();
  }
  get_font_style() { return this.style_flags; }
  set_font_weight(w) { this.font_weight = clamp(Math.trunc(w), 100, 900); this.__weight = this.font_weight; this.__measure_cache.clear(); }
  get_font_weight() { return this.font_weight; }
  set_font_stretch(s) { this.font_stretch = clamp(Math.trunc(s), 50, 200); }
  get_font_stretch() { return this.font_stretch; }

  /** Nombre de la fuente (del archivo o del sistema). */
  get_font_name() { return this.font_name || this.__loaded_family || 'FontFile'; }
  get_font_style_name() { return this.font_style_name || ((this.style_flags & FONT_BOLD) ? 'Bold' : 'Regular'); }

  /** Datos crudos del archivo (TTF/OTF/WOFF). */
  set_data(data) {
    this.__data = to_bytes(data);
    this.emit_changed();
  }
  get_data() { return this.__data ? new Uint8Array(this.__data) : new Uint8Array(0); }
  has_data() { return !!this.__data && this.__data.length > 0; }

  /** Carga un archivo de fuente y lo registra en `document.fonts` si es posible. */
  async load_dynamic_font(path) {
    const data = await read_file_async(path);
    if (!data) { push_warning(`[FontFile] no se pudo leer "${path}"`); return false; }
    this.__data = to_bytes(data);
    this.resource_path = path;
    const ext = get_extension(path);
    this.font_name = this.font_name || path.split('/').pop().replace(/\.[^.]+$/, '');
    this.__loaded_family = `gd_font_${Math.abs(hash_string(path))}`;
    if (typeof FontFace !== 'undefined' && globalThis.document?.fonts) {
      try {
        const mime = ext === 'woff' ? 'font/woff' : ext === 'woff2' ? 'font/woff2' : ext === 'otf' ? 'font/otf' : 'font/ttf';
        const face = new FontFace(this.__loaded_family, this.__data.buffer.slice(this.__data.byteOffset, this.__data.byteOffset + this.__data.byteLength), { weight: String(this.font_weight), style: this.__italic ? 'italic' : 'normal' });
        await face.load();
        globalThis.document.fonts.add(face);
        this.__font_face = face;
        this.__family = this.__loaded_family;
      } catch (e) {
        console.warn('[FontFile] FontFace falló, usando fuente del sistema:', e?.message || e);
        this.__family = 'sans-serif';
      }
    } else {
      // Sin DOM conservamos los bytes y medimos con la aproximación
      this.__family = 'sans-serif';
    }
    this.__measure_cache.clear();
    this.emit_changed();
    return true;
  }

  /** Carga estática de conveniencia. */
  static async load(path) {
    const f = new FontFile();
    await f.load_dynamic_font(path);
    return f;
  }

  /** URL data: con la fuente embebida (útil para exportar HTML). */
  get_data_url() {
    if (!this.__data) return '';
    const ext = get_extension(this.resource_path) || 'ttf';
    const mime = ext === 'woff' ? 'font/woff' : ext === 'woff2' ? 'font/woff2' : ext === 'otf' ? 'font/otf' : 'font/ttf';
    return `data:${mime};base64,${bytes_to_base64(this.__data)}`;
  }
}

function hash_string(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}

ClassDB.register_class(FontFile, {
  name: 'FontFile',
  base: 'Font',
  category: 'Recursos',
  icon: 'font',
  properties: [
    { name: 'font_name', type: 'String', default: '' },
    { name: 'font_style_name', type: 'String', default: '' },
    { name: 'font_weight', type: 'int', default: 400 },
    { name: 'font_stretch', type: 'int', default: 100 },
    { name: 'style_flags', type: 'int', default: 0 },
    { name: 'antialiasing', type: 'int', default: 1 },
    { name: 'generate_mipmaps', type: 'bool', default: true },
    { name: 'allow_system_fallback', type: 'bool', default: true },
    { name: 'force_autohinter', type: 'bool', default: false },
    { name: 'hinting', type: 'int', default: 1 },
    { name: 'subpixel_positioning', type: 'int', default: 1 },
    { name: 'multichannel_signed_distance_field', type: 'bool', default: false },
    { name: 'msdf_pixel_range', type: 'int', default: 8 },
    { name: 'msdf_size', type: 'int', default: 32 },
    { name: 'oversampling', type: 'float', default: 0 },
    { name: 'fixed_size', type: 'int', default: 0 },
  ],
  brief: 'Fuente cargada desde un archivo TTF/OTF/WOFF.',
});

// ═══════════════════════════════════════════════════════════
// SYSTEMFONT
// ═══════════════════════════════════════════════════════════

export class SystemFont extends Font {
  constructor() {
    super();
    /** @type {string[]} */
    this.font_names = [];
    this.font_italic = false;
    this.font_weight = 400;
    this.font_stretch = 100;
    this.antialiasing = 1;
    this.generate_mipmaps = false;
    this.allow_system_fallback = true;
    this.force_autohinter = false;
    this.hinting = 1;
    this.subpixel_positioning = 1;
    this.multichannel_signed_distance_field = false;
    this.msdf_pixel_range = 8;
    this.msdf_size = 32;
    this.oversampling = 0;
  }

  set_font_names(names) {
    this.font_names = Array.isArray(names) ? names.map(String) : String(names).split(',');
    this.__family = this.font_names.length ? this.font_names[0] : 'sans-serif';
    this.__measure_cache.clear();
    this.emit_changed();
  }
  get_font_names() { return this.font_names.slice(); }

  set_font_italic(v) { this.font_italic = !!v; this.__italic = this.font_italic; this.__measure_cache.clear(); }
  is_italic() { return this.font_italic; }
  set_font_weight(w) { this.font_weight = clamp(Math.trunc(w), 100, 900); this.__weight = this.font_weight; this.__measure_cache.clear(); }
  get_font_weight() { return this.font_weight; }
  set_font_stretch(s) { this.font_stretch = clamp(Math.trunc(s), 50, 200); }
  get_font_stretch() { return this.font_stretch; }

  __css_family() {
    if (!this.font_names.length) return 'sans-serif';
    return this.font_names.map(n => (/[\s]/.test(n) ? `"${n}"` : n)).join(', ');
  }
  __font_name() { return this.font_names[0] || 'sans-serif'; }
  get_font_name() { return this.__font_name(); }
  get_font_style_name() { return this.font_italic ? 'Italic' : 'Regular'; }

  get_height(font_size = 16) {
    const ctx = get_measure_context();
    if (ctx) {
      try {
        ctx.font = this.__css_font(font_size);
        const m = ctx.measureText('Mg');
        const h = (m.actualBoundingBoxAscent || font_size * 0.8) + (m.actualBoundingBoxDescent || font_size * 0.2);
        if (h > 0) return Math.ceil(h);
      } catch (e) { /* aproximación */ }
    }
    return Math.ceil(font_size * 1.2);
  }
}

ClassDB.register_class(SystemFont, {
  name: 'SystemFont',
  base: 'Font',
  category: 'Recursos',
  icon: 'font',
  properties: [
    { name: 'font_names', type: 'Array', default: () => [] },
    { name: 'font_italic', type: 'bool', default: false },
    { name: 'font_weight', type: 'int', default: 400 },
    { name: 'font_stretch', type: 'int', default: 100 },
    { name: 'antialiasing', type: 'int', default: 1 },
    { name: 'generate_mipmaps', type: 'bool', default: false },
    { name: 'allow_system_fallback', type: 'bool', default: true },
    { name: 'force_autohinter', type: 'bool', default: false },
    { name: 'hinting', type: 'int', default: 1 },
    { name: 'subpixel_positioning', type: 'int', default: 1 },
    { name: 'multichannel_signed_distance_field', type: 'bool', default: false },
    { name: 'msdf_pixel_range', type: 'int', default: 8 },
    { name: 'msdf_size', type: 'int', default: 32 },
    { name: 'oversampling', type: 'float', default: 0 },
  ],
  brief: 'Fuente del sistema por familia, peso y estilo.',
});
