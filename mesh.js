/**
 * mesh.js — Mallas 3D: Mesh, PrimitiveMesh y sus derivados, ArrayMesh, ImmediateMesh
 * y SurfaceTool.
 *
 * Todas las mallas exponen `get_mesh_arrays()`/`surface_get_arrays()` con el formato de
 * Godot: `{ vertices, normals, tangents, colors, uvs, uvs2, indices }`. Los primitivos
 * generan su geometría de forma determinista, de modo que el renderer 3D (Three.js) sólo
 * tiene que convertir esos arreglos en BufferGeometry.
 */
import { Resource } from '../core/object.js';
import { ClassDB } from '../core/class_db.js';
import { Vector2, Vector3, AABB, Color, clamp } from '../core/variant.js';
import { get_three_module } from './three_bridge.js';

export const PRIMITIVE_POINTS = 0;
export const PRIMITIVE_LINES = 1;
export const PRIMITIVE_LINE_STRIP = 2;
export const PRIMITIVE_TRIANGLES = 3;
export const PRIMITIVE_TRIANGLE_STRIP = 4;

// Orientación de QuadMesh
export const FACE_X = 0;
export const FACE_Y = 1;
export const FACE_Z = 2;

/** Crea la estructura de arreglos vacía de una superficie. */
export function make_surface_arrays() {
  return {
    vertices: [], normals: [], tangents: [], colors: [], uvs: [], uvs2: [], indices: [],
    bones: [], weights: [],
  };
}

/** Calcula la AABB de una lista de vértices (Vector3 o arreglo plano). */
export function compute_aabb(vertices) {
  if (!vertices || vertices.length === 0) return new AABB(new Vector3(), new Vector3());
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertices.length; i++) {
    const v = vertices[i];
    const x = v.x ?? v[0], y = v.y ?? v[1], z = v.z ?? v[2];
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }
  return new AABB(new Vector3(minX, minY, minZ), new Vector3(maxX - minX, maxY - minY, maxZ - minZ));
}

/** Añade un quad (dos triángulos) a los arreglos, con UV (0,0)-(1,1). */
function add_quad(a, p0, p1, p2, p3, n, flip = false, uvScale = 1) {
  const base = a.vertices.length;
  const uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
  const pts = [p0, p1, p2, p3];
  for (let i = 0; i < 4; i++) {
    a.vertices.push(pts[i].clone());
    a.normals.push(n.clone());
    a.uvs.push(new Vector2(uvs[i][0] * uvScale, uvs[i][1] * uvScale));
    a.colors.push(new Color(1, 1, 1, 1));
  }
  if (flip) {
    a.indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
  } else {
    a.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
}

function add_triangle(a, p0, p1, p2, n, flip = false) {
  const base = a.vertices.length;
  for (const p of [p0, p1, p2]) {
    a.vertices.push(p.clone());
    a.normals.push(n.clone());
    a.uvs.push(new Vector2(0, 0));
    a.colors.push(new Color(1, 1, 1, 1));
  }
  if (flip) a.indices.push(base, base + 2, base + 1);
  else a.indices.push(base, base + 1, base + 2);
}

// ═══════════════════════════════════════════════════════════
// MESH BASE
// ═══════════════════════════════════════════════════════════

export class Mesh extends Resource {
  constructor() {
    super();
    this.__three_geometry = null;
    this.__three_dirty = true;
  }
  get_surface_count() { return 0; }
  surface_get_arrays(surf_idx) { return null; }
  surface_get_material(surf_idx) { return null; }
  surface_set_material(surf_idx, material) {}
  get_mesh_arrays() { return this.surface_get_arrays(0); }
  get_aabb() {
    const arrays = this.get_mesh_arrays();
    return arrays ? compute_aabb(arrays.vertices) : new AABB(new Vector3(), new Vector3());
  }
  create_convex_shape(clean = true, simplify = false) { return null; }
  create_trimesh_shape() { return null; }
  create_outline(margin) { return null; }

  /** Convierte la malla en una BufferGeometry de Three.js (o null). */
  __to_three_geometry() {
    if (this.__three_geometry && !this.__three_dirty) return this.__three_geometry;
    const THREE = get_three_module();
    if (!THREE) return null;
    const geo = new THREE.BufferGeometry();
    const count = Math.max(1, this.get_surface_count());
    for (let s = 0; s < count; s++) {
      const arrays = this.surface_get_arrays(s);
      if (!arrays || arrays.vertices.length === 0) continue;
      const positions = flatten_vec3(arrays.vertices);
      const normals = arrays.normals.length ? flatten_vec3(arrays.normals) : null;
      const uvs = arrays.uvs.length ? flatten_vec2(arrays.uvs) : null;
      const colors = arrays.colors.length ? flatten_color(arrays.colors) : null;
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      if (normals) geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
      if (uvs) geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      if (colors) geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      if (arrays.indices.length) geo.setIndex(arrays.indices.slice());
      else if (!normals) geo.computeVertexNormals();
    }
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    this.__three_geometry = geo;
    this.__three_dirty = false;
    return geo;
  }

  /** THREE.Mesh con materiales del recurso (o un material estándar por defecto). */
  __to_three(material = null) {
    const THREE = get_three_module();
    const geo = this.__to_three_geometry();
    if (!THREE || !geo) return null;
    const materials = [];
    for (let s = 0; s < Math.max(1, this.get_surface_count()); s++) {
      const mat = material || this.surface_get_material(s) || this.material || null;
      materials.push(mat?.__to_three?.() || new THREE.MeshStandardMaterial({ color: 0xcccccc, side: THREE.DoubleSide }));
    }
    const mesh = new THREE.Mesh(geo, materials.length > 1 ? materials : materials[0]);
    mesh.name = this.resource_name || 'Mesh';
    return mesh;
  }

  __invalidate() { this.__three_dirty = true; this.__three_geometry = null; this.emit_changed(); }
}

function flatten_vec3(list) {
  const out = new Float32Array(list.length * 3);
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    out[i * 3] = v.x ?? v[0]; out[i * 3 + 1] = v.y ?? v[1]; out[i * 3 + 2] = v.z ?? v[2];
  }
  return out;
}
function flatten_vec2(list) {
  const out = new Float32Array(list.length * 2);
  for (let i = 0; i < list.length; i++) { out[i * 2] = list[i].x ?? list[i][0]; out[i * 2 + 1] = list[i].y ?? list[i][1]; }
  return out;
}
function flatten_color(list) {
  const out = new Float32Array(list.length * 3);
  for (let i = 0; i < list.length; i++) { out[i * 3] = list[i].r; out[i * 3 + 1] = list[i].g; out[i * 3 + 2] = list[i].b; }
  return out;
}

