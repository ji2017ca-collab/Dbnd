/**
 * physics2d.js — Mundo de física 2D determinista del motor.
 *
 * Características:
 *  - Paso fijo (por defecto 1/60 s) con acumulador y número máximo de subpasos,
 *    de modo que dos ejecuciones con la misma secuencia de `step()` producen el
 *    mismo resultado (no se usa `Math.random` en ningún punto).
 *  - Broadphase por rejilla uniforme con pares deduplicados y ordenados.
 *  - Narrowphase por satélites (SAT) para polígonos, más rutinas exactas de
 *    distancia para círculos y cápsulas (que también cubren segmentos).
 *  - Impulsos secuenciales con fricción de Coulomb y restitución, corrección
 *    posicional de Baumgarte y "sleeping" de cuerpos rígidos.
 *  - Capas/máscaras bit a bit, one-way collision, áreas y raycasts.
 *  - Controlador de personaje con deslizamiento por pendientes y detección de
 *    suelo (move_and_collide / move_and_slide).
 *
 * Convenciones:
 *  - `body.position` es la posición en coordenadas de mundo del origen del nodo.
 *  - Las formas de un cuerpo viven en `body.shapes` con transformada LOCAL
 *    relativa al cuerpo: {shape, position, rotation, scale, one_way, disabled}.
 *  - Los contactos guardan una normal que apunta de `a` hacia `b`; el solver
 *    empuja `a` en sentido -normal y `b` en +normal.
 *  - Todo el código de este archivo evita dependencias externas.
 */

import { Vector2, Transform2D, clamp, EPSILON } from '../core/variant.js';

// ═══════════════════════════════════════════════════════════════════════
// 1. UTILIDADES VECTORIALES Y GEOMÉTRICAS
// ═══════════════════════════════════════════════════════════════════════

/** Producto vectorial 2D (escalar). */
export function cross_2d(a, b) { return a.x * b.y - a.y * b.x; }

/** w × r en 2D: devuelve el vector velocidad tangencial de un punto. */
function cross_scalar_vec(w, r) { return new Vector2(-w * r.y, w * r.x); }

/** Normaliza un ángulo a (-π, π]. */
export function normalize_angle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a <= -Math.PI) a += Math.PI * 2;
  return a;
}

/** Diferencia angular más corta entre `a` y `b`. */
export function angle_difference(a, b) { return normalize_angle(b - a); }

/** AABB simple como objeto plano {min: Vector2, max: Vector2}. */
export function make_aabb2(minx, miny, maxx, maxy) {
  return { min: new Vector2(minx, miny), max: new Vector2(maxx, maxy) };
}

/** ¿Se solapan dos AABB (con margen opcional)? */
export function aabb_overlap2(a, b, margin = 0) {
  return a.min.x - margin <= b.max.x && a.max.x + margin >= b.min.x &&
    a.min.y - margin <= b.max.y && a.max.y + margin >= b.min.y;
}

/** Expande un AABB por un margen. */
export function aabb_expand2(a, m) {
  return make_aabb2(a.min.x - m, a.min.y - m, a.max.x + m, a.max.y + m);
}

/** Punto más cercano del segmento [a,b] a p (con parámetro t opcional). */
export function closest_point_on_segment_2d(p, a, b, out = new Vector2()) {
  const abx = b.x - a.x, aby = b.y - a.y;
  const len2 = abx * abx + aby * aby;
  if (len2 < 1e-12) { out.x = a.x; out.y = a.y; return out; }
  let t = ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2;
  t = t < 0 ? 0 : (t > 1 ? 1 : t);
  out.x = a.x + abx * t;
  out.y = a.y + aby * t;
  return out;
}

/**
 * Puntos más cercanos entre dos segmentos (algoritmo de Ericson).
 * Devuelve {pa, pb, dist2, s, t}. Robusto ante segmentos degenerados.
 */
export function closest_points_segments_2d(a0, a1, b0, b1, out = null) {
  const r = new Vector2();
  const o = out || { pa: new Vector2(), pb: new Vector2(), dist2: 0, s: 0, t: 0 };
  const d1x = a1.x - a0.x, d1y = a1.y - a0.y;
  const d2x = b1.x - b0.x, d2y = b1.y - b0.y;
  const rx = a0.x - b0.x, ry = a0.y - b0.y;
  const a = d1x * d1x + d1y * d1y;
  const e = d2x * d2x + d2y * d2y;
  const f = d2x * rx + d2y * ry;
  let s = 0, t = 0;
  if (a <= 1e-12 && e <= 1e-12) {
    s = 0; t = 0;
  } else if (a <= 1e-12) {
    s = 0;
    t = clamp(f / e, 0, 1);
  } else {
    const c = d1x * rx + d1y * ry;
    if (e <= 1e-12) {
      t = 0;
      s = clamp(-c / a, 0, 1);
    } else {
      const b = d1x * d2x + d1y * d2y;
      const denom = a * e - b * b;
      if (denom > 1e-12) s = clamp((b * f - c * e) / denom, 0, 1);
      else s = 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = clamp(-c / a, 0, 1); }
      else if (t > 1) { t = 1; s = clamp((b - c) / a, 0, 1); }
    }
  }
  o.pa.x = a0.x + d1x * s; o.pa.y = a0.y + d1y * s;
  o.pb.x = b0.x + d2x * t; o.pb.y = b0.y + d2y * t;
  r.x = o.pa.x - o.pb.x; r.y = o.pa.y - o.pb.y;
  o.dist2 = r.x * r.x + r.y * r.y;
  o.s = s; o.t = t;
  return o;
}

/** ¿Está el punto dentro del polígono convexo CCW? */
export function point_in_convex_polygon_2d(p, verts) {
  const n = verts.length;
  for (let i = 0; i < n; i++) {
    const a = verts[i], b = verts[(i + 1) % n];
    // Producto cruz del lado (a→b) con (a→p): negativo = a la derecha = fuera.
    if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) < -1e-9) return false;
  }
  return true;
}

/**
 * Punto más cercano del contorno del polígono y si p está dentro.
 * `out` = {point, inside, dist2, edge}.
 */
export function closest_point_on_polygon_2d(p, verts, out = null) {
  const o = out || { point: new Vector2(), inside: false, dist2: 0, edge: 0 };
  const n = verts.length;
  let bestD = Infinity;
  let inside = true;
  const tmp = new Vector2();
  for (let i = 0; i < n; i++) {
    const a = verts[i], b = verts[(i + 1) % n];
    const c = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (c < -1e-9) inside = false;
    closest_point_on_segment_2d(p, a, b, tmp);
    const dx = tmp.x - p.x, dy = tmp.y - p.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD) {
      bestD = d2;
      o.point.x = tmp.x; o.point.y = tmp.y;
      o.edge = i;
    }
  }
  o.inside = inside;
  o.dist2 = bestD;
  return o;
}

/**
 * Distancia mínima entre el segmento [a,b] y el polígono.
 * Devuelve {pa (en el segmento), pb (en el polígono), dist2, inside}.
 */
export function segment_polygon_closest_2d(a, b, verts, out = null) {
  const o = out || { pa: new Vector2(), pb: new Vector2(), dist2: 0, inside: false };
  const n = verts.length;
  let bestD = Infinity;
  const seg = { pa: new Vector2(), pb: new Vector2(), dist2: 0, s: 0, t: 0 };
  for (let i = 0; i < n; i++) {
    const v0 = verts[i], v1 = verts[(i + 1) % n];
    closest_points_segments_2d(a, b, v0, v1, seg);
    if (seg.dist2 < bestD) {
      bestD = seg.dist2;
      o.pa.x = seg.pa.x; o.pa.y = seg.pa.y;
      o.pb.x = seg.pb.x; o.pb.y = seg.pb.y;
    }
  }
  o.dist2 = bestD;
  o.inside = point_in_convex_polygon_2d(a, verts) || point_in_convex_polygon_2d(b, verts);
  return o;
}

/** Área con signo de un polígono (para orientar vértices). */
function signed_area(points) {
  let a = 0;
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const p = points[i], q = points[(i + 1) % n];
    a += p.x * q.y - q.x * p.y;
  }
  return a * 0.5;
}

/** Radio de giro aproximado de un polígono respecto al origen. */
function polygon_gyration(points) {
  let sum = 0;
  for (const p of points) sum += p.length_squared();
  return points.length ? sum / points.length : 0;
}

// ═══════════════════════════════════════════════════════════════════════
// 2. CONSTRUCCIÓN DE COLISIONADORES EN COORDENADAS DE MUNDO
// ═══════════════════════════════════════════════════════════════════════

/**
 * Crea un colisionador poligonal a partir de vértices (se fuerza CCW y se
 * calculan normales exteriores y AABB).
 */
export function make_polygon_collider_2d(verts, shapeRef = null, shapeIndex = -1) {
  let v = verts;
  if (signed_area(v) < 0) v = v.slice().reverse();
  const n = v.length;
  const normals = [];
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  let cx = 0, cy = 0;
  for (let i = 0; i < n; i++) {
    const a = v[i], b = v[(i + 1) % n];
    const ex = b.x - a.x, ey = b.y - a.y;
    const len = Math.hypot(ex, ey);
    // Normal exterior para polígono CCW: (e.y, -e.x) normalizado.
    normals.push(len > 1e-9 ? new Vector2(ey / len, -ex / len) : new Vector2(0, -1));
    if (a.x < minx) minx = a.x;
    if (a.y < miny) miny = a.y;
    if (a.x > maxx) maxx = a.x;
    if (a.y > maxy) maxy = a.y;
    cx += a.x; cy += a.y;
  }
  cx /= n || 1; cy /= n || 1;
  return {
    kind: 'polygon',
    verts: v,
    normals,
    center: new Vector2(cx, cy),
    radius: 0,
    aabb: make_aabb2(minx, miny, maxx, maxy),
    shape: shapeRef,
    shape_index: shapeIndex,
    one_way: false,
    one_way_normal: null,
  };
}

/** Crea un colisionador circular. */
export function make_circle_collider_2d(center, radius, shapeRef = null, shapeIndex = -1) {
  return {
    kind: 'circle',
    center: center.clone(),
    radius,
    aabb: make_aabb2(center.x - radius, center.y - radius, center.x + radius, center.y + radius),
    shape: shapeRef,
    shape_index: shapeIndex,
    one_way: false,
    one_way_normal: null,
  };
}

/** Crea un colisionador de cápsula (o segmento si radius = 0). */
export function make_capsule_collider_2d(a, b, radius, shapeRef = null, shapeIndex = -1) {
  const dx = b.x - a.x, dy = b.y - a.y;
  if (dx * dx + dy * dy < 1e-12) return make_circle_collider_2d(a, radius, shapeRef, shapeIndex);
  const minx = Math.min(a.x, b.x) - radius, miny = Math.min(a.y, b.y) - radius;
  const maxx = Math.max(a.x, b.x) + radius, maxy = Math.max(a.y, b.y) + radius;
  return {
    kind: 'capsule',
    a: a.clone(),
    b: b.clone(),
    radius,
    aabb: make_aabb2(minx, miny, maxx, maxy),
    shape: shapeRef,
    shape_index: shapeIndex,
    one_way: false,
    one_way_normal: null,
  };
}

/** Crea un colisionador de semiplano. */
export function make_boundary_collider_2d(normal, distance, shapeRef = null, shapeIndex = -1) {
  const n = normal.normalized();
  return {
    kind: 'boundary',
    normal: n,
    distance,
    aabb: make_aabb2(-1e9, -1e9, 1e9, 1e9),
    shape: shapeRef,
    shape_index: shapeIndex,
    one_way: false,
    one_way_normal: null,
  };
}

/**
 * Transforma una forma (Shape2D) a un colisionador de mundo.
 * `position`/`rotation`/`scale` son la transformada local de la forma respecto
 * al cuerpo (que a su vez ya está en coordenadas de mundo).
 */
