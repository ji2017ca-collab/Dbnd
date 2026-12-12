/**
 * resource_utils.js — Utilidades compartidas por el sistema de recursos.
 *
 * Todo el acceso a archivos pasa por `globalThis.__fs`, una interfaz mínima que el editor
 * (o las pruebas en Node) inyecta:
 *
 *   __fs.read_file(path)   -> Uint8Array | ArrayBuffer | string | Promise de cualquiera
 *   __fs.write_file(path, data) -> void | Promise
 *   __fs.exists(path)      -> boolean
 *   __fs.list(path)        -> string[] (rutas completas o nombres)
 *
 * Ningún módulo toca el DOM al importarse: las funciones que necesitan canvas lo crean
 * únicamente al invocarse y devuelven `null` cuando no hay DOM (por ejemplo en Node).
 */
import { Vector2, Vector2i, Color, Rect2 } from '../core/variant.js';

// ── Rutas ────────────────────────────────────────────────────

/** Normaliza separadores y elimina `./` redundantes, conservando el prefijo `res://`. */
export function normalize_path(path) {
  if (path === null || path === undefined) return '';
  let p = String(path).replace(/\\/g, '/');
  const is_res = p.startsWith('res://');
  const is_user = p.startsWith('user://');
  const prefix = is_res ? 'res://' : (is_user ? 'user://' : '');
  if (prefix) p = p.slice(prefix.length);
  const parts = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { parts.pop(); continue; }
    parts.push(seg);
  }
  return prefix + parts.join('/');
}

/** Devuelve la extensión en minúsculas sin el punto (`"PNG"` -> `"png"`). */
export function get_extension(path) {
  const p = String(path || '');
  const slash = p.lastIndexOf('/');
  const dot = p.lastIndexOf('.');
  if (dot <= slash) return '';
  return p.slice(dot + 1).toLowerCase();
}

/** Nombre de archivo con extensión. */
export function get_file(path) {
  const p = String(path || '');
  return p.slice(p.lastIndexOf('/') + 1);
}

/** Nombre de archivo sin extensión. */
export function get_basename(path) {
  const f = get_file(path);
  const dot = f.lastIndexOf('.');
  return dot < 0 ? f : f.slice(0, dot);
}

/** Directorio contenedor, conservando el prefijo `res://`. */
export function get_base_dir(path) {
  const p = normalize_path(path);
  const idx = p.lastIndexOf('/');
  if (idx < 0) return '';
  if (p.startsWith('res://') && idx < 6) return 'res://';
  return p.slice(0, idx);
}

/** Une dos rutas teniendo en cuenta `res://`. */
export function join_path(a, b) {
  if (!a) return normalize_path(b);
  if (String(b).startsWith('res://') || String(b).startsWith('/')) return normalize_path(b);
  return normalize_path(String(a).replace(/\/$/, '') + '/' + b);
}

/** Convierte una ruta `res://` en ruta relativa servible por HTTP. */
let _base_url = '';
export function set_base_url(url) { _base_url = String(url || '').replace(/\/$/, ''); }
export function get_base_url() { return _base_url; }
export function path_to_url(path) {
  const p = normalize_path(path);
  if (/^(https?:|data:|blob:|file:)/.test(p)) return p;
  let rel = p;
  if (rel.startsWith('res://')) rel = rel.slice(6);
  else if (rel.startsWith('user://')) rel = 'user_data/' + rel.slice(7);
  return (_base_url ? _base_url + '/' : '') + rel.split('/').map(encodeURIComponent).join('/');
}

/** UID determinista a partir de la ruta (formato Godot `uid://xxxx`). */
export function uid_for_path(path) {
  let h1 = 0x811c9dc5, h2 = 0x1000193;
  const s = normalize_path(path);
  for (let i = 0; i < s.length; i++) {
    h1 = Math.imul(h1 ^ s.charCodeAt(i), 16777619) >>> 0;
    h2 = Math.imul(h2 + s.charCodeAt(i), 2654435761) >>> 0;
  }
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  let v = (h1 ^ (h2 << 1)) >>> 0;
  for (let i = 0; i < 9; i++) { out += alphabet[v % 36]; v = Math.floor(v / 36) ^ (h2 >>> (i % 8)); }
  return 'uid://' + out;
}

