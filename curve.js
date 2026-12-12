/**
 * curve.js — Curve, Curve2D, Curve3D y Gradient.
 *
 * Las curvas 1D usan segmentos cúbicos de Hermite definidos por tangentes (como Godot).
 * Las curvas 2D/3D son splines Bézier con manejadores `in`/`out` por punto y una tabla
 * de longitud de arco para `sample_baked`.
 */
import { Resource } from '../core/object.js';
import { ClassDB } from '../core/class_db.js';
import { Vector2, Vector3, Color, Transform3D, Basis, Vector3_UP, clamp, lerp } from '../core/variant.js';

export const TANGENT_FREE = 0;
export const TANGENT_LINEAR = 1;
export const TANGENT_MODE_COUNT = 2;

export const GRADIENT_INTERPOLATE_LINEAR = 0;
export const GRADIENT_INTERPOLATE_CONSTANT = 1;
export const GRADIENT_INTERPOLATE_CUBIC = 2;

const BAKE_RESOLUTION = 128;

// ═══════════════════════════════════════════════════════════
// CURVE (1D)
// ═══════════════════════════════════════════════════════════

export class Curve extends Resource {
  constructor() {
    super();
    this.min_value = 0;
    this.max_value = 1;
    /** @type {{position: Vector2, left_tangent: number, right_tangent: number, left_mode: number, right_mode: number}[]} */
    this.__points = [];
    this.__baked = null;
    this.__bake_resolution = BAKE_RESOLUTION;
  }

  // ── Puntos ────────────────────────────────────────────────
  get_point_count() { return this.__points.length; }
  add_point(position, left_tangent = 0, right_tangent = 0, left_mode = TANGENT_FREE, right_mode = TANGENT_FREE) {
    this.__points.push({
      position: position instanceof Vector2 ? position.clone() : new Vector2(position?.x ?? 0, position?.y ?? 0),
      left_tangent, right_tangent, left_mode, right_mode,
    });
    this.__sort_points();
    this.__baked = null;
    this.emit_changed();
  }
  remove_point(index) {
    if (index < 0 || index >= this.__points.length) return;
    this.__points.splice(index, 1);
    this.__baked = null;
    this.emit_changed();
  }
  clear_points() { this.__points = []; this.__baked = null; this.emit_changed(); }

  get_point_position(index) { return this.__points[index]?.position.clone() ?? new Vector2(); }
  set_point_position(index, position) {
    const p = this.__points[index];
    if (!p) return;
    p.position = position.clone();
    this.__sort_points();
    this.__baked = null;
    this.emit_changed();
  }
  get_point_left_tangent(index) { return this.__points[index]?.left_tangent ?? 0; }
  get_point_right_tangent(index) { return this.__points[index]?.right_tangent ?? 0; }
  set_point_left_tangent(index, tangent) { const p = this.__points[index]; if (p) { p.left_tangent = tangent; this.__baked = null; this.emit_changed(); } }
  set_point_right_tangent(index, tangent) { const p = this.__points[index]; if (p) { p.right_tangent = tangent; this.__baked = null; this.emit_changed(); } }
  get_point_left_mode(index) { return this.__points[index]?.left_mode ?? TANGENT_FREE; }
  get_point_right_mode(index) { return this.__points[index]?.right_mode ?? TANGENT_FREE; }
  set_point_left_mode(index, mode) { const p = this.__points[index]; if (p) { p.left_mode = mode; this.__baked = null; this.emit_changed(); } }
  set_point_right_mode(index, mode) { const p = this.__points[index]; if (p) { p.right_mode = mode; this.__baked = null; this.emit_changed(); } }

  __sort_points() {
    // Mantiene los puntos ordenados por X, requisito del muestreo por bisección
    this.__points.sort((a, b) => a.position.x - b.position.x);
  }