export function build_collider_2d(shape, position, rotation, scale, shapeIndex = -1) {
  if (!shape) return null;
  const sx = scale ? scale.x : 1;
  const sy = scale ? scale.y : 1;
  const cos = Math.cos(rotation || 0);
  const sin = Math.sin(rotation || 0);
  const px = position ? position.x : 0;
  const py = position ? position.y : 0;
  const xf = (x, y) => new Vector2(px + x * sx * cos - y * sy * sin, py + x * sx * sin + y * sy * cos);
  const avgScale = (Math.abs(sx) + Math.abs(sy)) * 0.5;

  switch (shape.__kind) {
    case 'rect': {
      const hx = shape.size.x * 0.5, hy = shape.size.y * 0.5;
      const verts = [xf(-hx, -hy), xf(hx, -hy), xf(hx, hy), xf(-hx, hy)];
      return make_polygon_collider_2d(verts, shape, shapeIndex);
    }
    case 'circle': {
      return make_circle_collider_2d(xf(0, 0), shape.radius * avgScale, shape, shapeIndex);
    }
    case 'capsule': {
      const hh = shape.get_half_height();
      const a = xf(0, -hh), b = xf(0, hh);
      return make_capsule_collider_2d(a, b, shape.radius * avgScale, shape, shapeIndex);
    }
    case 'segment': {
      return make_capsule_collider_2d(xf(shape.a.x, shape.a.y), xf(shape.b.x, shape.b.y), 0, shape, shapeIndex);
    }
    case 'convex': {
      const verts = shape.points.map(p => xf(p.x, p.y));
      if (verts.length < 3) return null;
      return make_polygon_collider_2d(verts, shape, shapeIndex);
    }
    case 'concave': {
      const segments = [];
      let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
      for (const [a, b] of shape.segments) {
        const ca = xf(a.x, a.y), cb = xf(b.x, b.y);
        const seg = make_capsule_collider_2d(ca, cb, 0, shape, shapeIndex);
        segments.push(seg);
        if (seg.aabb.min.x < minx) minx = seg.aabb.min.x;
        if (seg.aabb.min.y < miny) miny = seg.aabb.min.y;
        if (seg.aabb.max.x > maxx) maxx = seg.aabb.max.x;
        if (seg.aabb.max.y > maxy) maxy = seg.aabb.max.y;
      }
      if (segments.length === 0) { minx = 0; miny = 0; maxx = 0; maxy = 0; }
      return {
        kind: 'concave',
        segments,
        aabb: make_aabb2(minx, miny, maxx, maxy),
        shape: shape,
        shape_index: shapeIndex,
        one_way: false,
        one_way_normal: null,
      };
    }
    case 'world_boundary': {
      const n = new Vector2(shape.normal.x * cos - shape.normal.y * sin, shape.normal.x * sin + shape.normal.y * cos);
      return make_boundary_collider_2d(n, shape.distance * avgScale, shape, shapeIndex);
    }
    default:
      return null;
  }
}

/**
 * Construye todos los colisionadores de un cuerpo a partir de `body.shapes`.
 * También calcula el AABB total y la "dimensión mínima" usada por el barrido
 * de personajes para trocear el movimiento.
 */
export function build_body_colliders_2d(body) {
  const colliders = [];
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  let minFeature = Infinity;
  const shapes = body.shapes && body.shapes.length ? body.shapes : null;
  const cos = Math.cos(body.rotation || 0);
  const sin = Math.sin(body.rotation || 0);
  const xf = (x, y) => new Vector2(
    body.position.x + x * cos - y * sin,
    body.position.y + x * sin + y * cos);

  if (shapes) {
    for (let i = 0; i < shapes.length; i++) {
      const s = shapes[i];
      if (!s || s.disabled || !s.shape) continue;
      const lp = s.position || new Vector2();
      const lr = s.rotation || 0;
      const ls = s.scale || new Vector2(1, 1);
      // Transformada local (forma→cuerpo) compuesta con la del cuerpo.
      const shapeWorldPos = xf(lp.x, lp.y);
      const col = build_collider_2d(s.shape, new Vector2(0, 0), lr + (body.rotation || 0), ls, i);
      if (!col) continue;
      // El constructor anterior trabaja en el espacio del cuerpo; desplazamos
      // el colisionador a la posición de la forma dentro del cuerpo.
      translate_collider_2d(col, shapeWorldPos.x, shapeWorldPos.y);
      col.one_way = !!s.one_way;
      if (col.one_way) {
        // La dirección "arriba" de la forma one-way (local -Y rotado).
        const up = new Vector2(0, -1).rotated(lr + (body.rotation || 0));
        col.one_way_normal = up;
        col.one_way_margin = s.one_way_margin ?? 1;
      }
      colliders.push(col);
      minx = Math.min(minx, col.aabb.min.x); miny = Math.min(miny, col.aabb.min.y);
      maxx = Math.max(maxx, col.aabb.max.x); maxy = Math.max(maxy, col.aabb.max.y);
      minFeature = Math.min(minFeature, collider_min_feature_2d(col));
    }
  } else if (body.shape) {
    const col = build_collider_2d(body.shape, body.position, body.rotation, body.scale || new Vector2(1, 1), 0);
    if (col) {
      col.one_way = !!body.one_way;
      if (col.one_way) col.one_way_normal = new Vector2(0, -1).rotated(body.rotation || 0);
      colliders.push(col);
      minx = col.aabb.min.x; miny = col.aabb.min.y;
      maxx = col.aabb.max.x; maxy = col.aabb.max.y;
      minFeature = collider_min_feature_2d(col);
    }
  }
  if (colliders.length === 0) {
    minx = body.position.x; miny = body.position.y;
    maxx = body.position.x; maxy = body.position.y;
    minFeature = 1;
  }
  body.__colliders = colliders;
  body.__aabb = make_aabb2(minx, miny, maxx, maxy);
  body.__min_feature = Math.max(0.5, minFeature === Infinity ? 1 : minFeature);
  return body.__aabb;
}

/** Desplaza un colisionador (y su AABB) en el plano. */
export function translate_collider_2d(col, dx, dy) {
  if (dx === 0 && dy === 0) return col;
  if (col.kind === 'circle') {
    col.center.x += dx; col.center.y += dy;
  } else if (col.kind === 'polygon') {
    for (const v of col.verts) { v.x += dx; v.y += dy; }
    col.center.x += dx; col.center.y += dy;
  } else if (col.kind === 'capsule') {
    col.a.x += dx; col.a.y += dy;
    col.b.x += dx; col.b.y += dy;
  } else if (col.kind === 'concave') {
    for (const seg of col.segments) translate_collider_2d(seg, dx, dy);
  } else if (col.kind === 'boundary') {
    col.distance += col.normal.x * dx + col.normal.y * dy;
  }
  col.aabb.min.x += dx; col.aabb.min.y += dy;
  col.aabb.max.x += dx; col.aabb.max.y += dy;
  return col;
}

/** Dimensión característica mínima (radio o media arista más corta). */
function collider_min_feature_2d(col) {
  switch (col.kind) {
    case 'circle': return col.radius;
    case 'capsule': return Math.max(col.radius, 0.5);
    case 'polygon': {
      let m = Infinity;
      const n = col.verts.length;
      for (let i = 0; i < n; i++) {
        const a = col.verts[i], b = col.verts[(i + 1) % n];
        m = Math.min(m, Math.hypot(b.x - a.x, b.y - a.y) * 0.5);
      }
      return m;
    }
    case 'concave': return 2;
    default: return 10;
  }
}

// ═══════════════════════════════════════════════════════════════════════
// 3. BROADPHASE POR REJILLA
// ═══════════════════════════════════════════════════════════════════════

/**
 * Rejilla uniforme de celdas cuadradas. Cada cuerpo se inserta en todas las
 * celdas que cubre su AABB. Los pares se deduplican con una clave numérica y
 * se ordenan al final para garantizar un orden determinista.
 */
export class BroadphaseGrid2D {
  constructor(cell_size = 64) {
    this.cell_size = Math.max(1, cell_size);
    this.cells = new Map(); // clave "cx,cy" -> array de cuerpos
    this.items = 0;
    this.__seen = new Set();
    this.__pairs = [];
  }

  clear() {
    this.cells.clear();
    this.items = 0;
    this.__seen.clear();
    this.__pairs.length = 0;
  }

  insert(body, aabb) {
    if (!aabb) return;
    const cs = this.cell_size;
    // Las formas infinitas (semiplanos) se insertan en una única celda "todo".
    if (aabb.min.x < -1e8) {
      let cell = this.cells.get('inf');
      if (!cell) { cell = []; this.cells.set('inf', cell); }
      cell.push(body);
      this.items++;
      return;
    }
    const x0 = Math.floor(aabb.min.x / cs), x1 = Math.floor(aabb.max.x / cs);
    const y0 = Math.floor(aabb.min.y / cs), y1 = Math.floor(aabb.max.y / cs);
    // Protección contra AABB gigantes que explotarían la memoria.
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 4096) {
      let cell = this.cells.get('big');
      if (!cell) { cell = []; this.cells.set('big', cell); }
      cell.push(body);
      this.items++;
      return;
    }
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const key = cx + ',' + cy;
        let cell = this.cells.get(key);
        if (!cell) { cell = []; this.cells.set(key, cell); }
        cell.push(body);
        this.items++;
      }
    }
  }

  /** Devuelve la lista de pares [a,b] únicos y ordenados por id. */
  pairs() {
    const out = this.__pairs;
    const seen = this.__seen;
    seen.clear();
    for (const cell of this.cells.values()) {
      const n = cell.length;
      for (let i = 0; i < n; i++) {
        const a = cell[i];
        for (let j = i + 1; j < n; j++) {
          const b = cell[j];
          if (a === b) continue;
          const lo = a.__id < b.__id ? a : b;
          const hi = lo === a ? b : a;
          const key = lo.__id * 1048576 + hi.__id;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push(lo, hi);
        }
      }
    }
    // Ordenación estable por identificadores de cuerpo (determinismo).
    const count = out.length / 2;
    const order = [];
    for (let i = 0; i < count; i++) order.push(i);
    order.sort((i, j) => {
      const ai = out[i * 2], aj = out[j * 2];
      if (ai.__id !== aj.__id) return ai.__id - aj.__id;
      return out[i * 2 + 1].__id - out[j * 2 + 1].__id;
    });
    const sorted = [];
    for (const i of order) sorted.push(out[i * 2], out[i * 2 + 1]);
    out.length = 0;
    for (const b of sorted) out.push(b);
    return out;
  }

  /** Consulta candidatos que podrían solaparse con un AABB. */
  query(aabb, out = []) {
    out.length = 0;
    const cs = this.cell_size;
    if (aabb.min.x < -1e8) {
      const inf = this.cells.get('inf');
      if (inf) out.push(...inf);
      const big = this.cells.get('big');
      if (big) out.push(...big);
      return out;
    }
    const x0 = Math.floor(aabb.min.x / cs), x1 = Math.floor(aabb.max.x / cs);
    const y0 = Math.floor(aabb.min.y / cs), y1 = Math.floor(aabb.max.y / cs);
    const seen = new Set();
    const visit = (cell) => {
      if (!cell) return;
      for (const b of cell) {
        if (seen.has(b)) continue;
        seen.add(b);
        out.push(b);
      }
    };
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 4096) {
      for (const cell of this.cells.values()) visit(cell);
      return out;
    }
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) visit(this.cells.get(cx + ',' + cy));
    }
    visit(this.cells.get('big'));
    visit(this.cells.get('inf'));
    return out;
  }
}

// ═══════════════════════════════════════════════════════════════════════
// 4. SAT Y MANIFOLD DE POLÍGONOS
// ═══════════════════════════════════════════════════════════════════════

/**
 * SAT entre dos polígonos convexos.
 * `out` recibe {hit, normal (A→B), depth, axis, refIsA, edge, distance}.
 * Si están separados, `distance` es la separación máxima (distancia exacta
 * entre convexos) y `normal` la dirección de separación A→B.
 */
export function sat_polygons_2d(A, B, out = null) {
  const o = out || { hit: false, normal: new Vector2(), depth: 0, refIsA: true, edge: 0, distance: 0 };
  let minOverlap = Infinity;
  let bestAxis = null;
  let bestIsA = true;
  let bestEdge = 0;
  let separated = false;
  let maxGap = -Infinity;
  let gapAxis = null;

  const test = (verts, normals, isA) => {
    for (let i = 0; i < normals.length; i++) {
      const n = normals[i];
      let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
      const va = A.verts, vb = B.verts;
      for (let k = 0; k < va.length; k++) {
        const d = va[k].x * n.x + va[k].y * n.y;
        if (d < minA) minA = d;
        if (d > maxA) maxA = d;
      }
      for (let k = 0; k < vb.length; k++) {
        const d = vb[k].x * n.x + vb[k].y * n.y;
        if (d < minB) minB = d;
        if (d > maxB) maxB = d;
      }
      const overlap = Math.min(maxA, maxB) - Math.max(minA, minB);
      if (overlap <= 0) {
        separated = true;
        const gap = Math.max(minB - maxA, minA - maxB);
        if (gap > maxGap) { maxGap = gap; gapAxis = n; }
        return;
      }
      if (overlap < minOverlap) {
        minOverlap = overlap;
        bestAxis = n;
        bestIsA = isA;
        bestEdge = i;
      }
    }
  };

  test(A.verts, A.normals, true);
  if (separated) {
    // Dirección de separación desde A hacia B.
    const dir = B.center.sub(A.center);
    const sign = gapAxis && gapAxis.dot(dir) >= 0 ? 1 : -1;
    o.hit = false;
    o.depth = 0;
    o.distance = maxGap;
    o.normal.x = (gapAxis ? gapAxis.x : 0) * sign;
    o.normal.y = (gapAxis ? gapAxis.y : 1) * sign;
    return o;
  }
  test(B.verts, B.normals, false);
  if (separated) {
    const dir = B.center.sub(A.center);
    const sign = gapAxis && gapAxis.dot(dir) >= 0 ? 1 : -1;
    o.hit = false;
    o.depth = 0;
    o.distance = maxGap;
    o.normal.x = (gapAxis ? gapAxis.x : 0) * sign;
    o.normal.y = (gapAxis ? gapAxis.y : 1) * sign;
    return o;
  }

  // Orientación: la normal debe apuntar de A hacia B.
  let nx = bestAxis.x, ny = bestAxis.y;
  const dir = B.center.sub(A.center);
  if (nx * dir.x + ny * dir.y < 0) { nx = -nx; ny = -ny; }
  o.hit = true;
  o.normal.x = nx; o.normal.y = ny;
  o.depth = minOverlap;
  o.refIsA = bestIsA;
  o.edge = bestEdge;
  o.distance = -minOverlap;
  return o;
}

