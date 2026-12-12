/**
 * navigation.js — Navegación de Godot 4 (reimplementación web).
 *
 * Contiene:
 *   - NavigationMesh: recurso con vértices y polígonos, horneado simple desde mallas
 *     (triángulos filtrados por pendiente) o desde una rejilla de celdas caminables.
 *   - NavigationServer2D / NavigationServer3D: mapas, regiones, agentes y consultas
 *     de camino (map_get_path).
 *   - NavigationRegion2D / NavigationRegion3D: nodos que registran su polígono en el mapa.
 *   - NavigationAgent2D / NavigationAgent3D: agentes que siguen un camino.
 *
 * Algoritmo de camino: A* sobre el grafo de polígonos (adyacencia por aristas
 * compartidas) y "funnel" (string pulling) para suavizar. Si el mapa tiene una
 * rejilla (NavigationGrid) y no hay polígonos, se usa A* sobre celdas con suavizado
 * por línea de visión.
 *
 * El cálculo es en 2D: los polígonos 3D se proyectan sobre el plano XZ y el eje Y se
 * conserva solo en los puntos devueltos (se asume terreno mayormente plano).
 */
import { Node, Node2D, Node3D } from '../core/node.js';
import { Object as GObject, Resource, push_error, push_warning } from '../core/object.js';
import { ClassDB } from '../core/class_db.js';
import {
  Vector2, Vector3, Transform2D, Transform3D, Basis, AABB,
  clamp, deg_to_rad,
} from '../core/variant.js';

const EPS = 1e-5;
const QUANT = 1000; // cuantización de coordenadas para emparejar aristas

// ═══════════════════════════════════════════════════════════
// Utilidades geométricas (plano 2D)
// ═══════════════════════════════════════════════════════════
const v2 = p => p instanceof Vector3 ? new Vector2(p.x, p.z) : new Vector2(p.x, p.y);

function cross2(a, b, c) { return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x); }

function polygon_area2(points) {
  let a = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i], q = points[(i + 1) % points.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a * 0.5;
}

/** Garantiza orientación antihoraria (interior a la izquierda de cada arista). */
function ensure_ccw(points) {
  if (polygon_area2(points) < 0) points.reverse();
  return points;
}

function polygon_centroid(points) {
  let x = 0, y = 0;
  for (const p of points) { x += p.x; y += p.y; }
  return new Vector2(x / points.length, y / points.length);
}

/** Prueba de punto en polígono por lanzamiento de rayo. */
function point_in_polygon(p, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const pi = points[i], pj = points[j];
    if (((pi.y > p.y) !== (pj.y > p.y)) &&
      (p.x < (pj.x - pi.x) * (p.y - pi.y) / (pj.y - pi.y + 1e-12) + pi.x)) inside = !inside;
  }
  return inside;
}

function distance_point_segment(p, a, b) {
  const ab = b.sub(a);
  const len2 = ab.length_squared();
  if (len2 < EPS) return p.distance_to(a);
  const t = clamp(p.sub(a).dot(ab) / len2, 0, 1);
  return p.distance_to(a.add(ab.mul(t)));
}

function distance_point_polygon(p, points) {
  if (point_in_polygon(p, points)) return 0;
  let best = Infinity;
  for (let i = 0; i < points.length; i++) {
    best = Math.min(best, distance_point_segment(p, points[i], points[(i + 1) % points.length]));
  }
  return best;
}

function edge_key(a, b) {
  const k1 = `${Math.round(a.x * QUANT)},${Math.round(a.y * QUANT)}`;
  const k2 = `${Math.round(b.x * QUANT)},${Math.round(b.y * QUANT)}`;
  return k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
}

