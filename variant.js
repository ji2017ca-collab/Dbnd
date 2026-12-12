/**
 * variant.js — Sistema de tipos Variant de Godot 4 (reimplementación web).
 * Vectores, matrices, colores, rectángulos, AABB, planos, Callable, Signal, NodePath.
 * Todas las clases usan los mismos nombres de método que la API de Godot 4.
 */

export const EPSILON = 1e-6;
export const TAU = Math.PI * 2;
export const PI = Math.PI;
export const INF = Infinity;
export const NAN = NaN;

export const is_equal_approx = (a, b) => {
  if (a === b) return true;
  let t = Math.abs(a - b);
  if (t < 1e-5) return true;
  a = Math.abs(a); b = Math.abs(b);
  const m = Math.max(a, b);
  return t < m * 1e-5;
};
export const is_zero_approx = a => Math.abs(a) < 1e-5;
export const lerp = (a, b, t) => a + (b - a) * t;
export const lerpf = lerp;
export const clamp = (v, mn, mx) => Math.min(mx, Math.max(mn, v));
export const clampf = clamp;
export const clampi = (v, mn, mx) => clamp(Math.round(v), mn, mx);
export const deg_to_rad = d => d * Math.PI / 180;
export const rad_to_deg = r => r * 180 / Math.PI;
export const snapped = (v, step) => step === 0 ? v : Math.floor(v / step + 0.5) * step;
export const snappedf = snapped;
export const sign = v => v > 0 ? 1 : (v < 0 ? -1 : 0);
export const signf = sign;
export const move_toward = (from, to, delta) => {
  const d = to - from;
  if (Math.abs(d) <= delta) return to;
  return from + sign(d) * delta;
};
export const posmod = (a, b) => ((a % b) + b) % b;
export const fposmod = posmod;
export const fmod = (a, b) => a % b;
export const wrap = (v, mn, mx) => mn + posmod(v - mn, mx - mn);
export const wrapf = wrap;
export const pingpong = (v, len) => {
  v = Math.abs(v);
  if (len === 0) return 0;
  const t = v % (len * 2);
  return t <= len ? t : len * 2 - t;
};
export const smoothstep = (from, to, x) => {
  if (from === to) return x < from ? 0 : 1;
  const t = clamp((x - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
};
export const cubic_interpolate = (from, to, pre, post, weight) => {
  const w2 = weight * weight, w3 = w2 * weight;
  return 0.5 * ((2 * to) + (-pre + post) * weight +
    (2 * pre - 5 * to + 4 * post) * w2 +
    (-pre + 3 * to - 3 * post) * w3);
};
export const bezier_interpolate = (p0, p1, p2, p3, t) => {
  const omt = 1 - t;
  const omt2 = omt * omt, omt3 = omt2 * omt;
  const t2 = t * t, t3 = t2 * t;
  return omt3 * p0 + 3 * omt2 * t * p1 + 3 * omt * t2 * p2 + t3 * p3;
};
export const inverse_lerp = (from, to, value) => from === to ? 0 : (value - from) / (to - from);
export const remap = (v, a, b, c, d) => c + (d - c) * ((v - a) / (b - a));
export const nearest_po2 = v => { let p = 1; while (p < v) p <<= 1; return p; };
export const step_decimals = v => {
  v = Math.abs(v);
  if (v === 0) return 0;
  let d = 0;
  while (d < 10 && Math.floor(v * Math.pow(10, d)) !== v * Math.pow(10, d)) d++;
  return d;
};
export const str_to_var = s => { try { return JSON.parse(s); } catch (e) { return null; } };
export const var_to_str = v => Variant.to_str(v);

let _rngSeed = Date.now() >>> 0;
export const seed = s => { _rngSeed = s >>> 0; };
export const randf = () => {
  // xorshift32 determinista, equivalente al PRNG del motor
  _rngSeed ^= _rngSeed << 13; _rngSeed >>>= 0;
  _rngSeed ^= _rngSeed >>> 17;
  _rngSeed ^= _rngSeed << 5; _rngSeed >>>= 0;
  return _rngSeed / 4294967296;
};
export const randf_range = (a, b) => a + randf() * (b - a);
export const randfn = (mean = 0, dev = 1) => {
  const u = Math.max(randf(), 1e-9), v = randf();
  return mean + dev * Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
};
export const randi = () => Math.floor(randf() * 4294967296);
export const randi_range = (a, b) => a + Math.floor(randf() * (b - a + 1));
export const rand_from_seed = s => { seed(s); return [randi(), randi()]; };
export const randomize = () => { _rngSeed = (Date.now() ^ (Math.random() * 0xffffffff)) >>> 0; };

// ═══════════════════════════════════════════════════════════
// VECTOR2
// ═══════════════════════════════════════════════════════════
export class Vector2 {
  constructor(x = 0, y = 0) { this.x = +x || 0; this.y = +y || 0; }
  get width() { return this.x; } set width(v) { this.x = v; }
  get height() { return this.y; } set height(v) { this.y = v; }
  clone() { return new Vector2(this.x, this.y); }
  abs() { return new Vector2(Math.abs(this.x), Math.abs(this.y)); }
  angle() { return Math.atan2(this.y, this.x); }
  angle_to(to) { return Math.atan2(this.cross(to), this.dot(to)); }
  aspect() { return this.y !== 0 ? this.x / this.y : 0; }
  bezier_interpolate(control_1, control_2, end, t) {
    return new Vector2(
      bezier_interpolate(this.x, control_1.x, control_2.x, end.x, t),
      bezier_interpolate(this.y, control_1.y, control_2.y, end.y, t));
  }
  bounce(n) { return this.sub(n.mul(2 * this.dot(n))); }
  ceil() { return new Vector2(Math.ceil(this.x), Math.ceil(this.y)); }
  clamp(min, max) { return new Vector2(clamp(this.x, min.x, max.x), clamp(this.y, min.y, max.y)); }
  clampf(min, max) { return new Vector2(clamp(this.x, min, max), clamp(this.y, min, max)); }
  cross(with_) { return this.x * with_.y - this.y * with_.x; }
  cubic_interpolate(b, pre_a, post_b, weight) {
    return new Vector2(
      cubic_interpolate(this.x, b.x, pre_a.x, post_b.x, weight),
      cubic_interpolate(this.y, b.y, pre_a.y, post_b.y, weight));
  }
  direction_to(to) { return to.sub(this).normalized(); }
  distance_squared_to(to) { return (to.x - this.x) ** 2 + (to.y - this.y) ** 2; }
  distance_to(to) { return Math.sqrt(this.distance_squared_to(to)); }
  dot(with_) { return this.x * with_.x + this.y * with_.y; }
  floor() { return new Vector2(Math.floor(this.x), Math.floor(this.y)); }
  from_angle(angle) { return new Vector2(Math.cos(angle), Math.sin(angle)); }
  min(with_) { return new Vector2(Math.min(this.x, with_.x), Math.min(this.y, with_.y)); }
  max(with_) { return new Vector2(Math.max(this.x, with_.x), Math.max(this.y, with_.y)); }
  is_equal_approx(to) { return is_equal_approx(this.x, to.x) && is_equal_approx(this.y, to.y); }
  is_zero_approx() { return is_zero_approx(this.x) && is_zero_approx(this.y); }
  length() { return Math.sqrt(this.x * this.x + this.y * this.y); }
  length_squared() { return this.x * this.x + this.y * this.y; }
  lerp(to, weight) { return this.add(to.sub(this).mul(weight)); }
  limit_length(length = 1) {
    const l = this.length();
    if (l > 0 && l > length) return this.mul(length / l);
    return this.clone();
  }
  max_axis_index() { return this.x < this.y ? 1 : 0; }
  min_axis_index() { return this.x < this.y ? 0 : 1; }
  move_toward(to, delta) {
    const vd = to.sub(this), len = vd.length();
    return len <= delta || len < EPSILON ? to.clone() : this.add(vd.div(len).mul(delta));
  }
  normalized() { const l = this.length(); return l < EPSILON ? new Vector2(0, 0) : new Vector2(this.x / l, this.y / l); }
  orthogonal() { return new Vector2(this.y, -this.x); }
  posmod(mod) { return new Vector2(posmod(this.x, mod), posmod(this.y, mod)); }
  posmodv(modv) { return new Vector2(posmod(this.x, modv.x), posmod(this.y, modv.y)); }
  project(b) { return b.mul(this.dot(b) / b.dot(b)); }
  reflect(n) { return this.sub(n.mul(2 * this.dot(n))); }
  rotated(angle) {
    const s = Math.sin(angle), c = Math.cos(angle);
    return new Vector2(this.x * c - this.y * s, this.x * s + this.y * c);
  }
  round() { return new Vector2(Math.round(this.x), Math.round(this.y)); }
  sign() { return new Vector2(sign(this.x), sign(this.y)); }
  slerp(to, weight) {
    const start = this.angle(), end = to.angle();
    const d = end - start;
    return new Vector2(Math.cos(start + d * weight), Math.sin(start + d * weight)) * this.length();
  }
  slide(n) { return this.sub(n.mul(this.dot(n))); }
  snapped(step) {
    if (step instanceof Vector2) return new Vector2(snapped(this.x, step.x), snapped(this.y, step.y));
    return new Vector2(snapped(this.x, step), snapped(this.y, step));
  }
  to_string() { return `(${this.x}, ${this.y})`; }
  toString() { return this.to_string(); }
  add(v) { return new Vector2(this.x + v.x, this.y + v.y); }
  sub(v) { return new Vector2(this.x - v.x, this.y - v.y); }
  mul(s) { return new Vector2(this.x * s, this.y * s); }
  div(s) { return new Vector2(this.x / s, this.y / s); }
  eq(v) { return this.x === v.x && this.y === v.y; }
  [Symbol.iterator]() { return [this.x, this.y][Symbol.iterator](); }
}
export const Vector2_ZERO = new Vector2(0, 0);
export const Vector2_ONE = new Vector2(1, 1);
export const Vector2_INF = new Vector2(INF, INF);
export const Vector2_LEFT = new Vector2(-1, 0);
export const Vector2_RIGHT = new Vector2(1, 0);
export const Vector2_UP = new Vector2(0, -1);
export const Vector2_DOWN = new Vector2(0, 1);
export const v2 = (x, y) => new Vector2(x, y);

export class Vector2i {
  constructor(x = 0, y = 0) { this.x = Math.round(x); this.y = Math.round(y); }
  clone() { return new Vector2i(this.x, this.y); }
  to_vector2() { return new Vector2(this.x, this.y); }
  to_string() { return `(${this.x}, ${this.y})`; }
  toString() { return this.to_string(); }
  add(v) { return new Vector2i(this.x + v.x, this.y + v.y); }
  sub(v) { return new Vector2i(this.x - v.x, this.y - v.y); }
  mul(s) { return new Vector2i(this.x * s, this.y * s); }
  div(s) { return new Vector2i(Math.round(this.x / s), Math.round(this.y / s)); }
}

// ═══════════════════════════════════════════════════════════
// VECTOR3
// ═══════════════════════════════════════════════════════════
export class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.x = +x || 0; this.y = +y || 0; this.z = +z || 0; }
  clone() { return new Vector3(this.x, this.y, this.z); }
  abs() { return new Vector3(Math.abs(this.x), Math.abs(this.y), Math.abs(this.z)); }
  angle_to(to) { return Math.atan2(this.cross(to).length(), this.dot(to)); }
  bezier_interpolate(control_1, control_2, end, t) {
    return new Vector3(
      bezier_interpolate(this.x, control_1.x, control_2.x, end.x, t),
      bezier_interpolate(this.y, control_1.y, control_2.y, end.y, t),
      bezier_interpolate(this.z, control_1.z, control_2.z, end.z, t));
  }
  bounce(n) { return this.sub(n.mul(2 * this.dot(n))); }
  ceil() { return new Vector3(Math.ceil(this.x), Math.ceil(this.y), Math.ceil(this.z)); }
  clamp(min, max) { return new Vector3(clamp(this.x, min.x, max.x), clamp(this.y, min.y, max.y), clamp(this.z, min.z, max.z)); }
  clampf(min, max) { return new Vector3(clamp(this.x, min, max), clamp(this.y, min, max), clamp(this.z, min, max)); }
  cross(with_) { return new Vector3(this.y * with_.z - this.z * with_.y, this.z * with_.x - this.x * with_.z, this.x * with_.y - this.y * with_.x); }
  cubic_interpolate(b, pre_a, post_b, weight) {
    return new Vector3(
      cubic_interpolate(this.x, b.x, pre_a.x, post_b.x, weight),
      cubic_interpolate(this.y, b.y, pre_a.y, post_b.y, weight),
      cubic_interpolate(this.z, b.z, pre_a.z, post_b.z, weight));
  }
  direction_to(to) { return to.sub(this).normalized(); }
  distance_squared_to(to) { return (to.x - this.x) ** 2 + (to.y - this.y) ** 2 + (to.z - this.z) ** 2; }
  distance_to(to) { return Math.sqrt(this.distance_squared_to(to)); }
  dot(with_) { return this.x * with_.x + this.y * with_.y + this.z * with_.z; }
  floor() { return new Vector3(Math.floor(this.x), Math.floor(this.y), Math.floor(this.z)); }
  inverse_lerp(to, value) {
    return new Vector3(inverse_lerp(this.x, to.x, value.x), inverse_lerp(this.y, to.y, value.y), inverse_lerp(this.z, to.z, value.z));
  }
  is_equal_approx(to) { return is_equal_approx(this.x, to.x) && is_equal_approx(this.y, to.y) && is_equal_approx(this.z, to.z); }
  is_finite() { return Number.isFinite(this.x) && Number.isFinite(this.y) && Number.isFinite(this.z); }
  is_normalized() { return is_equal_approx(this.length_squared(), 1); }
  is_zero_approx() { return is_zero_approx(this.x) && is_zero_approx(this.y) && is_zero_approx(this.z); }
  length() { return Math.sqrt(this.length_squared()); }
  length_squared() { return this.x * this.x + this.y * this.y + this.z * this.z; }
  lerp(to, weight) { return this.add(to.sub(this).mul(weight)); }
  limit_length(length = 1) {
    const l = this.length();
    if (l > 0 && l > length) return this.mul(length / l);
    return this.clone();
  }
  max_axis_index() { return this.x < this.y ? (this.y < this.z ? 2 : 1) : (this.x < this.z ? 2 : 0); }
  min_axis_index() { return this.x < this.y ? (this.x < this.z ? 0 : 2) : (this.y < this.z ? 1 : 2); }
  move_toward(to, delta) {
    const vd = to.sub(this), len = vd.length();
    return len <= delta || len < EPSILON ? to.clone() : this.add(vd.div(len).mul(delta));
  }
  normalized() { const l = this.length(); return l < EPSILON ? new Vector3(0, 0, 0) : new Vector3(this.x / l, this.y / l, this.z / l); }
  octahedron_encode() {
    const n = this.normalized();
    let p = new Vector2(n.x / (Math.abs(n.x) + Math.abs(n.y) + Math.abs(n.z)), n.y / (Math.abs(n.x) + Math.abs(n.y) + Math.abs(n.z)));
    if (n.z < 0) {
      p = new Vector2((1 - Math.abs(p.y)) * sign(p.x), (1 - Math.abs(p.x)) * sign(p.y));
    }
    return p.mul(0.5).add(new Vector2(0.5, 0.5));
  }
  outer(with_) {
    return new Basis(
      with_.mul(this.x), with_.mul(this.y), with_.mul(this.z));
  }
  posmod(mod) { return new Vector3(posmod(this.x, mod), posmod(this.y, mod), posmod(this.z, mod)); }
  project(b) { return b.mul(this.dot(b) / b.dot(b)); }
  reflect(n) { return this.sub(n.mul(2 * this.dot(n))); }
  rotated(axis, angle) {
    return new Basis().from_axis_angle(axis, angle).xform(this);
  }
  round() { return new Vector3(Math.round(this.x), Math.round(this.y), Math.round(this.z)); }
  sign() { return new Vector3(sign(this.x), sign(this.y), sign(this.z)); }
  signed_angle_to(to, axis) {
    const left = this.cross(to);
    const s = axis.dot(left) < 0 ? -1 : 1;
    return Math.atan2(left.length() * s, this.dot(to));
  }
  slerp(to, weight) {
    const theta = this.angle_to(to);
    if (theta < EPSILON) return this.clone();
    const sin_t = Math.sin(theta);
    const a = Math.sin((1 - weight) * theta) / sin_t, b = Math.sin(weight * theta) / sin_t;
    return this.mul(a).add(to.mul(b));
  }
  slide(n) { return this.sub(n.mul(this.dot(n))); }
  snapped(step) {
    if (step instanceof Vector3) return new Vector3(snapped(this.x, step.x), snapped(this.y, step.y), snapped(this.z, step.z));
    return new Vector3(snapped(this.x, step), snapped(this.y, step), snapped(this.z, step));
  }
  to_string() { return `(${this.x}, ${this.y}, ${this.z})`; }
  toString() { return this.to_string(); }
  add(v) { return new Vector3(this.x + v.x, this.y + v.y, this.z + v.z); }
  sub(v) { return new Vector3(this.x - v.x, this.y - v.y, this.z - v.z); }
  mul(s) { return new Vector3(this.x * s, this.y * s, this.z * s); }
  div(s) { return new Vector3(this.x / s, this.y / s, this.z / s); }
  eq(v) { return this.x === v.x && this.y === v.y && this.z === v.z; }
  [Symbol.iterator]() { return [this.x, this.y, this.z][Symbol.iterator](); }
}
export const Vector3_ZERO = new Vector3(0, 0, 0);
export const Vector3_ONE = new Vector3(1, 1, 1);
export const Vector3_LEFT = new Vector3(-1, 0, 0);
export const Vector3_RIGHT = new Vector3(1, 0, 0);
export const Vector3_UP = new Vector3(0, 1, 0);
export const Vector3_DOWN = new Vector3(0, -1, 0);
export const Vector3_FORWARD = new Vector3(0, 0, -1);
export const Vector3_BACK = new Vector3(0, 0, 1);
export const Vector3_INF = new Vector3(INF, INF, INF);
export const v3 = (x, y, z) => new Vector3(x, y, z);