/**
 * Genera el manifold (1-2 puntos) de dos polígonos a partir de la normal SAT,
 * recortando la arista incidente contra la cara de referencia.
 */
export function build_polygon_manifold_2d(A, B, normal, depth, points) {
  points.length = 0;
  // Cara de referencia: la que más mira al otro polígono.
  const dA = max_face_dot(A, normal);
  const negN = new Vector2(-normal.x, -normal.y);
  const dB = max_face_dot(B, negN);
  let refPoly, incPoly, refIndex, refNormal;
  if (dA.dot >= dB.dot) {
    refPoly = A; incPoly = B; refIndex = dA.index; refNormal = normal;
  } else {
    refPoly = B; incPoly = A; refIndex = dB.index; refNormal = negN;
  }
  const rv = refPoly.verts;
  const v0 = rv[refIndex], v1 = rv[(refIndex + 1) % rv.length];
  let tx = v1.x - v0.x, ty = v1.y - v0.y;
  const tlen = Math.hypot(tx, ty);
  if (tlen < 1e-9) return false;
  tx /= tlen; ty /= tlen;

  // Arista incidente: la que mira más en contra de la normal de referencia.
  const iv = incPoly.verts;
  let incIndex = 0, minDot = Infinity;
  for (let i = 0; i < incPoly.normals.length; i++) {
    const d = incPoly.normals[i].dot(refNormal);
    if (d < minDot) { minDot = d; incIndex = i; }
  }
  let p0 = iv[incIndex].clone();
  let p1 = iv[(incIndex + 1) % iv.length].clone();

  // Recorte contra los dos planos laterales de la cara de referencia.
  const clip = (pts, ox, oy, nx, ny) => {
    // Conserva los puntos con dot(p - o, n) >= 0.
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const da = (a.x - ox) * nx + (a.y - oy) * ny;
      const db = (b.x - ox) * nx + (b.y - oy) * ny;
      if (da >= 0) out.push(a.clone());
      if ((da >= 0) !== (db >= 0)) {
        const t = da / (da - db);
        out.push(new Vector2(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t));
      }
    }
    return out;
  };
  let poly = [p0, p1];
  poly = clip(poly, v0.x, v0.y, tx, ty);
  if (poly.length < 2) return false;
  poly = clip(poly, v1.x, v1.y, -tx, -ty);
  if (poly.length < 2) return false;

  // Cada punto recortado aporta una profundidad (separación negativa).
  for (const p of poly) {
    const sep = (p.x - v0.x) * refNormal.x + (p.y - v0.y) * refNormal.y;
    const d = -sep;
    if (d < -Math.max(1, depth) * 2) continue;
    points.push({
      point: new Vector2(p.x - refNormal.x * sep * 0.5, p.y - refNormal.y * sep * 0.5),
      depth: Math.max(0, d),
    });
  }
  if (points.length === 0) {
    // Caso degenerado (arista-arista): un único punto en el centro del solape.
    const c = A.center.lerp(B.center, 0.5);
    points.push({ point: c, depth: Math.max(0, depth) });
  }
  return true;
}

/** Cara del polígono cuya normal más se alinea con `dir`. */
function max_face_dot(poly, dir) {
  let best = -Infinity, index = 0;
  for (let i = 0; i < poly.normals.length; i++) {
    const d = poly.normals[i].dot(dir);
    if (d > best) { best = d; index = i; }
  }
  return { dot: best, index };
}

// ═══════════════════════════════════════════════════════════════════════
// 5. NARROWPHASE 2D
// ═══════════════════════════════════════════════════════════════════════

/** Crea el objeto de resultado reutilizable de la narrowphase. */
export function make_collision_result_2d() {
  return { hit: false, normal: new Vector2(), depth: 0, points: [] };
}

function push_contact_point(points, point, depth) {
  points.push({ point, depth });
}

/** Círculo contra círculo. Normal de A→B. */
function collide_circle_circle_2d(A, B, out) {
  const dx = B.center.x - A.center.x, dy = B.center.y - A.center.y;
  const d2 = dx * dx + dy * dy;
  const rr = A.radius + B.radius;
  if (d2 > rr * rr) return false;
  const d = Math.sqrt(d2);
  let nx, ny;
  if (d < 1e-9) { nx = 0; ny = -1; } // centros coincidentes: empuja hacia arriba
  else { nx = dx / d; ny = dy / d; }
  out.hit = true;
  out.normal.x = nx; out.normal.y = ny;
  out.depth = rr - d;
  out.points.length = 0;
  push_contact_point(out.points, new Vector2(A.center.x + nx * A.radius, A.center.y + ny * A.radius), out.depth);
  return true;
}

/** Círculo (A) contra polígono (B). */
function collide_circle_polygon_2d(A, B, out) {
  const cp = closest_point_on_polygon_2d(A.center, B.verts);
  if (!cp.inside) {
    const d = Math.sqrt(cp.dist2);
    if (d > A.radius + B.radius) return false;
    let nx, ny;
    if (d < 1e-9) { nx = 0; ny = -1; }
    else { nx = (cp.point.x - A.center.x) / d; ny = (cp.point.y - A.center.y) / d; }
    out.hit = true;
    out.normal.x = nx; out.normal.y = ny;
    out.depth = A.radius + B.radius - d;
    out.points.length = 0;
    push_contact_point(out.points, new Vector2(A.center.x + nx * A.radius, A.center.y + ny * A.radius), out.depth);
    return true;
  }
  // Centro dentro del polígono: empuja por la cara más cercana.
  const edge = cp.edge;
  const nrm = B.normals[edge];
  const v0 = B.verts[edge], v1 = B.verts[(edge + 1) % B.verts.length];
  const dist = Math.abs((A.center.x - v0.x) * nrm.x + (A.center.y - v0.y) * nrm.y);
  out.hit = true;
  out.normal.x = -nrm.x; out.normal.y = -nrm.y; // de A (dentro) hacia B
  out.depth = A.radius + dist;
  out.points.length = 0;
  push_contact_point(out.points, new Vector2(A.center.x + nrm.x * dist, A.center.y + nrm.y * dist), out.depth);
  return true;
}

/** Círculo (A) contra cápsula (B). */
function collide_circle_capsule_2d(A, B, out) {
  const q = closest_point_on_segment_2d(A.center, B.a, B.b);
  const dx = q.x - A.center.x, dy = q.y - A.center.y;
  const d2 = dx * dx + dy * dy;
  const rr = A.radius + B.radius;
  if (d2 > rr * rr) return false;
  const d = Math.sqrt(d2);
  let nx, ny;
  if (d < 1e-9) {
    // Centro sobre el eje: usa la perpendicular del segmento.
    const ex = B.b.x - B.a.x, ey = B.b.y - B.a.y;
    const len = Math.hypot(ex, ey) || 1;
    nx = -ey / len; ny = ex / len;
  } else { nx = dx / d; ny = dy / d; }
  out.hit = true;
  out.normal.x = nx; out.normal.y = ny;
  out.depth = rr - d;
  out.points.length = 0;
  push_contact_point(out.points, new Vector2(A.center.x + nx * A.radius, A.center.y + ny * A.radius), out.depth);
  return true;
}

/** Construye un cuadrilátero que envuelve un segmento con grosor `r`. */
function capsule_quad_2d(cap) {
  const ex = cap.b.x - cap.a.x, ey = cap.b.y - cap.a.y;
  const len = Math.hypot(ex, ey) || 1;
  const nx = -ey / len, ny = ex / len;
  const r = cap.radius;
  return [
    new Vector2(cap.a.x + nx * r, cap.a.y + ny * r),
    new Vector2(cap.b.x + nx * r, cap.b.y + ny * r),
    new Vector2(cap.b.x - nx * r, cap.b.y - ny * r),
    new Vector2(cap.a.x - nx * r, cap.a.y - ny * r),
  ];
}

/** Cápsula (A) contra polígono (B). */
function collide_capsule_polygon_2d(A, B, out) {
  const res = segment_polygon_closest_2d(A.a, A.b, B.verts);
  if (!res.inside) {
    const d = Math.sqrt(res.dist2);
    if (d > A.radius + B.radius) return false;
    let nx, ny;
    if (d < 1e-9) {
      // El segmento toca el contorno: usa la normal de la arista más cercana.
      const cp = closest_point_on_polygon_2d(A.a, B.verts);
      const nrm = B.normals[cp.edge];
      nx = nrm.x; ny = nrm.y;
    } else {
      nx = (res.pb.x - res.pa.x) / d;
      ny = (res.pb.y - res.pa.y) / d;
    }
    out.hit = true;
    out.normal.x = nx; out.normal.y = ny;
    out.depth = A.radius + B.radius - d;
    out.points.length = 0;
    push_contact_point(out.points, new Vector2(res.pa.x + nx * A.radius, res.pa.y + ny * A.radius), out.depth);
    return true;
  }
  // Solape profundo: cuadrilátero de la cápsula contra el polígono.
  if (A.radius > 1e-6) {
    const quad = make_polygon_collider_2d(capsule_quad_2d(A));
    const sat = sat_polygons_2d(quad, B);
    if (!sat.hit) return false;
    out.hit = true;
    out.normal.x = sat.normal.x; out.normal.y = sat.normal.y;
    out.depth = sat.depth;
    out.points.length = 0;
    build_polygon_manifold_2d(quad, B, sat.normal, sat.depth, out.points);
    return true;
  }
  // Segmento sin grosor dentro del polígono: empuja por la cara más cercana.
  const cp = closest_point_on_polygon_2d(A.a, B.verts);
  const nrm = B.normals[cp.edge];
  const v0 = B.verts[cp.edge];
  const dist = Math.abs((A.a.x - v0.x) * nrm.x + (A.a.y - v0.y) * nrm.y);
  out.hit = true;
  out.normal.x = -nrm.x; out.normal.y = -nrm.y;
  out.depth = dist + 1e-3;
  out.points.length = 0;
  push_contact_point(out.points, new Vector2(A.a.x + nrm.x * dist, A.a.y + nrm.y * dist), out.depth);
  return true;
}

/** Cápsula (A) contra cápsula (B). */
function collide_capsule_capsule_2d(A, B, out) {
  const res = closest_points_segments_2d(A.a, A.b, B.a, B.b);
  const d = Math.sqrt(res.dist2);
  const rr = A.radius + B.radius;
  if (d > rr) return false;
  if (d > 1e-9) {
    const nx = (res.pb.x - res.pa.x) / d, ny = (res.pb.y - res.pa.y) / d;
    out.hit = true;
    out.normal.x = nx; out.normal.y = ny;
    out.depth = rr - d;
    out.points.length = 0;
    push_contact_point(out.points, new Vector2(res.pa.x + nx * A.radius, res.pa.y + ny * A.radius), out.depth);
    return true;
  }
  // Segmentos cruzados: usa los cuadriláteros.
  const ra = Math.max(A.radius, 1e-3), rb = Math.max(B.radius, 1e-3);
  const quadA = make_polygon_collider_2d(capsule_quad_2d({ a: A.a, b: A.b, radius: ra }));
  const quadB = make_polygon_collider_2d(capsule_quad_2d({ a: B.a, b: B.b, radius: rb }));
  const sat = sat_polygons_2d(quadA, quadB);
  if (!sat.hit) return false;
  out.hit = true;
  out.normal.x = sat.normal.x; out.normal.y = sat.normal.y;
  out.depth = sat.depth;
  out.points.length = 0;
  build_polygon_manifold_2d(quadA, quadB, sat.normal, sat.depth, out.points);
  return true;
}