function triarea2(a, b, c) {
  return (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
}

/**
 * Funnel / string pulling de Mononen. `portals` son [{left, right}] en orden de avance,
 * con "left" a la izquierda del sentido de marcha.
 */
export function funnel_path(start, portals, end) {
  if (portals.length === 0) return [start.clone(), end.clone()];
  const points = [start.clone()];
  let apex = start, left = start, right = start;
  let apexIndex = 0, leftIndex = 0, rightIndex = 0;
  const all = portals.map(p => [p.left, p.right]);
  all.push([end, end]);

  let i = 0;
  let guard = 0;
  while (i < all.length && guard++ < 10000) {
    const l = all[i][0], r = all[i][1];
    // Actualizar el vértice derecho
    if (triarea2(apex, right, r) <= 0) {
      if (apex.distance_to(right) < EPS || triarea2(apex, left, r) > 0) {
        right = r; rightIndex = i;
      } else {
        points.push(left.clone());
        apex = left; apexIndex = leftIndex;
        left = apex; right = apex;
        leftIndex = apexIndex; rightIndex = apexIndex;
        i = apexIndex;
        continue;
      }
    }
    // Actualizar el vértice izquierdo
    if (triarea2(apex, left, l) >= 0) {
      if (apex.distance_to(left) < EPS || triarea2(apex, right, l) < 0) {
        left = l; leftIndex = i;
      } else {
        points.push(right.clone());
        apex = right; apexIndex = rightIndex;
        left = apex; right = apex;
        leftIndex = apexIndex; rightIndex = apexIndex;
        i = apexIndex;
        continue;
      }
    }
    i++;
  }
  if (points[points.length - 1].distance_to(end) > EPS) points.push(end.clone());
  return points;
}

// ═══════════════════════════════════════════════════════════
// NAVIGATION GRID (rejilla de celdas caminables)
// ═══════════════════════════════════════════════════════════
export class NavigationGrid {
  constructor(width = 32, height = 32, cell_size = 1, origin = new Vector2()) {
    this.width = Math.max(1, width | 0);
    this.height = Math.max(1, height | 0);
    this.cell_size = Math.max(0.001, +cell_size || 1);
    this.origin = origin instanceof Vector2 ? origin.clone() : new Vector2();
    this.cells = new Uint8Array(this.width * this.height); // 1 = caminable
  }

  index(cx, cy) { return cy * this.width + cx; }
  in_bounds(cx, cy) { return cx >= 0 && cy >= 0 && cx < this.width && cy < this.height; }
  set_walkable(cx, cy, walkable) {
    if (!this.in_bounds(cx, cy)) return;
    this.cells[this.index(cx, cy)] = walkable ? 1 : 0;
  }
  is_walkable(cx, cy) { return this.in_bounds(cx, cy) && this.cells[this.index(cx, cy)] === 1; }

  /** Marca como caminable una región rectangular de celdas. */
  fill_rect(x, y, w, h, walkable = true) {
    for (let cy = y; cy < y + h; cy++) for (let cx = x; cx < x + w; cx++) this.set_walkable(cx, cy, walkable);
  }

  cell_of(p) {
    const x = Math.floor((p.x - this.origin.x) / this.cell_size);
    const y = Math.floor((p.y - this.origin.y) / this.cell_size);
    return { x: clamp(x, 0, this.width - 1), y: clamp(y, 0, this.height - 1) };
  }
  center_of(cx, cy) {
    return new Vector2(
      this.origin.x + (cx + 0.5) * this.cell_size,
      this.origin.y + (cy + 0.5) * this.cell_size);
  }
  world_is_walkable(p) { const c = this.cell_of(p); return this.is_walkable(c.x, c.y); }

  /** A* 8-direccional sobre celdas. Devuelve [{x,y}] o null. */
  find_path_cells(from, to) {
    if (!this.is_walkable(to.x, to.y) || !this.is_walkable(from.x, from.y)) return null;
    const W = this.width, H = this.height;
    const key = (x, y) => y * W + x;
    const startK = key(from.x, from.y), goalK = key(to.x, to.y);
    const open = [startK];
    const openSet = new Set([startK]);
    const g = new Map([[startK, 0]]);
    const f = new Map([[startK, Math.hypot(to.x - from.x, to.y - from.y)]]);
    const came = new Map();
    const closed = new Set();
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

    while (open.length) {
      let bi = 0;
      for (let i = 1; i < open.length; i++) if ((f.get(open[i]) ?? Infinity) < (f.get(open[bi]) ?? Infinity)) bi = i;
      const cur = open.splice(bi, 1)[0];
      openSet.delete(cur);
      if (cur === goalK) {
        const cells = [];
        let k = cur;
        while (k !== undefined) {
          cells.push({ x: k % W, y: Math.floor(k / W) });
          k = came.get(k);
        }
        cells.reverse();
        return cells;
      }
      closed.add(cur);
      const cx = cur % W, cy = Math.floor(cur / W);
      for (const [dx, dy] of dirs) {
        const nx = cx + dx, ny = cy + dy;
        if (!this.is_walkable(nx, ny)) continue;
        // Evita cortar esquinas en diagonales.
        if (dx !== 0 && dy !== 0 && (!this.is_walkable(cx + dx, cy) || !this.is_walkable(cx, cy + dy))) continue;
        const nk = key(nx, ny);
        if (closed.has(nk)) continue;
        const step = (dx !== 0 && dy !== 0) ? Math.SQRT2 : 1;
        const tentative = (g.get(cur) ?? Infinity) + step;
        if (tentative < (g.get(nk) ?? Infinity)) {
          came.set(nk, cur);
          g.set(nk, tentative);
          f.set(nk, tentative + Math.hypot(to.x - nx, to.y - ny));
          if (!openSet.has(nk)) { open.push(nk); openSet.add(nk); }
        }
      }
    }
    return null;
  }

  /** Línea de visión entre dos puntos muestreando celdas. */
  has_line_of_sight(a, b) {
    const dist = a.distance_to(b);
    const steps = Math.max(1, Math.ceil(dist / (this.cell_size * 0.5)));
    for (let i = 0; i <= steps; i++) {
      const p = a.lerp(b, i / steps);
      if (!this.world_is_walkable(p)) return false;
    }
    return true;
  }

  /** Suaviza una polilínea eliminando puntos innecesarios. */
  smooth_path(points) {
    if (points.length <= 2) return points;
    const out = [points[0]];
    let anchor = 0;
    while (anchor < points.length - 1) {
      let next = anchor + 1;
      for (let i = points.length - 1; i > anchor; i--) {
        if (this.has_line_of_sight(points[anchor], points[i])) { next = i; break; }
      }
      out.push(points[next]);
      anchor = next;
    }
    return out;
  }

  /** Camino suavizado en coordenadas de mundo. */
  find_path(from, to) {
    const a = this.cell_of(from), b = this.cell_of(to);
    const cells = this.find_path_cells(a, b);
    if (!cells) return [];
    const pts = cells.map(c => this.center_of(c.x, c.y));
    pts[0] = from.clone();
    pts[pts.length - 1] = to.clone();
    return this.smooth_path(pts);
  }
}

ClassDB.register_class(NavigationGrid, {
  name: 'NavigationGrid',
  base: 'RefCounted',
  category: 'Navegación',
  icon: 'navigation_grid',
  properties: [],
  brief: 'Rejilla caminable para pathfinding A* (extensión de esta implementación).',
});

// ═══════════════════════════════════════════════════════════
// NAVIGATION MESH
// ═══════════════════════════════════════════════════════════
export class NavigationMesh extends Resource {
  constructor() {
    super();
    this.resource_name = 'NavigationMesh';
    this.__vertices = [];
    this.__polygons = [];
    // Parámetros de horneado (nombres idénticos a Godot 4)
    this.agent_height = 1.5;
    this.agent_radius = 0.5;
    this.agent_max_climb = 0.25;
    this.agent_max_slope = 45.0;
    this.cell_size = 0.25;
    this.cell_height = 0.25;
    this.region_min_size = 2.0;
    this.region_merge_size = 20.0;
    this.edge_max_length = 0.0;
    this.edge_max_error = 1.3;
    this.detail_sample_distance = 6.0;
    this.detail_sample_max_error = 1.0;
    this.filter_low_hanging_obstacles = false;
    this.filter_ledge_spans = false;
    this.filter_walkable_low_height_spans = false;
    this.filter_baking_aabb = new AABB();
    this.sample_partition_type = 0;
  }

  clear() { this.__vertices = []; this.__polygons = []; this.emit_changed(); }
  clear_polygons() { this.__polygons = []; this.emit_changed(); }

  set_vertices(vertices) {
    this.__vertices = (vertices || []).map(v => v instanceof Vector3 ? v.clone() : new Vector2(v.x, v.y));
    this.emit_changed();
  }
  get_vertices() { return this.__vertices.map(v => v.clone()); }

  add_polygon(polygon) {
    if (!Array.isArray(polygon) || polygon.length < 3) return;
    this.__polygons.push(polygon.map(i => i | 0));
    this.emit_changed();
  }
  get_polygon_count() { return this.__polygons.length; }
  get_polygon(idx) { return (this.__polygons[idx] || []).slice(); }
  get_polygons() { return this.__polygons.map(p => p.slice()); }

  set_agent_height(v) { this.agent_height = Math.max(0, +v || 0); }
  get_agent_height() { return this.agent_height; }
  set_agent_radius(v) { this.agent_radius = Math.max(0, +v || 0); }
  get_agent_radius() { return this.agent_radius; }
  set_agent_max_climb(v) { this.agent_max_climb = Math.max(0, +v || 0); }
  get_agent_max_climb() { return this.agent_max_climb; }
  set_agent_max_slope(v) { this.agent_max_slope = clamp(+v || 0, 0, 90); }
  get_agent_max_slope() { return this.agent_max_slope; }
  set_cell_size(v) { this.cell_size = Math.max(0.01, +v || 0.25); }
  get_cell_size() { return this.cell_size; }
  set_cell_height(v) { this.cell_height = Math.max(0.01, +v || 0.25); }
  get_cell_height() { return this.cell_height; }
  set_filter_baking_aabb(aabb) { this.filter_baking_aabb = aabb instanceof AABB ? aabb.clone() : new AABB(); }
  get_filter_baking_aabb() { return this.filter_baking_aabb.clone(); }

  /** Añade un polígono a partir de puntos (deduplicando vértices cercanos). */
  __add_polygon_points(points) {
    const indices = [];
    for (const p of points) {
      let idx = this.__vertices.findIndex(v => v.distance_to(p) < 1e-4);
      if (idx < 0) { idx = this.__vertices.length; this.__vertices.push(p.clone()); }
      indices.push(idx);
    }
    // Elimina vértices consecutivos repetidos
    const cleaned = [];
    for (let i = 0; i < indices.length; i++) {
      if (indices[i] !== indices[(i + 1) % indices.length]) cleaned.push(indices[i]);
    }
    if (cleaned.length >= 3) this.__polygons.push(cleaned);
  }

  /**
   * Hornea desde una malla simple. Acepta:
   *   - {get_faces(): Vector3[]}
   *   - {faces: Vector3[]} o {triangles: Vector3[] | Vector3[][]}
   *   - {vertices: Vector3[], indices: number[]}
   *   - Array plano de Vector3 o array de triángulos
   * Los triángulos cuya normal se aleja más que agent_max_slope de la vertical se
   * descartan (no caminables). No se fusionan triángulos coplanares.
   */
  create_from_mesh(mesh) {
    const triangles = extract_triangles(mesh);
    this.clear();
    if (triangles.length === 0) return 0;
    const maxSlopeCos = Math.cos(deg_to_rad(this.agent_max_slope));
    let added = 0;
    for (const tri of triangles) {
      if (tri.length < 3) continue;
      const a = tri[0], b = tri[1], c = tri[2];
      if (!a || !b || !c) continue;
      const normal = b.sub(a).cross(c.sub(a));
      if (normal.length_squared() < 1e-12) continue;
      const n = normal.normalized();
      if (Math.abs(n.y) < maxSlopeCos) continue; // pendiente excesiva
      this.__add_polygon_points([a, b, c]);
      added++;
    }
    this.emit_changed();
    return added;
  }

  /**
   * Hornea una rejilla de celdas caminables fusionando tramos horizontales y luego
   * verticales en rectángulos (un cuadrado por región conexa de runs).
   * @param {number} width celdas en X
   * @param {number} height celdas en Z (o Y en 2D)
   * @param {number} cell_size tamaño de celda en unidades
   * @param {Function} is_walkable (cx, cy) => bool
   * @param {Vector2} origin esquina de la rejilla
   * @param {number} dim 2 => vértices Vector2; 3 => Vector3 (plano XZ)
   */
  bake_from_grid(width, height, cell_size = 1, is_walkable = null, origin = new Vector2(), dim = 3) {
    this.clear();
    const walk = typeof is_walkable === 'function' ? is_walkable : () => true;
    // 1) runs horizontales por fila
    const runs = [];
    for (let y = 0; y < height; y++) {
      let x = 0;
      while (x < width) {
        if (!walk(x, y)) { x++; continue; }
        let x2 = x;
        while (x2 + 1 < width && walk(x2 + 1, y)) x2++;
        runs.push({ x, y, w: x2 - x + 1 });
        x = x2 + 1;
      }
    }
    // 2) fusión vertical de runs idénticos
    const quads = [];
    const used = new Array(runs.length).fill(false);
    for (let i = 0; i < runs.length; i++) {
      if (used[i]) continue;
      const r = runs[i];
      used[i] = true;
      let h = 1;
      for (let j = i + 1; j < runs.length; j++) {
        if (used[j]) continue;
        const s = runs[j];
        if (s.x === r.x && s.w === r.w && s.y === r.y + h) { used[j] = true; h++; }
      }
      quads.push({ ...r, h });
    }
    // 3) geometría
    const make = (x, y) => {
      const wx = origin.x + x * cell_size;
      const wy = origin.y + y * cell_size;
      return dim === 2 ? new Vector2(wx, wy) : new Vector3(wx, 0, wy);
    };
    for (const q of quads) {
      const p0 = make(q.x, q.y);
      const p1 = make(q.x + q.w, q.y);
      const p2 = make(q.x + q.w, q.y + q.h);
      const p3 = make(q.x, q.y + q.h);
      this.__add_polygon_points(ensure_ccw([v2(p0), v2(p1), v2(p2), v2(p3)]).map(p => dim === 2 ? p : new Vector3(p.x, 0, p.y)));
    }
    this.emit_changed();
    return quads.length;
  }

  /** Alias asíncrono (en esta implementación el horneado es síncrono). */
  async bake_navigation_mesh(mesh = null) {
    if (mesh) return this.create_from_mesh(mesh);
    return this.get_polygon_count();
  }

  to_string() { return `NavigationMesh(${this.__vertices.length} vértices, ${this.__polygons.length} polígonos)`; }
}

/** Extrae triángulos (arrays de 3 Vector3) de distintas formas de malla. */
function extract_triangles(mesh) {
  if (!mesh) return [];
  const chunk3 = arr => {
    const out = [];
    for (let i = 0; i + 2 < arr.length; i += 3) out.push([arr[i], arr[i + 1], arr[i + 2]]);
    return out;
  };
  if (typeof mesh.get_faces === 'function') return chunk3(mesh.get_faces());
  if (Array.isArray(mesh.faces)) {
    return Array.isArray(mesh.faces[0]) ? mesh.faces : chunk3(mesh.faces);
  }
  if (Array.isArray(mesh.triangles)) {
    return Array.isArray(mesh.triangles[0]) ? mesh.triangles : chunk3(mesh.triangles);
  }
  if (mesh.vertices && mesh.indices) {
    const verts = mesh.vertices;
    const out = [];
    for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
      const a = verts[mesh.indices[i]], b = verts[mesh.indices[i + 1]], c = verts[mesh.indices[i + 2]];
      if (a && b && c) out.push([a, b, c]);
    }
    return out;
  }
  if (Array.isArray(mesh)) {
    if (mesh.length && Array.isArray(mesh[0])) return mesh;
    if (mesh.length && mesh[0] instanceof Vector3) return chunk3(mesh);
  }
  return [];
}