export class Vector3i {
  constructor(x = 0, y = 0, z = 0) { this.x = Math.round(x); this.y = Math.round(y); this.z = Math.round(z); }
  clone() { return new Vector3i(this.x, this.y, this.z); }
  to_vector3() { return new Vector3(this.x, this.y, this.z); }
  to_string() { return `(${this.x}, ${this.y}, ${this.z})`; }
  toString() { return this.to_string(); }
}

// ═══════════════════════════════════════════════════════════
// VECTOR4
// ═══════════════════════════════════════════════════════════
export class Vector4 {
  constructor(x = 0, y = 0, z = 0, w = 0) { this.x = x; this.y = y; this.z = z; this.w = w; }
  clone() { return new Vector4(this.x, this.y, this.z, this.w); }
  length() { return Math.sqrt(this.x ** 2 + this.y ** 2 + this.z ** 2 + this.w ** 2); }
  dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z + this.w * v.w; }
  normalized() { const l = this.length(); return new Vector4(this.x / l, this.y / l, this.z / l, this.w / l); }
  add(v) { return new Vector4(this.x + v.x, this.y + v.y, this.z + v.z, this.w + v.w); }
  sub(v) { return new Vector4(this.x - v.x, this.y - v.y, this.z - v.z, this.w - v.w); }
  mul(s) { return new Vector4(this.x * s, this.y * s, this.z * s, this.w * s); }
  to_string() { return `(${this.x}, ${this.y}, ${this.z}, ${this.w})`; }
}