/** Polígono (A) contra polígono (B). */
function collide_polygon_polygon_2d(A, B, out) {
  const sat = sat_polygons_2d(A, B);
  if (!sat.hit) return false;
  out.hit = true;
  out.normal.x = sat.normal.x; out.normal.y = sat.normal.y;
  out.depth = sat.depth;
  out.points.length = 0;
  build_polygon_manifold_2d(A, B, sat.normal, sat.depth, out.points);
  return true;
}

/** Punto más profundo de un colisionador a lo largo de -n (para semiplanos). */
function support_min_2d(col, nx, ny, out) {
  let best = Infinity;
  out.x = 0; out.y = 0;
  const consider = (x, y, extra) => {
    const d = x * nx + y * ny + extra;
    if (d < best) { best = d; out.x = x; out.y = y; }
  };
  switch (col.kind) {
    case 'circle':
      consider(col.center.x, col.center.y, -col.radius);
      break;
    case 'capsule':
      consider(col.a.x, col.a.y, -col.radius);
      consider(col.b.x, col.b.y, -col.radius);
      break;
    case 'polygon':
      for (const v of col.verts) consider(v.x, v.y, 0);
      break;
    case 'boundary':
      return Infinity;
    case 'concave': {
      for (const seg of col.segments) {
        const s = support_min_2d(seg, nx, ny, out);
        if (s < best) { best = s; }
      }
      break;
    }
    default:
      break;
  }
  return best;
}

/** Semiplanos contra cualquier otra forma. */
function collide_boundary_2d(A, B, out) {
  const n = A.normal;
  const tmp = new Vector2();
  const minDot = support_min_2d(B, n.x, n.y, tmp);
  if (!Number.isFinite(minDot)) return false;
  const depth = A.distance - minDot;
  if (depth < 0) return false;
  out.hit = true;
  out.normal.x = n.x; out.normal.y = n.y; // del semiplano hacia el cuerpo
  out.depth = depth;
  out.points.length = 0;
  push_contact_point(out.points, new Vector2(tmp.x, tmp.y), depth);
  // Si B es un polígono con dos vértices a la misma profundidad, añade el segundo.
  if (B.kind === 'polygon' && B.verts.length >= 2) {
    let best = Infinity;
    for (const v of B.verts) best = Math.min(best, v.x * n.x + v.y * n.y);
    for (const v of B.verts) {
      if (Math.abs(v.x * n.x + v.y * n.y - best) < 1e-4 && (v.x !== tmp.x || v.y !== tmp.y)) {
        push_contact_point(out.points, new Vector2(v.x, v.y), depth);
        break;
      }
    }
  }
  return true;
}

/** Colisión entre colisionadores "planos" (sin cóncavos). */
function collide_primitive_2d(A, B, out) {
  const ka = A.kind, kb = B.kind;
  if (ka === 'boundary' && kb === 'boundary') return false;
  if (ka === 'boundary') return collide_boundary_2d(A, B, out);
  if (kb === 'boundary') {
    const ok = collide_boundary_2d(B, A, out);
    if (ok) {
      // La normal se calculó de B→A: invertimos para devolver A→B.
      out.normal.x = -out.normal.x;
      out.normal.y = -out.normal.y;
    }
    return ok;
  }
  if (ka === 'circle') {
    if (kb === 'circle') return collide_circle_circle_2d(A, B, out);
    if (kb === 'capsule') return collide_circle_capsule_2d(A, B, out);
    if (kb === 'polygon') return collide_circle_polygon_2d(A, B, out);
  }
  if (ka === 'capsule') {
    if (kb === 'circle') {
      const ok = collide_circle_capsule_2d(B, A, out);
      if (ok) { out.normal.x = -out.normal.x; out.normal.y = -out.normal.y; }
      return ok;
    }
    if (kb === 'capsule') return collide_capsule_capsule_2d(A, B, out);
    if (kb === 'polygon') return collide_capsule_polygon_2d(A, B, out);
  }
  if (ka === 'polygon') {
    if (kb === 'circle') {
      const ok = collide_circle_polygon_2d(B, A, out);
      if (ok) { out.normal.x = -out.normal.x; out.normal.y = -out.normal.y; }
      return ok;
    }
    if (kb === 'capsule') {
      const ok = collide_capsule_polygon_2d(B, A, out);
      if (ok) { out.normal.x = -out.normal.x; out.normal.y = -out.normal.y; }
      return ok;
    }
    if (kb === 'polygon') return collide_polygon_polygon_2d(A, B, out);
  }
  return false;
}

/**
 * Narrowphase principal. Acepta cualquier combinación, incluidos cóncavos
 * (que se resuelven iterando sus segmentos y quedándose con el contacto más
 * profundo). Devuelve true y rellena `out`.
 */
export function collide_colliders_2d(A, B, out = make_collision_result_2d()) {
  out.hit = false;
  out.points.length = 0;
  if (!A || !B) return false;
  if (!aabb_overlap2(A.aabb, B.aabb, 1e-6)) return false;
  if (A.kind === 'concave') {
    let bestDepth = -Infinity;
    const tmp = make_collision_result_2d();
    let found = false;
    for (const seg of A.segments) {
      if (!aabb_overlap2(seg.aabb, B.aabb, 1e-6)) continue;
      if (collide_primitive_2d(seg, B, tmp) && tmp.depth > bestDepth) {
        bestDepth = tmp.depth;
        out.hit = true;
        out.normal.x = tmp.normal.x; out.normal.y = tmp.normal.y;
        out.depth = tmp.depth;
        out.points.length = 0;
        for (const p of tmp.points) out.points.push({ point: p.point.clone(), depth: p.depth });
        found = true;
      }
    }
    return found;
  }
  if (B.kind === 'concave') {
    let bestDepth = -Infinity;
    const tmp = make_collision_result_2d();
    let found = false;
    for (const seg of B.segments) {
      if (!aabb_overlap2(A.aabb, seg.aabb, 1e-6)) continue;
      if (collide_primitive_2d(A, seg, tmp) && tmp.depth > bestDepth) {
        bestDepth = tmp.depth;
        out.hit = true;
        out.normal.x = tmp.normal.x; out.normal.y = tmp.normal.y;
        out.depth = tmp.depth;
        out.points.length = 0;
        for (const p of tmp.points) out.points.push({ point: p.point.clone(), depth: p.depth });
        found = true;
      }
    }
    return found;
  }
  return collide_primitive_2d(A, B, out);
}

/** ¿Contiene el colisionador al punto? */
export function point_in_collider_2d(col, p) {
  switch (col.kind) {
    case 'circle': return col.center.distance_squared_to(p) <= col.radius * col.radius;
    case 'capsule': {
      const q = closest_point_on_segment_2d(p, col.a, col.b);
      return q.distance_squared_to(p) <= col.radius * col.radius;
    }
    case 'polygon': return point_in_convex_polygon_2d(p, col.verts);
    case 'boundary': return p.x * col.normal.x + p.y * col.normal.y <= col.distance;
    case 'concave': {
      for (const seg of col.segments) if (point_in_collider_2d(seg, p)) return true;
      return false;
    }
    default: return false;
  }
}

// ═══════════════════════════════════════════════════════════════════════
// 6. RAYCAST 2D
// ═══════════════════════════════════════════════════════════════════════

/**
 * Intersección rayo-colisionador. El rayo va de `o` en dirección `d`
 * (normalizada) con longitud máxima `maxLen`. Devuelve {t, point, normal} o null.
 */
export function ray_collider_2d(col, ox, oy, dx, dy, maxLen, out = null) {
  const o = out || { t: 0, point: new Vector2(), normal: new Vector2() };
  switch (col.kind) {
    case 'circle': {
      const mx = ox - col.center.x, my = oy - col.center.y;
      const b = mx * dx + my * dy;
      const c = mx * mx + my * my - col.radius * col.radius;
      let t;
      if (c <= 0) t = 0;
      else {
        const disc = b * b - c;
        if (disc < 0) return null;
        t = -b - Math.sqrt(disc);
        if (t < 0) t = 0;
      }
      if (t > maxLen) return null;
      o.t = t;
      o.point.x = ox + dx * t; o.point.y = oy + dy * t;
      let nx = (o.point.x - col.center.x), ny = (o.point.y - col.center.y);
      const len = Math.hypot(nx, ny) || 1;
      o.normal.x = nx / len; o.normal.y = ny / len;
      return o;
    }
    case 'capsule': {
      if (col.radius <= 1e-6) return ray_segment_2d(col.a, col.b, ox, oy, dx, dy, maxLen, o);
      // 1) Cuerpo cilíndrico: |(p(t)-a) - ((p-a)·e)e| = r.
      let bestT = Infinity;
      const ex = col.b.x - col.a.x, ey = col.b.y - col.a.y;
      const eLen2 = ex * ex + ey * ey;
      if (eLen2 > 1e-12) {
        const wx = ox - col.a.x, wy = oy - col.a.y;
        const dDotE = dx * ex + dy * ey;
        const wDotE = wx * ex + wy * ey;
        // p(t)-a = w + d t; se resta la componente paralela al eje del segmento
        // para medir la distancia a la recta que lo contiene.
        const qax = dx - ex * (dDotE / eLen2), qay = dy - ey * (dDotE / eLen2);
        const qbx = wx - ex * (wDotE / eLen2), qby = wy - ey * (wDotE / eLen2);
        const AA = qax * qax + qay * qay;
        const BB = 2 * (qax * qbx + qay * qby);
        const CC = qbx * qbx + qby * qby - col.radius * col.radius;
        if (AA > 1e-12) {
          const disc = BB * BB - 4 * AA * CC;
          if (disc >= 0) {
            const t1 = (-BB - Math.sqrt(disc)) / (2 * AA);
            if (t1 >= 0 && t1 <= maxLen) {
              const px = ox + dx * t1, py = oy + dy * t1;
              const s = ((px - col.a.x) * ex + (py - col.a.y) * ey) / eLen2;
              if (s >= 0 && s <= 1) bestT = Math.min(bestT, t1);
            }
          }
        }
      }
      // 2) Casquetes esféricos.
      const sphere = (cx, cy) => {
        const mx = ox - cx, my = oy - cy;
        const b = mx * dx + my * dy;
        const c = mx * mx + my * my - col.radius * col.radius;
        let t;
        if (c <= 0) t = 0;
        else {
          const disc = b * b - c;
          if (disc < 0) return;
          t = -b - Math.sqrt(disc);
          if (t < 0) return;
        }
        if (t <= maxLen) bestT = Math.min(bestT, t);
      };
      sphere(col.a.x, col.a.y);
      sphere(col.b.x, col.b.y);
      if (!Number.isFinite(bestT)) return null;
      o.t = bestT;
      o.point.x = ox + dx * bestT; o.point.y = oy + dy * bestT;
      {
        const q = closest_point_on_segment_2d(o.point, col.a, col.b);
        let nx = o.point.x - q.x, ny = o.point.y - q.y;
        const len = Math.hypot(nx, ny) || 1;
        o.normal.x = nx / len; o.normal.y = ny / len;
      }
      return o;
    }
    case 'polygon': {
      let bestT = Infinity, bestEdge = -1;
      const n = col.verts.length;
      for (let i = 0; i < n; i++) {
        const a = col.verts[i], b = col.verts[(i + 1) % n];
        const t = ray_segment_t_2d(a, b, ox, oy, dx, dy);
        if (t >= 0 && t <= maxLen && t < bestT) { bestT = t; bestEdge = i; }
      }
      if (bestEdge < 0) return null;
      o.t = bestT;
      o.point.x = ox + dx * bestT; o.point.y = oy + dy * bestT;
      o.normal.x = col.normals[bestEdge].x; o.normal.y = col.normals[bestEdge].y;
      return o;
    }
    case 'boundary': {
      const denom = dx * col.normal.x + dy * col.normal.y;
      if (Math.abs(denom) < 1e-12) return null;
      const t = (col.distance - (ox * col.normal.x + oy * col.normal.y)) / denom;
      if (t < 0 || t > maxLen) return null;
      o.t = t;
      o.point.x = ox + dx * t; o.point.y = oy + dy * t;
      o.normal.x = col.normal.x; o.normal.y = col.normal.y;
      return o;
    }
    case 'concave': {
      let best = null;
      const tmp = { t: 0, point: new Vector2(), normal: new Vector2() };
      for (const seg of col.segments) {
        const r = ray_segment_2d(seg.a, seg.b, ox, oy, dx, dy, maxLen, tmp);
        if (r && (!best || r.t < best.t)) {
          best = { t: r.t, point: r.point.clone(), normal: r.normal.clone() };
        }
      }
      if (!best) return null;
      o.t = best.t; o.point = best.point; o.normal = best.normal;
      return o;
    }
    default:
      return null;
  }
}