ClassDB.register_class(NavigationMesh, {
  name: 'NavigationMesh',
  base: 'Resource',
  category: 'Navegación',
  icon: 'navigation_mesh',
  properties: [
    { name: 'agent_height', type: 'float', default: 1.5 },
    { name: 'agent_radius', type: 'float', default: 0.5 },
    { name: 'agent_max_climb', type: 'float', default: 0.25 },
    { name: 'agent_max_slope', type: 'float', default: 45.0 },
    { name: 'cell_size', type: 'float', default: 0.25 },
    { name: 'cell_height', type: 'float', default: 0.25 },
    { name: 'region_min_size', type: 'float', default: 2.0 },
    { name: 'region_merge_size', type: 'float', default: 20.0 },
    { name: 'edge_max_length', type: 'float', default: 0.0 },
    { name: 'edge_max_error', type: 'float', default: 1.3 },
    { name: 'detail_sample_distance', type: 'float', default: 6.0 },
    { name: 'detail_sample_max_error', type: 'float', default: 1.0 },
    { name: 'filter_low_hanging_obstacles', type: 'bool', default: false },
    { name: 'filter_ledge_spans', type: 'bool', default: false },
    { name: 'filter_walkable_low_height_spans', type: 'bool', default: false },
  ],
  brief: 'Malla de navegación con vértices, polígonos y horneado simple.',
});

// ═══════════════════════════════════════════════════════════
// MAPA DE NAVEGACIÓN (interno)
// ═══════════════════════════════════════════════════════════
class NavMap {
  constructor(dim) {
    this.dim = dim; // 2 o 3
    this.rid = 0;
    this.active = true;
    this.cell_size = dim === 2 ? 1 : 0.25;
    this.cell_height = 0.25;
    this.use_edge_connections = true;
    this.up = new Vector3(0, 1, 0);
    this.regions = new Map();
    this.agents = new Map();
    this.grid = null;
    this.__polys = [];
    this.__adj = [];
    this.__portalY = new Map();
    this.__dirty = true;
    this.__version = 0;
  }