ClassDB.register_class(Mesh, {
  name: 'Mesh',
  base: 'Resource',
  category: 'Recursos 3D',
  icon: 'mesh',
  abstract: true,
  properties: [],
  brief: 'Malla 3D base compuesta por superficies.',
});

// ═══════════════════════════════════════════════════════════
// PRIMITIVE MESH
// ═══════════════════════════════════════════════════════════

export class PrimitiveMesh extends Mesh {
  constructor() {
    super();
    this.material = null;
    this.flip_faces = false;
    this.add_uv = true;
    this.add_tangents = false;
    this.custom_aabb = new AABB(new Vector3(), new Vector3());
    this.__cache = null;
    this.__cache_key = '';
  }

  /** Firma de parámetros para invalidar la caché geométrica. */
  __signature() { return ''; }
  /** Genera los arreglos de la superficie 0. Debe reimplementarse. */
  __build_arrays() { return make_surface_arrays(); }

  __ensure_cache() {
    const key = this.__signature();
    if (this.__cache && key === this.__cache_key) return this.__cache;
    this.__cache = this.__build_arrays();
    this.__cache_key = key;
    this.__three_dirty = true;
    return this.__cache;
  }

  get_surface_count() { return 1; }
  surface_get_arrays(surf_idx) { return surf_idx === 0 ? this.__ensure_cache() : null; }
  surface_get_material(surf_idx) { return surf_idx === 0 ? this.material : null; }
  surface_set_material(surf_idx, material) { if (surf_idx === 0) { this.material = material; this.emit_changed(); } }
  get_mesh_arrays() { return this.__ensure_cache(); }
  get_aabb() {
    const custom = this.custom_aabb;
    if (custom && custom.size && (custom.size.x > 0 || custom.size.y > 0 || custom.size.z > 0)) return custom.clone();
    return compute_aabb(this.__ensure_cache().vertices);
  }
}

ClassDB.register_class(PrimitiveMesh, {
  name: 'PrimitiveMesh',
  base: 'Mesh',
  category: 'Recursos 3D',
  icon: 'mesh',
  abstract: true,
  properties: [
    { name: 'material', type: 'Resource', default: null },
    { name: 'flip_faces', type: 'bool', default: false },
    { name: 'add_uv', type: 'bool', default: true },
    { name: 'add_tangents', type: 'bool', default: false },
    { name: 'custom_aabb', type: 'AABB', default: () => new AABB() },
  ],
  brief: 'Malla primitiva generada por parámetros.',
});

// ── BoxMesh ─────────────────────────────────────────────────
export class BoxMesh extends PrimitiveMesh {
  constructor() {
    super();
    this.size = new Vector3(1, 1, 1);
    this.subdivide_width = 0;
    this.subdivide_height = 0;
    this.subdivide_depth = 0;
  }
  __signature() { return `box|${this.size.x},${this.size.y},${this.size.z}|${this.subdivide_width},${this.subdivide_height},${this.subdivide_depth}|${this.flip_faces}`; }
  __build_arrays() {
    const a = make_surface_arrays();
    const hx = this.size.x / 2, hy = this.size.y / 2, hz = this.size.z / 2;
    const faces = [
      // normal, origen, eje U, eje V, ancho, alto, subdivisiones
      { n: new Vector3(0, 0, 1), o: new Vector3(-hx, -hy, hz), u: new Vector3(1, 0, 0), v: new Vector3(0, 1, 0), w: this.size.x, h: this.size.y, su: this.subdivide_width, sv: this.subdivide_height },
      { n: new Vector3(0, 0, -1), o: new Vector3(hx, -hy, -hz), u: new Vector3(-1, 0, 0), v: new Vector3(0, 1, 0), w: this.size.x, h: this.size.y, su: this.subdivide_width, sv: this.subdivide_height },
      { n: new Vector3(1, 0, 0), o: new Vector3(hx, -hy, hz), u: new Vector3(0, 0, -1), v: new Vector3(0, 1, 0), w: this.size.z, h: this.size.y, su: this.subdivide_depth, sv: this.subdivide_height },
      { n: new Vector3(-1, 0, 0), o: new Vector3(-hx, -hy, -hz), u: new Vector3(0, 0, 1), v: new Vector3(0, 1, 0), w: this.size.z, h: this.size.y, su: this.subdivide_depth, sv: this.subdivide_height },
      { n: new Vector3(0, 1, 0), o: new Vector3(-hx, hy, hz), u: new Vector3(1, 0, 0), v: new Vector3(0, 0, -1), w: this.size.x, h: this.size.z, su: this.subdivide_width, sv: this.subdivide_depth },
      { n: new Vector3(0, -1, 0), o: new Vector3(-hx, -hy, -hz), u: new Vector3(1, 0, 0), v: new Vector3(0, 0, 1), w: this.size.x, h: this.size.z, su: this.subdivide_width, sv: this.subdivide_depth },
    ];
    for (const f of faces) {
      const su = Math.max(0, Math.trunc(f.su)), sv = Math.max(0, Math.trunc(f.sv));
      const base = a.vertices.length;
      for (let j = 0; j <= sv; j++) {
        for (let i = 0; i <= su; i++) {
          const u = i / (su + 1), v = j / (sv + 1);
          a.vertices.push(f.o.add(f.u.mul(u * f.w)).add(f.v.mul(v * f.h)));
          a.normals.push(f.n.clone());
          a.uvs.push(new Vector2(u, v));
          a.colors.push(new Color(1, 1, 1, 1));
        }
      }
      for (let j = 0; j < sv + 1; j++) {
        for (let i = 0; i < su + 1; i++) {
          const i0 = base + j * (su + 1) + i;
          const i1 = i0 + 1, i2 = i0 + (su + 1), i3 = i2 + 1;
          if (this.flip_faces) a.indices.push(i0, i2, i1, i1, i2, i3);
          else a.indices.push(i0, i1, i2, i1, i3, i2);
        }
      }
    }
    return a;
  }
}
ClassDB.register_class(BoxMesh, {
  name: 'BoxMesh',
  base: 'PrimitiveMesh',
  category: 'Recursos 3D',
  icon: 'mesh',
  properties: [
    { name: 'size', type: 'Vector3', default: () => new Vector3(1, 1, 1) },
    { name: 'subdivide_width', type: 'int', default: 0 },
    { name: 'subdivide_height', type: 'int', default: 0 },
    { name: 'subdivide_depth', type: 'int', default: 0 },
  ],
  brief: 'Caja con subdivisiones opcionales.',
});