/** Parámetro t de intersección rayo-segmento (o -1). */
function ray_segment_t_2d(a, b, ox, oy, dx, dy) {
  const ex = b.x - a.x, ey = b.y - a.y;
  const denom = dx * ey - dy * ex;
  if (Math.abs(denom) < 1e-12) return -1;
  const qx = a.x - ox, qy = a.y - oy;
  const t = (qx * ey - qy * ex) / denom;
  const u = (qx * dy - qy * dx) / denom;
  if (t < 0 || u < 0 || u > 1) return -1;
  return t;
}

/** Rayo contra segmento suelto (con normal perpendicular). */
function ray_segment_2d(a, b, ox, oy, dx, dy, maxLen, out) {
  const t = ray_segment_t_2d(a, b, ox, oy, dx, dy);
  if (t < 0 || t > maxLen) return null;
  out.t = t;
  out.point.x = ox + dx * t; out.point.y = oy + dy * t;
  const ex = b.x - a.x, ey = b.y - a.y;
  const len = Math.hypot(ex, ey) || 1;
  // Normal orientada hacia el lado del que viene el rayo.
  let nx = ey / len, ny = -ex / len;
  if (nx * dx + ny * dy > 0) { nx = -nx; ny = -ny; }
  out.normal.x = nx; out.normal.y = ny;
  return out;
}

// ═══════════════════════════════════════════════════════════════════════
// 7. MASA, INERCIA Y NORMALIZACIÓN DE CUERPOS
// ═══════════════════════════════════════════════════════════════════════

/** Área (o longitud) de un colisionador, usada para repartir la masa. */
function collider_area_2d(col) {
  switch (col.kind) {
    case 'circle': return Math.PI * col.radius * col.radius;
    case 'capsule': {
      const len = Math.hypot(col.b.x - col.a.x, col.b.y - col.a.y);
      return Math.PI * col.radius * col.radius + len * col.radius * 2;
    }
    case 'polygon': return Math.abs(signed_area(col.verts));
    case 'concave': return 0;
    case 'boundary': return 0;
    default: return 0;
  }
}

/**
 * Inercia de un colisionador con masa `m` respecto al origen del cuerpo.
 * Fórmula exacta para círculos y polígonos; aproximada para cápsulas.
 */
function collider_inertia_2d(col, m, origin) {
  const dx = col.center ? col.center.x - origin.x : 0;
  const dy = col.center ? col.center.y - origin.y : 0;
  const offset2 = dx * dx + dy * dy;
  switch (col.kind) {
    case 'circle':
      return 0.5 * m * col.radius * col.radius + m * offset2;
    case 'capsule': {
      const len = Math.hypot(col.b.x - col.a.x, col.b.y - col.a.y);
      const r = col.radius;
      const rect = m * ((2 * r) * (2 * r) + len * len) / 12;
      const circle = 0.5 * m * r * r;
      return rect + circle + m * offset2;
    }
    case 'polygon': {
      // Inercia de un polígono respecto a su centro, luego teorema de ejes
      // paralelos hasta el origen del cuerpo.
      const verts = col.verts;
      const n = verts.length;
      let num = 0, den = 0;
      let cx = 0, cy = 0;
      for (let i = 0; i < n; i++) {
        const p = verts[i], q = verts[(i + 1) % n];
        const cr = p.x * q.y - q.x * p.y;
        num += cr * (p.x * p.x + p.x * q.x + q.x * q.x + p.y * p.y + p.y * q.y + q.y * q.y);
        den += cr;
        cx += (p.x + q.x) * cr;
        cy += (p.y + q.y) * cr;
      }
      if (Math.abs(den) < 1e-12) return m * offset2 + 1e-6;
      const area = den * 0.5;
      const ix = m * Math.abs(num) / (6 * Math.abs(den));
      cx /= 3 * den; cy /= 3 * den;
      const ddx = cx - origin.x, ddy = cy - origin.y;
      return ix + m * (ddx * ddx + ddy * ddy);
    }
    default:
      return m * (offset2 + 1);
  }
}

/** Recalcula masa e inercia de un cuerpo según sus colisionadores actuales. */
export function update_body_mass_2d(body) {
  if (body.type === 'rigid' && !body.freeze) {
    body.mass = Math.max(1e-6, +body.mass || 1);
    body.inv_mass = 1 / body.mass;
    const cols = body.__colliders || [];
    let total = 0;
    const areas = [];
    for (const c of cols) {
      const a = collider_area_2d(c);
      areas.push(a);
      total += a;
    }
    if (total <= 0) { total = Math.max(1, cols.length); for (let i = 0; i < areas.length; i++) areas[i] = 1; }
    let inertia = 0;
    for (let i = 0; i < cols.length; i++) {
      const m = body.mass * (areas[i] / total);
      inertia += collider_inertia_2d(cols[i], m, body.position);
    }
    if (!(inertia > 1e-6)) inertia = 0.5 * body.mass;
    body.inertia = inertia;
    body.inv_inertia = body.lock_rotation ? 0 : 1 / inertia;
  } else {
    body.inv_mass = 0;
    body.inv_inertia = 0;
    body.inertia = 0;
  }
  return body;
}

/** Aplica los valores por defecto de un cuerpo 2D (idempotente). */
export function normalize_body_2d(body) {
  body.type = body.type || 'static';
  if (!(body.position instanceof Vector2)) {
    body.position = new Vector2(body.position?.x ?? 0, body.position?.y ?? 0);
  }
  body.rotation = +body.rotation || 0;
  if (!(body.velocity instanceof Vector2)) {
    body.velocity = new Vector2(body.velocity?.x ?? 0, body.velocity?.y ?? 0);
  }
  body.angular_velocity = +body.angular_velocity || 0;
  body.mass = body.mass === undefined ? 1 : Math.max(1e-6, +body.mass || 1e-6);
  body.gravity_scale = body.gravity_scale === undefined ? 1 : +body.gravity_scale;
  body.friction = body.friction === undefined ? 1 : Math.max(0, +body.friction);
  body.restitution = body.restitution === undefined ? 0 : clamp(+body.restitution, 0, 1);
  body.layer = body.layer === undefined ? 1 : (body.layer | 0);
  body.mask = body.mask === undefined ? 1 : (body.mask | 0);
  body.linear_damp = body.linear_damp === undefined ? 0 : +body.linear_damp;
  body.angular_damp = body.angular_damp === undefined ? 0 : +body.angular_damp;
  body.active = body.active !== false;
  body.sleeping = !!body.sleeping;
  body.can_sleep = body.can_sleep !== false;
  body.freeze = !!body.freeze;
  body.lock_rotation = !!body.lock_rotation;
  body.one_way = !!body.one_way;
  body.scale = body.scale || new Vector2(1, 1);
  if (!Array.isArray(body.shapes)) body.shapes = [];
  if (body.shape && body.shapes.length === 0) {
    body.shapes.push({
      shape: body.shape,
      position: new Vector2(),
      rotation: 0,
      scale: new Vector2(1, 1),
      one_way: !!body.one_way,
      disabled: false,
    });
  }
  return body;
}

// ═══════════════════════════════════════════════════════════════════════
// 8. MUNDO DE FÍSICA 2D
// ═══════════════════════════════════════════════════════════════════════

export class PhysicsWorld2D {
  /**
   * @param {object} opts
   *   gravity: Vector2 (por defecto (0, 980) píxeles/s²)
   *   layers: número de capas de colisión (sólo informativo para el editor)
   *   fixed_dt, max_substeps, iterations, cell_size, sleep_*, default_friction,
   *   default_restitution
   */
  constructor(opts = {}) {
    const g = opts.gravity;
    this.gravity = g ? new Vector2(g.x ?? 0, g.y ?? 0) : new Vector2(0, 980);
    this.layers = opts.layers ?? 20;
    this.fixed_dt = opts.fixed_dt ?? 1 / 60;
    this.max_substeps = opts.max_substeps ?? 8;
    this.iterations = opts.iterations ?? 8;
    this.cell_size = opts.cell_size ?? 64;
    this.sleep_enabled = opts.sleep_enabled !== false;
    this.sleep_time = opts.sleep_time ?? 0.5;
    this.sleep_threshold_linear = opts.sleep_threshold_linear ?? 2.0;
    this.sleep_threshold_angular = opts.sleep_threshold_angular ?? 0.1;
    this.default_friction = opts.default_friction ?? 1;
    this.default_restitution = opts.default_restitution ?? 0;
    this.slop = opts.slop ?? 0.01;
    this.baumgarte = opts.baumgarte ?? 0.2;
    this.wake_threshold = opts.wake_threshold ?? 0.5;

    this.bodies = [];
    this.areas = [];
    this.grid = new BroadphaseGrid2D(this.cell_size);
    this.area_grid = new BroadphaseGrid2D(this.cell_size);

    this.time = 0;
    this.frame = 0;
    this.__accumulator = 0;
    this.__next_body_id = 1;
    this.__contacts = [];
    this.__events = [];
    this.__result = make_collision_result_2d();
    this.__tmp_result = make_collision_result_2d();
    this.__query_buf = [];
    this.__pairs = [];
    // Buffers reutilizables del solver (evita asignaciones por contacto).
    this.__solve_data = [
      { rax: 0, ray: 0, rbx: 0, rby: 0, rnA: 0, rnB: 0, effN: 0, vn: 0 },
      { rax: 0, ray: 0, rbx: 0, rby: 0, rnA: 0, rnB: 0, effN: 0, vn: 0 },
      { rax: 0, ray: 0, rbx: 0, rby: 0, rnA: 0, rnB: 0, effN: 0, vn: 0 },
      { rax: 0, ray: 0, rbx: 0, rby: 0, rnA: 0, rnB: 0, effN: 0, vn: 0 },
    ];
    this.__scratch = {
      position: new Vector2(),
      rotation: 0,
      shapes: null,
      shape: null,
      scale: new Vector2(1, 1),
      __colliders: [],
      __aabb: null,
      __min_feature: 1,
    };
    this.stats = { pairs: 0, contacts: 0, steps: 0, substeps: 0 };
  }

  // ── Gestión de cuerpos ─────────────────────────────────────────────
  add_body(body) {
    if (!body) return null;
    if (body.__world === this) return body;
    if (body.__world) body.__world.remove_body(body);
    normalize_body_2d(body);
    body.__world = this;
    body.__id = this.__next_body_id++;
    body.__prev_position = body.position.clone();
    body.__prev_rotation = body.rotation;
    body.__colliders = [];
    body.__aabb = null;
    body.__sleep_time = 0;
    body.__contact_now = new Set();
    body.__contact_prev = new Set();
    this.bodies.push(body);
    build_body_colliders_2d(body);
    update_body_mass_2d(body);
    return body;
  }

  remove_body(body) {
    if (!body) return;
    const i = this.bodies.indexOf(body);
    if (i >= 0) this.bodies.splice(i, 1);
    if (body.__world === this) body.__world = null;
    // Elimina contactos que lo mencionen (evita referencias colgantes).
    for (let k = this.__contacts.length - 1; k >= 0; k--) {
      const c = this.__contacts[k];
      if (c.a === body || c.b === body) this.__contacts.splice(k, 1);
    }
    body.__colliders = [];
  }

  add_area(area) {
    if (!area) return null;
    if (area.__world === this) return area;
    if (area.__world) area.__world.remove_area(area);
    normalize_body_2d(area);
    area.type = 'area';
    area.__world = this;
    area.__id = this.__next_body_id++;
    area.__colliders = [];
    area.__aabb = null;
    area.monitoring = area.monitoring !== false;
    area.monitorable = area.monitorable !== false;
    area.__overlaps_bodies = area.__overlaps_bodies || new Set();
    area.__overlaps_areas = area.__overlaps_areas || new Set();
    this.areas.push(area);
    build_body_colliders_2d(area);
    return area;
  }

  remove_area(area) {
    if (!area) return;
    const i = this.areas.indexOf(area);
    if (i >= 0) this.areas.splice(i, 1);
    if (area.__world === this) area.__world = null;
    area.__overlaps_bodies?.clear();
    area.__overlaps_areas?.clear();
    area.__colliders = [];
  }

  /** Marca un cuerpo como modificado (posición/rotación/formas cambiaron). */
  update_body(body) {
    if (!body) return;
    build_body_colliders_2d(body);
    update_body_mass_2d(body);
    if (body.sleeping) this.wake_body(body);
  }

  wake_body(body) {
    if (!body) return;
    if (body.sleeping) {
      body.sleeping = false;
      body.__sleep_time = 0;
      if (body.node && typeof body.node.__on_sleeping_state_changed === 'function') {
        body.node.__on_sleeping_state_changed(false);
      }
    }
    body.__sleep_time = 0;
  }

  set_gravity(g) { this.gravity = new Vector2(g.x ?? 0, g.y ?? 0); }
  get_gravity() { return this.gravity.clone(); }