  set_region(rid, region) {
    if (region) this.regions.set(rid, region); else this.regions.delete(rid);
    this.__dirty = true;
  }

  set_grid(grid) { this.grid = grid; this.__dirty = true; }

  /** Convierte un punto del espacio del mapa a 2D (proyección). */
  to2d(p) {
    if (this.dim === 2) return p instanceof Vector2 ? p : new Vector2(p.x, p.y);
    return p instanceof Vector3 ? new Vector2(p.x, p.z) : new Vector2(p.x, p.y);
  }
  to_space(p2, y = 0) {
    if (this.dim === 2) return p2.clone();
    return new Vector3(p2.x, y, p2.y);
  }

  __transform_point(transform, v) {
    if (!transform) return v;
    if (this.dim === 2) {
      const t = transform instanceof Transform2D ? transform : new Transform2D();
      return t.xform(v);
    }
    const t = transform instanceof Transform3D ? transform : new Transform3D();
    return t.xform(v);
  }

  /** Reconstruye el grafo de polígonos y adyacencias. */
  build() {
    if (!this.__dirty) return;
    this.__polys = [];
    this.__adj = [];
    this.__portalY = new Map();

    for (const region of this.regions.values()) {
      if (!region.enabled || !region.polygon) continue;
      const mesh = region.polygon;
      const verts = mesh.get_vertices ? mesh.get_vertices() : [];
      const polys = mesh.get_polygons ? mesh.get_polygons() : [];
      for (const poly of polys) {
        const world = [];
        for (const idx of poly) {
          const v = verts[idx];
          if (!v) continue;
          world.push(this.__transform_point(region.transform, v));
        }
        if (world.length < 3) continue;
        const pts2 = ensure_ccw(world.map(p => this.to2d(p)));
        const center = polygon_centroid(pts2);
        let y = 0;
        for (const p of world) y += (p.y ?? 0);
        y /= world.length;
        this.__polys.push({
          points: pts2,
          center,
          y,
          region: region.rid,
          travel_cost: Math.max(0.01, region.travel_cost || 1),
          enter_cost: region.enter_cost || 0,
        });
      }
    }

    // Adyacencia por aristas compartidas
    const edgeMap = new Map();
    for (let pi = 0; pi < this.__polys.length; pi++) {
      const pts = this.__polys[pi].points;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        const key = edge_key(a, b);
        if (!edgeMap.has(key)) edgeMap.set(key, []);
        edgeMap.get(key).push({ poly: pi, a, b });
      }
    }
    for (const list of edgeMap.values()) {
      if (list.length < 2) continue;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const A = list[i], B = list[j];
          if (A.poly === B.poly) continue;
          if (!this.__adj[A.poly]) this.__adj[A.poly] = [];
          if (!this.__adj[B.poly]) this.__adj[B.poly] = [];
          // En un polígono CCW el interior queda a la izquierda de la arista A.a->A.b.
          // Al viajar de A hacia B el interior de B está a la derecha: left = A.b.
          this.__adj[A.poly].push({ to: B.poly, left: A.b.clone(), right: A.a.clone() });
          this.__adj[B.poly].push({ to: A.poly, left: B.b.clone(), right: B.a.clone() });
          const y = (this.__polys[A.poly].y + this.__polys[B.poly].y) * 0.5;
          this.__portalY.set(this.__pkey(A.a), y);
          this.__portalY.set(this.__pkey(A.b), y);
        }
      }
    }
    this.__dirty = false;
    this.__version++;
  }

  __pkey(p) { return `${Math.round(p.x * QUANT)},${Math.round(p.y * QUANT)}`; }

  __find_polygon(point2) {
    for (let i = 0; i < this.__polys.length; i++) {
      if (point_in_polygon(point2, this.__polys[i].points)) return i;
    }
    // Sin polígono contenedor: el más cercano (permite arrancar fuera de la malla).
    let best = -1, bestDist = Infinity;
    for (let i = 0; i < this.__polys.length; i++) {
      const d = distance_point_polygon(point2, this.__polys[i].points);
      if (d < bestDist) { bestDist = d; best = i; }
    }
    return best;
  }

  __astar(start, goal) {
    if (start < 0 || goal < 0) return null;
    if (start === goal) return [start];
    const open = [start];
    const openSet = new Set([start]);
    const g = new Map([[start, 0]]);
    const f = new Map([[start, this.__polys[start].center.distance_to(this.__polys[goal].center)]]);
    const came = new Map();
    const closed = new Set();

    while (open.length) {
      let bi = 0;
      for (let i = 1; i < open.length; i++) if ((f.get(open[i]) ?? Infinity) < (f.get(open[bi]) ?? Infinity)) bi = i;
      const cur = open.splice(bi, 1)[0];
      openSet.delete(cur);
      if (cur === goal) {
        const path = [cur];
        let n = cur;
        while (came.has(n)) { n = came.get(n); path.unshift(n); }
        return path;
      }
      closed.add(cur);
      for (const adj of this.__adj[cur] || []) {
        if (closed.has(adj.to)) continue;
        const cost = this.__polys[cur].center.distance_to(this.__polys[adj.to].center) *
          Math.max(1, this.__polys[adj.to].travel_cost);
        const tentative = (g.get(cur) ?? Infinity) + cost + (this.__polys[adj.to].enter_cost || 0);
        if (tentative < (g.get(adj.to) ?? Infinity)) {
          came.set(adj.to, cur);
          g.set(adj.to, tentative);
          f.set(adj.to, tentative + this.__polys[adj.to].center.distance_to(this.__polys[goal].center));
          if (!openSet.has(adj.to)) { open.push(adj.to); openSet.add(adj.to); }
        }
      }
    }
    return null;
  }

  /** Punto más cercano de la malla (para consultas). */
  closest_point(p) {
    this.build();
    const p2 = this.to2d(p);
    const idx = this.__find_polygon(p2);
    if (idx < 0) return this.to_space(p2, p.y ?? 0);
    const pts = this.__polys[idx].points;
    if (point_in_polygon(p2, pts)) return this.to_space(p2, p.y ?? this.__polys[idx].y);
    let best = pts[0], bestDist = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const ab = b.sub(a);
      const t = clamp(p2.sub(a).dot(ab) / Math.max(ab.length_squared(), EPS), 0, 1);
      const q = a.add(ab.mul(t));
      const d = q.distance_to(p2);
      if (d < bestDist) { bestDist = d; best = q; }
    }
    return this.to_space(best, this.__polys[idx].y);
  }

  __grid_path(from, to) {
    const f2 = this.to2d(from), t2 = this.to2d(to);
    const path = this.grid.find_path(f2, t2);
    if (path.length === 0) return [from.clone ? from.clone() : from, to.clone ? to.clone() : to];
    return path.map((p, i) => {
      if (this.dim === 2) return p.clone();
      const y = i === 0 ? (from.y ?? 0) : (i === path.length - 1 ? (to.y ?? 0) : (from.y ?? 0));
      return new Vector3(p.x, y, p.y);
    });
  }

  /** Camino entre dos puntos (2D o 3D según el mapa). */
  get_path(from, to) {
    if (!this.active) return [];
    this.build();
    if (this.grid && this.__polys.length === 0) return this.__grid_path(from, to);
    if (this.__polys.length === 0) {
      // Sin geometría: se devuelve una línea recta (útil en escenas simples).
      return [from.clone ? from.clone() : from, to.clone ? to.clone() : to];
    }
    const start2 = this.to2d(from), end2 = this.to2d(to);
    const startPoly = this.__find_polygon(start2);
    const endPoly = this.__find_polygon(end2);
    if (startPoly < 0 || endPoly < 0) return [from, to];
    const polyPath = this.__astar(startPoly, endPoly);
    if (!polyPath) return [from, to];

    const portals = [];
    for (let i = 0; i < polyPath.length - 1; i++) {
      const adj = (this.__adj[polyPath[i]] || []).find(a => a.to === polyPath[i + 1]);
      if (adj) portals.push({ left: adj.left, right: adj.right });
    }
    let points2;
    try { points2 = funnel_path(start2, portals, end2); }
    catch (e) { points2 = [start2, ...portals.map(p => p.left.lerp(p.right, 0.5)), end2]; }

    return points2.map((p, i) => {
      if (this.dim === 2) return p.clone();
      let y;
      if (i === 0) y = from.y ?? 0;
      else if (i === points2.length - 1) y = to.y ?? 0;
      else y = this.__portalY.get(this.__pkey(p)) ?? 0;
      return new Vector3(p.x, y, p.y);
    });
  }

  update_agents(dt) {
    for (const agent of this.agents.values()) {
      if (agent.dirty) this.__compute_agent_path(agent);
      agent.time += dt;
    }
  }

  __compute_agent_path(agent) {
    agent.dirty = false;
    if (!agent.target) { agent.path = []; return; }
    agent.path = this.get_path(agent.position, agent.target);
    agent.path_index = agent.path.length > 1 ? 1 : 0;
    agent.path_version++;
  }
}