// ═══════════════════════════════════════════════════════════
// COLOR
// ═══════════════════════════════════════════════════════════
export class Color {
  constructor(r = 0, g = 0, b = 0, a = 1) {
    if (typeof r === 'string') { const c = Color.from_string(r, new Color()); this.r = c.r; this.g = c.g; this.b = c.b; this.a = c.a; return; }
    if (r instanceof Color) { this.r = r.r; this.g = r.g; this.b = r.b; this.a = r.a; return; }
    this.r = r; this.g = g; this.b = b; this.a = a;
  }
  clone() { return new Color(this.r, this.g, this.b, this.a); }
  static from_string(s, def = new Color(1, 1, 1, 1)) {
    s = String(s).trim().replace(/^#/, '');
    if (s.length === 3 || s.length === 4) s = s.split('').map(c => c + c).join('');
    if (s.length === 6 || s.length === 8) {
      const r = parseInt(s.slice(0, 2), 16) / 255, g = parseInt(s.slice(2, 4), 16) / 255;
      const b = parseInt(s.slice(4, 6), 16) / 255, a = s.length === 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1;
      if ([r, g, b, a].every(Number.isFinite)) return new Color(r, g, b, a);
    }
    const named = { red: '#ff0000', green: '#00ff00', blue: '#0000ff', white: '#ffffff', black: '#000000', yellow: '#ffff00', cyan: '#00ffff', magenta: '#ff00ff', gray: '#808080', orange: '#ffa500' };
    if (named[s.toLowerCase()]) return Color.from_string(named[s.toLowerCase()], def);
    return def.clone();
  }
  static from_hsv(h, s, v, a = 1) {
    h = posmod(h, 1) * 6; s = clamp(s, 0, 1); v = clamp(v, 0, 1);
    const i = Math.floor(h), f = h - i;
    const p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f));
    switch (i % 6) {
      case 0: return new Color(v, t, p, a);
      case 1: return new Color(q, v, p, a);
      case 2: return new Color(p, v, t, a);
      case 3: return new Color(p, q, v, a);
      case 4: return new Color(t, p, v, a);
      default: return new Color(v, p, q, a);
    }
  }
  to_hsv() {
    const mx = Math.max(this.r, this.g, this.b), mn = Math.min(this.r, this.g, this.b);
    const d = mx - mn;
    let h = 0;
    if (d !== 0) {
      if (mx === this.r) h = (this.g - this.b) / d + (this.g < this.b ? 6 : 0);
      else if (mx === this.g) h = (this.b - this.r) / d + 2;
      else h = (this.r - this.g) / d + 4;
      h /= 6;
    }
    return new Vector3(h, mx === 0 ? 0 : d / mx, mx);
  }
  to_html(with_alpha = true) { return '#' + this.to_html(false) + (with_alpha ? Math.round(this.a * 255).toString(16).padStart(2, '0') : ''); }
  to_html_no_alpha() { return this.to_html(false); }
  to_rgba32() { return ((this.a * 255) << 24 | (this.b * 255) << 16 | (this.g * 255) << 8 | (this.r * 255)) >>> 0; }
  to_abgr32() { return ((this.a * 255) << 24 | (this.b * 255) << 16 | (this.g * 255) << 8 | (this.r * 255)) >>> 0; }
  blend(over) {
    const sa = over.a + this.a * (1 - over.a);
    if (sa === 0) return new Color(0, 0, 0, 0);
    return new Color(
      (over.r * over.a + this.r * this.a * (1 - over.a)) / sa,
      (over.g * over.a + this.g * this.a * (1 - over.a)) / sa,
      (over.b * over.a + this.b * this.a * (1 - over.a)) / sa,
      sa);
  }
  darken(amount) { return new Color(this.r * (1 - amount), this.g * (1 - amount), this.b * (1 - amount), this.a); }
  lighten(amount) { return new Color(this.r + (1 - this.r) * amount, this.g + (1 - this.g) * amount, this.b + (1 - this.b) * amount, this.a); }
  darkened(amount) { return this.darken(amount); }
  lightened(amount) { return this.lighten(amount); }
  lerp(to, weight) { return new Color(lerp(this.r, to.r, weight), lerp(this.g, to.g, weight), lerp(this.b, to.b, weight), lerp(this.a, to.a, weight)); }
  inverted() { return new Color(1 - this.r, 1 - this.g, 1 - this.b, this.a); }
  is_equal_approx(to) { return is_equal_approx(this.r, to.r) && is_equal_approx(this.g, to.g) && is_equal_approx(this.b, to.b) && is_equal_approx(this.a, to.a); }
  srgb_to_linear() {
    const f = c => c < 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    return new Color(f(this.r), f(this.g), f(this.b), this.a);
  }
  linear_to_srgb() {
    const f = c => c < 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    return new Color(f(this.r), f(this.g), f(this.b), this.a);
  }
  get_luminance() { return 0.2126 * this.r + 0.7152 * this.g + 0.0722 * this.b; }
  get_luma() { return 0.299 * this.r + 0.587 * this.g + 0.114 * this.b; }
  to_rgba() { return [this.r, this.g, this.b, this.a]; }
  to_string() { return `${this.r}, ${this.g}, ${this.b}, ${this.a}`; }
  toString() { return this.to_string(); }
  to_css() { return `rgba(${Math.round(this.r * 255)},${Math.round(this.g * 255)},${Math.round(this.b * 255)},${this.a})`; }
  static from_html(s) { return Color.from_string(s); }
  static from_rgba(r, g, b, a) { return new Color(r / 255, g / 255, b / 255, a / 255); }
  static lerp(a, b, t) { return a.lerp(b, t); }
  static get WHITE() { return new Color(1, 1, 1, 1); }
  static get BLACK() { return new Color(0, 0, 0, 1); }
  static get TRANSPARENT() { return new Color(0, 0, 0, 0); }
  static get RED() { return new Color(1, 0, 0, 1); }
  static get GREEN() { return new Color(0, 1, 0, 1); }
  static get BLUE() { return new Color(0, 0, 1, 1); }
  static get YELLOW() { return new Color(1, 1, 0, 1); }
}