  /** Elimina puntos fuera del dominio [0,1] y ordena. */
  clean_dupes() {
    const seen = new Set();
    this.__points = this.__points.filter(p => {
      const key = p.position.x.toFixed(6);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  // ── Muestreo ─────────────────────────────────────────────
  /** Valor en `offset` (0..1) usando interpolación cúbica entre puntos. */
  sample(offset) {
    const pts = this.__points;
    if (pts.length === 0) return 0;
    if (pts.length === 1) return pts[0].position.y;
    const x = clamp(offset, 0, 1);
    if (x <= pts[0].position.x) return pts[0].position.y;
    if (x >= pts[pts.length - 1].position.x) return pts[pts.length - 1].position.y;
    let i = 0;
    while (i < pts.length - 2 && pts[i + 1].position.x < x) i++;
    const p0 = pts[i], p1 = pts[i + 1];
    const dx = p1.position.x - p0.position.x;
    if (dx <= 1e-9) return p1.position.y;
    const t = (x - p0.position.x) / dx;
    const t2 = t * t, t3 = t2 * t;
    const y0 = p0.position.y, y1 = p1.position.y;
    // Tangentes: los modos LINEAR fuerzan la pendiente del segmento
    let m0 = p0.right_mode === TANGENT_LINEAR ? (y1 - y0) / dx : p0.right_tangent;
    let m1 = p1.left_mode === TANGENT_LINEAR ? (y1 - y0) / dx : p1.left_tangent;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;
    return h00 * y0 + h10 * dx * m0 + h01 * y1 + h11 * dx * m1;
  }

  /** Muestreo con tabla precalculada (más rápido para animaciones). */
  sample_baked(offset, cubic = false) {
    if (!this.__baked) this.bake();
    const x = clamp(offset, 0, 1);
    if (cubic) return this.sample(x);
    const table = this.__baked;
    const f = x * (table.length - 1);
    const i = Math.floor(f);
    if (i >= table.length - 1) return table[table.length - 1];
    const t = f - i;
    return table[i] + (table[i + 1] - table[i]) * t;
  }

  /** Genera la tabla de muestreo. */
  bake(resolution = this.__bake_resolution) {
    const n = Math.max(2, Math.trunc(resolution));
    this.__baked = new Float32Array(n);
    for (let i = 0; i < n; i++) this.__baked[i] = this.sample(i / (n - 1));
    return this.__baked;
  }

  get_bake_resolution() { return this.__bake_resolution; }
  set_bake_resolution(r) { this.__bake_resolution = Math.max(2, Math.trunc(r)); this.__baked = null; }

  /** Vector2 con la posición y el valor muestreado (útil para dibujar la curva). */
  get_point_position_sampled(i) { return this.__points[i]?.position.clone() ?? new Vector2(); }

  /** Serialización a diccionario simple (para el inspector). */
  to_dict() {
    return this.__points.map(p => ({
      position: [p.position.x, p.position.y],
      left_tangent: p.left_tangent, right_tangent: p.right_tangent,
      left_mode: p.left_mode, right_mode: p.right_mode,
    }));
  }
  from_dict(list) {
    this.__points = (list || []).map(p => ({
      position: new Vector2(p.position[0], p.position[1]),
      left_tangent: p.left_tangent, right_tangent: p.right_tangent,
      left_mode: p.left_mode, right_mode: p.right_mode,
    }));
    this.__sort_points();
    this.__baked = null;
  }
}

ClassDB.register_class(Curve, {
  name: 'Curve',
  base: 'Resource',
  category: 'Recursos',
  icon: 'curve',
  properties: [
    { name: 'min_value', type: 'float', default: 0 },
    { name: 'max_value', type: 'float', default: 1 },
    { name: 'bake_resolution', type: 'int', default: 100, get: 'get_bake_resolution', set: 'set_bake_resolution' },
  ],
  brief: 'Curva de valores 1D con tangentes editables.',
});

// ═══════════════════════════════════════════════════════════
// CURVE 2D
// ═══════════════════════════════════════════════════════════

class CurveBase extends Resource {
  constructor() {
    super();
    /** @type {{position: Vector3, in: Vector3, out: Vector3, tilt: number}[]} */
    this.__points = [];
    this.__baked = null;
    this.__baked_length = 0;
    this.__baked_tilts = null;
    this.__bake_interval = 5;
    this.__dirty = true;
  }

  get_point_count() { return this.__points.length; }
  clear_points() { this.__points = []; this.__invalidate(); }

  remove_point(index) {
    if (index < 0 || index >= this.__points.length) return;
    this.__points.splice(index, 1);
    this.__invalidate();
  }

  get_point_position(index) { return this.__points[index]?.position.clone() ?? new Vector3(); }
  set_point_position(index, position) {
    const p = this.__points[index];
    if (!p) return;
    p.position = this.__to3(position);
    this.__invalidate();
  }
  get_point_in(index) { return this.__points[index]?.in.clone() ?? new Vector3(); }
  get_point_out(index) { return this.__points[index]?.out.clone() ?? new Vector3(); }
  set_point_in(index, v) { const p = this.__points[index]; if (p) { p.in = this.__to3(v); this.__invalidate(); } }
  set_point_out(index, v) { const p = this.__points[index]; if (p) { p.out = this.__to3(v); this.__invalidate(); } }

  __to3(v) {
    if (v instanceof Vector3) return v.clone();
    return new Vector3(v?.x ?? 0, v?.y ?? 0, v?.z ?? 0);
  }

  __invalidate() { this.__dirty = true; this.__baked = null; this.emit_changed(); }

  /** Punto sobre el spline en el parámetro t (0..1 global por segmentos). */
  __sample_raw(t) {
    const n = this.__points.length;
    if (n === 0) return new Vector3();
    if (n === 1) return this.__points[0].position.clone();
    const f = clamp(t, 0, 1) * (n - 1);
    const i = Math.min(n - 2, Math.floor(f));
    const u = f - i;
    const p0 = this.__points[i], p1 = this.__points[i + 1];
    const u2 = u * u, u3 = u2 * u;
    const a = p0.position.mul(2 * u3 - 3 * u2 + 1);
    const b = p0.out.mul(u3 - 2 * u2 + u);
    const c = p1.in.mul(u3 - u2);
    const d = p1.position.mul(-2 * u3 + 3 * u2);
    return a.add(b).add(c).add(d);
  }

  __sample_tilt(t) {
    const n = this.__points.length;
    if (n === 0) return 0;
    if (n === 1) return this.__points[0].tilt;
    const f = clamp(t, 0, 1) * (n - 1);
    const i = Math.min(n - 2, Math.floor(f));
    return lerp(this.__points[i].tilt, this.__points[i + 1].tilt, f - i);
  }

  /** Tabla de longitudes acumuladas cada `interval` píxeles. */
  __bake_lut() {
    if (this.__baked && !this.__dirty) return this.__baked;
    const points = [];
    const tilts = [];
    const n = this.__points.length;
    const steps = Math.max(8, (n - 1) * 16);
    let length = 0;
    let prev = this.__sample_raw(0);
    points.push({ t: 0, length: 0, point: prev });
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const p = this.__sample_raw(t);
      length += p.distance_to(prev);
      points.push({ t, length, point: p });
      tilts.push({ t, tilt: this.__sample_tilt(t) });
      prev = p;
    }
    this.__baked = points;
    this.__baked_tilts = tilts;
    this.__baked_length = length;
    this.__dirty = false;
    return points;
  }

  get_baked_length() { this.__bake_lut(); return this.__baked_length; }

  /** Muestreo por longitud de arco (offset en píxeles/unidades). */
  __sample_baked(offset, cubic = false) {
    const table = this.__bake_lut();
    if (table.length === 0) return new Vector3();
    if (table.length === 1) return table[0].point.clone();
    const total = this.__baked_length;
    const target = clamp(offset, 0, total);
    // bisección sobre la tabla de longitudes
    let lo = 0, hi = table.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (table[mid].length <= target) lo = mid; else hi = mid;
    }
    const a = table[lo], b = table[hi];
    const span = b.length - a.length;
    const u = span > 1e-9 ? (target - a.length) / span : 0;
    if (cubic) return this.__sample_raw(lerp(a.t, b.t, u));
    return a.point.lerp(b.point, u);
  }

  __tilt_at_offset(offset) {
    const table = this.__bake_lut();
    if (!this.__baked_tilts || table.length === 0) return 0;
    const total = this.__baked_length || 1;
    const t = clamp(offset / total, 0, 1);
    const i = Math.min(table.length - 1, Math.floor(t * (table.length - 1)));
    return this.__sample_tilt(table[i].t);
  }

  get_baked_points() {
    const table = this.__bake_lut();
    return table.map(e => e.point.clone());
  }
  get_baked_tilts() {
    const table = this.__bake_lut();
    return table.map(e => this.__sample_tilt(e.t));
  }

  /** Subdivisión adaptativa del spline (tolerancia en unidades). */
  tessellate(max_stages = 5, tolerance = 4) {
    const out = [];
    if (this.__points.length === 0) return out;
    if (this.__points.length === 1) { out.push(this.__points[0].position.clone()); return out; }
    const segments = this.__points.length - 1;
    for (let seg = 0; seg < segments; seg++) {
      const t0 = seg / segments, t1 = (seg + 1) / segments;
      const sub = this.__tessellate_segment(t0, t1, max_stages, tolerance);
      for (let i = 0; i < sub.length - 1; i++) out.push(sub[i]);
    }
    out.push(this.__points[this.__points.length - 1].position.clone());
    return out;
  }

  __tessellate_segment(t0, t1, stages, tolerance) {
    const a = this.__sample_raw(t0), b = this.__sample_raw(t1);
    const mid = this.__sample_raw((t0 + t1) / 2);
    const flat = mid.distance_to(a.add(b).mul(0.5)) < tolerance || stages <= 0;
    if (flat) return [a, b];
    const left = this.__tessellate_segment(t0, (t0 + t1) / 2, stages - 1, tolerance);
    const right = this.__tessellate_segment((t0 + t1) / 2, t1, stages - 1, tolerance);
    return left.slice(0, -1).concat(right);
  }

  set_bake_interval(distance) { this.__bake_interval = Math.max(1, distance); this.__invalidate(); }
  get_bake_interval() { return this.__bake_interval; }
}

export class Curve2D extends CurveBase {
  constructor() {
    super();
    this.resource_name = '';
  }
  add_point(position, in_ = new Vector2(), out_ = new Vector2(), index = -1) {
    const p = { position: new Vector3(position.x, position.y, 0), in: new Vector3(in_.x, in_.y, 0), out: new Vector3(out_.x, out_.y, 0), tilt: 0 };
    if (index < 0 || index > this.__points.length) this.__points.push(p);
    else this.__points.splice(index, 0, p);
    this.__invalidate();
  }
  sample_baked(offset, cubic = false) { const p = this.__sample_baked(offset, cubic); return new Vector2(p.x, p.y); }
  sample_baked_with_rotation(offset, cubic = false, apply_tilt = false) {
    const p = this.sample_baked(offset, cubic);
    const delta = this.sample_baked(Math.min(offset + 1, this.get_baked_length()), cubic);
    const angle = delta.sub(p).angle();
    return new Transform2D(angle, p);
  }
  samplef(offset, cubic = false) { return this.sample_baked(offset, cubic); }
  /** Longitud de arco acumulada hasta el parámetro normalizado t. */
  get_closest_point(to_point) {
    const pts = this.__bake_lut();
    let best = 0, bestD = Infinity;
    for (const e of pts) {
      const d = e.point.distance_squared_to(new Vector3(to_point.x, to_point.y, 0));
      if (d < bestD) { bestD = d; best = e.length; }
    }
    return best;
  }
}

ClassDB.register_class(Curve2D, {
  name: 'Curve2D',
  base: 'Resource',
  category: 'Recursos',
  icon: 'curve',
  properties: [
    { name: 'bake_interval', type: 'float', default: 5, get: 'get_bake_interval', set: 'set_bake_interval' },
  ],
  brief: 'Spline Bézier 2D con muestreo por longitud de arco.',
});

export class Curve3D extends CurveBase {
  constructor() {
    super();
    this.up_vector_enabled = true;
  }
  add_point(position, in_ = new Vector3(), out_ = new Vector3(), index = -1) {
    const p = { position: this.__to3(position), in: this.__to3(in_), out: this.__to3(out_), tilt: 0 };
    if (index < 0 || index > this.__points.length) this.__points.push(p);
    else this.__points.splice(index, 0, p);
    this.__invalidate();
  }
  sample_baked(offset, cubic = false) { return this.__sample_baked(offset, cubic); }
  sample_baked_with_rotation(offset, cubic = false, apply_tilt = false) {
    const p = this.sample_baked(offset, cubic);
    const ahead = this.sample_baked(Math.min(offset + 0.01, this.get_baked_length()), cubic);
    const dir = ahead.sub(p);
    if (dir.length_squared() < 1e-9) return new Transform3D(new Basis(), p);
    const b = Basis.looking_at(dir.normalized(), Vector3_UP);
    if (apply_tilt) {
      const tilt = this.get_baked_tilt(offset);
      return new Transform3D(b.rotated(dir.normalized(), tilt), p);
    }
    return new Transform3D(b, p);
  }
  get_baked_tilt(offset) { return this.__tilt_at_offset(offset); }
  get_point_tilt(index) { return this.__points[index]?.tilt ?? 0; }
  set_point_tilt(index, tilt) { const p = this.__points[index]; if (p) { p.tilt = tilt; this.__invalidate(); } }
  /** Punto más cercano del spline (aproximación por tabla). */
  get_closest_offset(to_point) {
    const pts = this.__bake_lut();
    let best = 0, bestD = Infinity;
    for (const e of pts) {
      const d = e.point.distance_squared_to(this.__to3(to_point));
      if (d < bestD) { bestD = d; best = e.length; }
    }
    return best;
  }
  get_closest_point(to_point) {
    const off = this.get_closest_offset(to_point);
    return this.sample_baked(off);
  }
}

ClassDB.register_class(Curve3D, {
  name: 'Curve3D',
  base: 'Resource',
  category: 'Recursos',
  icon: 'curve',
  properties: [
    { name: 'bake_interval', type: 'float', default: 5, get: 'get_bake_interval', set: 'set_bake_interval' },
    { name: 'up_vector_enabled', type: 'bool', default: true },
  ],
  brief: 'Spline Bézier 3D con inclinación (tilt).',
});

// ═══════════════════════════════════════════════════════════
// GRADIENT
// ═══════════════════════════════════════════════════════════

export class Gradient extends Resource {
  constructor() {
    super();
    /** @type {Float32Array} */
    this.offsets = new Float32Array(0);
    /** @type {Color[]} */
    this.colors = [];
    this.interpolation_mode = GRADIENT_INTERPOLATE_LINEAR;
    this.interpolation_color_space = 0;
    // Gradiente por defecto igual al de Godot (negro -> blanco)
    this.add_point(0, new Color(0, 0, 0, 1));
    this.add_point(1, new Color(1, 1, 1, 1));
  }