// ═══════════════════════════════════════════════════════════
// NAVIGATION SERVER
// ═══════════════════════════════════════════════════════════
export class NavigationServerClass extends GObject {
  constructor(dim = 3) {
    super();
    this.dim = dim;
    this.__maps = new Map();
    this.__regions = new Map();
    this.__agents = new Map();
    this.__next_rid = 1;
    this.__default_map = 0;
    this.active = true;
    this.__default_cell_size = dim === 2 ? 1 : 0.25;
    this.__default_cell_height = 0.25;
  }

  __new_rid() { return this.__next_rid++; }

  // ── Mapas ────────────────────────────────────────────────
  map_create() {
    const rid = this.__new_rid();
    const map = new NavMap(this.dim);
    map.rid = rid;
    map.cell_size = this.__default_cell_size;
    map.cell_height = this.__default_cell_height;
    this.__maps.set(rid, map);
    return rid;
  }
  create_map() { return this.map_create(); }
  free_map(rid) {
    const map = this.__maps.get(rid);
    if (!map) return;
    for (const region of map.regions.values()) region.map = 0;
    this.__maps.delete(rid);
    if (this.__default_map === rid) this.__default_map = 0;
  }
  map_get_default() {
    if (!this.__default_map || !this.__maps.has(this.__default_map)) {
      this.__default_map = this.map_create();
    }
    return this.__default_map;
  }
  map_get_maps() { return Array.from(this.__maps.keys()); }
  map_is_valid(rid) { return this.__maps.has(rid); }
  map_set_active(rid, active) { const m = this.__maps.get(rid); if (m) m.active = !!active; }
  map_is_active(rid) { return !!this.__maps.get(rid)?.active; }
  map_set_cell_size(rid, size) { const m = this.__maps.get(rid); if (m) { m.cell_size = Math.max(0.01, +size || 0.01); m.__dirty = true; } }
  map_get_cell_size(rid) { return this.__maps.get(rid)?.cell_size ?? this.__default_cell_size; }
  map_set_cell_height(rid, size) { const m = this.__maps.get(rid); if (m) { m.cell_height = Math.max(0.01, +size || 0.01); m.__dirty = true; } }
  map_get_cell_height(rid) { return this.__maps.get(rid)?.cell_height ?? this.__default_cell_height; }
  map_set_use_edge_connections(rid, enabled) { const m = this.__maps.get(rid); if (m) m.use_edge_connections = !!enabled; }
  map_set_up(rid, up) { const m = this.__maps.get(rid); if (m) m.up = up.clone ? up.clone() : up; }
  map_get_up(rid) { return this.__maps.get(rid)?.up?.clone?.() ?? new Vector3(0, 1, 0); }
  map_set_navigation_grid(rid, grid) { const m = this.__maps.get(rid); if (m) m.set_grid(grid); }
  map_get_navigation_grid(rid) { return this.__maps.get(rid)?.grid ?? null; }
  map_force_update(rid) { this.__maps.get(rid)?.build(); }
  map_get_iteration_id(rid) { return this.__maps.get(rid)?.__version ?? 0; }
  map_set_use_async_iterations(rid, v) { /* síncrono en esta implementación */ }
  map_get_closest_point(rid, point) {
    const m = this.__maps.get(rid);
    if (!m) return point.clone ? point.clone() : point;
    return m.closest_point(point);
  }
  map_get_closest_point_owner(rid, point) {
    const m = this.__maps.get(rid);
    if (!m) return 0;
    m.build();
    const idx = m.__find_polygon(m.to2d(point));
    return idx >= 0 ? m.__polys[idx].region : 0;
  }
  map_get_path(rid, origin, destination, optimize = true) {
    const m = this.__maps.get(rid);
    if (!m) return [];
    const path = m.get_path(origin, destination);
    if (!optimize) return path;
    // "optimize" en Godot simplifica el camino; el funnel ya lo hace. Aun así
    // eliminamos puntos duplicados consecutivos.
    const out = [];
    for (const p of path) {
      if (!out.length || out[out.length - 1].distance_to(p) > EPS) out.push(p);
    }
    return out;
  }
  map_get_regions(rid, enabled_only = false) {
    const m = this.__maps.get(rid);
    if (!m) return [];
    return Array.from(m.regions.values()).filter(r => !enabled_only || r.enabled).map(r => r.rid);
  }
  map_get_agents(rid) {
    const m = this.__maps.get(rid);
    if (!m) return [];
    return Array.from(m.agents.keys());
  }