  // ── Bucle principal ────────────────────────────────────────────────
  /**
   * Avanza el mundo `dt` segundos en subpasos fijos. Devuelve el número de
   * subpasos ejecutados (0 si no había tiempo suficiente acumulado).
   */
  step(dt) {
    if (!(dt > 0)) return 0;
    this.__accumulator += dt;
    let steps = 0;
    // Tolerancia para absorber errores de coma flotante del acumulador.
    while (this.__accumulator >= this.fixed_dt - 1e-9 && steps < this.max_substeps) {
      this.__step_fixed(this.fixed_dt);
      this.__accumulator -= this.fixed_dt;
      steps++;
      this.stats.steps++;
    }
    if (this.__accumulator < 0) this.__accumulator = 0;
    // Si se saturó el número de subpasos, descarta el tiempo restante para
    // evitar la "espiral de la muerte".
    if (steps === this.max_substeps && this.__accumulator >= this.fixed_dt) this.__accumulator = 0;
    this.stats.substeps = steps;
    return steps;
  }

  __step_fixed(dt) {
    this.frame++;
    this.time += dt;
    const bodies = this.bodies;

    // 1) Sincronización de cuerpos no rígidos y reconstrucción de geometría.
    for (const b of bodies) {
      if (!b.active) continue;
      if (b.type !== 'rigid') {
        const inv = 1 / dt;
        const vx = (b.position.x - b.__prev_position.x) * inv;
        const vy = (b.position.y - b.__prev_position.y) * inv;
        b.velocity.x = vx;
        b.velocity.y = vy;
        b.angular_velocity = angle_difference(b.__prev_rotation, b.rotation) * inv;
      }
      b.__prev_position.x = b.position.x;
      b.__prev_position.y = b.position.y;
      b.__prev_rotation = b.rotation;
      build_body_colliders_2d(b);
      update_body_mass_2d(b);
    }

    // 2) Gravedad y amortiguación para rígidos despiertos.
    for (const b of bodies) {
      if (b.type !== 'rigid' || b.sleeping || b.freeze) continue;
      b.velocity.x += this.gravity.x * b.gravity_scale * dt;
      b.velocity.y += this.gravity.y * b.gravity_scale * dt;
      if (b.linear_damp > 0) {
        const f = 1 / (1 + b.linear_damp * dt);
        b.velocity.x *= f;
        b.velocity.y *= f;
      }
      if (b.angular_damp > 0 && b.inv_inertia > 0) {
        b.angular_velocity *= 1 / (1 + b.angular_damp * dt);
      }
    }

    // 3) Broadphase + narrowphase.
    this.__build_contacts();

    // 4) Impulsos secuenciales.
    for (let it = 0; it < this.iterations; it++) {
      const contacts = this.__contacts;
      // Se alterna el sentido de recorrido en cada iteración: reduce el sesgo
      // que introduce resolver siempre primero el mismo punto de contacto.
      const reverse = (it & 1) === 1;
      for (let k = 0; k < contacts.length; k++) {
        const i = reverse ? contacts.length - 1 - k : k;
        this.__solve_contact(contacts[i], reverse);
      }
    }

    // 5) Integración de posiciones.
    for (const b of bodies) {
      if (b.type !== 'rigid' || b.sleeping || b.freeze) continue;
      b.position.x += b.velocity.x * dt;
      b.position.y += b.velocity.y * dt;
      if (b.inv_inertia > 0) b.rotation = normalize_angle(b.rotation + b.angular_velocity * dt);
      else b.angular_velocity = 0;
    }

    // 6) Corrección posicional (evita hundimiento por el slop del solver).
    this.__correct_positions();

    // 7) Sueño.
    this.__update_sleeping(dt);

    // 8) Eventos de contacto (contact_monitor).
    this.__update_contact_events();

    // 9) Áreas.
    if (this.areas.length) this.__update_areas();

    // 10) Escritura de transformadas en los nodos rígidos.
    for (const b of bodies) {
      if (b.type === 'rigid' && b.node && typeof b.node.__physics_writeback === 'function') {
        b.node.__physics_writeback(b);
      }
    }
  }

  // ── Broadphase / contactos ─────────────────────────────────────────
  __can_collide(a, b) {
    if (!a.active || !b.active) return false;
    if ((a.layer & b.mask) === 0 && (b.layer & a.mask) === 0) return false;
    // Dos cuerpos no rígidos no generan respuesta (el personaje resuelve sus
    // colisiones en move_and_slide y los estáticos no se mueven).
    const aRigid = a.type === 'rigid' && !a.freeze;
    const bRigid = b.type === 'rigid' && !b.freeze;
    if (!aRigid && !bRigid) return false;
    // Dos cuerpos dormidos no necesitan contactos.
    if (a.sleeping && b.sleeping) return false;
    return true;
  }

  __build_contacts() {
    this.__contacts.length = 0;
    const grid = this.grid;
    grid.clear();
    for (const b of this.bodies) {
      if (!b.active) continue;
      if (!b.__aabb) build_body_colliders_2d(b);
      grid.insert(b, b.__aabb);
    }
    const pairs = grid.pairs();
    this.__pairs = pairs;
    this.stats.pairs = pairs.length / 2;
    let contactCount = 0;
    for (let i = 0; i < pairs.length; i += 2) {
      const a = pairs[i], b = pairs[i + 1];
      if (!this.__can_collide(a, b)) continue;
      contactCount += this.__collide_bodies(a, b);
    }
    this.stats.contacts = contactCount;
  }

  /** ¿Es `mover` un cuerpo que puede despertar a otro? */
  __is_moving(b) {
    if (b.type === 'rigid') return !b.sleeping && (b.velocity.length_squared() > this.wake_threshold * this.wake_threshold);
    if (b.type === 'kinematic' || b.type === 'character') {
      return b.velocity.length_squared() > this.wake_threshold * this.wake_threshold;
    }
    return false;
  }

  __collide_bodies(a, b) {
    // Despertar cuerpos dormidos al ser tocados por algo en movimiento.
    if (a.sleeping && this.__is_moving(b)) this.wake_body(a);
    if (b.sleeping && this.__is_moving(a)) this.wake_body(b);
    if (a.sleeping && b.sleeping) return 0;
    let count = 0;
    const res = this.__tmp_result;
    const caList = a.__colliders || [];
    const cbList = b.__colliders || [];
    for (let i = 0; i < caList.length; i++) {
      const ca = caList[i];
      for (let j = 0; j < cbList.length; j++) {
        const cb = cbList[j];
        if (!aabb_overlap2(ca.aabb, cb.aabb, 1e-6)) continue;
        if (!collide_colliders_2d(ca, cb, res)) continue;
        // Filtro one-way: sólo colisiona desde el lado "arriba" de la forma.
        if (ca.one_way && res.normal.dot(ca.one_way_normal) < 0.5) continue;
        if (cb.one_way && -res.normal.dot(cb.one_way_normal) < 0.5) continue;
        this.__create_contact(a, b, ca, cb, res);
        count++;
      }
    }
    if (count > 0) this.__track_contact_pair(a, b);
    return count;
  }

  __create_contact(a, b, ca, cb, res) {
    const n = res.normal;
    const friction = Math.sqrt(Math.max(0, a.friction ?? this.default_friction) *
      Math.max(0, b.friction ?? this.default_friction));
    const restitution = Math.max(a.restitution ?? this.default_restitution,
      b.restitution ?? this.default_restitution);
    const points = [];
    for (const p of res.points) points.push({ point: p.point.clone(), depth: p.depth });
    if (points.length === 0) points.push({ point: a.position.lerp(b.position, 0.5), depth: res.depth });
    // Velocidad normal inicial en el primer punto (para la restitución).
    const p0 = points[0].point;
    const rax = p0.x - a.position.x, ray = p0.y - a.position.y;
    const rbx = p0.x - b.position.x, rby = p0.y - b.position.y;
    const vax = a.velocity.x - a.angular_velocity * ray;
    const vay = a.velocity.y + a.angular_velocity * rax;
    const vbx = b.velocity.x - b.angular_velocity * rby;
    const vby = b.velocity.y + b.angular_velocity * rbx;
    const vn = (vbx - vax) * n.x + (vby - vay) * n.y;
    const target = vn < -1 ? -restitution * vn : 0;
    const contact = {
      a, b,
      normal: new Vector2(n.x, n.y),
      points,
      depth: res.depth,
      friction,
      restitution,
      target,
      jn: new Array(points.length).fill(0),
      jt: new Array(points.length).fill(0),
      a_shape: ca.shape_index,
      b_shape: cb.shape_index,
      one_way: ca.one_way || cb.one_way,
    };
    this.__contacts.push(contact);
  }

  __track_contact_pair(a, b) {
    if (a.__contact_monitor) a.__contact_now.add(b);
    if (b.__contact_monitor) b.__contact_now.add(a);
  }

  __update_contact_events() {
    for (const b of this.bodies) {
      if (!b.__contact_monitor) {
        if (b.__contact_now && b.__contact_now.size) b.__contact_now.clear();
        continue;
      }
      const now = b.__contact_now;
      const prev = b.__contact_prev;
      for (const other of now) {
        if (!prev.has(other)) this.__emit_contact_event(b, other, true);
      }
      for (const other of prev) {
        if (!now.has(other)) this.__emit_contact_event(b, other, false);
      }
      b.__contact_prev = now;
      b.__contact_now = new Set();
    }
  }

  __emit_contact_event(body, other, entered) {
    const node = body.node;
    if (!node) return;
    try {
      if (typeof node.__physics_contact_event === 'function') {
        node.__physics_contact_event(other, entered);
      } else if (entered) {
        node.emit_signal('body_entered', other.node || other);
      } else {
        node.emit_signal('body_exited', other.node || other);
      }
    } catch (e) {
      console.error('[física] error emitiendo evento de contacto', e);
    }
  }

  // ── Solver ─────────────────────────────────────────────────────────
  __solver_inv_mass(body) {
    if (!body || body.type !== 'rigid' || body.freeze || body.sleeping) return 0;
    return body.inv_mass;
  }

  __solver_inv_inertia(body) {
    if (!body || body.type !== 'rigid' || body.freeze || body.sleeping) return 0;
    if (body.lock_rotation) return 0;
    return body.inv_inertia;
  }