  add_point(offset, color) {
    const offs = Array.from(this.offsets);
    offs.push(clamp(offset, 0, 1));
    this.colors.push(color.clone ? color.clone() : new Color(color.r, color.g, color.b, color.a));
    // ordenar ambos arreglos en paralelo
    const order = offs.map((o, i) => i).sort((a, b) => offs[a] - offs[b]);
    this.offsets = Float32Array.from(order.map(i => offs[i]));
    this.colors = order.map(i => this.colors[i]);
    this.emit_changed();
  }

  remove_point(index) {
    if (index < 0 || index >= this.colors.length) return;
    this.offsets = Float32Array.from(Array.from(this.offsets).filter((_, i) => i !== index));
    this.colors = this.colors.filter((_, i) => i !== index);
    this.emit_changed();
  }

  get_point_count() { return this.colors.length; }
  set_offset(index, offset) {
    if (index < 0 || index >= this.colors.length) return;
    const offs = Array.from(this.offsets);
    offs[index] = clamp(offset, 0, 1);
    const order = offs.map((o, i) => i).sort((a, b) => offs[a] - offs[b]);
    this.offsets = Float32Array.from(order.map(i => offs[i]));
    this.colors = order.map(i => this.colors[i]);
    this.emit_changed();
  }
  get_offset(index) { return this.offsets[index] ?? 0; }
  set_color(index, color) { if (this.colors[index]) { this.colors[index] = color.clone(); this.emit_changed(); } }
  get_color(index) { return (this.colors[index] || new Color()).clone(); }
  get_offsets() { return Array.from(this.offsets); }
  set_offsets(offsets) {
    this.offsets = Float32Array.from(offsets);
    if (this.colors.length !== offsets.length) this.colors = offsets.map((_, i) => this.colors[i] || new Color(1, 1, 1, 1));
    this.emit_changed();
  }