// ═══════════════════════════════════════════════════════════
// RECT2
// ═══════════════════════════════════════════════════════════
export class Rect2 {
  constructor(x = 0, y = 0, w = 0, h = 0) {
    if (x instanceof Vector2 && y instanceof Vector2) {
      this.position = x.clone(); this.size = y.clone();
    } else if (x instanceof Rect2) {
      this.position = x.position.clone(); this.size = x.size.clone();
    } else {
      this.position = new Vector2(x, y); this.size = new Vector2(w, h);
    }
  }
  get end() { return this.position.add(this.size); }
  set end(v) { this.size = v.sub(this.position); }
  clone() { return new Rect2(this); }
  abs() { return new Rect2(this.position.add(this.size.min(new Vector2(0, 0))), this.size.abs()); }
  area() { return this.size.x * this.size.y; }
  expand(to) {
    const r = this.clone();
    r.position = r.position.min(to);
    r.size = r.size.add(this.position.max(to)).sub(r.position);
    return r;
  }
  get_center() { return this.position.add(this.size.mul(0.5)); }
  grow(amount) { return new Rect2(this.position.sub(new Vector2(amount, amount)), this.size.add(new Vector2(amount, amount).mul(2))); }
  grow_individual(left, top, right, bottom) {
    return new Rect2(this.position.x - left, this.position.y - top, this.size.x + left + right, this.size.y + top + bottom);
  }
  grow_side(side, amount) {
    const r = this.clone();
    if (side === 0) { r.position.x -= amount; r.size.x += amount; }
    else if (side === 1) { r.position.y -= amount; r.size.y += amount; }
    else if (side === 2) { r.size.x += amount; }
    else { r.size.y += amount; }
    return r;
  }
  has_point(point) {
    return point.x >= this.position.x && point.y >= this.position.y &&
      point.x <= this.position.x + this.size.x && point.y <= this.position.y + this.size.y;
  }
  intersection(b) {
    const p = this.position.max(b.position);
    const e = this.end.min(b.end);
    if (p.x < e.x && p.y < e.y) return new Rect2(p, e.sub(p));
    return new Rect2();
  }
  intersects(b, include_borders = false) {
    if (include_borders) {
      return this.position.x <= b.end.x && b.position.x <= this.end.x &&
        this.position.y <= b.end.y && b.position.y <= this.end.y;
    }
    return this.position.x < b.end.x && b.position.x < this.end.x &&
      this.position.y < b.end.y && b.position.y < this.end.y;
  }
  is_equal_approx(rect) { return this.position.is_equal_approx(rect.position) && this.size.is_equal_approx(rect.size); }
  is_finite() { return Number.isFinite(this.position.x) && Number.isFinite(this.position.y) && Number.isFinite(this.size.x) && Number.isFinite(this.size.y); }
  merge(b) {
    const r = new Rect2();
    r.position = this.position.min(b.position);
    r.size = this.end.max(b.end).sub(r.position);
    return r;
  }
  to_string() { return `[P: ${this.position.to_string()}, S: ${this.size.to_string()}]`; }
  toString() { return this.to_string(); }
}

export class Rect2i extends Rect2 {
  constructor(x = 0, y = 0, w = 0, h = 0) {
    super(x, y, w, h);
    this.position = new Vector2i(this.position.x, this.position.y);
    this.size = new Vector2i(this.size.x, this.size.y);
  }
}

// ═══════════════════════════════════════════════════════════
// BASIS / QUATERNION / TRANSFORM3D
// ═══════════════════════════════════════════════════════════
export class Quaternion {
  constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; }
  clone() { return new Quaternion(this.x, this.y, this.z, this.w); }
  static from_euler(euler) { return new Basis().from_euler(euler).get_rotation_quaternion(); }
  static from_axis_angle(axis, angle) {
    const d = axis.normalized();
    const s = Math.sin(angle / 2);
    return new Quaternion(d.x * s, d.y * s, d.z * s, Math.cos(angle / 2));
  }
  static from_arc(a, b) {
    const d = a.dot(b);
    if (d > 0.999999) return new Quaternion();
    if (d < -0.999999) {
      let axis = Vector3_UP.cross(a);
      if (axis.length_squared() < 1e-8) axis = Vector3_RIGHT.cross(a);
      return Quaternion.from_axis_angle(axis.normalized(), Math.PI);
    }
    const axis = a.cross(b).normalized();
    return Quaternion.from_axis_angle(axis, Math.acos(d));
  }
  angle_to(to) { return 2 * Math.acos(Math.min(1, Math.abs(this.dot(to)))); }
  dot(with_) { return this.x * with_.x + this.y * with_.y + this.z * with_.z + this.w * with_.w; }
  exp() { return new Quaternion(this.x, this.y, this.z, this.w).normalized(); }
  get_angle() { return 2 * Math.acos(clamp(this.w, -1, 1)); }
  get_axis() {
    const a = Math.acos(clamp(this.w, -1, 1));
    if (a < EPSILON) return new Vector3(0, 0, 0);
    const s = Math.sin(a);
    return new Vector3(this.x / s, this.y / s, this.z / s);
  }
  get_euler(order = 2) { return new Basis(this).get_euler(order); }
  inverse() { return new Quaternion(-this.x, -this.y, -this.z, this.w); }
  is_equal_approx(to) { return is_equal_approx(this.x, to.x) && is_equal_approx(this.y, to.y) && is_equal_approx(this.z, to.z) && is_equal_approx(this.w, to.w); }
  is_normalized() { return is_equal_approx(this.length_squared(), 1); }
  length() { return Math.sqrt(this.length_squared()); }
  length_squared() { return this.x ** 2 + this.y ** 2 + this.z ** 2 + this.w ** 2; }
  normalized() { const l = this.length(); return l === 0 ? new Quaternion() : new Quaternion(this.x / l, this.y / l, this.z / l, this.w / l); }
  slerp(to, weight) {
    let d = this.dot(to);
    let b = to;
    if (d < 0) { d = -d; b = new Quaternion(-to.x, -to.y, -to.z, -to.w); }
    if (d > 0.9995) return new Quaternion(
      lerp(this.x, b.x, weight), lerp(this.y, b.y, weight),
      lerp(this.z, b.z, weight), lerp(this.w, b.w, weight)).normalized();
    const theta = Math.acos(clamp(d, -1, 1));
    const st = Math.sin(theta);
    const s0 = Math.sin((1 - weight) * theta) / st, s1 = Math.sin(weight * theta) / st;
    return new Quaternion(this.x * s0 + b.x * s1, this.y * s0 + b.y * s1, this.z * s0 + b.z * s1, this.w * s0 + b.w * s1);
  }
  to_string() { return `(${this.x}, ${this.y}, ${this.z}, ${this.w})`; }
}

