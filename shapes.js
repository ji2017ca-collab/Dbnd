/**
 * shapes.js — Recursos de formas de colisión (Shape2D / Shape3D) del motor.
 *
 * Este módulo es deliberadamente "tonto": las formas sólo guardan parámetros,
 * calculan su caja envolvente (`get_rect()`) y producen una malla de depuración
 * (`get_debug_mesh()`) que el editor usa para dibujarlas. Toda la geometría de
 * colisión (SAT, GJK, impulsos…) vive en `physics2d.js` / `physics3d.js`, que
 * transforman estas formas a descriptores en coordenadas de mundo.
 *
 * Convenciones:
 *  - 2D: el origen de la forma es su centro geométrico y las unidades son píxeles.
 *  - 3D: el origen es el centro; cápsulas y cilindros se alinean con el eje Y
 *    (igual que en Godot), por lo que su "altura" incluye los casquetes.
 *  - `get_rect()` devuelve Rect2 en 2D y AABB en 3D (ambas son la caja envolvente
 *    local, centrada en el origen).
 *  - `get_debug_mesh()` devuelve objetos planos (sin dependencias de render):
 *      2D → { type:'2d', points: Vector2[], segments: [[i,j]], polygons: [[i,...]] }
 *      3D → { type:'3d', vertices: Vector3[], triangles: [[i,j,k]] }
 *    El editor puede dibujarlos directamente con Canvas2D o con Three.js.
 */

import { Resource, push_warning } from '../core/object.js';
import { ClassDB } from '../core/class_db.js';
import { Vector2, Vector3, Rect2, AABB, Plane, Basis, EPSILON, TAU } from '../core/variant.js';

// ═══════════════════════════════════════════════════════════════════════
// UTILIDADES GEOMÉTRICAS COMPARTIDAS
// ═══════════════════════════════════════════════════════════════════════

/**
 * Área con signo de un polígono 2D (teorema del zapatero).
 * Positiva = sentido antihorario en el espacio matemático (y hacia arriba).
 */
export function polygon_signed_area_2d(points) {
  let a = 0;
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const p = points[i];
    const q = points[(i + 1) % n];
    a += p.x * q.y - q.x * p.y;
  }
  return a * 0.5;
}

/** Devuelve una copia del polígono con área positiva (sentido CCW). */
export function ensure_ccw_2d(points) {
  if (points.length < 3) return points.slice();
  const area = polygon_signed_area_2d(points);
  return area < 0 ? points.slice().reverse() : points.slice();
}

/**
 * Caja convexa 2D por el algoritmo de la cadena monótona (Andrew).
 * Es determinista: ordena por (x, y) y recorre inferior/superior.
 * Elimina puntos duplicados y colineales.
 */
export function convex_hull_2d(input) {
  const pts = [];
  for (const p of input) {
    if (!p || typeof p.x !== 'number' || typeof p.y !== 'number') continue;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    pts.push(new Vector2(p.x, p.y));
  }
  if (pts.length <= 2) return pts;
  pts.sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  // Elimina duplicados exactos.
  const uniq = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const last = uniq[uniq.length - 1];
    if (Math.abs(pts[i].x - last.x) > 1e-9 || Math.abs(pts[i].y - last.y) > 1e-9) uniq.push(pts[i]);
  }
  if (uniq.length <= 2) return uniq;

  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower = [];
  for (const p of uniq) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-12) lower.pop();
    lower.push(p);
  }
  const upper = [];
  for (let i = uniq.length - 1; i >= 0; i--) {
    const p = uniq[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-12) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/** Rect2 que envuelve una lista de puntos 2D. */
export function rect2_from_points_2d(points) {
  if (points.length === 0) return new Rect2(0, 0, 0, 0);
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const p of points) {
    if (p.x < minx) minx = p.x;
    if (p.y < miny) miny = p.y;
    if (p.x > maxx) maxx = p.x;
    if (p.y > maxy) maxy = p.y;
  }
  return new Rect2(minx, miny, maxx - minx, maxy - miny);
}

/** AABB que envuelve una lista de puntos 3D. */
export function aabb_from_points_3d(points) {
  if (points.length === 0) return new AABB(new Vector3(), new Vector3());
  let minx = Infinity, miny = Infinity, minz = Infinity;
  let maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
  for (const p of points) {
    if (p.x < minx) minx = p.x;
    if (p.y < miny) miny = p.y;
    if (p.z < minz) minz = p.z;
    if (p.x > maxx) maxx = p.x;
    if (p.y > maxy) maxy = p.y;
    if (p.z > maxz) maxz = p.z;
  }
  return new AABB(new Vector3(minx, miny, minz), new Vector3(maxx - minx, maxy - miny, maxz - minz));
}

/**
 * Vértices de una caja centrada en el origen. El orden es estable y coincide
 * con el de `box_faces_3d()`, lo que permite reutilizar índices en mallas de
 * depuración y en el SAT de cajas.
 */
export function box_vertices_3d(size) {
  const hx = size.x * 0.5, hy = size.y * 0.5, hz = size.z * 0.5;
  return [
    new Vector3(-hx, -hy, -hz), // 0
    new Vector3(hx, -hy, -hz),  // 1
    new Vector3(hx, hy, -hz),   // 2
    new Vector3(-hx, hy, -hz),  // 3
    new Vector3(-hx, -hy, hz),  // 4
    new Vector3(hx, -hy, hz),   // 5
    new Vector3(hx, hy, hz),    // 6
    new Vector3(-hx, hy, hz),   // 7
  ];
}