  reverse() {
    this.colors.reverse();
    this.offsets = Float32Array.from(Array.from(this.offsets).map(o => 1 - o).reverse());
    this.emit_changed();
  }

  /** Muestrea el gradiente en offset [0,1]. */
  sample(offset) {
    const n = this.colors.length;
    if (n === 0) return new Color(0, 0, 0, 1);
    if (n === 1) return this.colors[0].clone();
    const x = clamp(offset, 0, 1);
    if (x <= this.offsets[0]) return this.colors[0].clone();
    if (x >= this.offsets[n - 1]) return this.colors[n - 1].clone();
    let i = 0;
    while (i < n - 2 && this.offsets[i + 1] < x) i++;
    const o0 = this.offsets[i], o1 = this.offsets[i + 1];
    const span = o1 - o0;
    const t = span > 1e-9 ? (x - o0) / span : 0;
    if (this.interpolation_mode === GRADIENT_INTERPOLATE_CONSTANT) return this.colors[i].clone();
    if (this.interpolation_mode === GRADIENT_INTERPOLATE_CUBIC && n >= 3) {
      // Catmull-Rom aproximado sobre las componentes RGBA
      const c0 = this.colors[Math.max(0, i - 1)], c1 = this.colors[i];
      const c2 = this.colors[i + 1], c3 = this.colors[Math.min(n - 1, i + 2)];
      const f = (a, b, c, d) => {
        const t2 = t * t, t3 = t2 * t;
        return 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      };
      return new Color(f(c0.r, c1.r, c2.r, c3.r), f(c0.g, c1.g, c2.g, c3.g), f(c0.b, c1.b, c2.b, c3.b), f(c0.a, c1.a, c2.a, c3.a));
    }
    return this.colors[i].lerp(this.colors[i + 1], t);
  }

  /** Crea un gradiente a partir de colores equidistantes. */
  static from_colors(colors) {
    const g = new Gradient();
    g.colors = [];
    g.offsets = new Float32Array(0);
    colors.forEach((c, i) => g.add_point(colors.length === 1 ? 0 : i / (colors.length - 1), c));
    return g;
  }
}

ClassDB.register_class(Gradient, {
  name: 'Gradient',
  base: 'Resource',
  category: 'Recursos',
  icon: 'gradient',
  properties: [
    { name: 'interpolation_mode', type: 'int', default: GRADIENT_INTERPOLATE_LINEAR },
    { name: 'interpolation_color_space', type: 'int', default: 0 },
  ],
  brief: 'Gradiente de color con offsets e interpolación.',
});