// ── SphereMesh ──────────────────────────────────────────────
export class SphereMesh extends PrimitiveMesh {
  constructor() {
    super();
    this.radius = 0.5;
    this.height = 1.0;
    this.radial_segments = 64;
    this.rings = 32;
    this.is_hemisphere = false;
  }
  __signature() { return `sphere|${this.radius},${this.height},${this.radial_segments},${this.rings},${this.is_hemisphere},${this.flip_faces}`; }
  __build_arrays() {
    const a = make_surface_arrays();
    const segs = Math.max(3, Math.trunc(this.radial_segments));
    const rings = Math.max(2, Math.trunc(this.rings));
    const halfH = this.height / 2;
    const phiMax = this.is_hemisphere ? Math.PI / 2 : Math.PI;
    for (let r = 0; r <= rings; r++) {
      const phi = (r / rings) * phiMax;
      const y = Math.cos(phi) * halfH;
      const rad = Math.sin(phi) * this.radius;
      for (let s = 0; s <= segs; s++) {
        const theta = (s / segs) * Math.PI * 2;
        const x = Math.cos(theta) * rad, z = Math.sin(theta) * rad;
        a.vertices.push(new Vector3(x, y, z));
        const n = new Vector3(x / (this.radius * this.radius || 1), y / (halfH * halfH || 1), z / (this.radius * this.radius || 1)).normalized();
        a.normals.push(n);
        a.uvs.push(new Vector2(s / segs, 1 - r / rings));
        a.colors.push(new Color(1, 1, 1, 1));
      }
    }
    for (let r = 0; r < rings; r++) {
      for (let s = 0; s < segs; s++) {
        const i0 = r * (segs + 1) + s, i1 = i0 + 1, i2 = i0 + segs + 1, i3 = i2 + 1;
        if (this.flip_faces) a.indices.push(i0, i1, i2, i1, i3, i2);
        else a.indices.push(i0, i2, i1, i1, i2, i3);
      }
    }
    return a;
  }
}
ClassDB.register_class(SphereMesh, {
  name: 'SphereMesh',
  base: 'PrimitiveMesh',
  category: 'Recursos 3D',
  icon: 'mesh',
  properties: [
    { name: 'radius', type: 'float', default: 0.5 },
    { name: 'height', type: 'float', default: 1.0 },
    { name: 'radial_segments', type: 'int', default: 64 },
    { name: 'rings', type: 'int', default: 32 },
    { name: 'is_hemisphere', type: 'bool', default: false },
  ],
  brief: 'Esfera (o hemisferio) UV.',
});

// ── CylinderMesh ────────────────────────────────────────────
export class CylinderMesh extends PrimitiveMesh {
  constructor() {
    super();
    this.top_radius = 0.5;
    this.bottom_radius = 0.5;
    this.height = 2.0;
    this.radial_segments = 64;
    this.rings = 0;
    this.cap_top = true;
    this.cap_bottom = true;
  }
  __signature() { return `cyl|${this.top_radius},${this.bottom_radius},${this.height},${this.radial_segments},${this.rings},${this.cap_top},${this.cap_bottom},${this.flip_faces}`; }
  __build_arrays() {
    const a = make_surface_arrays();
    const segs = Math.max(3, Math.trunc(this.radial_segments));
    const rings = Math.max(1, Math.trunc(this.rings) + 1);
    const halfH = this.height / 2;
    const slope = (this.bottom_radius - this.top_radius) / (this.height || 1);
    for (let r = 0; r <= rings; r++) {
      const t = r / rings;
      const y = -halfH + t * this.height;
      const rad = this.bottom_radius + (this.top_radius - this.bottom_radius) * t;
      for (let s = 0; s <= segs; s++) {
        const theta = (s / segs) * Math.PI * 2;
        const cx = Math.cos(theta), sz = Math.sin(theta);
        a.vertices.push(new Vector3(cx * rad, y, sz * rad));
        a.normals.push(new Vector3(cx, slope, sz).normalized());
        a.uvs.push(new Vector2(s / segs, t));
        a.colors.push(new Color(1, 1, 1, 1));
      }
    }
    for (let r = 0; r < rings; r++) {
      for (let s = 0; s < segs; s++) {
        const i0 = r * (segs + 1) + s, i1 = i0 + 1, i2 = i0 + segs + 1, i3 = i2 + 1;
        if (this.flip_faces) a.indices.push(i0, i2, i1, i1, i2, i3);
        else a.indices.push(i0, i1, i2, i1, i3, i2);
      }
    }
    const cap = (y, radius, up) => {
      if (radius <= 0) return;
      const base = a.vertices.length;
      a.vertices.push(new Vector3(0, y, 0));
      a.normals.push(new Vector3(0, up, 0));
      a.uvs.push(new Vector2(0.5, 0.5));
      a.colors.push(new Color(1, 1, 1, 1));
      for (let s = 0; s <= segs; s++) {
        const theta = (s / segs) * Math.PI * 2;
        a.vertices.push(new Vector3(Math.cos(theta) * radius, y, Math.sin(theta) * radius));
        a.normals.push(new Vector3(0, up, 0));
        a.uvs.push(new Vector2(0.5 + Math.cos(theta) * 0.5, 0.5 + Math.sin(theta) * 0.5));
        a.colors.push(new Color(1, 1, 1, 1));
      }
      for (let s = 0; s < segs; s++) {
        const i0 = base + 1 + s, i1 = i0 + 1;
        if ((up > 0) !== this.flip_faces) a.indices.push(base, i0, i1);
        else a.indices.push(base, i1, i0);
      }
    };
    if (this.cap_top) cap(halfH, this.top_radius, 1);
    if (this.cap_bottom) cap(-halfH, this.bottom_radius, -1);
    return a;
  }
}
ClassDB.register_class(CylinderMesh, {
  name: 'CylinderMesh',
  base: 'PrimitiveMesh',
  category: 'Recursos 3D',
  icon: 'mesh',
  properties: [
    { name: 'top_radius', type: 'float', default: 0.5 },
    { name: 'bottom_radius', type: 'float', default: 0.5 },
    { name: 'height', type: 'float', default: 2.0 },
    { name: 'radial_segments', type: 'int', default: 64 },
    { name: 'rings', type: 'int', default: 0 },
    { name: 'cap_top', type: 'bool', default: true },
    { name: 'cap_bottom', type: 'bool', default: true },
  ],
  brief: 'Cilindro o cono truncado.',
});