  // ── Regiones ─────────────────────────────────────────────
  region_create() {
    const rid = this.__new_rid();
    this.__regions.set(rid, {
      rid, map: 0, polygon: null, transform: null,
      enabled: true, travel_cost: 1, enter_cost: 0, owner: null,
    });
    return rid;
  }
  region_free(rid) {
    const r = this.__regions.get(rid);
    if (!r) return;
    if (r.map) this.__maps.get(r.map)?.set_region(rid, null);
    this.__regions.delete(rid);
  }
  region_set_map(rid, map) {
    const r = this.__regions.get(rid);
    if (!r) return;
    if (r.map) this.__maps.get(r.map)?.set_region(rid, null);
    r.map = map | 0;
    if (r.map) this.__maps.get(r.map)?.set_region(rid, r);
  }
  region_get_map(rid) { return this.__regions.get(rid)?.map ?? 0; }
  region_set_navigation_polygon(rid, polygon) {
    const r = this.__regions.get(rid);
    if (!r) return;
    r.polygon = polygon || null;
    if (r.map) this.__maps.get(r.map)?.set_region(rid, r);
  }
  region_get_navigation_polygon(rid) { return this.__regions.get(rid)?.polygon ?? null; }
  region_set_transform(rid, transform) {
    const r = this.__regions.get(rid);
    if (!r) return;
    r.transform = transform ? transform.clone() : null;
    if (r.map) this.__maps.get(r.map)?.set_region(rid, r);
  }
  region_get_transform(rid) {
    const t = this.__regions.get(rid)?.transform;
    return t ? t.clone() : (this.dim === 2 ? new Transform2D() : new Transform3D());
  }
  region_set_enabled(rid, enabled) {
    const r = this.__regions.get(rid);
    if (!r) return;
    r.enabled = !!enabled;
    if (r.map) this.__maps.get(r.map)?.set_region(rid, r);
  }
  region_get_enabled(rid) { return !!this.__regions.get(rid)?.enabled; }
  region_set_travel_cost(rid, cost) { const r = this.__regions.get(rid); if (r) { r.travel_cost = Math.max(0, +cost || 0); if (r.map) this.__maps.get(r.map)?.set_region(rid, r); } }
  region_get_travel_cost(rid) { return this.__regions.get(rid)?.travel_cost ?? 0; }
  region_set_enter_cost(rid, cost) { const r = this.__regions.get(rid); if (r) { r.enter_cost = Math.max(0, +cost || 0); if (r.map) this.__maps.get(r.map)?.set_region(rid, r); } }
  region_get_enter_cost(rid) { return this.__regions.get(rid)?.enter_cost ?? 0; }
  region_set_owner_id(rid, owner) { const r = this.__regions.get(rid); if (r) r.owner = owner; }
  region_get_connections_count(rid) {
    const r = this.__regions.get(rid);
    const m = r && this.__maps.get(r.map);
    if (!m) return 0;
    m.build();
    let count = 0;
    for (let i = 0; i < m.__polys.length; i++) {
      if (m.__polys[i].region !== rid) continue;
      count += (m.__adj[i] || []).filter(a => m.__polys[a.to].region !== rid).length;
    }
    return count;
  }

  // ── Agentes ──────────────────────────────────────────────
  agent_create() {
    const rid = this.__new_rid();
    this.__agents.set(rid, {
      rid, map: 0, position: this.dim === 2 ? new Vector2() : new Vector3(),
      target: null, path: [], path_index: 0, path_version: 0,
      radius: 0.5, height: 1.5, max_speed: 10, velocity: this.dim === 2 ? new Vector2() : new Vector3(),
      avoidance_enabled: false, dirty: false, time: 0, owner: null,
      path_desired_distance: 1, target_desired_distance: 1,
    });
    return rid;
  }
  agent_free(rid) {
    const a = this.__agents.get(rid);
    if (!a) return;
    if (a.map) this.__maps.get(a.map)?.agents.delete(rid);
    this.__agents.delete(rid);
  }
  agent_set_map(rid, map) {
    const a = this.__agents.get(rid);
    if (!a) return;
    if (a.map) this.__maps.get(a.map)?.agents.delete(rid);
    a.map = map | 0;
    if (a.map) this.__maps.get(a.map)?.agents.set(rid, a);
    a.dirty = true;
  }
  agent_get_map(rid) { return this.__agents.get(rid)?.map ?? 0; }
  agent_set_position(rid, position) {
    const a = this.__agents.get(rid);
    if (!a) return;
    a.position = position.clone ? position.clone() : position;
    a.dirty = true;
  }
  agent_get_position(rid) {
    const p = this.__agents.get(rid)?.position;
    return p ? p.clone() : (this.dim === 2 ? new Vector2() : new Vector3());
  }
  agent_set_target_position(rid, position) {
    const a = this.__agents.get(rid);
    if (!a) return;
    a.target = position ? position.clone() : null;
    a.dirty = true;
  }
  agent_get_target_position(rid) {
    const p = this.__agents.get(rid)?.target;
    return p ? p.clone() : (this.dim === 2 ? new Vector2() : new Vector3());
  }
  agent_set_radius(rid, radius) { const a = this.__agents.get(rid); if (a) a.radius = Math.max(0, +radius || 0); }
  agent_set_height(rid, height) { const a = this.__agents.get(rid); if (a) a.height = Math.max(0, +height || 0); }
  agent_set_max_speed(rid, speed) { const a = this.__agents.get(rid); if (a) a.max_speed = Math.max(0, +speed || 0); }
  agent_set_velocity(rid, velocity) { const a = this.__agents.get(rid); if (a) a.velocity = velocity.clone ? velocity.clone() : velocity; }
  agent_get_velocity(rid) {
    const v = this.__agents.get(rid)?.velocity;
    return v ? v.clone() : (this.dim === 2 ? new Vector2() : new Vector3());
  }
  agent_set_avoidance_enabled(rid, enabled) { const a = this.__agents.get(rid); if (a) a.avoidance_enabled = !!enabled; }
  agent_get_avoidance_enabled(rid) { return !!this.__agents.get(rid)?.avoidance_enabled; }
  agent_set_path_desired_distance(rid, d) { const a = this.__agents.get(rid); if (a) a.path_desired_distance = Math.max(0, +d || 0); }
  agent_set_target_desired_distance(rid, d) { const a = this.__agents.get(rid); if (a) a.target_desired_distance = Math.max(0, +d || 0); }
  agent_set_avoidance_layers(rid, layers) { /* reservado */ }
  agent_set_avoidance_mask(rid, mask) { /* reservado */ }

  __ensure_agent_path(rid) {
    const a = this.__agents.get(rid);
    if (!a) return null;
    const map = this.__maps.get(a.map);
    if (!map) return a;
    if (a.dirty) { map.__compute_agent_path(a); }
    return a;
  }

  agent_get_navigation_path(rid) {
    const a = this.__ensure_agent_path(rid);
    return a ? a.path.map(p => p.clone()) : [];
  }
  agent_get_navigation_path_index(rid) { return this.__ensure_agent_path(rid)?.path_index ?? 0; }
  agent_get_current_navigation_path_index(rid) { return this.agent_get_navigation_path_index(rid); }
  agent_get_next_path_position(rid) {
    const a = this.__ensure_agent_path(rid);
    if (!a) return this.dim === 2 ? new Vector2() : new Vector3();
    if (!a.path.length) return a.position.clone();
    // Avanza waypoints alcanzados (distancia < path_desired_distance).
    while (a.path_index < a.path.length - 1 &&
      a.position.distance_to(a.path[a.path_index]) <= Math.max(a.path_desired_distance, EPS)) {
      a.path_index++;
    }
    const target = a.path[Math.min(a.path_index, a.path.length - 1)];
    return target.clone();
  }
  agent_get_final_position(rid) {
    const a = this.__ensure_agent_path(rid);
    if (!a) return this.dim === 2 ? new Vector2() : new Vector3();
    return a.path.length ? a.path[a.path.length - 1].clone() : a.position.clone();
  }
  agent_is_navigation_finished(rid) {
    const a = this.__ensure_agent_path(rid);
    if (!a) return true;
    if (!a.path.length) return true;
    return a.path_index >= a.path.length - 1 && a.position.distance_to(a.path[a.path.length - 1]) <= Math.max(a.target_desired_distance, a.path_desired_distance, EPS);
  }
  agent_get_path_length(rid) {
    const a = this.__ensure_agent_path(rid);
    if (!a || a.path.length < 2) return 0;
    let len = 0;
    for (let i = 1; i < a.path.length; i++) len += a.path[i - 1].distance_to(a.path[i]);
    return len;
  }