/** Caras (quads) de una caja con los índices de `box_vertices_3d`, normales hacia fuera. */
export function box_faces_3d() {
  return [
    [0, 3, 2, 1], // -Z
    [4, 5, 6, 7], // +Z
    [0, 4, 7, 3], // -X
    [1, 2, 6, 5], // +X
    [0, 1, 5, 4], // -Y
    [3, 7, 6, 2], // +Y
  ];
}

/**
 * Envolvente convexa 3D por enumeración de planos soporte.
 *
 * Estrategia: cada terna de puntos no colineales define un plano candidato; si
 * todos los demás puntos quedan del mismo lado, el plano es soporte y la cara
 * es el polígono convexo de todos los puntos que yacen en él (agrupados por
 * plano para no dejar triángulos sueltos ni caras partidas). Finalmente cada
 * cara poligonal se triangula en abanico.
 *
 * Se usa para depuración y para el raycast de formas convexas, nunca en la ruta
 * caliente de colisión (GJK trabaja directamente con la nube de puntos).
 * Complejidad O(n^4); se limita a `max_points` para no bloquear el editor.
 * Devuelve { vertices, faces } con triángulos CCW de normal exterior, o null si
 * la nube es degenerada (menos de 4 puntos no coplanares).
 */
export function compute_convex_hull_3d(input, max_points = 48) {
  // 1) Limpieza y deduplicado (los puntos repetidos rompen los planos).
  const pts = [];
  const seen = new Set();
  for (const p of input) {
    if (!p || typeof p.x !== 'number' || typeof p.y !== 'number' || typeof p.z !== 'number') continue;
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) continue;
    const key = `${p.x.toFixed(5)},${p.y.toFixed(5)},${p.z.toFixed(5)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pts.push(new Vector3(p.x, p.y, p.z));
    if (pts.length > max_points) break;
  }
  if (pts.length < 4) return null;

  // 2) Enumeración de planos soporte y agrupación por plano.
  const planes = new Map(); // clave -> { normal, d, indices:Set<number> }
  const ab = new Vector3(), ac = new Vector3(), nrm = new Vector3();
  for (let i = 0; i < pts.length - 2; i++) {
    for (let j = i + 1; j < pts.length - 1; j++) {
      for (let k = j + 1; k < pts.length; k++) {
        ab.x = pts[j].x - pts[i].x; ab.y = pts[j].y - pts[i].y; ab.z = pts[j].z - pts[i].z;
        ac.x = pts[k].x - pts[i].x; ac.y = pts[k].y - pts[i].y; ac.z = pts[k].z - pts[i].z;
        nrm.x = ab.y * ac.z - ab.z * ac.y;
        nrm.y = ab.z * ac.x - ab.x * ac.z;
        nrm.z = ab.x * ac.y - ab.y * ac.x;
        const len = Math.hypot(nrm.x, nrm.y, nrm.z);
        if (len < 1e-10) continue; // colineales
        let nx = nrm.x / len, ny = nrm.y / len, nz = nrm.z / len;
        let d = nx * pts[i].x + ny * pts[i].y + nz * pts[i].z;
        let above = false, below = false;
        for (let m = 0; m < pts.length; m++) {
          if (m === i || m === j || m === k) continue;
          const s = nx * pts[m].x + ny * pts[m].y + nz * pts[m].z - d;
          if (s > 1e-6) above = true;
          else if (s < -1e-6) below = true;
          if (above && below) break;
        }
        if (above && below) continue; // plano no soporte
        if (!above && !below) continue; // nube totalmente coplanar
        if (above) { nx = -nx; ny = -ny; nz = -nz; d = -d; } // normal hacia fuera
        const key = `${nx.toFixed(4)},${ny.toFixed(4)},${nz.toFixed(4)},${d.toFixed(4)}`;
        let plane = planes.get(key);
        if (!plane) {
          plane = { normal: new Vector3(nx, ny, nz), d, indices: new Set() };
          planes.set(key, plane);
        }
        for (let m = 0; m < pts.length; m++) {
          if (Math.abs(nx * pts[m].x + ny * pts[m].y + nz * pts[m].z - d) <= 1e-6) plane.indices.add(m);
        }
      }
    }
  }
  if (planes.size === 0) return null;

  // 3) Triangulación en abanico de cada cara poligonal.
  const faces = [];
  for (const plane of planes.values()) {
    const n = plane.normal;
    // Base (t, b) con t × b = n para conservar la orientación de la normal.
    const helper = Math.abs(n.y) > 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const t = helper.cross(n).normalized();
    const b = n.cross(t).normalized();
    const idxList = Array.from(plane.indices);
    const projected = idxList.map(idx => {
      const p = pts[idx];
      return new Vector2(p.dot(t), p.dot(b));
    });
    const hull2 = convex_hull_2d(projected);
    if (hull2.length < 3) continue;
    // Recupera los índices 3D a partir de las coordenadas proyectadas.
    const findIdx = (q) => {
      for (let m = 0; m < projected.length; m++) {
        if (Math.abs(projected[m].x - q.x) < 1e-6 && Math.abs(projected[m].y - q.y) < 1e-6) return idxList[m];
      }
      return idxList[0];
    };
    const ring = hull2.map(findIdx);
    for (let m = 1; m + 1 < ring.length; m++) {
      faces.push([ring[0], ring[m], ring[m + 1]]);
    }
  }
  if (faces.length === 0) return null;
  return { vertices: pts, faces };
}
/** Malla de depuración de una caja. */
export function build_box_debug_mesh(size) {
  const vertices = box_vertices_3d(size);
  const triangles = [];
  for (const f of box_faces_3d()) {
    triangles.push([f[0], f[1], f[2]]);
    triangles.push([f[0], f[2], f[3]]);
  }
  return { type: '3d', vertices, triangles };
}

/** Malla UV de esfera (anillos × segmentos). */
export function build_sphere_debug_mesh(radius, segments = 12, rings = 8) {
  const vertices = [];
  const triangles = [];
  const r = Math.max(radius, 0.0001);
  // Polos + anillos intermedios.
  vertices.push(new Vector3(0, r, 0));
  for (let i = 1; i < rings; i++) {
    const phi = Math.PI * i / rings;
    const y = Math.cos(phi) * r;
    const rr = Math.sin(phi) * r;
    for (let j = 0; j < segments; j++) {
      const theta = TAU * j / segments;
      vertices.push(new Vector3(Math.cos(theta) * rr, y, Math.sin(theta) * rr));
    }
  }
  vertices.push(new Vector3(0, -r, 0));
  const south = vertices.length - 1;
  const ringIndex = (i, j) => 1 + (i - 1) * segments + ((j + segments) % segments);
  for (let j = 0; j < segments; j++) {
    triangles.push([0, ringIndex(1, j + 1), ringIndex(1, j)]);
  }
  for (let i = 1; i < rings - 1; i++) {
    for (let j = 0; j < segments; j++) {
      const a = ringIndex(i, j), b = ringIndex(i, j + 1);
      const c = ringIndex(i + 1, j + 1), d = ringIndex(i + 1, j);
      triangles.push([a, b, c]);
      triangles.push([a, c, d]);
    }
  }
  for (let j = 0; j < segments; j++) {
    triangles.push([south, ringIndex(rings - 1, j), ringIndex(rings - 1, j + 1)]);
  }
  return { type: '3d', vertices, triangles };
}

/** Malla de depuración de una cápsula alineada en Y (altura total incluidos casquetes). */
export function build_capsule_debug_mesh(radius, height, segments = 12, cap_rings = 4) {
  const r = Math.max(radius, 0.0001);
  const h = Math.max(height, r * 2);
  const half = h * 0.5 - r; // semilongitud del segmento central
  const vertices = [];
  const triangles = [];
  const rows = cap_rings * 2 + 2; // dos casquetes + fila central duplicada arriba/abajo
  // Genera anillos desde el polo superior hasta el inferior.
  const ringStarts = [];
  for (let i = 0; i <= rows; i++) {
    const t = i / rows; // 0 = arriba, 1 = abajo
    let y, rr;
    if (t < 0.5) {
      const a = (t / 0.5) * (Math.PI * 0.5); // 0..π/2
      y = half + Math.cos(a) * r;
      rr = Math.sin(a) * r;
    } else {
      const a = ((t - 0.5) / 0.5) * (Math.PI * 0.5); // 0..π/2
      y = -half - Math.sin(a) * r;
      rr = Math.cos(a) * r;
    }
    if (i === 0 || i === rows) {
      ringStarts.push(vertices.length);
      vertices.push(new Vector3(0, y, 0));
      continue;
    }
    ringStarts.push(vertices.length);
    for (let j = 0; j < segments; j++) {
      const theta = TAU * j / segments;
      vertices.push(new Vector3(Math.cos(theta) * rr, y, Math.sin(theta) * rr));
    }
  }
  const idx = (ring, j) => ringStarts[ring] + (j % segments);
  // Casquete superior.
  for (let j = 0; j < segments; j++) triangles.push([0, idx(1, j), idx(1, j + 1)]);
  // Bandas intermedias.
  for (let i = 1; i < rows - 1; i++) {
    for (let j = 0; j < segments; j++) {
      const a = idx(i, j), b = idx(i, j + 1), c = idx(i + 1, j + 1), d = idx(i + 1, j);
      triangles.push([a, b, c]);
      triangles.push([a, c, d]);
    }
  }
  // Casquete inferior.
  const south = ringStarts[rows];
  for (let j = 0; j < segments; j++) triangles.push([south, idx(rows - 1, j + 1), idx(rows - 1, j)]);
  return { type: '3d', vertices, triangles };
}

/** Malla de depuración de un cilindro alineado en Y (tapa y base cerradas). */
export function build_cylinder_debug_mesh(radius, height, segments = 16) {
  const r = Math.max(radius, 0.0001);
  const h = Math.max(height, 0.0001);
  const hy = h * 0.5;
  const vertices = [];
  for (let j = 0; j < segments; j++) {
    const theta = TAU * j / segments;
    vertices.push(new Vector3(Math.cos(theta) * r, hy, Math.sin(theta) * r));
  }
  for (let j = 0; j < segments; j++) {
    const theta = TAU * j / segments;
    vertices.push(new Vector3(Math.cos(theta) * r, -hy, Math.sin(theta) * r));
  }
  const topCenter = vertices.length; vertices.push(new Vector3(0, hy, 0));
  const botCenter = vertices.length; vertices.push(new Vector3(0, -hy, 0));
  const triangles = [];
  for (let j = 0; j < segments; j++) {
    const a = j, b = (j + 1) % segments;
    const c = segments + b, d = segments + j;
    triangles.push([a, d, c]);
    triangles.push([a, c, b]);
    triangles.push([topCenter, b, a]);
    triangles.push([botCenter, d, c]);
  }
  return { type: '3d', vertices, triangles };
}

/** Malla de depuración de un triángulo suelto (usada por ConcavePolygonShape3D). */
function add_triangle_to_mesh(mesh, a, b, c) {
  const i = mesh.vertices.length;
  mesh.vertices.push(a.clone(), b.clone(), c.clone());
  mesh.triangles.push([i, i + 1, i + 2]);
}

// ═══════════════════════════════════════════════════════════════════════
// SHAPE2D — base común de las formas 2D
// ═══════════════════════════════════════════════════════════════════════

export class Shape2D extends Resource {
  constructor() {
    super();
    this.custom_solver_bias = 0;
    this.__kind = 'shape';
  }
  /** Caja envolvente local (Rect2 centrado en el origen). */
  get_rect() { return new Rect2(0, 0, 0, 0); }
  /** Malla/contorno de depuración para el editor. */
  get_debug_mesh() { return { type: '2d', points: [], segments: [], polygons: [] }; }
  /** Área aproximada (usada para repartir la masa entre sub-formas). */
  get_area() { return 0; }
  get_rid() { return null; }
  __touch() { this.emit_changed(); }
}
ClassDB.register_class(Shape2D, {
  name: 'Shape2D',
  base: 'Resource',
  category: 'Física',
  icon: 'shape2d',
  abstract: true,
  properties: [
    { name: 'custom_solver_bias', type: 'float', default: 0 },
  ],
  brief: 'Forma de colisión 2D base. No se instancia directamente.',
});

// ── Rectángulo ─────────────────────────────────────────────────────────
export class RectangleShape2D extends Shape2D {
  constructor() {
    super();
    this.size = new Vector2(20, 20);
    this.__kind = 'rect';
  }
  set_size(v) {
    const s = v instanceof Vector2 ? v : new Vector2(v?.x ?? 0, v?.y ?? 0);
    this.size = new Vector2(Math.max(Math.abs(s.x), 0.001), Math.max(Math.abs(s.y), 0.001));
    this.__touch();
  }
  get_size() { return this.size.clone(); }
  get_rect() { return new Rect2(-this.size.x * 0.5, -this.size.y * 0.5, this.size.x, this.size.y); }
  get_area() { return this.size.x * this.size.y; }
  get_debug_mesh() {
    const hx = this.size.x * 0.5, hy = this.size.y * 0.5;
    const points = [
      new Vector2(-hx, -hy), new Vector2(hx, -hy),
      new Vector2(hx, hy), new Vector2(-hx, hy),
    ];
    return { type: '2d', points, segments: [[0, 1], [1, 2], [2, 3], [3, 0]], polygons: [[0, 1, 2, 3]] };
  }
}
ClassDB.register_class(RectangleShape2D, {
  name: 'RectangleShape2D',
  base: 'Shape2D',
  category: 'Física',
  icon: 'rectangle',
  properties: [{ name: 'size', type: 'Vector2', default: () => new Vector2(20, 20) }],
  brief: 'Rectángulo de colisión 2D.',
});

// ── Círculo ────────────────────────────────────────────────────────────
export class CircleShape2D extends Shape2D {
  constructor() {
    super();
    this.radius = 10;
    this.__kind = 'circle';
  }
  set_radius(r) { this.radius = Math.max(Math.abs(+r || 0), 0.001); this.__touch(); }
  get_radius() { return this.radius; }
  get_rect() { return new Rect2(-this.radius, -this.radius, this.radius * 2, this.radius * 2); }
  get_area() { return Math.PI * this.radius * this.radius; }
  get_debug_mesh() {
    const points = [];
    const n = 24;
    for (let i = 0; i < n; i++) {
      const a = TAU * i / n;
      points.push(new Vector2(Math.cos(a) * this.radius, Math.sin(a) * this.radius));
    }
    const segments = [];
    for (let i = 0; i < n; i++) segments.push([i, (i + 1) % n]);
    return { type: '2d', points, segments, polygons: [] };
  }
}
ClassDB.register_class(CircleShape2D, {
  name: 'CircleShape2D',
  base: 'Shape2D',
  category: 'Física',
  icon: 'circle',
  properties: [{ name: 'radius', type: 'float', default: 10 }],
  brief: 'Círculo de colisión 2D.',
});

// ── Cápsula ────────────────────────────────────────────────────────────
export class CapsuleShape2D extends Shape2D {
  constructor() {
    super();
    this.radius = 10;
    this.height = 30; // altura total, incluidos los casquetes (como en Godot)
    this.__kind = 'capsule';
  }
  set_radius(r) {
    this.radius = Math.max(Math.abs(+r || 0), 0.001);
    if (this.height < this.radius * 2) this.height = this.radius * 2;
    this.__touch();
  }
  get_radius() { return this.radius; }
  set_height(h) { this.height = Math.max(Math.abs(+h || 0), this.radius * 2); this.__touch(); }
  get_height() { return this.height; }
  /** Semilongitud del segmento central (sin casquetes). */
  get_half_height() { return Math.max(0, this.height * 0.5 - this.radius); }
  get_rect() { return new Rect2(-this.radius, -this.height * 0.5, this.radius * 2, this.height); }
  get_area() { return Math.PI * this.radius * this.radius + 2 * this.radius * this.get_half_height() * 2; }
  get_debug_mesh() {
    const r = this.radius;
    const hh = this.get_half_height();
    const points = [];
    const n = 12;
    // Casquete inferior (semicírculo de π/2 a 3π/2… en pantalla y hacia abajo).
    for (let i = 0; i <= n; i++) {
      const a = Math.PI * 0.5 + Math.PI * i / n;
      points.push(new Vector2(Math.cos(a) * r, hh + Math.sin(a) * r));
    }
    // Casquete superior.
    for (let i = 0; i <= n; i++) {
      const a = -Math.PI * 0.5 + Math.PI * i / n;
      points.push(new Vector2(Math.cos(a) * r, -hh + Math.sin(a) * r));
    }
    const segments = [];
    for (let i = 0; i < points.length; i++) segments.push([i, (i + 1) % points.length]);
    return { type: '2d', points, segments, polygons: [] };
  }
}
ClassDB.register_class(CapsuleShape2D, {
  name: 'CapsuleShape2D',
  base: 'Shape2D',
  category: 'Física',
  icon: 'capsule',
  properties: [
    { name: 'radius', type: 'float', default: 10 },
    { name: 'height', type: 'float', default: 30 },
  ],
  brief: 'Cápsula vertical de colisión 2D (altura total, casquetes incluidos).',
});

// ── Segmento ───────────────────────────────────────────────────────────
export class SegmentShape2D extends Shape2D {
  constructor() {
    super();
    this.a = new Vector2(-10, 0);
    this.b = new Vector2(10, 0);
    this.__kind = 'segment';
  }
  set_a(v) { this.a = v.clone(); this.__touch(); }
  get_a() { return this.a.clone(); }
  set_b(v) { this.b = v.clone(); this.__touch(); }
  get_b() { return this.b.clone(); }
  get_rect() {
    const minx = Math.min(this.a.x, this.b.x), miny = Math.min(this.a.y, this.b.y);
    return new Rect2(minx, miny, Math.abs(this.b.x - this.a.x), Math.abs(this.b.y - this.a.y));
  }
  get_area() { return 0; }
  get_debug_mesh() {
    return { type: '2d', points: [this.a.clone(), this.b.clone()], segments: [[0, 1]], polygons: [] };
  }
}
ClassDB.register_class(SegmentShape2D, {
  name: 'SegmentShape2D',
  base: 'Shape2D',
  category: 'Física',
  icon: 'segment',
  properties: [
    { name: 'a', type: 'Vector2', default: () => new Vector2(-10, 0) },
    { name: 'b', type: 'Vector2', default: () => new Vector2(10, 0) },
  ],
  brief: 'Segmento de línea de colisión 2D.',
});

// ── Límite del mundo 2D ────────────────────────────────────────────────
/**
 * Semiplano infinito. El sólido es la región {p : p·normal <= distance};
 * `normal` apunta hacia el espacio vacío. Por defecto el suelo es y >= 0.
 */
export class WorldBoundaryShape2D extends Shape2D {
  constructor() {
    super();
    this.normal = new Vector2(0, -1);
    this.distance = 0;
    this.__kind = 'world_boundary';
  }
  set_normal(v) { this.normal = v.normalized(); this.__touch(); }
  get_normal() { return this.normal.clone(); }
  set_distance(d) { this.distance = +d || 0; this.__touch(); }
  get_distance() { return this.distance; }
  /** Un semiplano no tiene caja envolvente finita: devolvemos un rect enorme. */
  get_rect() { return new Rect2(-1e7, -1e7, 2e7, 2e7); }
  get_area() { return Infinity; }
  get_debug_mesh() {
    const n = this.normal.normalized();
    const t = n.orthogonal();
    const c = n.mul(this.distance);
    const L = 5000;
    return {
      type: '2d',
      points: [c.sub(t.mul(L)), c.add(t.mul(L))],
      segments: [[0, 1]],
      polygons: [],
      normal: n.clone(),
    };
  }
}
ClassDB.register_class(WorldBoundaryShape2D, {
  name: 'WorldBoundaryShape2D',
  base: 'Shape2D',
  category: 'Física',
  icon: 'boundary',
  properties: [
    { name: 'normal', type: 'Vector2', default: () => new Vector2(0, -1) },
    { name: 'distance', type: 'float', default: 0 },
  ],
  brief: 'Semiplano infinito de colisión 2D.',
});

// ── Polígono convexo 2D ────────────────────────────────────────────────
export class ConvexPolygonShape2D extends Shape2D {
  constructor() {
    super();
    this.points = [new Vector2(-10, -10), new Vector2(10, -10), new Vector2(10, 10), new Vector2(-10, 10)];
    this.__kind = 'convex';
  }
  /**
   * Calcula la envolvente convexa de una nube de puntos (como el método
   * homónimo de Godot) y sustituye la forma actual.
   */
  set_point_cloud(point_cloud) {
    const hull = convex_hull_2d(point_cloud);
    if (hull.length < 3) {
      push_warning('ConvexPolygonShape2D: se necesitan al menos 3 puntos no colineales.');
      return;
    }
    this.points = hull;
    this.__touch();
  }
  set_points(points) {
    const arr = Array.from(points || []).map(p => new Vector2(p.x, p.y));
    if (arr.length < 3) { push_warning('ConvexPolygonShape2D: se necesitan al menos 3 puntos.'); return; }
    this.points = ensure_ccw_2d(arr);
    this.__touch();
  }
  get_points() { return this.points.map(p => p.clone()); }
  get_rect() { return rect2_from_points_2d(this.points); }
  get_area() { return Math.abs(polygon_signed_area_2d(this.points)); }
  get_debug_mesh() {
    const points = this.points.map(p => p.clone());
    const segments = [];
    for (let i = 0; i < points.length; i++) segments.push([i, (i + 1) % points.length]);
    const poly = points.map((_, i) => i);
    return { type: '2d', points, segments, polygons: [poly] };
  }
}
ClassDB.register_class(ConvexPolygonShape2D, {
  name: 'ConvexPolygonShape2D',
  base: 'Shape2D',
  category: 'Física',
  icon: 'polygon',
  properties: [{ name: 'points', type: 'Array', default: () => [] }],
  brief: 'Polígono convexo de colisión 2D.',
});


// ── Polígono cóncavo 2D ────────────────────────────────────────────────
/**
 * Conjunto de segmentos sueltos (sin volumen). Se usa para suelos y paredes
 * hechos de varias líneas. En colisión se trata como una colección de
 * segmentos de grosor cero; los cuerpos ruedan por encima de ellos.
 */
export class ConcavePolygonShape2D extends Shape2D {
  constructor() {
    super();
    this.segments = [];
    this.__kind = 'concave';
  }
  /** `faces` es un array plano de Vector2 con longitud par (pares = segmentos). */
  set_faces(faces) {
    const arr = Array.from(faces || []);
    if (arr.length % 2 !== 0) {
      push_warning('ConcavePolygonShape2D: el número de puntos debe ser par.');
    }
    this.segments = [];
    for (let i = 0; i + 1 < arr.length; i += 2) {
      this.segments.push([new Vector2(arr[i].x, arr[i].y), new Vector2(arr[i + 1].x, arr[i + 1].y)]);
    }
    this.__touch();
  }
  get_faces() {
    const out = [];
    for (const [a, b] of this.segments) out.push(a.clone(), b.clone());
    return out;
  }
  get_rect() {
    const pts = [];
    for (const [a, b] of this.segments) { pts.push(a, b); }
    return rect2_from_points_2d(pts);
  }
  get_area() { return 0; }
  get_debug_mesh() {
    const points = [];
    const segments = [];
    for (const [a, b] of this.segments) {
      const i = points.length;
      points.push(a.clone(), b.clone());
      segments.push([i, i + 1]);
    }
    return { type: '2d', points, segments, polygons: [] };
  }
}
ClassDB.register_class(ConcavePolygonShape2D, {
  name: 'ConcavePolygonShape2D',
  base: 'Shape2D',
  category: 'Física',
  icon: 'polygon',
  properties: [{ name: 'segments', type: 'Array', default: () => [] }],
  brief: 'Colección de segmentos de colisión 2D (sin volumen).',
});

// ═══════════════════════════════════════════════════════════════════════
// SHAPE3D — base común de las formas 3D
// ═══════════════════════════════════════════════════════════════════════

export class Shape3D extends Resource {
  constructor() {
    super();
    this.custom_solver_bias = 0;
    this.margin = 0.04; // margen de colisión (como en Godot 4)
    this.__kind = 'shape';
  }
  /** Caja envolvente local (AABB centrado en el origen). */
  get_rect() { return new AABB(new Vector3(), new Vector3()); }
  /** Alias semántico de get_rect() para lectores acostumbrados a 3D. */
  get_aabb() { return this.get_rect(); }
  get_debug_mesh() { return { type: '3d', vertices: [], triangles: [] }; }
  /** Volumen aproximado (usado para repartir masa entre sub-formas). */
  get_area() { return 0; }
  get_rid() { return null; }
  __touch() { this.emit_changed(); }
}
ClassDB.register_class(Shape3D, {
  name: 'Shape3D',
  base: 'Resource',
  category: 'Física',
  icon: 'shape3d',
  abstract: true,
  properties: [
    { name: 'custom_solver_bias', type: 'float', default: 0 },
    { name: 'margin', type: 'float', default: 0.04 },
  ],
  brief: 'Forma de colisión 3D base. No se instancia directamente.',
});

// ── Caja 3D ────────────────────────────────────────────────────────────
export class BoxShape3D extends Shape3D {
  constructor() {
    super();
    this.size = new Vector3(2, 2, 2);
    this.__kind = 'box';
  }
  set_size(v) {
    const s = v instanceof Vector3 ? v : new Vector3(v?.x ?? 0, v?.y ?? 0, v?.z ?? 0);
    this.size = new Vector3(
      Math.max(Math.abs(s.x), 0.001),
      Math.max(Math.abs(s.y), 0.001),
      Math.max(Math.abs(s.z), 0.001));
    this.__touch();
  }
  get_size() { return this.size.clone(); }
  get_rect() { return new AABB(this.size.mul(-0.5), this.size.clone()); }
  get_area() { return this.size.x * this.size.y * this.size.z; }
  get_debug_mesh() { return build_box_debug_mesh(this.size); }
}
ClassDB.register_class(BoxShape3D, {
  name: 'BoxShape3D',
  base: 'Shape3D',
  category: 'Física',
  icon: 'box',
  properties: [{ name: 'size', type: 'Vector3', default: () => new Vector3(2, 2, 2) }],
  brief: 'Caja de colisión 3D (orientable).',
});

// ── Esfera 3D ──────────────────────────────────────────────────────────
export class SphereShape3D extends Shape3D {
  constructor() {
    super();
    this.radius = 0.5;
    this.__kind = 'sphere';
  }
  set_radius(r) { this.radius = Math.max(Math.abs(+r || 0), 0.001); this.__touch(); }
  get_radius() { return this.radius; }
  get_rect() {
    const r = this.radius;
    return new AABB(new Vector3(-r, -r, -r), new Vector3(2 * r, 2 * r, 2 * r));
  }
  get_area() { return 4 / 3 * Math.PI * this.radius ** 3; }
  get_debug_mesh() { return build_sphere_debug_mesh(this.radius); }
}
ClassDB.register_class(SphereShape3D, {
  name: 'SphereShape3D',
  base: 'Shape3D',
  category: 'Física',
  icon: 'sphere',
  properties: [{ name: 'radius', type: 'float', default: 0.5 }],
  brief: 'Esfera de colisión 3D.',
});

// ── Cápsula 3D ─────────────────────────────────────────────────────────
export class CapsuleShape3D extends Shape3D {
  constructor() {
    super();
    this.radius = 0.5;
    this.height = 2; // altura total, casquetes incluidos
    this.__kind = 'capsule';
  }
  set_radius(r) {
    this.radius = Math.max(Math.abs(+r || 0), 0.001);
    if (this.height < this.radius * 2) this.height = this.radius * 2;
    this.__touch();
  }
  get_radius() { return this.radius; }
  set_height(h) { this.height = Math.max(Math.abs(+h || 0), this.radius * 2); this.__touch(); }
  get_height() { return this.height; }
  /** Semilongitud del segmento central a lo largo de Y. */
  get_half_height() { return Math.max(0, this.height * 0.5 - this.radius); }
  get_rect() {
    const r = this.radius, hh = this.height * 0.5;
    return new AABB(new Vector3(-r, -hh, -r), new Vector3(2 * r, 2 * hh, 2 * r));
  }
  get_area() {
    const r = this.radius, hh = this.get_half_height();
    return 4 / 3 * Math.PI * r ** 3 + Math.PI * r * r * hh * 2;
  }
  get_debug_mesh() { return build_capsule_debug_mesh(this.radius, this.height); }
}
ClassDB.register_class(CapsuleShape3D, {
  name: 'CapsuleShape3D',
  base: 'Shape3D',
  category: 'Física',
  icon: 'capsule',
  properties: [
    { name: 'radius', type: 'float', default: 0.5 },
    { name: 'height', type: 'float', default: 2 },
  ],
  brief: 'Cápsula vertical de colisión 3D (altura total).',
});

// ── Cilindro 3D ────────────────────────────────────────────────────────
/**
 * Cilindro vertical. En colisión se aproxima por una cápsula con el mismo
 * radio y altura (los casquetes redondeados son ligeramente más generosos en
 * las esquinas); es una aproximación documentada en docs/physics.md.
 */
export class CylinderShape3D extends Shape3D {
  constructor() {
    super();
    this.radius = 0.5;
    this.height = 2;
    this.__kind = 'cylinder';
  }
  set_radius(r) { this.radius = Math.max(Math.abs(+r || 0), 0.001); this.__touch(); }
  get_radius() { return this.radius; }
  set_height(h) { this.height = Math.max(Math.abs(+h || 0), 0.001); this.__touch(); }
  get_height() { return this.height; }
  get_rect() {
    const r = this.radius, hh = this.height * 0.5;
    return new AABB(new Vector3(-r, -hh, -r), new Vector3(2 * r, 2 * hh, 2 * r));
  }
  get_area() { return Math.PI * this.radius * this.radius * this.height; }
  get_debug_mesh() { return build_cylinder_debug_mesh(this.radius, this.height); }
}
ClassDB.register_class(CylinderShape3D, {
  name: 'CylinderShape3D',
  base: 'Shape3D',
  category: 'Física',
  icon: 'cylinder',
  properties: [
    { name: 'radius', type: 'float', default: 0.5 },
    { name: 'height', type: 'float', default: 2 },
  ],
  brief: 'Cilindro vertical de colisión 3D (colisión aproximada por cápsula).',
});

// ── Convexo 3D ─────────────────────────────────────────────────────────
export class ConvexPolygonShape3D extends Shape3D {
  constructor() {
    super();
    this.points = [
      new Vector3(-1, -1, -1), new Vector3(1, -1, -1), new Vector3(1, 1, -1), new Vector3(-1, 1, -1),
      new Vector3(-1, -1, 1), new Vector3(1, -1, 1), new Vector3(1, 1, 1), new Vector3(-1, 1, 1),
    ];
    this.__kind = 'convex';
    this.__hull_cache = null;
    this.__hull_dirty = true;
  }
  /** Calcula la envolvente convexa de la nube (fuerza bruta, uso de editor/GJK). */
  set_point_cloud(point_cloud) {
    const pts = Array.from(point_cloud || []);
    if (pts.length < 4) {
      push_warning('ConvexPolygonShape3D: se necesitan al menos 4 puntos no coplanares.');
      return;
    }
    this.points = pts.map(p => new Vector3(p.x, p.y, p.z));
    this.__hull_dirty = true;
    this.__touch();
  }
  set_points(points) {
    const pts = Array.from(points || []).map(p => new Vector3(p.x, p.y, p.z));
    if (pts.length < 4) { push_warning('ConvexPolygonShape3D: se necesitan al menos 4 puntos.'); return; }
    this.points = pts;
    this.__hull_dirty = true;
    this.__touch();
  }
  get_points() { return this.points.map(p => p.clone()); }
  /** Envolvente calculada (o null si la nube es degenerada). Cacheada. */
  get_hull() {
    if (this.__hull_dirty) {
      this.__hull_cache = compute_convex_hull_3d(this.points);
      this.__hull_dirty = false;
    }
    return this.__hull_cache;
  }
  get_rect() { return aabb_from_points_3d(this.points); }
  get_area() {
    // Volumen de la envolvente: suma de tetraedros desde el origen.
    const hull = this.get_hull();
    if (!hull) return 0;
    let vol = 0;
    for (const [a, b, c] of hull.faces) {
      const p = hull.vertices[a], q = hull.vertices[b], r = hull.vertices[c];
      vol += p.dot(q.cross(r)) / 6;
    }
    return Math.abs(vol);
  }
  get_debug_mesh() {
    const hull = this.get_hull();
    if (!hull) {
      // Nube degenerada: dibuja sólo los puntos como triángulos minúsculos.
      return { type: '3d', vertices: this.points.map(p => p.clone()), triangles: [] };
    }
    return { type: '3d', vertices: hull.vertices.map(p => p.clone()), triangles: hull.faces.map(f => f.slice()) };
  }
}
ClassDB.register_class(ConvexPolygonShape3D, {
  name: 'ConvexPolygonShape3D',
  base: 'Shape3D',
  category: 'Física',
  icon: 'polygon',
  properties: [{ name: 'points', type: 'Array', default: () => [] }],
  brief: 'Envolvente convexa de colisión 3D.',
});

// ── Malla cóncava 3D ───────────────────────────────────────────────────
/**
 * Malla de triángulos para suelos y entornos estáticos. Las colisiones se
 * resuelven triángulo a triángulo (con prefiltro por AABB) y el raycast usa
 * Möller–Trumbore. Nunca debe usarse en cuerpos rígidos en movimiento: el
 * costo es alto y no tiene volumen.
 */
export class ConcavePolygonShape3D extends Shape3D {
  constructor() {
    super();
    this.__faces_flat = []; // Vector3 planos, múltiplo de 3
    this.backface_collision = false;
    this.__kind = 'concave';
  }
  /** Acepta un array plano de Vector3 (múltiplo de 3) o una lista de triángulos. */
  set_faces(faces) {
    const arr = Array.from(faces || []);
    const flat = [];
    for (const f of arr) {
      if (Array.isArray(f)) {
        for (const p of f) flat.push(new Vector3(p.x, p.y, p.z));
      } else if (f instanceof Vector3) {
        flat.push(f.clone());
      }
    }
    if (flat.length % 3 !== 0) {
      push_warning('ConcavePolygonShape3D: el número de vértices debe ser múltiplo de 3.');
      flat.length -= flat.length % 3;
    }
    this.__faces_flat = flat;
    this.__touch();
  }
  get_faces() { return this.__faces_flat.map(p => p.clone()); }
  /** Devuelve la malla como lista de triángulos [Vector3, Vector3, Vector3]. */
  get_triangles() {
    const out = [];
    for (let i = 0; i + 2 < this.__faces_flat.length; i += 3) {
      out.push([this.__faces_flat[i], this.__faces_flat[i + 1], this.__faces_flat[i + 2]]);
    }
    return out;
  }
  get_triangle_count() { return Math.floor(this.__faces_flat.length / 3); }
  get_rect() { return aabb_from_points_3d(this.__faces_flat); }
  get_area() { return 0; }
  get_debug_mesh() {
    const mesh = { type: '3d', vertices: [], triangles: [] };
    const tris = this.get_triangles();
    for (const [a, b, c] of tris) add_triangle_to_mesh(mesh, a, b, c);
    return mesh;
  }
}
ClassDB.register_class(ConcavePolygonShape3D, {
  name: 'ConcavePolygonShape3D',
  base: 'Shape3D',
  category: 'Física',
  icon: 'mesh',
  properties: [
    { name: 'backface_collision', type: 'bool', default: false },
  ],
  brief: 'Malla de triángulos de colisión 3D (sólo para geometría estática).',
});

// ── Límite del mundo 3D ────────────────────────────────────────────────
/**
 * Plano infinito. El sólido es {p : plano.distance_to(p) <= 0}, con la normal
 * del plano apuntando hacia el espacio vacío. El plano por defecto es y = 0
 * con normal (0, 1, 0), es decir, el suelo está por debajo.
 */
export class WorldBoundaryShape3D extends Shape3D {
  constructor() {
    super();
    this.plane = new Plane(new Vector3(0, 1, 0), 0);
    this.__kind = 'world_boundary';
  }
  set_plane(p) { this.plane = new Plane(p.normal.clone(), p.d); this.__touch(); }
  get_plane() { return new Plane(this.plane.normal.clone(), this.plane.d); }
  get_rect() {
    return new AABB(new Vector3(-1e7, -1e7, -1e7), new Vector3(2e7, 2e7, 2e7));
  }
  get_area() { return Infinity; }
  get_debug_mesh() {
    // Cuadrado grande contenido en el plano, centrado en su proyección al origen.
    const n = this.plane.normal.normalized();
    const up = Math.abs(n.y) > 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const t = up.cross(n).normalized();
    const b = n.cross(t).normalized();
    const c = n.mul(this.plane.d);
    const L = 50;
    const v = [
      c.add(t.mul(-L)).add(b.mul(-L)),
      c.add(t.mul(L)).add(b.mul(-L)),
      c.add(t.mul(L)).add(b.mul(L)),
      c.add(t.mul(-L)).add(b.mul(L)),
    ];
    return { type: '3d', vertices: v, triangles: [[0, 1, 2], [0, 2, 3]] };
  }
}
ClassDB.register_class(WorldBoundaryShape3D, {
  name: 'WorldBoundaryShape3D',
  base: 'Shape3D',
  category: 'Física',
  icon: 'boundary',
  properties: [{ name: 'plane', type: 'Plane', default: () => new Plane(new Vector3(0, 1, 0), 0) }],
  brief: 'Plano infinito de colisión 3D.',
});