/** ¿La ruta es absoluta dentro del proyecto? */
export function is_resource_path(path) { return /^(res|user):\/\//.test(String(path || '')); }

// ── Acceso al sistema de archivos inyectado ─────────────────

/** Devuelve la interfaz `__fs` o `null`. */
export function get_fs() {
  const fs = globalThis.__fs;
  return fs && typeof fs === 'object' ? fs : null;
}

export function has_fs() { return !!get_fs(); }

/** ¿El valor devuelto por `__fs.read_file` es una promesa? */
function is_thenable(v) { return !!v && typeof v.then === 'function'; }

/** Convierte cualquier resultado de `__fs` en bytes. */
export function to_bytes(data) {
  if (data === null || data === undefined) return new Uint8Array(0);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data === 'string') {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(data);
    const out = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) out[i] = data.charCodeAt(i) & 0xff;
    return out;
  }
  if (Array.isArray(data)) return Uint8Array.from(data);
  return new Uint8Array(0);
}

/** Convierte bytes en texto UTF-8. */
export function to_text(data) {
  if (typeof data === 'string') return data;
  const bytes = to_bytes(data);
  if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  try { return decodeURIComponent(escape(s)); } catch (e) { return s; }
}

/** Lectura síncrona: devuelve bytes/texto o `null`. Lanza si el proveedor es asíncrono. */
export function read_file_sync(path) {
  const fs = get_fs();
  if (!fs || typeof fs.read_file !== 'function') return null;
  const data = fs.read_file(normalize_path(path));
  if (is_thenable(data)) {
    throw new Error(`read_file_sync(): el proveedor de archivos devolvió una promesa para "${path}"; use la variante asíncrona`);
  }
  return data;
}

/** Lectura asíncrona tolerante: siempre devuelve una promesa con bytes/texto o `null`. */
export async function read_file_async(path) {
  const fs = get_fs();
  if (!fs || typeof fs.read_file !== 'function') return null;
  try {
    const data = fs.read_file(normalize_path(path));
    return is_thenable(data) ? await data : data;
  } catch (e) {
    console.warn(`[recursos] no se pudo leer "${path}":`, e?.message || e);
    return null;
  }
}

/** Lectura de texto síncrona (usa `read_file_sync`). */
export function read_text_sync(path) {
  const data = read_file_sync(path);
  return data === null ? null : to_text(data);
}

/** Escritura síncrona de texto o bytes. */
export function write_file_sync(path, data) {
  const fs = get_fs();
  if (!fs || typeof fs.write_file !== 'function') return false;
  const res = fs.write_file(normalize_path(path), data);
  if (is_thenable(res)) res.catch(e => console.error(`[recursos] error escribiendo "${path}":`, e));
  return true;
}

/** Escritura asíncrona (acepta proveedores sincrónicos). */
export async function write_file_async(path, data) {
  const fs = get_fs();
  if (!fs || typeof fs.write_file !== 'function') return false;
  const res = fs.write_file(normalize_path(path), data);
  if (is_thenable(res)) await res;
  return true;
}

/** Comprueba existencia usando `__fs.exists` y, si no está, `read_file`. */
export function file_exists(path) {
  const fs = get_fs();
  if (!fs) return false;
  try {
    if (typeof fs.exists === 'function') {
      const r = fs.exists(normalize_path(path));
      if (is_thenable(r)) return false; // desconocido en modo asíncrono
      return !!r;
    }
    if (typeof fs.read_file === 'function') {
      const r = fs.read_file(normalize_path(path));
      return !is_thenable(r) && r !== null && r !== undefined;
    }
  } catch (e) { return false; }
  return false;
}

/** Lista un directorio (rutas completas normalizadas). */
export function list_dir(path) {
  const fs = get_fs();
  if (!fs || typeof fs.list !== 'function') return [];
  try {
    const r = fs.list(normalize_path(path));
    if (is_thenable(r) || !Array.isArray(r)) return [];
    return r.map(x => normalize_path(String(x)));
  } catch (e) { return []; }
}

// ── Codificaciones auxiliares ───────────────────────────────

/** Codifica bytes a base64 (tolerante a entornos sin Buffer). */
export function bytes_to_base64(bytes) {
  const b = to_bytes(bytes);
  if (typeof btoa === 'function') {
    let s = '';
    const chunk = 0x8000;
    for (let i = 0; i < b.length; i += chunk) {
      s += String.fromCharCode.apply(null, b.subarray(i, i + chunk));
    }
    return btoa(s);
  }
  if (typeof Buffer !== 'undefined') return Buffer.from(b).toString('base64');
  return '';
}