export class Basis {
  constructor(x_axis = new Vector3(1, 0, 0), y_axis = new Vector3(0, 1, 0), z_axis = new Vector3(0, 0, 1)) {
    if (x_axis instanceof Quaternion) {
      const q = x_axis;
      const xx = q.x * q.x, yy = q.y * q.y, zz = q.z * q.z;
      const xy = q.x * q.y, xz = q.x * q.z, yz = q.y * q.z;
      const wx = q.w * q.x, wy = q.w * q.y, wz = q.w * q.z;
      this.x = new Vector3(1 - 2 * (yy + zz), 2 * (xy + wz), 2 * (xz - wy));
      this.y = new Vector3(2 * (xy - wz), 1 - 2 * (xx + zz), 2 * (yz + wx));
      this.z = new Vector3(2 * (xz + wy), 2 * (yz - wx), 1 - 2 * (xx + yy));
    } else {
      this.x = x_axis.clone(); this.y = y_axis.clone(); this.z = z_axis.clone();
    }
  }
  clone() { return new Basis(this.x.clone(), this.y.clone(), this.z.clone()); }
  static from_euler(euler) { return new Basis().from_euler(euler); }
  static from_axis_angle(axis, angle) { return new Basis().from_axis_angle(axis, angle); }
  static from_scale(scale) { return new Basis(new Vector3(scale.x, 0, 0), new Vector3(0, scale.y, 0), new Vector3(0, 0, scale.z)); }
  static looking_at(target, up = Vector3_UP, use_model_front = false) {
    const forward = target.normalized();
    const z = use_model_front ? forward : forward.mul(-1);
    let x = up.cross(z);
    if (x.length_squared() < 1e-8) x = new Vector3(1, 0, 0).cross(z);
    x = x.normalized();
    const y = z.cross(x).normalized();
    return new Basis(x, y, z);
  }
  determinant() { return this.x.dot(this.y.cross(this.z)); }
  from_euler(euler, order = 2) {
    const c = Math.cos, s = Math.sin;
    const x = euler.x, y = euler.y, z = euler.z;
    let b;
    // orden YXZ por defecto (equivalente a Godot EULER_ORDER_YXZ)
    const cx = c(x), sx = s(x), cy = c(y), sy = s(y), cz = c(z), sz = s(z);
    b = new Basis(
      new Vector3(cy * cz, cy * sz, -sy),
      new Vector3(sx * sy * cz - cx * sz, sx * sy * sz + cx * cz, sx * cy),
      new Vector3(cx * sy * cz + sx * sz, cx * sy * sz - sx * cz, cx * cy));
    return b;
  }
  from_axis_angle(axis, angle) {
    const a = axis.normalized();
    const c = Math.cos(angle), s = Math.sin(angle), t = 1 - c;
    this.x = new Vector3(t * a.x * a.x + c, t * a.x * a.y - s * a.z, t * a.x * a.z + s * a.y);
    this.y = new Vector3(t * a.x * a.y + s * a.z, t * a.y * a.y + c, t * a.y * a.z - s * a.x);
    this.z = new Vector3(t * a.x * a.z - s * a.y, t * a.y * a.z + s * a.x, t * a.z * a.z + c);
    return this;
  }
  from_scale(scale) {
    this.x = new Vector3(scale.x, 0, 0); this.y = new Vector3(0, scale.y, 0); this.z = new Vector3(0, 0, scale.z);
    return this;
  }
  get_euler(order = 2) {
    // extracción YXZ
    const m = this.transposed(); // columnas -> filas
    const sy = -m.x.z;
    let x, y, z;
    if (Math.abs(sy) < 0.9999999) {
      y = Math.asin(clamp(sy, -1, 1));
      x = Math.atan2(m.y.z, m.z.z);
      z = Math.atan2(m.x.y, m.x.x);
    } else {
      y = Math.asin(clamp(sy, -1, 1));
      x = Math.atan2(-m.z.y, m.y.y);
      z = 0;
    }
    return new Vector3(x, y, z);
  }
  get_rotation_quaternion() {
    const m = this.transposed();
    const trace = m.x.x + m.y.y + m.z.z;
    let q;
    if (trace > 0) {
      const s = Math.sqrt(trace + 1) * 2;
      q = new Quaternion((m.y.z - m.z.y) / s, (m.z.x - m.x.z) / s, (m.x.y - m.y.x) / s, 0.25 * s);
    } else if (m.x.x > m.y.y && m.x.x > m.z.z) {
      const s = Math.sqrt(1 + m.x.x - m.y.y - m.z.z) * 2;
      q = new Quaternion(0.25 * s, (m.y.x + m.x.y) / s, (m.z.x + m.x.z) / s, (m.y.z - m.z.y) / s);
    } else if (m.y.y > m.z.z) {
      const s = Math.sqrt(1 + m.y.y - m.x.x - m.z.z) * 2;
      q = new Quaternion((m.y.x + m.x.y) / s, 0.25 * s, (m.z.y + m.y.z) / s, (m.z.x - m.x.z) / s);
    } else {
      const s = Math.sqrt(1 + m.z.z - m.x.x - m.y.y) * 2;
      q = new Quaternion((m.z.x + m.x.z) / s, (m.z.y + m.y.z) / s, 0.25 * s, (m.x.y - m.y.x) / s);
    }
    return q.normalized();
  }
  get_scale() {
    const sx = this.x.length(), sy = this.y.length(), sz = this.z.length();
    if (this.determinant() < 0) return new Vector3(sx, sy, -sz);
    return new Vector3(sx, sy, sz);
  }
  inverse() {
    const d = this.determinant();
    if (Math.abs(d) < 1e-12) return new Basis();
    const inv = 1 / d;
    const m = this.transposed();
    return new Basis(
      new Vector3((m.y.y * m.z.z - m.y.z * m.z.y) * inv, (m.y.z * m.z.x - m.y.x * m.z.z) * inv, (m.y.x * m.z.y - m.y.y * m.z.x) * inv),
      new Vector3((m.x.z * m.z.y - m.x.y * m.z.z) * inv, (m.x.x * m.z.z - m.x.z * m.z.x) * inv, (m.x.y * m.z.x - m.x.x * m.z.y) * inv),
      new Vector3((m.x.y * m.y.z - m.x.z * m.y.y) * inv, (m.x.z * m.y.x - m.x.x * m.y.z) * inv, (m.x.x * m.y.y - m.x.y * m.y.x) * inv));
  }
  is_equal_approx(b) { return this.x.is_equal_approx(b.x) && this.y.is_equal_approx(b.y) && this.z.is_equal_approx(b.z); }
  is_finite() { return this.x.is_finite() && this.y.is_finite() && this.z.is_finite(); }
  orthonormalized() {
    const x = this.x.normalized();
    let y = this.y.sub(x.mul(x.dot(this.y)));
    y = y.normalized();
    const z = x.cross(y);
    return new Basis(x, y, z);
  }
  rotated(axis, angle) { return new Basis().from_axis_angle(axis, angle).mul(this); }
  scaled(scale) { return new Basis(this.x.mul(scale.x), this.y.mul(scale.y), this.z.mul(scale.z)); }
  slerp(to, weight) { return new Basis(this.get_rotation_quaternion().slerp(to.get_rotation_quaternion(), weight)).orthonormalized(); }
  tdotx(v) { return this.x.x * v.x + this.y.x * v.y + this.z.x * v.z; }
  tdoty(v) { return this.x.y * v.x + this.y.y * v.y + this.z.y * v.z; }
  tdotz(v) { return this.x.z * v.x + this.y.z * v.y + this.z.z * v.z; }
  transposed() { return new Basis(new Vector3(this.x.x, this.y.x, this.z.x), new Vector3(this.x.y, this.y.y, this.z.y), new Vector3(this.x.z, this.y.z, this.z.z)); }
  xform(v) { return new Vector3(this.x.dot(v), this.y.dot(v), this.z.dot(v)); }
  xform_inv(v) { return this.inverse().xform(v); }
  to_string() { return `[${this.x.to_string()}, ${this.y.to_string()}, ${this.z.to_string()}]`; }
  mul(b) {
    if (b instanceof Vector3) return this.xform(b);
    return new Basis(
      new Vector3(this.x.x * b.x.x + this.y.x * b.x.y + this.z.x * b.x.z, this.x.y * b.x.x + this.y.y * b.x.y + this.z.y * b.x.z, this.x.z * b.x.x + this.y.z * b.x.y + this.z.z * b.x.z),
      new Vector3(this.x.x * b.y.x + this.y.x * b.y.y + this.z.x * b.y.z, this.x.y * b.y.x + this.y.y * b.y.y + this.z.y * b.y.z, this.x.z * b.y.x + this.y.z * b.y.y + this.z.z * b.y.z),
      new Vector3(this.x.x * b.z.x + this.y.x * b.z.y + this.z.x * b.z.z, this.x.y * b.z.x + this.y.y * b.z.y + this.z.y * b.z.z, this.x.z * b.z.x + this.y.z * b.z.y + this.z.z * b.z.z));
  }
}

