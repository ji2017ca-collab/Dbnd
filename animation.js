/**
 * animation.js — Recurso Animation de Godot 4 (reimplementación web).
 *
 * Una animación es una lista ordenada de pistas (tracks). Cada pista apunta a una
 * propiedad de un nodo mediante una ruta "Nodo/Subnodo:propiedad" y contiene claves
 * (keyframes) ordenadas por tiempo.
 *
 * Tipos de pista soportados:
 *   - value:        propiedad genérica (float, Vector2, Vector3, Color, bool...)
 *   - position_3d:  atajo de value sobre "position" de un Node3D
 *   - rotation_3d:  atajo de value sobre "rotation" de un Node3D
 *   - scale_3d:     atajo de value sobre "scale" de un Node3D
 *   - method:       llamada a método; la clave guarda el array de argumentos
 *   - bezier:       pista de un solo float con manejadores de Bézier cúbica
 *
 * Además de las claves normales cada pista puede tener un "valor de reinicio" (reset)
 * guardado en el índice -1, usado por AnimationPlayer al entrar al árbol.
 */
import { Resource } from '../core/object.js';
import { ClassDB } from '../core/class_db.js';
import {
  Vector2, Vector3, Color, Quaternion, NodePath,
  clamp, posmod, lerp, is_equal_approx,
} from '../core/variant.js';

// ── Tipos de pista ────────────────────────────────────────────
export const TYPE_VALUE = 0;
export const TYPE_POSITION_3D = 1;
export const TYPE_ROTATION_3D = 2;
export const TYPE_SCALE_3D = 3;
export const TYPE_BLEND_SHAPE = 4;
export const TYPE_METHOD = 5;
export const TYPE_BEZIER = 6;
export const TYPE_AUDIO = 7;
export const TYPE_ANIMATION = 8;

export const TRACK_TYPE_NAMES = [
  'value', 'position_3d', 'rotation_3d', 'scale_3d', 'blend_shape',
  'method', 'bezier', 'audio', 'animation',
];

// ── Interpolación ─────────────────────────────────────────────
export const INTERPOLATION_NEAREST = 0;
export const INTERPOLATION_LINEAR = 1;
export const INTERPOLATION_CUBIC = 2;
export const INTERPOLATION_LINEAR_ANGLE = 3;
export const INTERPOLATION_CUBIC_ANGLE = 4;

// ── Modo de actualización de pistas de valor ─────────────────
export const UPDATE_CONTINUOUS = 0;
export const UPDATE_DISCRETE = 1;
export const UPDATE_CAPTURE = 2;

// ── Modos de bucle ────────────────────────────────────────────
export const LOOP_NONE = 0;
export const LOOP_LINEAR = 1;
export const LOOP_PINGPONG = 2;

// ── Modos de búsqueda de claves ──────────────────────────────
export const FIND_NEAREST = 0;
export const FIND_APPROX = 1;
export const FIND_EXACT = 2;

const EPS = 1e-6;

// ═══════════════════════════════════════════════════════════
// Utilidades de interpolación de valores Variant
// ═══════════════════════════════════════════════════════════

/** Devuelve una copia del valor para no compartir referencias mutables. */
export function clone_value(v) {
  if (v === null || v === undefined) return v;
  if (v instanceof Vector2) return v.clone();
  if (v instanceof Vector3) return v.clone();
  if (v instanceof Color) return v.clone();
  if (v instanceof Quaternion) return v.clone();
  if (Array.isArray(v)) return v.map(clone_value);
  return v;
}

/**
 * Interpola dos valores Variant con peso [0,1].
 * Los tipos no numéricos (bool, String) se comportan como "nearest".
 */