// ── CapsuleMesh ─────────────────────────────────────────────
export class CapsuleMesh extends PrimitiveMesh {
  constructor() {
    super();
    this.radius = 0.5;
    this.height = 2.0;
    this.radial_segments = 64;
    this.rings = 8;
  }
  __signature() { return `capsule|${this.radius},${this.height},${this.radial_segments},${this.rings},${this.flip_faces}`; }
  __build_arrays() {
    const a = make_surface_arrays();
    const segs = Math.max(3, Math.trunc(this.radial_segments));
    const rings = Math.max(1, Math.trunc(this.rings));
    const halfH = this.height / 2;
    const cylHalf = Math.max(0, halfH - this.radius);
    const rows = [];
    // Hemisferio superior: phi de 0 a PI/2
    for (let r = 0; r <= rings; r++) {
      const phi = (r / rings) * Math.PI / 2;
      rows.push({ y: cylHalf + Math.cos(phi) * this.radius, rad: Math.sin(phi) * this.radius, ny: Math.cos(phi) });
    }
    // Cilindro intermedio
    rows.push({ y: cylHalf, rad: this.radius, ny: 0 });
    rows.push({ y: -cylHalf, rad: this.radius, ny: 0 });
    // Hemisferio inferior
    for (let r = 1; r <= rings; r++) {
      const phi = (r / rings) * Math.PI / 2;
      rows.push({ y: -cylHalf - Math.sin(phi) * this.radius, rad: Math.cos(phi) * this.radius, ny: -Math.sin(phi) });
    }
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      for (let s = 0; s <= segs; s++) {
        const theta = (s / segs) * Math.PI * 2;
        const cx = Math.cos(theta), sz = Math.sin(theta);
        a.vertices.push(new Vector3(cx * row.rad, row.y, sz * row.rad));
        a.normals.push(new Vector3(cx * (1 - Math.abs(row.ny)), row.ny, sz * (1 - Math.abs(row.ny))).normalized());
        a.uvs.push(new Vector2(s / segs, r / (rows.length - 1)));
        a.colors.push(new Color(1, 1, 1, 1));
      }
    }
    for (let r = 0; r < rows.length - 1; r++) {
      for (let s = 0; s < segs; s++) {
        const i0 = r * (segs + 1) + s, i1 = i0 + 1, i2 = i0 + segs + 1, i3 = i2 + 1;
        if (this.flip_faces) a.indices.push(i0, i2, i1, i1, i2, i3);
        else a.indices.push(i0, i1, i2, i1, i3, i2);
      }
    }
    return a;
  }
}
ClassDB.register_class(CapsuleMesh, {
  name: 'CapsuleMesh',
  base: 'PrimitiveMesh',
  category: 'Recursos 3D',
  icon: 'mesh',
  properties: [
    { name: 'radius', type: 'float', default: 0.5 },
    { name: 'height', type: 'float', default: 2.0 },
    { name: 'radial_segments', type: 'int', default: 64 },
    { name: 'rings', type: 'int', default: 8 },
  ],
  brief: 'Cápsula formada por dos hemisferios y un cilindro.',
});

// ── TorusMesh ───────────────────────────────────────────────
export class TorusMesh extends PrimitiveMesh {
  constructor() {
    super();
    this.inner_radius = 0.5;
    this.outer_radius = 1.0;
    this.rings = 64;
    this.ring_segments = 32;
  }
  __signature() { return `torus|${this.inner_radius},${this.outer_radius},${this.rings},${this.ring_segments},${this.flip_faces}`; }
  __build_arrays() {
    const a = make_surface_arrays();
    const rings = Math.max(3, Math.trunc(this.rings));
    const segs = Math.max(3, Math.trunc(this.ring_segments));
    const major = (this.inner_radius + this.outer_radius) / 2;
    const minor = (this.outer_radius - this.inner_radius) / 2;
    for (let i = 0; i <= rings; i++) {
      const u = (i / rings) * Math.PI * 2;
      for (let j = 0; j <= segs; j++) {
        const v = (j / segs) * Math.PI * 2;
        const cx = Math.cos(u), sz = Math.sin(u);
        const r = major + Math.cos(v) * minor;
        a.vertices.push(new Vector3(cx * r, Math.sin(v) * minor, sz * r));
        a.normals.push(new Vector3(cx * Math.cos(v), Math.sin(v), sz * Math.cos(v)).normalized());
        a.uvs.push(new Vector2(i / rings, j / segs));
        a.colors.push(new Color(1, 1, 1, 1));
      }
    }
    for (let i = 0; i < rings; i++) {
      for (let j = 0; j < segs; j++) {
        const i0 = i * (segs + 1) + j, i1 = i0 + 1, i2 = i0 + segs + 1, i3 = i2 + 1;
        if (this.flip_faces) a.indices.push(i0, i2, i1, i1, i2, i3);
        else a.indices.push(i0, i1, i2, i1, i3, i2);
      }
    }
    return a;
  }
}
ClassDB.register_class(TorusMesh, {
  name: 'TorusMesh',
  base: 'PrimitiveMesh',
  category: 'Recursos 3D',
  icon: 'mesh',
  properties: [
    { name: 'inner_radius', type: 'float', default: 0.5 },
    { name: 'outer_radius', type: 'float', default: 1.0 },
    { name: 'rings', type: 'int', default: 64 },
    { name: 'ring_segments', type: 'int', default: 32 },
  ],
  brief: 'Toro con radios interior y exterior.',
});