export class Transform3D {
  constructor(basis = new Basis(), origin = new Vector3()) {
    if (basis instanceof Transform3D) { this.basis = basis.basis.clone(); this.origin = basis.origin.clone(); }
    else { this.basis = basis; this.origin = origin; }
  }
  clone() { return new Transform3D(this.basis.clone(), this.origin.clone()); }
  static from_quaternion(q) { return new Transform3D(new Basis(q)); }
  affine_inverse() {
    const inv = this.basis.inverse();
    return new Transform3D(inv, inv.xform(this.origin.mul(-1)));
  }
  interpolate_with(to, weight) {
    return new Transform3D(this.basis.slerp(to.basis, weight), this.origin.lerp(to.origin, weight));
  }
  inverse() { return this.affine_inverse(); }
  is_equal_approx(t) { return this.basis.is_equal_approx(t.basis) && this.origin.is_equal_approx(t.origin); }
  is_finite() { return this.basis.is_finite() && this.origin.is_finite(); }
  looking_at(target, up = Vector3_UP, use_model_front = false) {
    return new Transform3D(Basis.looking_at(target.sub(this.origin), up, use_model_front), this.origin.clone());
  }
  orthonormalized() { return new Transform3D(this.basis.orthonormalized(), this.origin.clone()); }
  rotated(axis, angle) { return new Transform3D(this.basis.rotated(axis, angle), this.origin.clone()); }
  scaled(scale) { return new Transform3D(this.basis.scaled(scale), this.origin.clone()); }
  translated(offset) { return new Transform3D(this.basis.clone(), this.origin.add(offset)); }
  xform(v) { return this.basis.xform(v).add(this.origin); }
  xform_inv(v) { return this.basis.xform_inv(v.sub(this.origin)); }
  to_string() { return `[X: ${this.basis.x.to_string()}, Y: ${this.basis.y.to_string()}, Z: ${this.basis.z.to_string()}, O: ${this.origin.to_string()}]`; }
  mul(t) { return new Transform3D(this.basis.mul(t.basis), this.xform(t.origin)); }
  get_rotation_quaternion() { return this.basis.get_rotation_quaternion(); }
  get_scale() { return this.basis.get_scale(); }
  get_euler() { return this.basis.get_euler(); }
}

// ═══════════════════════════════════════════════════════════
// TRANSFORM2D
// ═══════════════════════════════════════════════════════════
export class Transform2D {
  constructor(x = new Vector2(1, 0), y = new Vector2(0, 1), origin = new Vector2()) {
    if (x instanceof Transform2D) {
      this.x = x.x.clone(); this.y = x.y.clone(); this.origin = x.origin.clone();
    } else if (typeof x === 'number') {
      // (rotación, posición)
      const r = x, p = y instanceof Vector2 ? y : new Vector2();
      this.x = new Vector2(Math.cos(r), Math.sin(r));
      this.y = new Vector2(-Math.sin(r), Math.cos(r));
      this.origin = p.clone();
    } else {
      this.x = x.clone(); this.y = y.clone(); this.origin = origin.clone();
    }
  }
  clone() { return new Transform2D(this); }
  static from_rotation(angle) { return new Transform2D(angle, new Vector2()); }
  static from_scale(scale) { return new Transform2D(new Vector2(scale.x, 0), new Vector2(0, scale.y), new Vector2()); }
  get_rotation() { return Math.atan2(this.x.y, this.x.x); }
  get_scale() { return new Vector2(this.x.length(), this.y.length()); }
  get_skew() { return Math.atan2(this.x.dot(this.y), this.x.dot(this.y)); }
  affine_inverse() {
    const det = this.determinant();
    if (Math.abs(det) < 1e-12) return new Transform2D();
    const id = 1 / det;
    const ix = new Vector2(this.y.y * id, -this.y.x * id);
    const iy = new Vector2(-this.x.y * id, this.x.x * id);
    return new Transform2D(ix, iy, ix.mul(-this.origin.x).add(iy.mul(-this.origin.y)));
  }
  determinant() { return this.x.x * this.y.y - this.x.y * this.y.x; }
  basis_xform(v) { return new Vector2(this.x.dot(v), this.y.dot(v)); }
  basis_xform_inv(v) { return this.affine_inverse().basis_xform(v); }
  interpolate_with(to, weight) {
    return new Transform2D(this.x.lerp(to.x, weight), this.y.lerp(to.y, weight), this.origin.lerp(to.origin, weight));
  }
  inverse() { return this.affine_inverse(); }
  is_equal_approx(t) { return this.x.is_equal_approx(t.x) && this.y.is_equal_approx(t.y) && this.origin.is_equal_approx(t.origin); }
  orthonormalized() {
    const x = this.x.normalized();
    const y = new Vector2(-x.y, x.x);
    return new Transform2D(x, y, this.origin);
  }
  rotated(angle) { return new Transform2D(angle).mul(this); }
  scaled(scale) { return new Transform2D(this.x.mul(scale.x), this.y.mul(scale.y), this.origin); }
  translated(offset) { return new Transform2D(this.x.clone(), this.y.clone(), this.origin.add(this.basis_xform(offset))); }
  xform(v) { return new Vector2(this.x.dot(v) + this.origin.x, this.y.dot(v) + this.origin.y); }
  xform_inv(v) { return this.affine_inverse().xform(v); }
  to_string() { return `[${this.x.to_string()}, ${this.y.to_string()}, ${this.origin.to_string()}]`; }
  mul(t) {
    if (t instanceof Vector2) return this.xform(t);
    return new Transform2D(this.basis_xform(t.x), this.basis_xform(t.y), this.xform(t.origin));
  }
}