  /** Avance global: recalcula caminos pendientes (llamado por el árbol o a mano). */
  process(dt = 0) {
    if (!this.active) return;
    for (const map of this.__maps.values()) map.update_agents(dt);
  }
  set_active(active) { this.active = !!active; }
  is_active() { return this.active; }

  get_maps() { return Array.from(this.__maps.keys()); }
  get_process_info() { return { maps: this.__maps.size, regions: this.__regions.size, agents: this.__agents.size }; }

  to_string() { return `NavigationServer${this.dim}D(${this.__maps.size} mapas)`; }
}

ClassDB.register_class(NavigationServerClass, {
  name: 'NavigationServer',
  base: 'Object',
  category: 'Navegación',
  icon: 'navigation_server',
  properties: [],
  signals: ['map_changed', 'navigation_debug_changed'],
  brief: 'Servidor de mapas, regiones y agentes de navegación.',
});

/** Servidores singletons 2D y 3D. */
export const NavigationServer2D = new NavigationServerClass(2);
export const NavigationServer3D = new NavigationServerClass(3);

// ═══════════════════════════════════════════════════════════
// REGIONES
// ═══════════════════════════════════════════════════════════
const RegionMixin = {
  __init_region(server) {
    this.__server = server;
    this.navigation_polygon = null;
    this.enabled = true;
    this.use_edge_connections = true;
    this.enter_cost = 0;
    this.travel_cost = 1;
    this.navigation_layers = 1;
    this.__region_rid = server.region_create();
    this.__nav_map = 0;
    this.__last_transform = null;
  },
  set_navigation_polygon(polygon) {
    this.navigation_polygon = polygon || null;
    this.__server.region_set_navigation_polygon(this.__region_rid, this.navigation_polygon);
  },
  get_navigation_polygon() { return this.navigation_polygon; },
  set_enabled(v) {
    this.enabled = !!v;
    this.__server.region_set_enabled(this.__region_rid, this.enabled);
  },
  is_enabled() { return this.enabled; },
  set_enter_cost(c) { this.enter_cost = Math.max(0, +c || 0); this.__server.region_set_enter_cost(this.__region_rid, this.enter_cost); },
  get_enter_cost() { return this.enter_cost; },
  set_travel_cost(c) { this.travel_cost = Math.max(0, +c || 0); this.__server.region_set_travel_cost(this.__region_rid, this.travel_cost); },
  get_travel_cost() { return this.travel_cost; },
  set_use_edge_connections(v) { this.use_edge_connections = !!v; },
  get_region_rid() { return this.__region_rid; },
  set_navigation_map(map) {
    this.__nav_map = map | 0;
    this.__server.region_set_map(this.__region_rid, this.__nav_map);
  },
  get_navigation_map() { return this.__nav_map || this.__server.map_get_default(); },
  /** Hornea desde una malla (si hay una fuente asignada en `bake_source`). */
  bake_navigation_polygon(on_thread = true) {
    if (!this.navigation_polygon) { push_warning('NavigationRegion: no hay navigation_polygon'); return; }
    const src = this.bake_source;
    if (src) this.navigation_polygon.create_from_mesh(src);
    this.__server.region_set_navigation_polygon(this.__region_rid, this.navigation_polygon);
  },
  __enter_tree() {
    Node.prototype.__enter_tree.call(this);
    this.__server.region_set_map(this.__region_rid, this.__server.map_get_default());
    this.__nav_map = this.__server.map_get_default();
    this.__server.region_set_navigation_polygon(this.__region_rid, this.navigation_polygon);
    this.__server.region_set_enabled(this.__region_rid, this.enabled);
    this.__sync_region_transform();
  },
  __exit_tree() {
    this.__server.region_set_map(this.__region_rid, 0);
    Node.prototype.__exit_tree.call(this);
  },
  __sync_region_transform() {
    if (typeof this.get_global_transform !== 'function') return;
    const t = this.get_global_transform();
    this.__server.region_set_transform(this.__region_rid, t);
  },
  __process(dt) {
    Node.prototype.__process.call(this, dt);
    this.__sync_region_transform();
  },
};

export class NavigationRegion2D extends Node2D {
  constructor() {
    super();
    this.name = 'NavigationRegion2D';
    this.__init_region(NavigationServer2D);
    this.bake_source = null;
  }
}
Object.assign(NavigationRegion2D.prototype, RegionMixin);

ClassDB.register_class(NavigationRegion2D, {
  name: 'NavigationRegion2D',
  base: 'Node2D',
  category: 'Navegación',
  icon: 'navigation_region2d',
  properties: [
    { name: 'navigation_polygon', type: 'Resource', default: null },
    { name: 'enabled', type: 'bool', default: true },
    { name: 'use_edge_connections', type: 'bool', default: true },
    { name: 'enter_cost', type: 'float', default: 0.0 },
    { name: 'travel_cost', type: 'float', default: 1.0 },
    { name: 'navigation_layers', type: 'int', default: 1 },
  ],
  signals: ['navigation_polygon_changed', 'bake_finished'],
  brief: 'Región 2D que aporta polígonos caminables al mapa.',
});

export class NavigationRegion3D extends Node3D {
  constructor() {
    super();
    this.name = 'NavigationRegion3D';
    this.__init_region(NavigationServer3D);
    this.bake_source = null;
  }
}
Object.assign(NavigationRegion3D.prototype, RegionMixin);

ClassDB.register_class(NavigationRegion3D, {
  name: 'NavigationRegion3D',
  base: 'Node3D',
  category: 'Navegación',
  icon: 'navigation_region3d',
  properties: [
    { name: 'navigation_polygon', type: 'Resource', default: null },
    { name: 'enabled', type: 'bool', default: true },
    { name: 'use_edge_connections', type: 'bool', default: true },
    { name: 'enter_cost', type: 'float', default: 0.0 },
    { name: 'travel_cost', type: 'float', default: 1.0 },
    { name: 'navigation_layers', type: 'int', default: 1 },
  ],
  signals: ['navigation_polygon_changed', 'bake_finished'],
  brief: 'Región 3D que aporta polígonos caminables al mapa.',
});