export function interpolate_value(a, b, weight) {
  if (a === null || a === undefined) return clone_value(b);
  if (b === null || b === undefined) return clone_value(a);
  if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * weight;
  if (typeof a === 'boolean' || typeof b === 'boolean') return weight >= 0.5 ? b : a;
  if (typeof a === 'string' || typeof b === 'string') return weight >= 0.5 ? b : a;
  if (a instanceof Vector2 && b instanceof Vector2) return a.lerp(b, weight);
  if (a instanceof Vector3 && b instanceof Vector3) return a.lerp(b, weight);
  if (a instanceof Color && b instanceof Color) return a.lerp(b, weight);
  if (a instanceof Quaternion && b instanceof Quaternion) return a.slerp(b, weight);
  if (Array.isArray(a) && Array.isArray(b)) {
    // Arrays de números (blend shapes, pesos) se interpolan componente a componente.
    const out = [];
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) out.push(interpolate_value(a[i], b[i], weight));
    return out;
  }
  return weight >= 0.5 ? clone_value(b) : clone_value(a);
}

/**
 * Catmull-Rom propio: p1 y p2 son las claves del tramo, p0/p3 las vecinas.
 * No se usa cubic_interpolate de variant.js porque su firma no coincide con la
 * de Godot (devuelve el extremo equivocado en weight=0).
 */