  /**
   * Resuelve un contacto. Los manifiestos de dos puntos se resuelven como un
   * sistema 2×2 (bloque) para que el impulso no se concentre en el primer punto
   * (causa típica de giros fantasma al aterrizar). La fricción se resuelve
   * punto a punto, lo que es estable con restricciones de Coulomb.
   */
  __solve_contact(c, reverse = false) {
    const a = c.a, b = c.b;
    const imA = this.__solver_inv_mass(a);
    const imB = this.__solver_inv_mass(b);
    const iiA = this.__solver_inv_inertia(a);
    const iiB = this.__solver_inv_inertia(b);
    if (imA === 0 && imB === 0) return;
    const n = c.normal;
    const tx = -n.y, ty = n.x;
    const count = c.points.length;
    const data = this.__solve_data;

    // 1) Datos geométricos y velocidades normales de cada punto.
    for (let k = 0; k < count; k++) {
      const cp = c.points[k];
      const d = data[k];
      d.rax = cp.point.x - a.position.x; d.ray = cp.point.y - a.position.y;
      d.rbx = cp.point.x - b.position.x; d.rby = cp.point.y - b.position.y;
      d.rnA = d.rax * n.y - d.ray * n.x;
      d.rnB = d.rbx * n.y - d.rby * n.x;
      d.effN = imA + imB + iiA * d.rnA * d.rnA + iiB * d.rnB * d.rnB;
      const vax = a.velocity.x - a.angular_velocity * d.ray;
      const vay = a.velocity.y + a.angular_velocity * d.rax;
      const vbx = b.velocity.x - b.angular_velocity * d.rby;
      const vby = b.velocity.y + b.angular_velocity * d.rbx;
      d.vn = (vbx - vax) * n.x + (vby - vay) * n.y;
    }

    // 2) Impulsos normales.
    if (count === 2) {
      const d0 = data[0], d1 = data[1];
      const k11 = d0.effN;
      const k22 = d1.effN;
      const k12 = imA + imB + iiA * d0.rnA * d1.rnA + iiB * d0.rnB * d1.rnB;
      const det = k11 * k22 - k12 * k12;
      let l0 = 0, l1 = 0;
      if (Math.abs(det) > 1e-12) {
        const b0 = -(d0.vn - c.target);
        const b1 = -(d1.vn - c.target);
        l0 = (k22 * b0 - k12 * b1) / det;
        l1 = (k11 * b1 - k12 * b0) / det;
        let n0 = c.jn[0] + l0;
        let n1 = c.jn[1] + l1;
        if (n0 < 0) n0 = 0;
        if (n1 < 0) n1 = 0;
        // Si se anuló uno, re-resuelve el otro como restricción simple.
        if (n0 === 0 && n1 > 0) {
          n1 = Math.max(0, c.jn[1] + Math.max(0, -(d1.vn - c.target)) / Math.max(1e-12, k22));
          if (n0 === 0 && c.jn[0] + l0 < 0) n0 = 0;
        } else if (n1 === 0 && n0 > 0) {
          n0 = Math.max(0, c.jn[0] + Math.max(0, -(d0.vn - c.target)) / Math.max(1e-12, k11));
        }
        l0 = n0 - c.jn[0];
        l1 = n1 - c.jn[1];
        c.jn[0] = n0;
        c.jn[1] = n1;
      } else {
        // Sistema degenerado: resuelve secuencialmente.
        for (let k = 0; k < 2; k++) {
          const d = data[k];
          if (d.effN <= 1e-12) continue;
          let lambda = -(d.vn - c.target) / d.effN;
          const newN = Math.max(0, c.jn[k] + lambda);
          lambda = newN - c.jn[k];
          c.jn[k] = newN;
          if (k === 0) l0 = lambda; else l1 = lambda;
        }
      }
      this.__apply_normal_impulse(a, b, n, data[0], l0, imA, imB, iiA, iiB);
      this.__apply_normal_impulse(a, b, n, data[1], l1, imA, imB, iiA, iiB);
    } else {
      for (let k = 0; k < count; k++) {
        const d = data[k];
        if (d.effN <= 1e-12) continue;
        let lambda = -(d.vn - c.target) / d.effN;
        const newN = Math.max(0, c.jn[k] + lambda);
        lambda = newN - c.jn[k];
        c.jn[k] = newN;
        this.__apply_normal_impulse(a, b, n, d, lambda, imA, imB, iiA, iiB);
      }
    }

    // 3) Fricción (secuencial, por punto).
    for (let kk = 0; kk < count; kk++) {
      const k = reverse ? count - 1 - kk : kk;
      const d = data[k];
      const vax = a.velocity.x - a.angular_velocity * d.ray;
      const vay = a.velocity.y + a.angular_velocity * d.rax;
      const vbx = b.velocity.x - b.angular_velocity * d.rby;
      const vby = b.velocity.y + b.angular_velocity * d.rbx;
      const vt = (vbx - vax) * tx + (vby - vay) * ty;
      const rtA = d.rax * ty - d.ray * tx;
      const rtB = d.rbx * ty - d.rby * tx;
      const effT = imA + imB + iiA * rtA * rtA + iiB * rtB * rtB;
      if (effT <= 1e-12) continue;
      let lambdaT = -vt / effT;
      const maxF = c.friction * c.jn[k];
      const oldT = c.jt[k];
      let newT = oldT + lambdaT;
      if (newT > maxF) newT = maxF;
      else if (newT < -maxF) newT = -maxF;
      lambdaT = newT - oldT;
      c.jt[k] = newT;
      const fx = tx * lambdaT, fy = ty * lambdaT;
      if (imA > 0) {
        a.velocity.x -= fx * imA;
        a.velocity.y -= fy * imA;
        a.angular_velocity -= iiA * (d.rax * fy - d.ray * fx);
      }
      if (imB > 0) {
        b.velocity.x += fx * imB;
        b.velocity.y += fy * imB;
        b.angular_velocity += iiB * (d.rbx * fy - d.rby * fx);
      }
    }
  }

  /** Aplica un impulso normal `lambda` en el punto descrito por `d`. */
  __apply_normal_impulse(a, b, n, d, lambda, imA, imB, iiA, iiB) {
    if (lambda === 0) return;
    const jx = n.x * lambda, jy = n.y * lambda;
    if (imA > 0) {
      a.velocity.x -= jx * imA;
      a.velocity.y -= jy * imA;
      a.angular_velocity -= iiA * (d.rax * jy - d.ray * jx);
    }
    if (imB > 0) {
      b.velocity.x += jx * imB;
      b.velocity.y += jy * imB;
      b.angular_velocity += iiB * (d.rbx * jy - d.rby * jx);
    }
  }

  __correct_positions() {
    const contacts = this.__contacts;
    for (let i = 0; i < contacts.length; i++) {
      const c = contacts[i];
      const a = c.a, b = c.b;
      const imA = this.__solver_inv_mass(a);
      const imB = this.__solver_inv_mass(b);
      const sum = imA + imB;
      if (sum <= 0) continue;
      let depth = 0;
      for (const p of c.points) if (p.depth > depth) depth = p.depth;
      if (depth <= this.slop) continue;
      const corr = (depth - this.slop) * this.baumgarte / sum;
      const cx = c.normal.x * corr, cy = c.normal.y * corr;
      if (imA > 0) { a.position.x -= cx * imA; a.position.y -= cy * imA; }
      if (imB > 0) { b.position.x += cx * imB; b.position.y += cy * imB; }
    }
  }

  __update_sleeping(dt) {
    if (!this.sleep_enabled) return;
    for (const b of this.bodies) {
      if (b.type !== 'rigid' || b.freeze) continue;
      if (!b.can_sleep) { b.sleeping = false; b.__sleep_time = 0; continue; }
      if (b.sleeping) continue;
      const lin2 = b.velocity.length_squared();
      const ang = Math.abs(b.angular_velocity);
      if (lin2 < this.sleep_threshold_linear * this.sleep_threshold_linear &&
        ang < this.sleep_threshold_angular) {
        b.__sleep_time += dt;
        if (b.__sleep_time >= this.sleep_time) {
          b.sleeping = true;
          b.velocity.x = 0; b.velocity.y = 0;
          b.angular_velocity = 0;
          if (b.node && typeof b.node.__on_sleeping_state_changed === 'function') {
            b.node.__on_sleeping_state_changed(true);
          }
        }
      } else {
        b.__sleep_time = 0;
      }
    }
  }

  // ── Áreas ──────────────────────────────────────────────────────────
  __update_areas() {
    // Reconstruye la rejilla con las posiciones finales del paso.
    const grid = this.area_grid;
    grid.clear();
    for (const b of this.bodies) {
      if (!b.active) continue;
      build_body_colliders_2d(b);
      this.grid.insert(b, b.__aabb);
    }
    for (const area of this.areas) {
      if (!area.active) continue;
      build_body_colliders_2d(area);
      grid.insert(area, area.__aabb);
    }
    const res = this.__tmp_result;
    for (const area of this.areas) {
      if (!area.active) continue;
      if (!area.monitoring) { area.__overlaps_bodies.clear(); continue; }
      const candidates = grid.query(area.__aabb, this.__query_buf);
      const newBodies = new Set();
      for (const other of candidates) {
        if (other === area || other.type === 'area') continue;
        if (!this.__areas_match(area, other)) continue;
        if (this.__bodies_overlap(area, other, res)) newBodies.add(other);
      }
      for (const body of newBodies) {
        if (!area.__overlaps_bodies.has(body)) this.__area_event(area, body, true);
      }
      for (const body of area.__overlaps_bodies) {
        if (!newBodies.has(body)) this.__area_event(area, body, false);
      }
      area.__overlaps_bodies = newBodies;
    }
    // Áreas contra áreas (monitoring + monitorable).
    for (let i = 0; i < this.areas.length; i++) {
      const a = this.areas[i];
      if (!a.active) continue;
      if (!a.monitoring) { a.__overlaps_areas.clear(); continue; }
      const newAreas = new Set();
      for (let j = 0; j < this.areas.length; j++) {
        if (i === j) continue;
        const b = this.areas[j];
        if (!b.active || !b.monitorable) continue;
        if (!this.__areas_match(a, b)) continue;
        if (this.__bodies_overlap(a, b, res)) newAreas.add(b);
      }
      for (const other of newAreas) {
        if (!a.__overlaps_areas.has(other)) this.__area_event(a, other, true);
      }
      for (const other of a.__overlaps_areas) {
        if (!newAreas.has(other)) this.__area_event(a, other, false);
      }
      a.__overlaps_areas = newAreas;
    }
  }

  __areas_match(area, other) {
    return (area.layer & other.mask) !== 0 || (other.layer & area.mask) !== 0;
  }

  __bodies_overlap(a, b, res) {
    const ca = a.__colliders || [], cb = b.__colliders || [];
    for (const sa of ca) {
      for (const sb of cb) {
        if (!aabb_overlap2(sa.aabb, sb.aabb, 1e-6)) continue;
        if (collide_colliders_2d(sa, sb, res)) return true;
      }
    }
    return false;
  }

  __area_event(area, other, entered) {
    const node = area.node;
    if (!node) return;
    const isArea = other.type === 'area';
    try {
      if (typeof node.__physics_area_event === 'function') {
        node.__physics_area_event(other, entered, isArea);
      } else if (isArea) {
        node.emit_signal(entered ? 'area_entered' : 'area_exited', other.node || other);
      } else {
        node.emit_signal(entered ? 'body_entered' : 'body_exited', other.node || other);
      }
    } catch (e) {
      console.error('[física] error emitiendo evento de área', e);
    }
  }

  get_overlapping_bodies(area) {
    const out = [];
    if (!area) return out;
    for (const b of area.__overlaps_bodies || []) if (b.node) out.push(b.node);
    return out;
  }

  get_overlapping_areas(area) {
    const out = [];
    if (!area) return out;
    for (const a of area.__overlaps_areas || []) if (a.node) out.push(a.node);
    return out;
  }

  // ── Consultas ──────────────────────────────────────────────────────
  __mask_matches(body, mask) {
    if (mask === undefined || mask === null) return true;
    if (typeof mask === 'number') return (body.layer & mask) !== 0;
    return true;
  }

  __is_excluded(body, exclude) {
    if (!exclude) return false;
    if (Array.isArray(exclude)) {
      for (const e of exclude) {
        if (e === body || e === body.node || e === body.__id) return true;
      }
      return false;
    }
    return exclude === body || exclude === body.node || exclude === body.__id;
  }