// ═══════════════════════════════════════════════════════════
// AGENTES
// ═══════════════════════════════════════════════════════════
const AgentMixin = {
  __init_agent(server, dim) {
    this.__server = server;
    this.__dim = dim;
    this.target_position = dim === 2 ? new Vector2() : new Vector3();
    this.path_desired_distance = 1.0;
    this.target_desired_distance = 1.0;
    this.radius = 0.5;
    this.height = 1.5;
    this.max_speed = 10.0;
    this.velocity = dim === 2 ? new Vector2() : new Vector3();
    this.avoidance_enabled = false;
    this.path_max_distance = 3.0;
    this.navigation_layers = 1;
    this.debug_enabled = false;
    this.path_postprocessing = 0;
    this.simplify_path = false;
    this.simplify_epsilon = 0.25;
    this.__agent_rid = server.agent_create();
    server.agent_set_path_desired_distance(this.__agent_rid, this.path_desired_distance);
    server.agent_set_target_desired_distance(this.__agent_rid, this.target_desired_distance);
    server.agent_set_radius(this.__agent_rid, this.radius);
    server.agent_set_max_speed(this.__agent_rid, this.max_speed);
    this.__last_target = null;
    this.__was_finished = false;
    this.__was_reached = false;
    this.__path_version = -1;
  },

  set_target_position(position) {
    this.target_position = position.clone ? position.clone() : position;
    this.__server.agent_set_target_position(this.__agent_rid, this.target_position);
    this.__was_finished = false;
    this.__was_reached = false;
  },
  get_target_position() { return this.target_position.clone ? this.target_position.clone() : this.target_position; },
  set_path_desired_distance(d) { this.path_desired_distance = Math.max(0, +d || 0); this.__server.agent_set_path_desired_distance(this.__agent_rid, this.path_desired_distance); },
  get_path_desired_distance() { return this.path_desired_distance; },
  set_target_desired_distance(d) { this.target_desired_distance = Math.max(0, +d || 0); this.__server.agent_set_target_desired_distance(this.__agent_rid, this.target_desired_distance); },
  get_target_desired_distance() { return this.target_desired_distance; },
  set_radius(r) { this.radius = Math.max(0, +r || 0); this.__server.agent_set_radius(this.__agent_rid, this.radius); },
  get_radius() { return this.radius; },
  set_max_speed(s) { this.max_speed = Math.max(0, +s || 0); this.__server.agent_set_max_speed(this.__agent_rid, this.max_speed); },
  get_max_speed() { return this.max_speed; },
  set_velocity(v) { this.velocity = v.clone ? v.clone() : v; this.__server.agent_set_velocity(this.__agent_rid, this.velocity); },
  get_velocity() { return this.velocity.clone ? this.velocity.clone() : this.velocity; },
  set_avoidance_enabled(v) { this.avoidance_enabled = !!v; this.__server.agent_set_avoidance_enabled(this.__agent_rid, this.avoidance_enabled); },
  get_avoidance_enabled() { return this.avoidance_enabled; },
  set_navigation_layers(layers) { this.navigation_layers = layers | 0; },
  get_navigation_layers() { return this.navigation_layers; },
  set_debug_enabled(v) { this.debug_enabled = !!v; },
  get_debug_enabled() { return this.debug_enabled; },

  get_rid() { return this.__agent_rid; },
  get_navigation_map() { return this.__server.agent_get_map(this.__agent_rid) || this.__server.map_get_default(); },
  set_navigation_map(map) { this.__server.agent_set_map(this.__agent_rid, map); },

  get_next_path_position() {
    this.__sync_position();
    return this.__server.agent_get_next_path_position(this.__agent_rid);
  },
  get_current_navigation_path() { return this.__server.agent_get_navigation_path(this.__agent_rid); },
  get_current_navigation_path_index() { return this.__server.agent_get_navigation_path_index(this.__agent_rid); },
  get_final_position() { return this.__server.agent_get_final_position(this.__agent_rid); },
  is_navigation_finished() { return this.__server.agent_is_navigation_finished(this.__agent_rid); },
  distance_to_target() {
    const pos = this.get_global_position();
    return pos.distance_to(this.target_position);
  },
  is_target_reached() { return this.distance_to_target() <= this.target_desired_distance; },
  get_path_length() { return this.__server.agent_get_path_length(this.__agent_rid); },

  __sync_position() {
    if (typeof this.get_global_position !== 'function') return;
    this.__server.agent_set_position(this.__agent_rid, this.get_global_position());
  },

  __enter_tree() {
    Node.prototype.__enter_tree.call(this);
    this.__server.agent_set_map(this.__agent_rid, this.__server.map_get_default());
    this.__sync_position();
    this.__server.agent_set_target_position(this.__agent_rid, this.target_position);
  },
  __exit_tree() {
    this.__server.agent_set_map(this.__agent_rid, 0);
    Node.prototype.__exit_tree.call(this);
  },

  __process(dt) {
    Node.prototype.__process.call(this, dt);
    this.__sync_position();
    const finished = this.is_navigation_finished();
    const reached = this.is_target_reached();
    if (finished && !this.__was_finished) this.emit_signal('navigation_finished');
    if (reached && !this.__was_reached) this.emit_signal('target_reached');
    this.__was_finished = finished;
    this.__was_reached = reached;
  },
};

export class NavigationAgent2D extends Node2D {
  constructor() {
    super();
    this.name = 'NavigationAgent2D';
    this.__init_agent(NavigationServer2D, 2);
  }
}
Object.assign(NavigationAgent2D.prototype, AgentMixin);

ClassDB.register_class(NavigationAgent2D, {
  name: 'NavigationAgent2D',
  base: 'Node2D',
  category: 'Navegación',
  icon: 'navigation_agent2d',
  properties: [
    { name: 'target_position', type: 'Vector2', default: () => new Vector2() },
    { name: 'path_desired_distance', type: 'float', default: 1.0 },
    { name: 'target_desired_distance', type: 'float', default: 1.0 },
    { name: 'radius', type: 'float', default: 0.5 },
    { name: 'max_speed', type: 'float', default: 10.0 },
    { name: 'velocity', type: 'Vector2', default: () => new Vector2() },
    { name: 'avoidance_enabled', type: 'bool', default: false },
    { name: 'path_max_distance', type: 'float', default: 3.0 },
    { name: 'navigation_layers', type: 'int', default: 1 },
    { name: 'debug_enabled', type: 'bool', default: false },
  ],
  signals: ['path_changed', 'target_reached', 'navigation_finished', 'waypoint_reached', 'velocity_computed', 'link_reached'],
  brief: 'Agente 2D que calcula caminos sobre el mapa de navegación.',
});

export class NavigationAgent3D extends Node3D {
  constructor() {
    super();
    this.name = 'NavigationAgent3D';
    this.__init_agent(NavigationServer3D, 3);
  }
}
Object.assign(NavigationAgent3D.prototype, AgentMixin);

ClassDB.register_class(NavigationAgent3D, {
  name: 'NavigationAgent3D',
  base: 'Node3D',
  category: 'Navegación',
  icon: 'navigation_agent3d',
  properties: [
    { name: 'target_position', type: 'Vector3', default: () => new Vector3() },
    { name: 'path_desired_distance', type: 'float', default: 1.0 },
    { name: 'target_desired_distance', type: 'float', default: 1.0 },
    { name: 'radius', type: 'float', default: 0.5 },
    { name: 'max_speed', type: 'float', default: 10.0 },
    { name: 'velocity', type: 'Vector3', default: () => new Vector3() },
    { name: 'avoidance_enabled', type: 'bool', default: false },
    { name: 'path_max_distance', type: 'float', default: 3.0 },
    { name: 'navigation_layers', type: 'int', default: 1 },
    { name: 'debug_enabled', type: 'bool', default: false },
  ],
  signals: ['path_changed', 'target_reached', 'navigation_finished', 'waypoint_reached', 'velocity_computed', 'link_reached'],
  brief: 'Agente 3D que calcula caminos sobre el mapa de navegación.',
});

// Alias global para scripts GDScript.
ClassDB.register_global('NavigationServer2D', NavigationServer2D);
ClassDB.register_global('NavigationServer3D', NavigationServer3D);