function catmull_rom(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
    (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

/** Interpolación cúbica (Catmull-Rom) para Variant numéricos. */
export function cubic_value(pre, a, b, post, weight) {
  const p0 = pre ?? a, p3 = post ?? b;
  if (typeof a === 'number' && typeof b === 'number') {
    return catmull_rom(p0, a, b, p3, weight);
  }
  if (a instanceof Vector3 && b instanceof Vector3) {
    return new Vector3(
      catmull_rom(p0.x, a.x, b.x, p3.x, weight),
      catmull_rom(p0.y, a.y, b.y, p3.y, weight),
      catmull_rom(p0.z, a.z, b.z, p3.z, weight));
  }
  if (a instanceof Vector2 && b instanceof Vector2) {
    return new Vector2(
      catmull_rom(p0.x, a.x, b.x, p3.x, weight),
      catmull_rom(p0.y, a.y, b.y, p3.y, weight));
  }
  if (a instanceof Color && b instanceof Color) {
    return new Color(
      catmull_rom(p0.r, a.r, b.r, p3.r, weight),
      catmull_rom(p0.g, a.g, b.g, p3.g, weight),
      catmull_rom(p0.b, a.b, b.b, p3.b, weight),
      catmull_rom(p0.a, a.a, b.a, p3.a, weight));
  }
  return interpolate_value(a, b, weight);
}

/** Lleva un ángulo a [-PI, PI]. */
function wrap_angle(a) { return posmod(a + Math.PI, Math.PI * 2) - Math.PI; }

/** Interpola ángulos por el arco más corto (componente a componente). */
export function interpolate_angle(a, b, weight) {
  if (typeof a === 'number' && typeof b === 'number') {
    return a + wrap_angle(b - a) * weight;
  }
  if (a instanceof Vector3 && b instanceof Vector3) {
    return new Vector3(
      interpolate_angle(a.x, b.x, weight),
      interpolate_angle(a.y, b.y, weight),
      interpolate_angle(a.z, b.z, weight));
  }
  if (a instanceof Vector2 && b instanceof Vector2) {
    return new Vector2(interpolate_angle(a.x, b.x, weight), interpolate_angle(a.y, b.y, weight));
  }
  return interpolate_value(a, b, weight);
}

/** Curva de transición: transition=1 lineal, <1 acelera al inicio, >1 acelera al final. */
export function transition_curve(t, transition) {
  if (!(transition > 0) || is_equal_approx(transition, 1)) return t;
  return Math.pow(clamp(t, 0, 1), transition);
}

/** Resuelve el punto de una curva de Bézier cúbica en X y devuelve Y (pista bezier). */
function bezier_solve(p0x, p0y, p1x, p1y, p2x, p2y, p3x, p3y, x) {
  const bx = t => {
    const u = 1 - t;
    return u * u * u * p0x + 3 * u * u * t * p1x + 3 * u * t * t * p2x + t * t * t * p3x;
  };
  const by = t => {
    const u = 1 - t;
    return u * u * u * p0y + 3 * u * u * t * p1y + 3 * u * t * t * p2y + t * t * t * p3y;
  };
  // Newton-Raphson con respaldo por bisección (robusto ante curvas no monótonas).
  let t = (p3x - p0x) !== 0 ? clamp((x - p0x) / (p3x - p0x), 0, 1) : 0.5;
  for (let i = 0; i < 8; i++) {
    const fx = bx(t) - x;
    if (Math.abs(fx) < 1e-7) return by(t);
    const dx = 3 * (1 - t) * (1 - t) * (p1x - p0x) + 6 * (1 - t) * t * (p2x - p1x) + 3 * t * t * (p3x - p2x);
    if (Math.abs(dx) < 1e-9) break;
    t = clamp(t - fx / dx, 0, 1);
  }
  let lo = 0, hi = 1;
  for (let i = 0; i < 40; i++) {
    t = (lo + hi) * 0.5;
    const fx = bx(t) - x;
    if (Math.abs(fx) < 1e-6) break;
    if ((fx < 0) === (bx(0) - x < 0)) lo = t; else hi = t;
  }
  return by(t);
}

// ═══════════════════════════════════════════════════════════
// ANIMATION
// ═══════════════════════════════════════════════════════════
export class Animation extends Resource {
  constructor() {
    super();
    this.resource_name = 'Animation';
    this.length = 1.0;          // duración en segundos
    this.loop_mode = LOOP_NONE; // LOOP_NONE / LOOP_LINEAR / LOOP_PINGPONG
    this.step = 0.1;            // rejilla de ajuste usada por el editor
    this.__tracks = [];
    this.__version = 0;         // se incrementa con cada mutación (invalida cachés)
    this.__optimized = false;
  }

  // ── Metadatos ──────────────────────────────────────────────
  set_length(v) { this.length = Math.max(0, +v || 0); this.__touch(); }
  get_length() { return this.length; }
  set_loop_mode(mode) { this.loop_mode = mode | 0; this.__touch(); }
  get_loop_mode() { return this.loop_mode; }
  set_step(v) { this.step = Math.max(0, +v || 0); }
  get_step() { return this.step; }
  has_loop() { return this.loop_mode !== LOOP_NONE; }
  __touch() { this.__version++; this.emit_changed(); }
  is_optimized() { return this.__optimized; }

  // ── Gestión de pistas ──────────────────────────────────────
  get_track_count() { return this.__tracks.length; }

  add_track(type, at_position = -1) {
    const track = {
      type: type | 0,
      path: '',
      keys: [],
      interpolation: INTERPOLATION_LINEAR,
      loop_wrap: true,
      update_mode: UPDATE_CONTINUOUS,
      enabled: true,
      imported: false,
      use_blend: false,
      reset: undefined,        // valor de reinicio (clave índice -1)
      captured: undefined,     // valor capturado (UPDATE_CAPTURE), gestionado por el reproductor
    };
    if (at_position < 0 || at_position >= this.__tracks.length) this.__tracks.push(track);
    else this.__tracks.splice(at_position, 0, track);
    this.__touch();
    return this.__tracks.indexOf(track);
  }

  remove_track(idx) {
    if (idx < 0 || idx >= this.__tracks.length) return;
    this.__tracks.splice(idx, 1);
    this.__touch();
  }

  clear() {
    this.__tracks.length = 0;
    this.__optimized = false;
    this.__touch();
  }

  get_track_type(idx) { return this.__tracks[idx]?.type ?? -1; }
  track_get_type(idx) { return this.get_track_type(idx); }
  track_get_type_name(idx) { return TRACK_TYPE_NAMES[this.get_track_type(idx)] || 'unknown'; }

  track_set_path(idx, path) {
    const t = this.__tracks[idx];
    if (!t) return;
    t.path = path instanceof NodePath ? path.path : String(path ?? '');
    this.__touch();
  }
  track_get_path(idx) {
    const t = this.__tracks[idx];
    return new NodePath(t ? t.path : '');
  }

  /** Devuelve el índice de la primera pista con esa ruta (y tipo, si se indica). */
  find_track(path, type = -1) {
    const p = path instanceof NodePath ? path.path : String(path ?? '');
    for (let i = 0; i < this.__tracks.length; i++) {
      const t = this.__tracks[i];
      if (t.path !== p) continue;
      if (type >= 0 && t.type !== type) continue;
      return i;
    }
    return -1;
  }

  track_move_up(idx) { this.track_move_to(idx, idx - 1); }
  track_move_down(idx) { this.track_move_to(idx, idx + 1); }
  track_move_to(idx, to_idx) {
    if (idx < 0 || idx >= this.__tracks.length) return;
    const t = this.__tracks.splice(idx, 1)[0];
    this.__tracks.splice(clamp(to_idx, 0, this.__tracks.length), 0, t);
    this.__touch();
  }
  track_swap(idx, with_idx) {
    if (idx < 0 || with_idx < 0 || idx >= this.__tracks.length || with_idx >= this.__tracks.length) return;
    const t = this.__tracks[idx];
    this.__tracks[idx] = this.__tracks[with_idx];
    this.__tracks[with_idx] = t;
    this.__touch();
  }

  track_set_enabled(idx, enabled) { const t = this.__tracks[idx]; if (t) { t.enabled = !!enabled; this.__touch(); } }
  track_is_enabled(idx) { return !!this.__tracks[idx]?.enabled; }
  track_set_imported(idx, imported) { const t = this.__tracks[idx]; if (t) t.imported = !!imported; }
  track_is_imported(idx) { return !!this.__tracks[idx]?.imported; }

  // ── Interpolación y modo de actualización de la pista ─────
  track_set_interpolation_type(idx, interpolation) {
    const t = this.__tracks[idx];
    if (!t) return;
    t.interpolation = interpolation | 0;
    for (const k of t.keys) k.interpolation = t.interpolation;
    this.__touch();
  }
  track_get_interpolation_type(idx) { return this.__tracks[idx]?.interpolation ?? INTERPOLATION_LINEAR; }

  track_set_interpolation_loop_wrap(idx, enabled) {
    const t = this.__tracks[idx];
    if (!t) return;
    t.loop_wrap = !!enabled;
    this.__touch();
  }
  track_get_interpolation_loop_wrap(idx) { return !!this.__tracks[idx]?.loop_wrap; }

  value_track_set_update_mode(idx, mode) {
    const t = this.__tracks[idx];
    if (!t) return;
    t.update_mode = mode | 0;
    this.__touch();
  }
  value_track_get_update_mode(idx) { return this.__tracks[idx]?.update_mode ?? UPDATE_CONTINUOUS; }

  track_set_use_blend(idx, enabled) { const t = this.__tracks[idx]; if (t) { t.use_blend = !!enabled; this.__touch(); } }
  track_is_using_blend(idx) { return !!this.__tracks[idx]?.use_blend; }

  // ── Inserción y consulta de claves ─────────────────────────
  /**
   * Inserta una clave en la pista. Si ya existe una clave en ese tiempo exacto se
   * reemplaza su valor (Godot registra un error; aquí preferimos ser tolerantes para
   * que el editor pueda sobrescribir).
   */
  track_insert_key(idx, time, key, transition = 1) {
    const t = this.__tracks[idx];
    if (!t) return -1;
    time = Math.max(0, +time || 0);
    const entry = { time, value: clone_value(key), transition: +transition || 1, interpolation: t.interpolation };
    const existing = t.keys.findIndex(k => Math.abs(k.time - time) < EPS);
    if (existing >= 0) {
      t.keys[existing] = entry;
    } else {
      let pos = t.keys.findIndex(k => k.time > time);
      if (pos < 0) pos = t.keys.length;
      t.keys.splice(pos, 0, entry);
    }
    this.__optimized = false;
    this.__touch();
    return t.keys.findIndex(k => Math.abs(k.time - time) < EPS);
  }

  track_remove_key(idx, key_idx) {
    const t = this.__tracks[idx];
    if (!t) return;
    if (key_idx === -1) { t.reset = undefined; this.__touch(); return; }
    if (key_idx < 0 || key_idx >= t.keys.length) return;
    t.keys.splice(key_idx, 1);
    this.__touch();
  }

  track_remove_key_at_time(idx, time) {
    const t = this.__tracks[idx];
    if (!t) return;
    const i = t.keys.findIndex(k => Math.abs(k.time - time) < EPS);
    if (i >= 0) this.track_remove_key(idx, i);
  }

  track_get_key_count(idx) { return this.__tracks[idx]?.keys.length ?? 0; }

  track_get_key_value(idx, key_idx) {
    const t = this.__tracks[idx];
    if (!t) return null;
    if (key_idx === -1) return t.reset === undefined ? null : clone_value(t.reset);
    const k = t.keys[key_idx];
    return k ? clone_value(k.value) : null;
  }

  track_set_key_value(idx, key_idx, value) {
    const t = this.__tracks[idx];
    if (!t) return;
    if (key_idx === -1) { t.reset = clone_value(value); this.__touch(); return; }
    const k = t.keys[key_idx];
    if (!k) return;
    k.value = clone_value(value);
    this.__touch();
  }

  track_get_key_time(idx, key_idx) { return this.__tracks[idx]?.keys[key_idx]?.time ?? -1; }

  track_set_key_time(idx, key_idx, time) {
    const t = this.__tracks[idx];
    if (!t) return -1;
    const k = t.keys[key_idx];
    if (!k) return -1;
    k.time = Math.max(0, +time || 0);
    t.keys.sort((a, b) => a.time - b.time);
    this.__touch();
    return t.keys.indexOf(k);
  }

  track_get_key_transition(idx, key_idx) { return this.__tracks[idx]?.keys[key_idx]?.transition ?? 1; }
  track_set_key_transition(idx, key_idx, transition) {
    const k = this.__tracks[idx]?.keys[key_idx];
    if (k) { k.transition = Math.max(0, +transition || 0); this.__touch(); }
  }

  track_get_key_interpolation(idx, key_idx) {
    const t = this.__tracks[idx];
    if (!t) return INTERPOLATION_LINEAR;
    const k = t.keys[key_idx];
    return k ? (k.interpolation ?? t.interpolation) : INTERPOLATION_LINEAR;
  }
  track_set_key_interpolation(idx, key_idx, interpolation) {
    const k = this.__tracks[idx]?.keys[key_idx];
    if (k) { k.interpolation = interpolation | 0; this.__touch(); }
  }

  /**
   * Busca una clave por tiempo.
   * find_mode: FIND_NEAREST (la más cercana), FIND_APPROX (primera clave con
   * tiempo >= dado, o anterior si backward), FIND_EXACT (solo si coincide).
   */
  track_find_key(idx, time, find_mode = FIND_NEAREST, limit = false, backward = false) {
    const t = this.__tracks[idx];
    if (!t || t.keys.length === 0) return -1;
    if (find_mode === FIND_EXACT) {
      return t.keys.findIndex(k => Math.abs(k.time - time) < EPS);
    }
    if (find_mode === FIND_APPROX) {
      let best = -1;
      for (let i = 0; i < t.keys.length; i++) {
        const kt = t.keys[i].time;
        if (backward ? kt <= time + EPS : kt >= time - EPS) { best = i; if (backward) continue; else break; }
      }
      return best;
    }
    // FIND_NEAREST
    let best = -1, best_dist = Infinity;
    for (let i = 0; i < t.keys.length; i++) {
      const d = Math.abs(t.keys[i].time - time);
      if (d < best_dist) { best_dist = d; best = i; }
    }
    if (limit && best_dist > EPS) return -1;
    return best;
  }

  /** Índice de la última clave con time <= t (o 0 si t es anterior a la primera). */
  __find_key_index(keys, time) {
    const n = keys.length;
    if (n === 0) return -1;
    if (time <= keys[0].time) return 0;
    if (time >= keys[n - 1].time) return n - 1;
    let lo = 0, hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (keys[mid].time <= time + EPS) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  // ── Valores de reinicio (RESET) ────────────────────────────
  track_set_reset_value(idx, value) { this.track_set_key_value(idx, -1, value); }
  track_get_reset_value(idx) { return this.track_get_key_value(idx, -1); }
  track_has_reset_value(idx) { return this.__tracks[idx]?.reset !== undefined; }
  track_remove_reset_value(idx) { this.track_remove_key(idx, -1); }

  /** Número de pistas que declaran un valor de reinicio. */
  get_reset_track_count() {
    let n = 0;
    for (const t of this.__tracks) if (t.reset !== undefined) n++;
    return n;
  }

  // ── Muestreo de pistas de valor ────────────────────────────
  /**
   * Muestrea una pista de valor (o position/rotation/scale/bezier) en `time`.
   * Devuelve null para pistas de método.
   */
  value_track_interpolate(idx, time) {
    const t = this.__tracks[idx];
    if (!t) return null;
    if (t.type === TYPE_METHOD || t.type === TYPE_AUDIO || t.type === TYPE_ANIMATION) return null;
    if (t.type === TYPE_BEZIER) return this.bezier_track_interpolate(idx, time);
    return this.__sample_track(t, time);
  }

  position_track_interpolate(idx, time) { return this.value_track_interpolate(idx, time); }
  rotation_track_interpolate(idx, time) { return this.value_track_interpolate(idx, time); }
  scale_track_interpolate(idx, time) { return this.value_track_interpolate(idx, time); }
  blend_shape_track_interpolate(idx, time) { return this.value_track_interpolate(idx, time); }

  /** Alias genérico usado por el reproductor y por scripts. */
  sample(track_idx, time) { return this.value_track_interpolate(track_idx, time); }

  /** Implementación real del muestreo de una pista por claves. */
  __sample_track(track, time) {
    const keys = track.keys;
    if (keys.length === 0) {
      if (track.reset !== undefined) return clone_value(track.reset);
      if (track.captured !== undefined) return clone_value(track.captured);
      return null;
    }
    if (keys.length === 1) return clone_value(keys[0].value);

    const i = this.__find_key_index(keys, time);
    if (i >= keys.length - 1) return clone_value(keys[keys.length - 1].value);
    const k0 = keys[i], k1 = keys[i + 1];
    if (time <= k0.time + EPS) return clone_value(k0.value);

    const span = Math.max(k1.time - k0.time, EPS);
    const local = clamp((time - k0.time) / span, 0, 1);
    const interp = k0.interpolation ?? track.interpolation;
    const w = transition_curve(local, k0.transition);

    if (interp === INTERPOLATION_NEAREST) return clone_value(k0.value);
    if (interp === INTERPOLATION_LINEAR) return interpolate_value(k0.value, k1.value, w);
    if (interp === INTERPOLATION_LINEAR_ANGLE) return interpolate_angle(k0.value, k1.value, w);

    // Cúbica: extremos toman la clave vecina; con loop_wrap se toma la del otro extremo.
    const last = keys.length - 1;
    let pre = keys[i - 1];
    let post = keys[i + 2];
    if (!pre) pre = track.loop_wrap ? keys[last] : k0;
    if (!post) post = track.loop_wrap ? keys[0] : k1;
    if (interp === INTERPOLATION_CUBIC_ANGLE) {
      // Para ángulos, la cúbica se aplica sobre el arco más corto: usamos los vecinos
      // desplazados para evitar saltos de 2*PI.
      const b = k0.value instanceof Vector3
        ? new Vector3(k1.value.x + wrap_angle(k1.value.x - k0.value.x) - 0, k1.value.y + wrap_angle(k1.value.y - k0.value.y), k1.value.z + wrap_angle(k1.value.z - k0.value.z))
        : k1.value + wrap_angle(k1.value - k0.value);
      return interpolate_angle(k0.value, b, w);
    }
    return cubic_value(pre.value, k0.value, k1.value, post.value, w);
  }

  /** Muestrea el valor de reinicio de una pista (o null si no lo tiene). */
  sample_reset(track_idx) {
    const t = this.__tracks[track_idx];
    if (!t || t.reset === undefined) return null;
    return clone_value(t.reset);
  }

  // ── Pistas de método ──────────────────────────────────────
  /** Nombre del método asociado a la pista (guardado en la ruta, tras ':'). */
  method_track_get_name(idx, key_idx) {
    const t = this.__tracks[idx];
    if (!t) return '';
    const p = t.path;
    const colon = p.indexOf(':');
    return colon >= 0 ? p.slice(colon + 1) : '';
  }
  method_track_get_params(idx, key_idx) {
    const v = this.__tracks[idx]?.keys[key_idx]?.value;
    return Array.isArray(v) ? v.slice() : [];
  }

  // ── Pistas Bézier ─────────────────────────────────────────
  bezier_track_insert_key(idx, time, value, in_handle = new Vector2(), out_handle = new Vector2()) {
    const t = this.__tracks[idx];
    if (!t) return -1;
    const entry = {
      time: Math.max(0, +time || 0), value: +value || 0,
      in_handle: in_handle instanceof Vector2 ? in_handle.clone() : new Vector2(-0.1, 0),
      out_handle: out_handle instanceof Vector2 ? out_handle.clone() : new Vector2(0.1, 0),
      transition: 1, interpolation: INTERPOLATION_LINEAR,
    };
    const existing = t.keys.findIndex(k => Math.abs(k.time - entry.time) < EPS);
    if (existing >= 0) t.keys[existing] = entry;
    else {
      let pos = t.keys.findIndex(k => k.time > entry.time);
      if (pos < 0) pos = t.keys.length;
      t.keys.splice(pos, 0, entry);
    }
    this.__touch();
    return t.keys.findIndex(k => Math.abs(k.time - entry.time) < EPS);
  }

  bezier_track_get_key_value(idx, key_idx) { return this.__tracks[idx]?.keys[key_idx]?.value ?? 0; }
  bezier_track_set_key_value(idx, key_idx, value) {
    const k = this.__tracks[idx]?.keys[key_idx];
    if (k) { k.value = +value || 0; this.__touch(); }
  }
  bezier_track_get_key_in_handle(idx, key_idx) {
    return this.__tracks[idx]?.keys[key_idx]?.in_handle?.clone() ?? new Vector2();
  }
  bezier_track_set_key_in_handle(idx, key_idx, handle) {
    const k = this.__tracks[idx]?.keys[key_idx];
    if (k && handle instanceof Vector2) { k.in_handle = handle.clone(); this.__touch(); }
  }
  bezier_track_get_key_out_handle(idx, key_idx) {
    return this.__tracks[idx]?.keys[key_idx]?.out_handle?.clone() ?? new Vector2();
  }
  bezier_track_set_key_out_handle(idx, key_idx, handle) {
    const k = this.__tracks[idx]?.keys[key_idx];
    if (k && handle instanceof Vector2) { k.out_handle = handle.clone(); this.__touch(); }
  }

  bezier_track_interpolate(idx, time) {
    const t = this.__tracks[idx];
    if (!t || t.keys.length === 0) return t?.reset ?? 0;
    const keys = t.keys;
    if (time <= keys[0].time) return keys[0].value;
    if (time >= keys[keys.length - 1].time) return keys[keys.length - 1].value;
    const i = this.__find_key_index(keys, time);
    const k0 = keys[i], k1 = keys[i + 1];
    const p0x = k0.time, p0y = k0.value;
    const p1x = k0.time + k0.out_handle.x, p1y = k0.value + k0.out_handle.y;
    const p2x = k1.time + k1.in_handle.x, p2y = k1.value + k1.in_handle.y;
    const p3x = k1.time, p3y = k1.value;
    if (p3x - p0x < EPS) return k1.value;
    return bezier_solve(p0x, p0y, p1x, p1y, p2x, p2y, p3x, p3y, time);
  }

  // ── Pistas de audio / animación (almacenamiento básico) ──
  audio_track_insert_key(idx, time, stream, start_offset = 0, end_offset = 0) {
    return this.track_insert_key(idx, time, { stream, start_offset, end_offset });
  }
  animation_track_insert_key(idx, time, animation) {
    return this.track_insert_key(idx, time, { animation });
  }

  // ── Optimización ──────────────────────────────────────────
  /**
   * Elimina claves redundantes de pistas discretas (el valor no cambia) y ordena.
   * Con allow_reset=false también descarta los valores de reinicio.
   */
  optimize(allow_reset = true) {
    let removed = 0;
    for (const t of this.__tracks) {
      t.keys.sort((a, b) => a.time - b.time);
      if (t.type !== TYPE_METHOD && t.update_mode === UPDATE_DISCRETE) {
        const out = [];
        for (const k of t.keys) {
          const prev = out[out.length - 1];
          if (prev && is_equal_approx(prev.time, k.time)) { out[out.length - 1] = k; removed++; continue; }
          if (prev && values_equal(prev.value, k.value)) { removed++; continue; }
          out.push(k);
        }
        t.keys = out;
      }
      if (!allow_reset && t.reset !== undefined) { t.reset = undefined; removed++; }
    }
    this.__optimized = true;
    this.__touch();
    return removed;
  }

  // ── Copia profunda ───────────────────────────────────────
  duplicate(deep = true) {
    const a = new Animation();
    a.resource_name = this.resource_name;
    a.length = this.length;
    a.loop_mode = this.loop_mode;
    a.step = this.step;
    a.__tracks = this.__tracks.map(t => ({
      ...t,
      keys: t.keys.map(k => ({
        ...k,
        value: clone_value(k.value),
        in_handle: k.in_handle?.clone?.(),
        out_handle: k.out_handle?.clone?.(),
      })),
      reset: clone_value(t.reset),
      captured: undefined,
    }));
    a.__version = this.__version;
    a.__optimized = this.__optimized;
    return a;
  }

  /** Copia el contenido de otra animación sobre esta (sin cambiar la identidad). */
  copy_from(other) {
    if (!other) return;
    this.length = other.length;
    this.loop_mode = other.loop_mode;
    this.step = other.step;
    this.__tracks = other.__tracks.map(t => ({
      ...t,
      keys: t.keys.map(k => ({ ...k, value: clone_value(k.value) })),
      reset: clone_value(t.reset),
    }));
    this.__touch();
  }

  /** Copia una pista completa (claves incluidas) en la posición indicada. */
  track_copy(track_idx, to_animation, to_track_idx) {
    const t = this.__tracks[track_idx];
    if (!t || !to_animation) return;
    const copy = {
      ...t,
      keys: t.keys.map(k => ({ ...k, value: clone_value(k.value) })),
      reset: clone_value(t.reset),
    };
    if (to_track_idx >= 0 && to_track_idx < to_animation.__tracks.length) {
      to_animation.__tracks[to_track_idx] = copy;
    } else {
      to_animation.__tracks.push(copy);
    }
    to_animation.__touch();
  }

  to_string() {
    return `Animation(${this.resource_name}, ${this.length}s, ${this.__tracks.length} pistas, loop=${this.loop_mode})`;
  }
}

/** Comparación de valores para la optimización. */
function values_equal(a, b) {
  if (a === b) return true;
  if (typeof a === 'number' && typeof b === 'number') return is_equal_approx(a, b);
  if (a instanceof Vector2 && b instanceof Vector2) return a.is_equal_approx(b);
  if (a instanceof Vector3 && b instanceof Vector3) return a.is_equal_approx(b);
  if (a instanceof Color && b instanceof Color) return a.is_equal_approx(b);
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => values_equal(v, b[i]));
  }
  return false;
}

ClassDB.register_class(Animation, {
  name: 'Animation',
  base: 'Resource',
  category: 'Animación',
  icon: 'animation',
  properties: [
    { name: 'length', type: 'float', default: 1.0, hint: 'segundos' },
    { name: 'loop_mode', type: 'int', default: 0, hint: '0=Ninguno,1=Lineal,2=PingPong' },
    { name: 'step', type: 'float', default: 0.1 },
  ],
  brief: 'Recurso de animación basado en pistas y claves.',
});

// Re-exportaciones de conveniencia para quien importe este módulo.
export { lerp, posmod };