// ═══════════════════════════════════════════════════════════
// AABB / PLANE / PROJECTION
// ═══════════════════════════════════════════════════════════
export class AABB {
  constructor(position = new Vector3(), size = new Vector3()) {
    if (position instanceof AABB) { this.position = position.position.clone(); this.size = position.size.clone(); }
    else { this.position = position.clone(); this.size = size.clone(); }
  }
  get end() { return this.position.add(this.size); }
  set end(v) { this.size = v.sub(this.position); }
  clone() { return new AABB(this); }
  abs() { return new AABB(this.position.add(this.size.min(new Vector3())), this.size.abs()); }
  expand(to) { return this.merge(new AABB(to, new Vector3())); }
  get_center() { return this.position.add(this.size.mul(0.5)); }
  get_volume() { return this.size.x * this.size.y * this.size.z; }
  has_point(p) {
    return p.x >= this.position.x && p.y >= this.position.y && p.z >= this.position.z &&
      p.x <= this.end.x && p.y <= this.end.y && p.z <= this.end.z;
  }
  has_surface() { return this.size.x > 0 || this.size.y > 0 || this.size.z > 0; }
  intersection(b) {
    const p = this.position.max(b.position);
    const e = this.end.min(b.end);
    if (p.x <= e.x && p.y <= e.y && p.z <= e.z) return new AABB(p, e.sub(p));
    return new AABB();
  }
  intersects(b, include_borders = false) {
    if (include_borders) return this.position.x <= b.end.x && b.position.x <= this.end.x && this.position.y <= b.end.y && b.position.y <= this.end.y && this.position.z <= b.end.z && b.position.z <= this.end.z;
    return this.position.x < b.end.x && b.position.x < this.end.x && this.position.y < b.end.y && b.position.y < this.end.y && this.position.z < b.end.z && b.position.z < this.end.z;
  }
  is_equal_approx(aabb) { return this.position.is_equal_approx(aabb.position) && this.size.is_equal_approx(aabb.size); }
  is_finite() { return this.position.is_finite() && this.size.is_finite(); }
  merge(b) {
    const p = this.position.min(b.position);
    return new AABB(p, this.end.max(b.end).sub(p));
  }
  grow(amount) { return new AABB(this.position.sub(new Vector3(amount, amount, amount)), this.size.add(new Vector3(amount, amount, amount).mul(2))); }
  to_string() { return `[P: ${this.position.to_string()}, S: ${this.size.to_string()}]`; }
}

export class Plane {
  constructor(normal = new Vector3(0, 1, 0), d = 0) {
    if (normal instanceof Vector3) { this.normal = normal.clone(); this.d = d; }
    else { this.normal = normal.normal.clone(); this.d = normal.d; }
  }
  clone() { return new Plane(this.normal, this.d); }
  static from_points(a, b, c) {
    const n = b.sub(a).cross(c.sub(a)).normalized();
    return new Plane(n, n.dot(a));
  }
  distance_to(point) { return this.normal.dot(point) - this.d; }
  has_point(point) { return is_zero_approx(this.distance_to(point)); }
  intersect_3(b, c) {
    const n1 = this.normal, n2 = b.normal, n3 = c.normal;
    const den = n1.dot(n2.cross(n3));
    if (Math.abs(den) < 1e-9) return null;
    return n2.cross(n3).mul(this.d).add(n3.cross(n1).mul(b.d)).add(n1.cross(n2).mul(c.d)).div(den);
  }
  intersects_ray(from, dir) {
    const d = this.normal.dot(dir);
    if (Math.abs(d) < 1e-9) return null;
    const t = (this.normal.dot(from) - this.d) / d;
    if (t < 0) return null;
    return from.add(dir.mul(t));
  }
  is_point_over(point) { return this.normal.dot(point) > this.d; }
  normalized() { const l = this.normal.length(); return new Plane(this.normal.div(l), this.d / l); }
  project(point) { return point.sub(this.normal.mul(this.distance_to(point))); }
  to_string() { return `[N: ${this.normal.to_string()}, D: ${this.d}]`; }
}

export class Projection {
  constructor(x = new Vector4(1, 0, 0, 0), y = new Vector4(0, 1, 0, 0), z = new Vector4(0, 0, 1, 0), w = new Vector4(0, 0, 0, 1)) {
    this.x = x.clone(); this.y = y.clone(); this.z = z.clone(); this.w = w.clone();
  }
  clone() { return new Projection(this.x, this.y, this.z, this.w); }
  static create_perspective(fovy, aspect, znear, zfar, flip_fov = false) {
    const top = znear * Math.tan(fovy * 0.5);
    const bottom = -top;
    const left = bottom * aspect, right = top * aspect;
    return Projection.create_frustum(left, right, bottom, top, znear, zfar);
  }
  static create_orthogonal(left, right, bottom, top, znear, zfar) {
    const z = znear / (znear - zfar);
    return new Projection(
      new Vector4(2 / (right - left), 0, 0, -(right + left) / (right - left)),
      new Vector4(0, 2 / (top - bottom), 0, -(top + bottom) / (top - bottom)),
      new Vector4(0, 0, -1 / (zfar - znear), znear / (znear - zfar)),
      new Vector4(0, 0, 0, 1));
  }
  static create_frustum(left, right, bottom, top, znear, zfar) {
    const x = 2 * znear / (right - left), y = 2 * znear / (top - bottom);
    const a = (right + left) / (right - left), b = (top + bottom) / (top - bottom);
    const c = -(zfar + znear) / (zfar - znear), d = -2 * zfar * znear / (zfar - znear);
    return new Projection(
      new Vector4(x, 0, a, 0), new Vector4(0, y, b, 0),
      new Vector4(0, 0, c, d), new Vector4(0, 0, -1, 0));
  }
  determinant() {
    const m = [this.x, this.y, this.z, this.w];
    const a = (r, c) => m[r][['x', 'y', 'z', 'w'][c]];
    let det = 0;
    const minor = (r0, r1, r2, c0, c1, c2) => {
      const a00 = a(r0, c0), a01 = a(r0, c1), a02 = a(r0, c2);
      const a10 = a(r1, c0), a11 = a(r1, c1), a12 = a(r1, c2);
      const a20 = a(r2, c0), a21 = a(r2, c1), a22 = a(r2, c2);
      return a00 * (a11 * a22 - a12 * a21) - a01 * (a10 * a22 - a12 * a20) + a02 * (a10 * a21 - a11 * a20);
    };
    for (let c = 0; c < 4; c++) {
      const cols = [0, 1, 2, 3].filter(x => x !== c);
      det += (c % 2 === 0 ? 1 : -1) * a(0, c) * minor(1, 2, 3, cols[0], cols[1], cols[2]);
    }
    return det;
  }
}

// ═══════════════════════════════════════════════════════════
// CALLABLE / SIGNAL / NODEPATH / STRINGNAME
// ═══════════════════════════════════════════════════════════
export class Callable {
  constructor(object = null, method = '') {
    this.object = object;
    this.method = method;
    this.bound = [];
    this.fn = typeof method === 'function' ? method : null;
  }
  bind(...args) {
    const c = new Callable(this.object, this.method);
    c.fn = this.fn;
    c.bound = this.bound.concat(args);
    return c;
  }
  unbind(argcount) {
    const c = new Callable(this.object, this.method);
    c.fn = this.fn;
    c.bound = this.bound.slice(0, Math.max(0, this.bound.length - argcount));
    return c;
  }
  call(...args) {
    if (this.fn) return this.fn(...this.bound, ...args);
    if (!this.is_valid()) return undefined;
    return this.object.callv(this.method, this.bound.concat(args));
  }
  callv(args) { return this.call(...(args || [])); }
  call_deferred(...args) { queueMicrotask(() => this.call(...args)); }
  is_valid() { return !!this.fn || (!!this.object && (typeof this.object.callv === 'function' || typeof this.object[this.method] === 'function')); }
  is_null() { return !this.is_valid(); }
  is_custom() { return false; }
  hash() { return (this.method.length * 31 + (this.object?.get_instance_id?.() || 0)) | 0; }
  get_object() { return this.object; }
  get_method() { return this.method; }
  to_string() { return `${this.object?.get_class?.() || 'Object'}::${this.method}`; }
}

export class Signal {
  constructor(target = null, name = '') { this.target = target; this.name = name; }
  connect(callable, flags = 0) { if (this.target) this.target.connect(this.name, callable, flags); return 0; }
  disconnect(callable) { if (this.target) this.target.disconnect(this.name, callable); }
  emit(...args) { if (this.target) this.target.emit_signal(this.name, ...args); }
  is_connected(callable) { return this.target ? this.target.is_connected(this.name, callable) : false; }
  get_connections() { return this.target ? this.target.get_signal_connection_list(this.name) : []; }
  get_name() { return this.name; }
  get_object() { return this.target; }
}