// ── PlaneMesh ───────────────────────────────────────────────
export class PlaneMesh extends PrimitiveMesh {
  constructor() {
    super();
    this.size = new Vector2(2, 2);
    this.subdivide_width = 0;
    this.subdivide_depth = 0;
    this.center_offset = new Vector3();
    this.orientation = FACE_Y;
  }
  __signature() { return `plane|${this.size.x},${this.size.y}|${this.subdivide_width},${this.subdivide_depth}|${this.orientation}|${this.flip_faces}`; }
  __build_arrays() {
    const a = make_surface_arrays();
    const su = Math.max(0, Math.trunc(this.subdivide_width));
    const sv = Math.max(0, Math.trunc(this.subdivide_depth));
    const hw = this.size.x / 2, hh = this.size.y / 2;
    const normal = this.orientation === FACE_X ? new Vector3(1, 0, 0)
      : this.orientation === FACE_Z ? new Vector3(0, 0, 1) : new Vector3(0, 1, 0);
    for (let j = 0; j <= sv; j++) {
      for (let i = 0; i <= su; i++) {
        const u = i / (su + 1), v = j / (sv + 1);
        const x = -hw + u * this.size.x, z = -hh + v * this.size.y;
        let p;
        if (this.orientation === FACE_X) p = new Vector3(0, -z, -x);
        else if (this.orientation === FACE_Z) p = new Vector3(x, z, 0);
        else p = new Vector3(x, 0, z);
        a.vertices.push(p.add(this.center_offset));
        a.normals.push(normal.clone());
        a.uvs.push(new Vector2(u, v));
        a.colors.push(new Color(1, 1, 1, 1));
      }
    }
    for (let j = 0; j < sv + 1; j++) {
      for (let i = 0; i < su + 1; i++) {
        const i0 = j * (su + 1) + i, i1 = i0 + 1, i2 = i0 + su + 1, i3 = i2 + 1;
        if (this.flip_faces) a.indices.push(i0, i2, i1, i1, i2, i3);
        else a.indices.push(i0, i1, i2, i1, i3, i2);
      }
    }
    return a;
  }
}
ClassDB.register_class(PlaneMesh, {
  name: 'PlaneMesh',
  base: 'PrimitiveMesh',
  category: 'Recursos 3D',
  icon: 'mesh',
  properties: [
    { name: 'size', type: 'Vector2', default: () => new Vector2(2, 2) },
    { name: 'subdivide_width', type: 'int', default: 0 },
    { name: 'subdivide_depth', type: 'int', default: 0 },
    { name: 'center_offset', type: 'Vector3', default: () => new Vector3() },
    { name: 'orientation', type: 'int', default: FACE_Y },
  ],
  brief: 'Plano subdividido.',
});

// ── QuadMesh ────────────────────────────────────────────────
export class QuadMesh extends PrimitiveMesh {
  constructor() {
    super();
    this.size = new Vector2(1, 1);
    this.orientation = FACE_Z;
  }
  __signature() { return `quad|${this.size.x},${this.size.y}|${this.orientation}|${this.flip_faces}`; }
  __build_arrays() {
    const a = make_surface_arrays();
    const hw = this.size.x / 2, hh = this.size.y / 2;
    const n = this.orientation === FACE_X ? new Vector3(1, 0, 0) : this.orientation === FACE_Y ? new Vector3(0, 1, 0) : new Vector3(0, 0, 1);
    const pts = this.orientation === FACE_X
      ? [new Vector3(0, -hh, hw), new Vector3(0, -hh, -hw), new Vector3(0, hh, -hw), new Vector3(0, hh, hw)]
      : this.orientation === FACE_Y
        ? [new Vector3(-hw, 0, hh), new Vector3(hw, 0, hh), new Vector3(hw, 0, -hh), new Vector3(-hw, 0, -hh)]
        : [new Vector3(-hw, -hh, 0), new Vector3(hw, -hh, 0), new Vector3(hw, hh, 0), new Vector3(-hw, hh, 0)];
    add_quad(a, pts[0], pts[1], pts[2], pts[3], n, this.flip_faces);
    return a;
  }
}
ClassDB.register_class(QuadMesh, {
  name: 'QuadMesh',
  base: 'PrimitiveMesh',
  category: 'Recursos 3D',
  icon: 'mesh',
  properties: [
    { name: 'size', type: 'Vector2', default: () => new Vector2(1, 1) },
    { name: 'orientation', type: 'int', default: FACE_Z },
  ],
  brief: 'Cuadrado plano orientado a un eje.',
});

// ── PrismMesh ───────────────────────────────────────────────
export class PrismMesh extends PrimitiveMesh {
  constructor() {
    super();
    this.size = new Vector3(1, 1, 1);
    this.left_to_right = 0.5;
  }
  __signature() { return `prism|${this.size.x},${this.size.y},${this.size.z}|${this.left_to_right}|${this.flip_faces}`; }
  __build_arrays() {
    const a = make_surface_arrays();
    const hx = this.size.x / 2, hy = this.size.y / 2, hz = this.size.z / 2;
    const apexX = -hx + this.size.x * clamp(this.left_to_right, 0, 1);
    // Triángulo de perfil en el plano XY, extruido en Z
    const front = [new Vector3(-hx, -hy, hz), new Vector3(hx, -hy, hz), new Vector3(apexX, hy, hz)];
    const back = [new Vector3(-hx, -hy, -hz), new Vector3(hx, -hy, -hz), new Vector3(apexX, hy, -hz)];
    const nz = new Vector3(0, 0, 1), nzb = new Vector3(0, 0, -1);
    const faceNormal = (p0, p1, p2) => p1.sub(p0).cross(p2.sub(p0)).normalized();
    add_triangle(a, front[0], front[1], front[2], nz, this.flip_faces);
    add_triangle(a, back[0], back[2], back[1], nzb, this.flip_faces);
    // Caras laterales: base, izquierda y derecha
    const quads = [
      [front[0], back[0], back[1], front[1]],
      [front[1], back[1], back[2], front[2]],
      [front[2], back[2], back[0], front[0]],
    ];
    for (const q of quads) {
      const n = faceNormal(q[0], q[1], q[2]);
      add_quad(a, q[0], q[1], q[2], q[3], n, !this.flip_faces);
    }
    return a;
  }
}
ClassDB.register_class(PrismMesh, {
  name: 'PrismMesh',
  base: 'PrimitiveMesh',
  category: 'Recursos 3D',
  icon: 'mesh',
  properties: [
    { name: 'size', type: 'Vector3', default: () => new Vector3(1, 1, 1) },
    { name: 'left_to_right', type: 'float', default: 0.5 },
  ],
  brief: 'Prisma triangular extruido.',
});