/** Decodifica base64 a bytes. */
export function base64_to_bytes(b64) {
  if (typeof atob === 'function') {
    const s = atob(String(b64));
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(String(b64), 'base64'));
  return new Uint8Array(0);
}

/** Crea un canvas 2D si hay DOM; devuelve `null` en Node. */
export function create_canvas(width, height) {
  const doc = globalThis.document;
  if (doc && typeof doc.createElement === 'function') {
    const canvas = doc.createElement('canvas');
    canvas.width = Math.max(1, width | 0);
    canvas.height = Math.max(1, height | 0);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    return { canvas, ctx };
  }
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(Math.max(1, width | 0), Math.max(1, height | 0));
    return { canvas, ctx: canvas.getContext('2d') };
  }
  return null;
}

/** Crea una imagen HTML a partir de un Blob o URL; `null` sin DOM. */
export function load_html_image(src, crossOrigin = null) {
  const Ctor = globalThis.Image;
  if (!Ctor) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Ctor();
    if (crossOrigin) img.crossOrigin = crossOrigin;
    img.onload = () => resolve(img);
    img.onerror = (e) => { console.warn('[recursos] no se pudo decodificar la imagen', e); resolve(null); };
    img.src = src;
  });
}

/** Dibuja una imagen HTML en un canvas y devuelve sus píxeles RGBA. */
export function image_to_rgba(img) {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const c = create_canvas(w, h);
  if (!c) return null;
  c.ctx.clearRect(0, 0, w, h);
  c.ctx.drawImage(img, 0, 0);
  const data = c.ctx.getImageData(0, 0, w, h).data;
  return { width: w, height: h, data: new Uint8ClampedArray(data) };
}

// ── Geometría auxiliar ──────────────────────────────────────

/** Recorte de un rectángulo contra un tamaño de imagen; devuelve {x,y,w,h} enteros. */
export function clamp_rect(rect, width, height) {
  const x0 = Math.max(0, Math.floor(rect.position.x));
  const y0 = Math.max(0, Math.floor(rect.position.y));
  const x1 = Math.min(width, Math.ceil(rect.position.x + rect.size.x));
  const y1 = Math.min(height, Math.ceil(rect.position.y + rect.size.y));
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

/** Rect2 con enteros, usado por Image.blit_rect. */
export function rect_to_ints(rect) {
  if (rect instanceof Rect2) return { x: Math.trunc(rect.position.x), y: Math.trunc(rect.position.y), w: Math.trunc(rect.size.x), h: Math.trunc(rect.size.y) };
  if (rect && rect.position) return { x: Math.trunc(rect.position.x), y: Math.trunc(rect.position.y), w: Math.trunc(rect.size.x), h: Math.trunc(rect.size.y) };
  return { x: 0, y: 0, w: 0, h: 0 };
}

/** Interpolación lineal simple para píxeles y colores. */
export function lerp_num(a, b, t) { return a + (b - a) * t; }

/** Convierte un Color a componentes 0-255. */
export function color_to_rgba8(c) {
  return [
    Math.max(0, Math.min(255, Math.round((c.r ?? 0) * 255))),
    Math.max(0, Math.min(255, Math.round((c.g ?? 0) * 255))),
    Math.max(0, Math.min(255, Math.round((c.b ?? 0) * 255))),
    Math.max(0, Math.min(255, Math.round((c.a ?? 1) * 255))),
  ];
}

/** Crea un Vector2i a partir de un tamaño flexible. */
export function to_size(value) {
  if (value instanceof Vector2i) return value.clone();
  if (value instanceof Vector2) return new Vector2i(value.x, value.y);
  if (typeof value === 'number') return new Vector2i(value, value);
  if (Array.isArray(value)) return new Vector2i(value[0], value[1]);
  return new Vector2i(value?.x ?? 0, value?.y ?? 0);
}

/** Ruta única temporal para recursos generados en memoria. */
let _localCounter = 0;
export function make_local_path(prefix = 'local') {
  return `res://__local__/${prefix}_${(++_localCounter).toString(36)}`;
}

/** Registro diferido seguro: no falla si ClassDB no conoce la clase base. */
export function safe_register(ClassDB, cls, opts) {
  try { ClassDB.register_class(cls, opts); } catch (e) { console.warn('[recursos] registro de clase fallido', opts?.name, e); }
}

export { Vector2, Vector2i, Color, Rect2 };