export class StringName {
  constructor(s = '') { this.name = String(s); }
  toString() { return this.name; }
  to_string() { return this.name; }
  length() { return this.name.length; }
  is_empty() { return this.name.length === 0; }
  is_equal_approx(other) { return this.name === String(other); }
  hash() { let h = 0; for (let i = 0; i < this.name.length; i++) h = (h * 31 + this.name.charCodeAt(i)) | 0; return h; }
}

export class NodePath {
  constructor(path = '') { this.path = String(path); }
  get_name(idx) { const p = this.get_as_property_path().split('/').filter(Boolean); return p[idx] ?? new StringName(); }
  get_name_count() { return this.get_as_property_path().split('/').filter(Boolean).length; }
  get_subname(idx) { return new StringName(); }
  get_subname_count() { return 0; }
  is_absolute() { return this.path.startsWith('/'); }
  is_empty() { return this.path === ''; }
  get_as_property_path() { return this.path.replace(/^res:\/\//, '').replace(/^\.\//, ''); }
  to_string() { return this.path; }
  toString() { return this.path; }
}

// ═══════════════════════════════════════════════════════════
// VARIANT: utilidades de introspección, serialización y conversión
// ═══════════════════════════════════════════════════════════
export class Variant {
  static type_of(v) {
    if (v === null || v === undefined) return 'Nil';
    if (v instanceof Vector2) return 'Vector2';
    if (v instanceof Vector2i) return 'Vector2i';
    if (v instanceof Vector3) return 'Vector3';
    if (v instanceof Vector3i) return 'Vector3i';
    if (v instanceof Vector4) return 'Vector4';
    if (v instanceof Color) return 'Color';
    if (v instanceof Rect2) return 'Rect2';
    if (v instanceof Transform2D) return 'Transform2D';
    if (v instanceof Transform3D) return 'Transform3D';
    if (v instanceof Basis) return 'Basis';
    if (v instanceof Quaternion) return 'Quaternion';
    if (v instanceof AABB) return 'AABB';
    if (v instanceof Plane) return 'Plane';
    if (v instanceof NodePath) return 'NodePath';
    if (v instanceof StringName) return 'StringName';
    if (v instanceof Callable) return 'Callable';
    if (v instanceof Signal) return 'Signal';
    if (Array.isArray(v)) return 'Array';
    if (v instanceof Map || (v && v.constructor === Object && v.__isDictionary)) return 'Dictionary';
    if (typeof v === 'boolean') return 'bool';
    if (typeof v === 'number') return Number.isInteger(v) ? 'int' : 'float';
    if (typeof v === 'string') return 'String';
    if (v && v.__resource) return 'Resource';
    if (v && v.get_class) return 'Object';
    return 'Object';
  }
  static to_str(v) {
    if (v === null || v === undefined) return '<null>';
    if (typeof v === 'string') return v;
    if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000000) / 1000000);
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (Array.isArray(v)) return '[' + v.map(x => Variant.to_str(x)).join(', ') + ']';
    if (v instanceof Map) return '{' + Array.from(v.entries()).map(([k, val]) => `${Variant.to_str(k)}: ${Variant.to_str(val)}`).join(', ') + '}';
    if (v instanceof Vector2 || v instanceof Vector3 || v instanceof Color || v instanceof Rect2 || v instanceof Transform2D || v instanceof Transform3D || v instanceof Basis) return v.to_string();
    if (v && typeof v.to_string === 'function') return v.to_string();
    if (v && typeof v.to_string === 'function') return v.to_string();
    return String(v);
  }
  static to_json(v) {
    return JSON.stringify(Variant.to_plain(v));
  }
  static to_plain(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
    if (Array.isArray(v)) return v.map(Variant.to_plain);
    if (v instanceof Map) { const o = {}; for (const [k, val] of v) o[String(k)] = Variant.to_plain(val); return o; }
    if (v instanceof Vector2) return { __type: 'Vector2', x: v.x, y: v.y };
    if (v instanceof Vector2i) return { __type: 'Vector2i', x: v.x, y: v.y };
    if (v instanceof Vector3) return { __type: 'Vector3', x: v.x, y: v.y, z: v.z };
    if (v instanceof Vector3i) return { __type: 'Vector3i', x: v.x, y: v.y, z: v.z };
    if (v instanceof Color) return { __type: 'Color', r: v.r, g: v.g, b: v.b, a: v.a };
    if (v instanceof Rect2) return { __type: 'Rect2', position: Variant.to_plain(v.position), size: Variant.to_plain(v.size) };
    if (v instanceof Transform2D) return { __type: 'Transform2D', x: Variant.to_plain(v.x), y: Variant.to_plain(v.y), origin: Variant.to_plain(v.origin) };
    if (v instanceof Transform3D) return { __type: 'Transform3D', basis: { x: Variant.to_plain(v.basis.x), y: Variant.to_plain(v.basis.y), z: Variant.to_plain(v.basis.z) }, origin: Variant.to_plain(v.origin) };
    if (v instanceof Basis) return { __type: 'Basis', x: Variant.to_plain(v.x), y: Variant.to_plain(v.y), z: Variant.to_plain(v.z) };
    if (v instanceof NodePath) return { __type: 'NodePath', path: v.path };
    if (v && v.get_class) return { __type: 'Object', class: v.get_class(), path: v.get_path?.() ?? null };
    return String(v);
  }
  static from_json(s) { return JSON.parse(s); }
  static from_plain(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(Variant.from_plain);
    if (v.__type) {
      switch (v.__type) {
        case 'Vector2': return new Vector2(v.x, v.y);
        case 'Vector2i': return new Vector2i(v.x, v.y);
        case 'Vector3': return new Vector3(v.x, v.y, v.z);
        case 'Vector3i': return new Vector3i(v.x, v.y, v.z);
        case 'Color': return new Color(v.r, v.g, v.b, v.a);
        case 'Rect2': return new Rect2(Variant.from_plain(v.position), Variant.from_plain(v.size));
        case 'Transform2D': return new Transform2D(Variant.from_plain(v.x), Variant.from_plain(v.y), Variant.from_plain(v.origin));
        case 'Transform3D': return new Transform3D(new Basis(Variant.from_plain(v.basis.x), Variant.from_plain(v.basis.y), Variant.from_plain(v.basis.z)), Variant.from_plain(v.origin));
        case 'Basis': return new Basis(Variant.from_plain(v.x), Variant.from_plain(v.y), Variant.from_plain(v.z));
        case 'NodePath': return new NodePath(v.path);
        default: return v;
      }
    }
    const o = {};
    for (const k in v) o[k] = Variant.from_plain(v[k]);
    return o;
  }
  static deep_equal(a, b) {
    if (a === b) return true;
    if (typeof a !== typeof b) return false;
    if (a instanceof Vector2 && b instanceof Vector2) return a.eq(b);
    if (a instanceof Vector3 && b instanceof Vector3) return a.eq(b);
    if (a instanceof Color && b instanceof Color) return a.is_equal_approx(b);
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => Variant.deep_equal(x, b[i]));
    if (a instanceof Map && b instanceof Map) {
      if (a.size !== b.size) return false;
      for (const [k, v] of a) if (!Variant.deep_equal(v, b.get(k))) return false;
      return true;
    }
    if (a && b && typeof a === 'object') return JSON.stringify(Variant.to_plain(a)) === JSON.stringify(Variant.to_plain(b));
    return false;
  }
  static hash(v) {
    const s = Variant.to_str(v);
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return h;
  }
  static is_instance_of(v, cls) { return !!v && typeof v.is_class === 'function' && v.is_class(cls); }
}

// Conversiones de color de Three.js
export function colorToThree(c) { return { r: c.r, g: c.g, b: c.b, a: c.a }; }
export function colorFromThree(c) { return new Color(c.r, c.g, c.b, c.a); }
export function vector3ToThree(v) { return { x: v.x, y: v.y, z: v.z }; }