// ── TextMesh ────────────────────────────────────────────────
export class TextMesh extends PrimitiveMesh {
  constructor() {
    super();
    this.text = '';
    this.font = null;
    this.font_size = 16;
    this.pixel_size = 0.01;
    this.depth = 0.05;
    this.curve_step = 0.5;
    this.width = 500;
    this.horizontal_alignment = 1;
    this.vertical_alignment = 1;
    this.line_spacing = 0;
    this.offset = new Vector3();
  }
  __signature() { return `text|${this.text}|${this.font_size}|${this.pixel_size}|${this.depth}|${this.width}|${this.horizontal_alignment}`; }

  /** Genera una caja por carácter (suficiente para previsualización y colisiones). */
  __build_arrays() {
    const a = make_surface_arrays();
    const scale = this.pixel_size;
    const font = this.font;
    const lines = String(this.text).split('\n');
    const lineH = (font ? font.get_height(this.font_size) : this.font_size * 1.2);
    const totalH = lineH * lines.length;
    let y0 = this.vertical_alignment === 1 ? totalH / 2 : this.vertical_alignment === 2 ? 0 : totalH;
    y0 += this.offset.y / scale;
    const depth = this.depth / scale;
    for (const line of lines) {
      const lineW = font ? font.get_string_size(line, 0, -1, this.font_size).x : line.length * this.font_size * 0.6;
      let x = this.horizontal_alignment === 1 ? -lineW / 2 : this.horizontal_alignment === 2 ? -lineW : 0;
      x += this.offset.x / scale;
      for (const ch of line) {
        const w = font ? font.get_string_size(ch, 0, -1, this.font_size).x : this.font_size * 0.6;
        const adv = font ? font.get_string_size(ch, 0, -1, this.font_size).x : w;
        if (ch !== ' ') {
          const box = (cx, cy, cz, sx, sy, sz) => {
            const hx2 = sx / 2, hy2 = sy / 2, hz2 = sz / 2;
            const p = (dx, dy, dz) => new Vector3((cx + dx * hx2) * scale, (cy + dy * hy2) * scale, (cz + dz * hz2) * scale);
            add_quad(a, p(-1, -1, 1), p(1, -1, 1), p(1, 1, 1), p(-1, 1, 1), new Vector3(0, 0, 1), this.flip_faces);
            add_quad(a, p(1, -1, -1), p(-1, -1, -1), p(-1, 1, -1), p(1, 1, -1), new Vector3(0, 0, -1), this.flip_faces);
            add_quad(a, p(-1, -1, -1), p(-1, -1, 1), p(-1, 1, 1), p(-1, 1, -1), new Vector3(-1, 0, 0), this.flip_faces);
            add_quad(a, p(1, -1, 1), p(1, -1, -1), p(1, 1, -1), p(1, 1, 1), new Vector3(1, 0, 0), this.flip_faces);
            add_quad(a, p(-1, 1, 1), p(1, 1, 1), p(1, 1, -1), p(-1, 1, -1), new Vector3(0, 1, 0), this.flip_faces);
            add_quad(a, p(-1, -1, -1), p(1, -1, -1), p(1, -1, 1), p(-1, -1, 1), new Vector3(0, -1, 0), this.flip_faces);
          };
          box(x + w / 2, y0 - lineH / 2, depth / 2, w * 0.8, lineH * 0.7, depth);
        }
        x += adv;
      }
      y0 -= lineH + this.line_spacing;
    }
    return a;
  }
}
ClassDB.register_class(TextMesh, {
  name: 'TextMesh',
  base: 'PrimitiveMesh',
  category: 'Recursos 3D',
  icon: 'mesh',
  properties: [
    { name: 'text', type: 'String', default: '' },
    { name: 'font', type: 'Resource', default: null },
    { name: 'font_size', type: 'int', default: 16 },
    { name: 'pixel_size', type: 'float', default: 0.01 },
    { name: 'depth', type: 'float', default: 0.05 },
    { name: 'curve_step', type: 'float', default: 0.5 },
    { name: 'width', type: 'float', default: 500 },
    { name: 'horizontal_alignment', type: 'int', default: 1 },
    { name: 'vertical_alignment', type: 'int', default: 1 },
    { name: 'line_spacing', type: 'float', default: 0 },
    { name: 'offset', type: 'Vector3', default: () => new Vector3() },
  ],
  brief: 'Texto 3D extruido a partir de una fuente.',
});

// ═══════════════════════════════════════════════════════════
// ARRAYMESH
// ═══════════════════════════════════════════════════════════

export class ArrayMesh extends Mesh {
  constructor() {
    super();
    /** @type {{arrays: object, material: any, name: string, primitive: number}[]} */
    this.__surfaces = [];
    this.blend_shape_mode = 1;
    this.__aabb = null;
  }

  add_surface_from_arrays(primitive, arrays, blend_shapes = [], lods = {}, flags = 0) {
    const a = {
      vertices: (arrays.vertices || []).map(v => v instanceof Vector3 ? v.clone() : new Vector3(v[0], v[1], v[2])),
      normals: (arrays.normals || []).map(v => v instanceof Vector3 ? v.clone() : new Vector3(v[0], v[1], v[2])),
      tangents: (arrays.tangents || []).slice(),
      colors: (arrays.colors || []).map(c => c instanceof Color ? c.clone() : new Color(c.r ?? 1, c.g ?? 1, c.b ?? 1, c.a ?? 1)),
      uvs: (arrays.uvs || []).map(v => v instanceof Vector2 ? v.clone() : new Vector2(v[0], v[1])),
      uvs2: (arrays.uvs2 || []).map(v => v instanceof Vector2 ? v.clone() : new Vector2(v[0], v[1])),
      indices: Array.from(arrays.indices || []),
      bones: (arrays.bones || []).slice(),
      weights: (arrays.weights || []).slice(),
    };
    if (a.normals.length !== a.vertices.length) this.__recompute_normals(a);
    this.__surfaces.push({ arrays: a, material: null, name: '', primitive, lods: {} });
    this.__aabb = null;
    this.__invalidate();
    return this.__surfaces.length - 1;
  }