  /**
   * Raycast contra todos los cuerpos. `mask` es una máscara de capas y
   * `exclude` puede ser un cuerpo, un nodo o un array de ambos.
   * Devuelve {collider, body, position, normal, distance, shape, shape_index}.
   */
  raycast(from, to, mask = 0xFFFFFFFF, exclude = null) {
    const dx = to.x - from.x, dy = to.y - from.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) return null;
    const ux = dx / len, uy = dy / len;
    let best = null;
    const tmp = { t: 0, point: new Vector2(), normal: new Vector2() };
    for (const body of this.bodies) {
      if (!body.active) continue;
      if (!this.__mask_matches(body, mask)) continue;
      if (this.__is_excluded(body, exclude)) continue;
      if (body.__aabb && !aabb_overlap2(body.__aabb, { min: new Vector2(Math.min(from.x, to.x), Math.min(from.y, to.y)), max: new Vector2(Math.max(from.x, to.x), Math.max(from.y, to.y)) }, 1e-6)) continue;
      for (let i = 0; i < (body.__colliders || []).length; i++) {
        const col = body.__colliders[i];
        const hit = ray_collider_2d(col, from.x, from.y, ux, uy, len, tmp);
        if (!hit) continue;
        if (!best || hit.t < best.t) {
          best = {
            t: hit.t,
            body,
            collider: body.node || null,
            position: hit.point.clone(),
            normal: hit.normal.clone(),
            shape: col.shape || null,
            shape_index: col.shape_index,
          };
        }
      }
    }
    if (!best) return null;
    best.distance = best.t;
    return {
      collider: best.collider,
      body: best.body,
      position: best.position,
      normal: best.normal,
      distance: best.distance,
      shape: best.shape,
      shape_index: best.shape_index,
    };
  }

  /** Punto dentro de algún cuerpo: lista de {collider, body, shape}. */
  intersect_point(point, mask = 0xFFFFFFFF, exclude = null) {
    const out = [];
    for (const body of this.bodies) {
      if (!body.active || !this.__mask_matches(body, mask) || this.__is_excluded(body, exclude)) continue;
      if (body.__aabb) {
        const a = body.__aabb;
        if (point.x < a.min.x - 1e-6 || point.x > a.max.x + 1e-6 ||
          point.y < a.min.y - 1e-6 || point.y > a.max.y + 1e-6) continue;
      }
      for (let i = 0; i < (body.__colliders || []).length; i++) {
        const col = body.__colliders[i];
        if (point_in_collider_2d(col, point)) {
          out.push({ collider: body.node || null, body, shape: col.shape || null, shape_index: col.shape_index });
          break;
        }
      }
    }
    return out;
  }

  /** Formas que se solapan con `shape` colocada en `xform`. */
  query_shape(shape, xform, mask = 0xFFFFFFFF, exclude = null) {
    const col = build_collider_2d(shape, xform.position || new Vector2(), xform.rotation || 0, xform.scale || new Vector2(1, 1), 0);
    if (!col) return [];
    const out = [];
    const res = make_collision_result_2d();
    for (const body of this.bodies) {
      if (!body.active || !this.__mask_matches(body, mask) || this.__is_excluded(body, exclude)) continue;
      for (let i = 0; i < (body.__colliders || []).length; i++) {
        const other = body.__colliders[i];
        if (!aabb_overlap2(col.aabb, other.aabb, 1e-6)) continue;
        if (collide_colliders_2d(col, other, res)) {
          out.push({ collider: body.node || null, body, shape: other.shape || null, shape_index: other.shape_index });
          break;
        }
      }
    }
    return out;
  }

  /** Alias de query_shape (nombre de Godot 4). */
  intersect_shape(shape, xform, mask = 0xFFFFFFFF, exclude = null) {
    return this.query_shape(shape, xform, mask, exclude);
  }

  /**
   * Barrido de una forma desde `from` (xform) a lo largo de `motion`.
   * Devuelve {collider, body, normal, point, fraction, safe_motion} o null.
   */
  shape_cast(shape, from, motion, mask = 0xFFFFFFFF, exclude = null) {
    const len = motion.length();
    if (len < 1e-9) return null;
    const steps = Math.max(1, Math.min(64, Math.ceil(len / 2)));
    const stepMotion = motion.div(steps);
    const pos = new Vector2(from.position.x, from.position.y);
    const rotation = from.rotation || 0;
    const scale = from.scale || new Vector2(1, 1);
    const col = make_collision_result_2d();
    for (let s = 0; s < steps; s++) {
      const target = pos.add(stepMotion);
      if (!this.__shape_hits(shape, target, rotation, scale, mask, exclude, col)) {
        pos.x = target.x; pos.y = target.y;
        continue;
      }
      let lo = 0, hi = 1;
      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) * 0.5;
        const p = pos.add(stepMotion.mul(mid));
        if (this.__shape_hits(shape, p, rotation, scale, mask, exclude, col)) hi = mid; else lo = mid;
      }
      const travel = stepMotion.mul(lo);
      const contactPos = pos.add(stepMotion.mul(hi));
      this.__shape_hits(shape, contactPos, rotation, scale, mask, exclude, col);
      return {
        collider: col.body ? (col.body.node || null) : null,
        body: col.body || null,
        normal: col.normal.clone(),
        point: col.point.clone(),
        fraction: (s + lo) / steps,
        safe_motion: motion.mul((s + lo) / steps),
        position: pos.add(travel),
      };
    }
    return null;
  }

  __shape_hits(shape, position, rotation, scale, mask, exclude, out) {
    const col = build_collider_2d(shape, position, rotation, scale, 0);
    if (!col) return false;
    const res = this.__result;
    const candidates = this.grid.items ? this.grid.query(col.aabb, this.__query_buf) : this.bodies;
    for (const body of candidates) {
      if (!body.active || !this.__mask_matches(body, mask) || this.__is_excluded(body, exclude)) continue;
      for (let i = 0; i < (body.__colliders || []).length; i++) {
        const other = body.__colliders[i];
        if (!aabb_overlap2(col.aabb, other.aabb, 1e-6)) continue;
        if (collide_colliders_2d(col, other, res)) {
          out.hit = true;
          out.normal.x = res.normal.x; out.normal.y = res.normal.y;
          out.depth = res.depth;
          out.point = res.points.length ? res.points[0].point.clone() : position.clone();
          out.body = body;
          return true;
        }
      }
    }
    return false;
  }

  // ── Barrido y controlador de personaje ─────────────────────────────
  /**
   * Colisionadores que solapan con `body` si estuviera en `position`/`rotation`.
   * Devuelve una lista de impactos con la normal que empuja al personaje fuera
   * del obstáculo (es decir, del otro cuerpo hacia el personaje).
   */
  __overlaps_at(body, position, rotation, exclude = null) {
    const scratch = this.__scratch;
    scratch.position = position;
    scratch.rotation = rotation;
    scratch.shapes = body.shapes;
    scratch.shape = body.shape;
    scratch.scale = body.scale || new Vector2(1, 1);
    build_body_colliders_2d(scratch);
    const hits = [];
    const res = this.__result;
    const candidates = this.grid.items ? this.grid.query(scratch.__aabb, this.__query_buf) : this.bodies;
    for (const other of candidates) {
      if (other === body) continue;
      if (!other.active) continue;
      if (this.__is_excluded(other, exclude)) continue;
      if ((body.layer & other.mask) === 0 && (other.layer & body.mask) === 0) continue;
      const otherCols = other.__colliders || [];
      for (const ca of scratch.__colliders) {
        for (const cb of otherCols) {
          if (!aabb_overlap2(ca.aabb, cb.aabb, 1e-6)) continue;
          if (!collide_colliders_2d(ca, cb, res)) continue;
          // Normal del otro cuerpo hacia el personaje.
          const nx = -res.normal.x, ny = -res.normal.y;
          // Filtro one-way del obstáculo (sólo bloquea desde su lado "arriba").
          if (cb.one_way && (-(res.normal.x * cb.one_way_normal.x + res.normal.y * cb.one_way_normal.y)) < 0.5) continue;
          const point = res.points.length ? res.points[0].point.clone() : position.clone();
          hits.push({
            body: other,
            normal: new Vector2(nx, ny),
            depth: res.depth,
            point,
            shape_index: ca.shape_index,
            other_shape_index: cb.shape_index,
          });
        }
      }
    }
    return hits;
  }

  /** Elige el impacto más profundo (desempate determinista por id). */
  __pick_hit(hits) {
    let best = null;
    for (const h of hits) {
      if (!best) { best = h; continue; }
      if (h.depth > best.depth + 1e-9) best = h;
      else if (Math.abs(h.depth - best.depth) <= 1e-9 && h.body.__id < best.body.__id) best = h;
    }
    return best;
  }

  /**
   * Barrido conservador: trocea `motion` en subpasos y, cuando detecta solape,
   * hace búsqueda binaria del primer contacto. Suficientemente preciso para
   * personajes y sin riesgo de atravesar paredes finas si el paso es menor que
   * la mitad de la dimensión mínima de la forma.
   */
  __sweep_body_2d(body, motion, opts = {}) {
    const len = motion.length();
    if (len < 1e-9) return null;
    const exclude = opts.exclude !== undefined ? opts.exclude : body;
    const minFeature = Math.min(body.__min_feature || 1, 16);
    const maxStep = Math.max(0.25, minFeature * 0.5);
    const substeps = Math.max(1, Math.min(128, Math.ceil(len / maxStep)));
    const stepMotion = motion.div(substeps);
    const start = body.position.clone();
    for (let s = 0; s < substeps; s++) {
      const base = body.position.clone();
      const target = base.add(stepMotion);
      let hits = this.__overlaps_at(body, target, body.rotation, exclude);
      if (hits.length === 0) {
        body.position.x = target.x;
        body.position.y = target.y;
        continue;
      }
      // Primer contacto por bisección.
      let lo = 0, hi = 1;
      for (let i = 0; i < 8; i++) {
        const mid = (lo + hi) * 0.5;
        const p = base.add(stepMotion.mul(mid));
        const h = this.__overlaps_at(body, p, body.rotation, exclude);
        if (h.length) hi = mid; else lo = mid;
      }
      const travel = stepMotion.mul(lo);
      body.position.x = base.x + travel.x;
      body.position.y = base.y + travel.y;
      const contactPos = base.add(stepMotion.mul(hi));
      const contactHits = this.__overlaps_at(body, contactPos, body.rotation, exclude);
      const best = this.__pick_hit(contactHits);
      const traveled = body.position.sub(start);
      return {
        start,
        body: best ? best.body : null,
        collider: best && best.body ? (best.body.node || null) : null,
        normal: best ? best.normal.clone() : stepMotion.normalized().mul(-1),
        point: best ? best.point.clone() : contactPos,
        depth: best ? best.depth : 0,
        travel: traveled,
        remainder: motion.sub(traveled),
        shape_index: best ? best.shape_index : -1,
        other_shape_index: best ? best.other_shape_index : -1,
      };
    }
    return null;
  }

  /** Mueve el cuerpo y devuelve el primer impacto (o null). */
  move_and_collide(body, motion, opts = {}) {
    if (!body) return null;
    build_body_colliders_2d(body);
    const hit = this.__sweep_body_2d(body, motion, opts);
    build_body_colliders_2d(body);
    return hit;
  }

  /** ¿Se puede mover el cuerpo desde `position` con `motion` sin chocar? */
  test_move(body, position, motion, exclude = null) {
    const saved = body.position.clone();
    body.position.x = position.x;
    body.position.y = position.y;
    const hit = this.__sweep_body_2d(body, motion, { exclude: exclude || body });
    body.position.x = saved.x;
    body.position.y = saved.y;
    build_body_colliders_2d(body);
    return hit;
  }

  /**
   * Movimiento con deslizamiento para personajes (CharacterBody2D).
   *
   * `velocity` está en unidades/s y `dt` en segundos. Devuelve un objeto con:
   * {velocity, collisions, on_floor, on_wall, on_ceiling, floor_normal,
   *  wall_normal, floor_angle, travel, position}.
   */
  move_and_slide(body, velocity, dt, opts = {}) {
    const up = (opts.up_direction || body.up_direction || new Vector2(0, -1)).normalized();
    const floorMaxAngle = opts.floor_max_angle ?? body.floor_max_angle ?? Math.PI / 4;
    const maxSlides = Math.max(1, opts.max_slides ?? body.max_slides ?? 4);
    const snap = opts.floor_snap_length ?? body.floor_snap_length ?? 0;
    const floorCos = Math.cos(floorMaxAngle);
    const start = body.position.clone();
    const result = {
      velocity: velocity.clone(),
      collisions: [],
      on_floor: false,
      on_wall: false,
      on_ceiling: false,
      floor_normal: up.clone(),
      wall_normal: new Vector2(),
      floor_angle: 0,
      travel: new Vector2(),
      position: start.clone(),
      slide_count: 0,
    };
    if (!(dt > 0)) return result;

    let remaining = velocity.mul(dt);
    const floorStopOnSlope = opts.floor_stop_on_slope ?? body.floor_stop_on_slope ?? false;
    const slideOnCeiling = opts.slide_on_ceiling ?? body.slide_on_ceiling ?? true;

    for (let slide = 0; slide < maxSlides; slide++) {
      if (remaining.length_squared() < 1e-12) break;
      const hit = this.__sweep_body_2d(body, remaining, opts);
      if (!hit) break;
      result.collisions.push(hit);
      result.slide_count = slide + 1;
      const n = hit.normal;
      const dotUp = n.dot(up);
      const isFloor = dotUp >= floorCos;
      const isCeiling = dotUp <= -floorCos;
      if (isFloor) {
        result.on_floor = true;
        result.floor_normal = n.clone();
        result.floor_angle = Math.acos(clamp(dotUp, -1, 1));
      } else if (isCeiling) {
        result.on_ceiling = true;
      } else {
        result.on_wall = true;
        result.wall_normal = n.clone();
      }
      // Desliza el resto del movimiento sobre el plano de contacto.
      let rest = remaining.sub(hit.travel);
      let slid = rest.slide(n);
      // Elimina cualquier componente que aún penetre la superficie.
      const into = slid.dot(n);
      if (into < 0) slid = slid.sub(n.mul(into));
      // En pendientes, si el personaje está parado (sin velocidad horizontal
      // propia) y floor_stop_on_slope está activo, se queda quieto.
      if (isFloor && floorStopOnSlope && Math.abs(velocity.x) < 1e-3) {
        slid = new Vector2();
      }
      if (isCeiling && !slideOnCeiling) slid = new Vector2();
      remaining = slid;
      if (result.collisions.length >= maxSlides) break;
    }

    // Detección de suelo por raycast (floor_snap_length).
    if (!result.on_floor && snap > 0 && velocity.dot(up) <= 1e-6) {
      const from = body.position.clone();
      const to = from.sub(up.mul(snap));
      const hit = this.raycast(from, to, body.mask, opts.exclude || body);
      if (hit && hit.normal.dot(up) >= floorCos) {
        body.position.x = hit.position.x;
        body.position.y = hit.position.y;
        result.on_floor = true;
        result.floor_normal = hit.normal.clone();
        result.floor_angle = Math.acos(clamp(hit.normal.dot(up), -1, 1));
      }
    }

    result.travel = body.position.sub(start);
    result.position = body.position.clone();
    // Velocidad resultante: desplazamiento real / delta (igual que Godot).
    result.velocity = result.travel.div(dt);
    build_body_colliders_2d(body);
    return result;
  }

  /** Número de cuerpos activos (útil para el editor y las pruebas). */
  get_body_count() { return this.bodies.length; }
  get_area_count() { return this.areas.length; }
}

// Registro informativo: el mundo no es un nodo, pero exponer el nombre facilita
// la introspección desde el editor (depurador de física).
PhysicsWorld2D.__class = 'PhysicsWorld2D';