  __recompute_normals(a) {
    a.normals = a.vertices.map(() => new Vector3());
    for (let i = 0; i + 2 < a.indices.length; i += 3) {
      const i0 = a.indices[i], i1 = a.indices[i + 1], i2 = a.indices[i + 2];
      const p0 = a.vertices[i0], p1 = a.vertices[i1], p2 = a.vertices[i2];
      if (!p0 || !p1 || !p2) continue;
      const n = p1.sub(p0).cross(p2.sub(p0));
      for (const idx of [i0, i1, i2]) a.normals[idx] = a.normals[idx].add(n);
    }
    for (let i = 0; i < a.normals.length; i++) a.normals[i] = a.normals[i].normalized();
  }

  clear_surfaces() { this.__surfaces = []; this.__aabb = null; this.__invalidate(); }
  get_surface_count() { return this.__surfaces.length; }
  surface_remove(surf_idx) {
    if (surf_idx < 0 || surf_idx >= this.__surfaces.length) return;
    this.__surfaces.splice(surf_idx, 1);
    this.__aabb = null;
    this.__invalidate();
  }
  surface_get_arrays(surf_idx) {
    const s = this.__surfaces[surf_idx];
    if (!s) return null;
    return {
      vertices: s.arrays.vertices.map(v => v.clone()),
      normals: s.arrays.normals.map(v => v.clone()),
      tangents: s.arrays.tangents.slice(),
      colors: s.arrays.colors.map(c => c.clone()),
      uvs: s.arrays.uvs.map(v => v.clone()),
      uvs2: s.arrays.uvs2.map(v => v.clone()),
      indices: s.arrays.indices.slice(),
    };
  }
  surface_get_material(surf_idx) { return this.__surfaces[surf_idx]?.material || null; }
  surface_set_material(surf_idx, material) {
    const s = this.__surfaces[surf_idx];
    if (!s) return;
    s.material = material;
    this.__invalidate();
  }
  surface_set_name(surf_idx, name) { const s = this.__surfaces[surf_idx]; if (s) s.name = String(name); }
  surface_get_name(surf_idx) { return this.__surfaces[surf_idx]?.name || ''; }
  surface_get_array_len(surf_idx) { return this.__surfaces[surf_idx]?.arrays.vertices.length || 0; }
  surface_get_array_index_len(surf_idx) { return this.__surfaces[surf_idx]?.arrays.indices.length || 0; }
  surface_get_format(surf_idx) { return 0; }
  surface_get_primitive_type(surf_idx) { return this.__surfaces[surf_idx]?.primitive ?? PRIMITIVE_TRIANGLES; }
  surface_update_vertex_region(surf_idx, offset, data) {}
  surface_update_index_region(surf_idx, offset, data) {}
  surface_set_blend_shape_arrays(surf_idx, shape_idx, arrays) {}

  get_mesh_arrays() { return this.surface_get_arrays(0); }
  get_aabb() {
    if (this.__aabb) return this.__aabb;
    let box = null;
    for (const s of this.__surfaces) {
      const b = compute_aabb(s.arrays.vertices);
      box = box ? box.merge(b) : b;
    }
    this.__aabb = box || new AABB(new Vector3(), new Vector3());
    return this.__aabb;
  }
  get_faces() {
    const out = [];
    for (const s of this.__surfaces) {
      for (let i = 0; i + 2 < s.arrays.indices.length; i += 3) {
        out.push([s.arrays.vertices[s.arrays.indices[i]], s.arrays.vertices[s.arrays.indices[i + 1]], s.arrays.vertices[s.arrays.indices[i + 2]]]);
      }
    }
    return out;
  }
}

ClassDB.register_class(ArrayMesh, {
  name: 'ArrayMesh',
  base: 'Mesh',
  category: 'Recursos 3D',
  icon: 'mesh',
  properties: [
    { name: 'blend_shape_mode', type: 'int', default: 1 },
  ],
  brief: 'Malla construida desde arreglos de vértices e índices.',
});

// ═══════════════════════════════════════════════════════════
// IMMEDIATEMESH
// ═══════════════════════════════════════════════════════════

export class ImmediateMesh extends Mesh {
  constructor() {
    super();
    this.__surfaces = [];
    this.__active = null;
  }

  surface_begin(primitive, material = null) {
    if (this.__active) this.surface_end();
    this.__active = { primitive, material, arrays: make_surface_arrays(), current: { color: new Color(1, 1, 1, 1), normal: new Vector3(0, 0, 1), uv: new Vector2(), uv2: new Vector2(), tangent: null } };
  }

  surface_set_color(color) { if (this.__active) this.__active.current.color = color.clone(); }
  surface_set_normal(normal) { if (this.__active) this.__active.current.normal = normal.clone(); }
  surface_set_uv(uv) { if (this.__active) this.__active.current.uv = uv.clone(); }
  surface_set_uv2(uv2) { if (this.__active) this.__active.current.uv2 = uv2.clone(); }
  surface_set_tangent(tangent) { if (this.__active) this.__active.current.tangent = tangent; }

  surface_add_vertex(vertex) {
    if (!this.__active) return;
    const a = this.__active.arrays;
    const c = this.__active.current;
    a.vertices.push(vertex.clone());
    a.normals.push(c.normal.clone());
    a.uvs.push(c.uv.clone());
    a.uvs2.push(c.uv2.clone());
    a.colors.push(c.color.clone());
    if (c.tangent) a.tangents.push(c.tangent.clone ? c.tangent.clone() : c.tangent);
  }
  surface_add_vertex_2d(vertex) { this.surface_add_vertex(new Vector3(vertex.x, vertex.y, 0)); }

  surface_end() {
    if (!this.__active) return;
    const a = this.__active.arrays;
    // Triángulos sin índices: se generan secuencialmente
    if (this.__active.primitive === PRIMITIVE_TRIANGLES) {
      a.indices = a.vertices.map((_, i) => i);
    }
    this.__surfaces.push(this.__active);
    this.__active = null;
    this.__invalidate();
  }

  surface_get_arrays(surf_idx) {
    const s = this.__surfaces[surf_idx];
    if (!s) return null;
    return {
      vertices: s.arrays.vertices.map(v => v.clone()),
      normals: s.arrays.normals.map(v => v.clone()),
      tangents: s.arrays.tangents.slice(),
      colors: s.arrays.colors.map(c => c.clone()),
      uvs: s.arrays.uvs.map(v => v.clone()),
      uvs2: s.arrays.uvs2.map(v => v.clone()),
      indices: s.arrays.indices.slice(),
    };
  }
  surface_get_material(surf_idx) { return this.__surfaces[surf_idx]?.material || null; }
  surface_set_material(surf_idx, material) { const s = this.__surfaces[surf_idx]; if (s) { s.material = material; this.__invalidate(); } }
  surface_get_primitive_type(surf_idx) { return this.__surfaces[surf_idx]?.primitive ?? PRIMITIVE_TRIANGLES; }
  get_surface_count() { return this.__surfaces.length; }
  clear_surfaces() { this.__surfaces = []; this.__active = null; this.__invalidate(); }
  get_mesh_arrays() { return this.surface_get_arrays(0); }
}

ClassDB.register_class(ImmediateMesh, {
  name: 'ImmediateMesh',
  base: 'Mesh',
  category: 'Recursos 3D',
  icon: 'mesh',
  properties: [],
  brief: 'Malla construida vértice a vértice en tiempo de ejecución.',
});

// ═══════════════════════════════════════════════════════════
// SURFACETOOL
// ═══════════════════════════════════════════════════════════

export class SurfaceTool extends Resource {
  constructor() {
    super();
    this.__primitive = PRIMITIVE_TRIANGLES;
    this.__vertices = [];
    this.__indices = [];
    this.__current = { color: new Color(1, 1, 1, 1), normal: new Vector3(0, 0, 1), uv: new Vector2(), uv2: new Vector2(), tangent: null };
    this.__material = null;
    this.__started = false;
  }

  begin(primitive) { this.__primitive = primitive; this.__vertices = []; this.__indices = []; this.__started = true; }
  clear() { this.__vertices = []; this.__indices = []; this.__started = false; }
  set_material(material) { this.__material = material; }
  set_color(color) { this.__current.color = color.clone(); }
  set_normal(normal) { this.__current.normal = normal.clone(); }
  set_uv(uv) { this.__current.uv = uv.clone(); }
  set_uv2(uv2) { this.__current.uv2 = uv2.clone(); }
  set_tangent(tangent) { this.__current.tangent = tangent; }

  add_vertex(vertex) {
    this.__vertices.push({
      position: vertex.clone(),
      normal: this.__current.normal.clone(),
      color: this.__current.color.clone(),
      uv: this.__current.uv.clone(),
      uv2: this.__current.uv2.clone(),
    });
  }
  add_index(index) { this.__indices.push(Math.trunc(index)); }
  index() { this.__indices.push(this.__vertices.length - 1); }

  /** Convierte índices en vértices duplicados (formato no indexado). */
  deindex() {
    if (this.__indices.length === 0) return;
    const newVerts = this.__indices.map(i => this.__vertices[i]).filter(Boolean);
    this.__vertices = newVerts;
    this.__indices = [];
  }

  /** Genera normales suaves a partir de las caras. */
  generate_normals(flip = false) {
    const normals = this.__vertices.map(() => new Vector3());
    const idx = this.__indices.length ? this.__indices : this.__vertices.map((_, i) => i);
    for (let i = 0; i + 2 < idx.length; i += 3) {
      const p0 = this.__vertices[idx[i]]?.position, p1 = this.__vertices[idx[i + 1]]?.position, p2 = this.__vertices[idx[i + 2]]?.position;
      if (!p0 || !p1 || !p2) continue;
      let n = p1.sub(p0).cross(p2.sub(p0));
      if (flip) n = n.mul(-1);
      for (const k of [idx[i], idx[i + 1], idx[i + 2]]) normals[k] = normals[k].add(n);
    }
    for (let i = 0; i < this.__vertices.length; i++) this.__vertices[i].normal = normals[i].normalized();
  }

  /** Calcula tangentes ortogonales a la normal usando las UV. */
  generate_tangents() {
    for (const v of this.__vertices) {
      const n = v.normal;
      const t = Math.abs(n.y) < 0.99 ? new Vector3(0, 1, 0).cross(n) : new Vector3(1, 0, 0).cross(n);
      v.tangent = t.normalized();
    }
  }

  /** Empaqueta el contenido en un ArrayMesh (o lo añade a uno existente). */
  commit(existing = null, flags = 0) {
    const arrays = make_surface_arrays();
    for (const v of this.__vertices) {
      arrays.vertices.push(v.position.clone());
      arrays.normals.push(v.normal.clone());
      arrays.uvs.push(v.uv.clone());
      arrays.uvs2.push(v.uv2.clone());
      arrays.colors.push(v.color.clone());
      if (v.tangent) arrays.tangents.push(v.tangent);
    }
    arrays.indices = this.__indices.length ? this.__indices.slice() : this.__vertices.map((_, i) => i);
    const mesh = existing instanceof ArrayMesh ? existing : new ArrayMesh();
    mesh.add_surface_from_arrays(this.__primitive, arrays);
    if (this.__material) mesh.surface_set_material(mesh.get_surface_count() - 1, this.__material);
    return mesh;
  }

  get_custom_format(index) { return null; }
  set_custom_format(index, format) {}
  add_smooth_group(smooth) {}
  optimize_indices_for_cache() {}
  generate_lod(nd_threshold, target_index_count) { return this.commit(); }
}

ClassDB.register_class(SurfaceTool, {
  name: 'SurfaceTool',
  base: 'Resource',
  category: 'Recursos 3D',
  icon: 'mesh',
  properties: [],
  brief: 'Constructor incremental de superficies de malla.',
});

/** Crea un ArrayMesh a partir de vértices e índices simples (utilidad interna). */
export function mesh_from_triangles(vertices, indices, normals = []) {
  const mesh = new ArrayMesh();
  mesh.add_surface_from_arrays(PRIMITIVE_TRIANGLES, { vertices, indices, normals });
  return mesh;
}
