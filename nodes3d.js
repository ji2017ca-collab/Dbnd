/**
 * nodes3d.js — Nodos 3D del motor Godot4Web (reimplementación web de Godot 4).
 *
 * Contiene la jerarquía de nodos 3D que consume `engine/render/renderer3d.js`:
 * instancias visuales y mallas, cámaras, luces, entorno, etiquetas, sprites,
 * marcadores, rutas y seguidores de ruta, y sistemas de partículas.
 *
 * Decisiones de diseño relevantes:
 *  - Ningún módulo toca el DOM al importarse: las etiquetas 3D y sprites solo
 *    crean canvas/dom cuando el renderizador los materializa (y lo hace él).
 *  - Las transformadas se guardan como en Godot (`position`, `rotation` en
 *    radianes y `scale`); `Node3D.get_transform()` usa `Basis.from_euler`.
 *  - Se exportan utilidades puras (`basis_to_euler`, `euler_to_basis`) porque
 *    `Basis.get_euler()` del núcleo no es la inversa exacta de
 *    `Basis.from_euler()`; el renderizador necesita una extracción coherente
 *    para escribir la rotación del gizmo.
 *  - Los recursos de malla/entorno incluidos aquí son de RESPALDO: solo se
 *    registran en ClassDB si el módulo de recursos (engine/resources) no los ha
 *    definido todavía. Así se evita pisar la implementación "oficial".
 *
 * Convención de planos del renderizador (igual que Three.js):
 *   X derecha, Y arriba, Z hacia el observador. Una cámara/objeto "mira"
 *   hacia su -Z local, que es exactamente la convención de Godot.
 */
import { Node, Node3D } from '../core/node.js';
import { ClassDB } from '../core/class_db.js';
import { Resource, push_warning } from '../core/object.js';
import {
  Vector2, Vector3, Vector2i, Vector3i, Color, Transform3D, Basis, Quaternion, AABB, Plane,
  deg_to_rad, rad_to_deg, clamp, lerp, posmod, TAU, is_equal_approx, smoothstep,
} from '../core/variant.js';

// ═══════════════════════════════════════════════════════════
// Utilidades internas (puras, sin estado global)
// ═══════════════════════════════════════════════════════════

/** Normaliza cualquier valor a Vector3 (copia defensiva). */
export function to_vector3(v, def = null) {
  if (v instanceof Vector3) return v.clone();
  if (v && typeof v === 'object') return new Vector3(v.x || 0, v.y || 0, v.z || 0);
  return def ? def.clone() : new Vector3();
}

/** Convierte un Vector3 del motor a un objeto plano {x,y,z} (sin copias profundas). */
export function v3_to_plain(v) {
  return { x: v ? v.x : 0, y: v ? v.y : 0, z: v ? v.z : 0 };
}

/** Color del motor a partir de cualquier valor razonable. */
export function to_color(c, def = new Color(1, 1, 1, 1)) {
  if (c instanceof Color) return c.clone();
  if (typeof c === 'string') return Color.from_string(c, def);
  if (c && typeof c === 'object') return new Color(c.r ?? 0, c.g ?? 0, c.b ?? 0, c.a ?? 1);
  return def.clone();
}

/**
 * Extrae los ángulos de Euler (radianes) de una Basis, siendo la inversa exacta
 * de `Basis.from_euler` (que compone R = Rz · Ry · Rx, equivalente al orden
 * "ZYX" intrínseco de Three.js). El núcleo del motor tiene su propio
 * `get_euler()` pero no es inverso del constructor, así que no lo usamos aquí.
 */
export function basis_to_euler(b) {
  // La primera columna de la Basis es (cy·cz, cy·sz, −sy).
  const sy = clamp(-b.x.z, -1, 1);
  const y = Math.asin(sy);
  if (Math.abs(sy) < 0.9999999) {
    return new Vector3(Math.atan2(b.y.z, b.z.z), y, Math.atan2(b.x.y, b.x.x));
  }
  // Bloqueo de cardán: solo X y Z están indeterminados por separado.
  return new Vector3(Math.atan2(-b.z.y, b.y.y), y, 0);
}

/** Basis a partir de ángulos de Euler en radianes (misma convención que Node3D). */
export function euler_to_basis(e) {
  return new Basis().from_euler(e instanceof Vector3 ? e : new Vector3(e?.x || 0, e?.y || 0, e?.z || 0));
}

/** Quaternion del motor -> ángulos de Euler coherentes con Node3D. */
export function quaternion_to_euler(q) {
  // Construimos la matriz a mano para no depender de `new Basis(Quaternion)`
  // (el constructor del núcleo aplica la transposición y no coincide).
  const { x, y, z, w } = q;
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;
  const b = new Basis(
    new Vector3(1 - 2 * (yy + zz), 2 * (xy + wz), 2 * (xz - wy)),
    new Vector3(2 * (xy - wz), 1 - 2 * (xx + zz), 2 * (yz + wx)),
    new Vector3(2 * (xz + wy), 2 * (yz - wx), 1 - 2 * (xx + yy)));
  return basis_to_euler(b);
}

/** Transforma un AABB local por una transformada global y devuelve su AABB. */
export function transform_aabb(aabb, xform) {
  const p = aabb.position, s = aabb.size;
  let mn = null, mx = null;
  for (let i = 0; i < 8; i++) {
    const corner = new Vector3(
      p.x + (i & 1 ? s.x : 0),
      p.y + (i & 2 ? s.y : 0),
      p.z + (i & 4 ? s.z : 0));
    const w = xform.xform(corner);
    if (!mn) { mn = w.clone(); mx = w.clone(); }
    else {
      mn.x = Math.min(mn.x, w.x); mn.y = Math.min(mn.y, w.y); mn.z = Math.min(mn.z, w.z);
      mx.x = Math.max(mx.x, w.x); mx.y = Math.max(mx.y, w.y); mx.z = Math.max(mx.z, w.z);
    }
  }
  return new AABB(mn, mx.sub(mn));
}

/** Eje de billboard a partir del enumerado de Godot (0 desactivado, 1 activo, 2 solo Y). */
export function billboard_axis_name(mode) {
  return mode === 1 ? 'full' : (mode === 2 ? 'y' : 'none');
}

/** Punto de una curva de Bézier cúbica (para Curve3D). */
function cubic_bezier_vec3(p0, p1, p2, p3, t) {
  const u = 1 - t;
  const u2 = u * u, t2 = t * t;
  return p0.mul(u2 * u)
    .add(p1.mul(3 * u2 * t))
    .add(p2.mul(3 * u * t2))
    .add(p3.mul(t2 * t));
}

/** Derivada de una curva de Bézier cúbica (para tangentes). */
function cubic_bezier_tangent(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return p1.sub(p0).mul(3 * u * u)
    .add(p2.sub(p1).mul(6 * u * t))
    .add(p3.sub(p2).mul(3 * t * t));
}

// ═══════════════════════════════════════════════════════════
// VISUALINSTANCE3D — base de todo lo visible en el mundo 3D
// ═══════════════════════════════════════════════════════════
export class VisualInstance3D extends Node3D {
  constructor() {
    super();
    this.layers = 1;                 // máscara de capas de renderizado (20 bits)
    this.sorting_offset = 0;         // sesgo de orden de dibujado
    this.sorting_use_aabb_center = true;
    this.__base_aabb = null;         // AABB local opcional fijado con set_base()
  }

  /** Fija manualmente el AABB local usado por el frustum culling y el editor. */
  set_base(aabb) {
    this.__base_aabb = aabb instanceof AABB ? aabb.clone() : null;
  }

  get_base() { return this.get_aabb(); }

  /** En Godot devuelve un RID; aquí el propio nodo hace de identificador. */
  get_instance() { return this; }

  set_layer_mask(mask) { this.layers = (mask | 0) >>> 0; }
  get_layer_mask() { return this.layers; }

  set_layer_mask_value(layer_number, value) {
    if (layer_number < 1 || layer_number > 20) return;
    const bit = 1 << (layer_number - 1);
    if (value) this.layers |= bit;
    else this.layers &= ~bit;
  }
  get_layer_mask_value(layer_number) {
    if (layer_number < 1 || layer_number > 20) return false;
    return (this.layers & (1 << (layer_number - 1))) !== 0;
  }

  /** AABB local del recurso visual; las subclases lo sobreescriben. */
  get_aabb() {
    if (this.__base_aabb) return this.__base_aabb.clone();
    return new AABB(new Vector3(-0.5, -0.5, -0.5), new Vector3(1, 1, 1));
  }

  /** AABB en coordenadas globales (útil para focus_on() y culling manual). */
  get_global_aabb() {
    return transform_aabb(this.get_aabb(), this.get_global_transform());
  }

  /** Centro global del AABB (el editor lo usa para encuadrar). */
  get_global_aabb_center() {
    return this.get_global_aabb().get_center();
  }
}

ClassDB.register_class(VisualInstance3D, {
  name: 'VisualInstance3D',
  base: 'Node3D',
  category: 'Nodos 3D',
  icon: 'visual',
  abstract: true,
  properties: [
    { name: 'layers', type: 'int', default: 1, hint: 'Capas de renderizado' },
    { name: 'sorting_offset', type: 'float', default: 0 },
    { name: 'sorting_use_aabb_center', type: 'bool', default: true },
  ],
  brief: 'Nodo 3D visible: define capas y un volumen para el culling.',
});

// ═══════════════════════════════════════════════════════════
// GEOMETRYINSTANCE3D — geometría con materiales y sombras
// ═══════════════════════════════════════════════════════════
export const SHADOW_CASTING_SETTING_OFF = 0;
export const SHADOW_CASTING_SETTING_ON = 1;
export const SHADOW_CASTING_SETTING_DOUBLE_SIDED = 2;
export const SHADOW_CASTING_SETTING_SHADOWS_ONLY = 3;

export class GeometryInstance3D extends VisualInstance3D {
  constructor() {
    super();
    this.material_override = null;
    this.material_overlay = null;
    this.transparency = 0.0;
    this.cast_shadow = SHADOW_CASTING_SETTING_ON;
    this.extra_cull_margin = 0.0;
    this.custom_aabb = null;
    this.lightmap_scale = 1.0;
    this.gi_mode = 1;
    this.ignore_occlusion_culling = false;
    this.lod_bias = 1.0;
    this.__instance_shader_parameters = new Map();
  }

  set_material_override(material) { this.material_override = material || null; }
  get_material_override() { return this.material_override; }
  set_material_overlay(material) { this.material_overlay = material || null; }
  get_material_overlay() { return this.material_overlay; }

  set_instance_shader_parameter(name, value) {
    this.__instance_shader_parameters.set(String(name), value);
  }
  get_instance_shader_parameter(name) {
    return this.__instance_shader_parameters.has(String(name))
      ? this.__instance_shader_parameters.get(String(name)) : null;
  }

  set_custom_aabb(aabb) { this.custom_aabb = aabb instanceof AABB ? aabb.clone() : null; }
  get_custom_aabb() { return this.custom_aabb ? this.custom_aabb.clone() : null; }

  get_aabb() {
    if (this.custom_aabb) return this.custom_aabb.clone();
    return super.get_aabb();
  }
}

ClassDB.register_class(GeometryInstance3D, {
  name: 'GeometryInstance3D',
  base: 'VisualInstance3D',
  category: 'Nodos 3D',
  icon: 'mesh',
  abstract: true,
  properties: [
    { name: 'material_override', type: 'Material', default: null },
    { name: 'material_overlay', type: 'Material', default: null },
    { name: 'transparency', type: 'float', default: 0.0, hint: '0-1' },
    { name: 'cast_shadow', type: 'int', default: 1, hint: 'Sombras' },
    { name: 'extra_cull_margin', type: 'float', default: 0.0 },
    { name: 'custom_aabb', type: 'AABB', default: null },
    { name: 'lightmap_scale', type: 'int', default: 1 },
    { name: 'gi_mode', type: 'int', default: 1 },
    { name: 'ignore_occlusion_culling', type: 'bool', default: false },
    { name: 'lod_bias', type: 'float', default: 1.0 },
  ],
  brief: 'Instancia de geometría: material, sombras y parámetros por instancia.',
});

// ═══════════════════════════════════════════════════════════
// MESHINSTANCE3D — malla en la escena
// ═══════════════════════════════════════════════════════════
export class MeshInstance3D extends GeometryInstance3D {
  constructor() {
    super();
    this.mesh = null;
    // No se implementa skinning (skeleton) en esta versión del motor.
    this.skin = null;
    this.__surface_overrides = [];
  }

  set_mesh(mesh) {
    if (mesh === this.mesh) return;
    this.mesh = mesh || null;
    this.__surface_overrides = [];
    this.__mark_dirty?.();
    this.emit_signal('mesh_changed');
  }
  get_mesh() { return this.mesh; }

  get_surface_override_material_count() {
    if (this.__surface_overrides.length) return this.__surface_overrides.length;
    const m = this.mesh;
    if (m && typeof m.get_surface_count === 'function') return m.get_surface_count();
    return this.mesh ? 1 : 0;
  }

  set_surface_override_material(surface, material) {
    while (this.__surface_overrides.length <= surface) this.__surface_overrides.push(null);
    this.__surface_overrides[surface] = material || null;
  }
  get_surface_override_material(surface) {
    return this.__surface_overrides[surface] || null;
  }

  /** Material efectivamente usado para una superficie (override > malla). */
  get_active_material(surface) {
    if (this.material_override) return this.material_override;
    const ov = this.get_surface_override_material(surface);
    if (ov) return ov;
    const m = this.mesh;
    if (m && typeof m.surface_get_material === 'function') return m.surface_get_material(surface);
    if (m && m.material) return m.material;
    return null;
  }

  get_aabb() {
    if (this.custom_aabb) return this.custom_aabb.clone();
    const m = this.mesh;
    if (m && typeof m.get_aabb === 'function') return m.get_aabb();
    return super.get_aabb();
  }

  // Las colisiones se generan en el sistema de física; aquí son no-ops seguros
  // para que un script GDScript pueda llamarlas sin romper.
  create_trimesh_collision() { return null; }
  create_convex_collision(clean = true, simplify = false) { return null; }
  create_multiple_convex_collisions() { return null; }
  create_debug_tangents() { return null; }
}

ClassDB.register_class(MeshInstance3D, {
  name: 'MeshInstance3D',
  base: 'GeometryInstance3D',
  category: 'Nodos 3D',
  icon: 'mesh',
  properties: [
    { name: 'mesh', type: 'Mesh', default: null },
    { name: 'skin', type: 'Skin', default: null },
  ],
  signals: ['mesh_changed'],
  brief: 'Instancia una malla (ArrayMesh, PrimitiveMesh…) en el mundo 3D.',
});

// ═══════════════════════════════════════════════════════════
// RECURSOS DE MALLA DE RESPALDO
//
// El módulo `engine/resources/*` es el propietario "oficial" de Mesh,
// ArrayMesh, PrimitiveMesh, Environment, Curve3D y MultiMesh. Para que este
// archivo (y las pruebas headless) funcione de forma autónoma, se incluyen
// implementaciones mínimas que SOLO se registran si nadie las ha definido.
// El renderizador consume ambas por duck-typing, así que no hay acoplamiento.
// ═══════════════════════════════════════════════════════════

/** Registra una clase solo si no existe todavía en ClassDB. */
function register_fallback(cls, opts) {
  const name = opts.name || cls.__class || cls.name;
  if (ClassDB.class_exists(name)) return false;
  ClassDB.register_class(cls, opts);
  return true;
}

/** Tipos de primitiva de ArrayMesh (igual que Mesh.PrimitiveType de Godot). */
export const PRIMITIVE_POINTS = 0;
export const PRIMITIVE_LINES = 1;
export const PRIMITIVE_LINE_STRIP = 2;
export const PRIMITIVE_TRIANGLES = 3;
export const PRIMITIVE_TRIANGLE_STRIP = 4;

/** Nombres de array de superficies admitidos por add_surface_from_arrays. */
export const ARRAY_VERTEX = 0;
export const ARRAY_NORMAL = 1;
export const ARRAY_TANGENT = 2;
export const ARRAY_COLOR = 3;
export const ARRAY_TEX_UV = 4;
export const ARRAY_TEX_UV2 = 5;
export const ARRAY_INDEX = 12;

export class Mesh extends Resource {
  constructor() {
    super();
    this.__surface_count = 0;
  }
  get_surface_count() { return this.__surface_count; }
  surface_get_material(_surface) { return null; }
  surface_set_material(_surface, _material) {}
  get_aabb() { return new AABB(new Vector3(-0.5, -0.5, -0.5), new Vector3(1, 1, 1)); }
  create_trimesh_shape() { return null; }
  create_convex_shape(_clean = true, _simplify = false) { return null; }
}
register_fallback(Mesh, {
  name: 'Mesh',
  base: 'Resource',
  category: 'Recursos 3D',
  icon: 'mesh',
  abstract: true,
  properties: [],
  brief: 'Recurso de geometría base.',
});

/**
 * PrimitiveMesh — mallas paramétricas. Cada subclase expone `__primitive_type`
 * (nombre estable) y `__params()` (parámetros para cachear la geometría).
 */
export class PrimitiveMesh extends Mesh {
  constructor() {
    super();
    this.__surface_count = 1;
    this.material = null;
    this.custom_aabb = null;
    this.flip_faces = false;
    this.add_uv2 = false;
  }
  surface_get_material(_surface) { return this.material; }
  surface_set_material(_surface, material) { this.material = material || null; }
  get_aabb() { return new AABB(new Vector3(-0.5, -0.5, -0.5), new Vector3(1, 1, 1)); }
  __params() { return {}; }
  /** Clave de caché: identifica la geometría por tipo y parámetros. */
  __geometry_key() { return this.get_class() + JSON.stringify(this.__params()); }
}
register_fallback(PrimitiveMesh, {
  name: 'PrimitiveMesh',
  base: 'Mesh',
  category: 'Recursos 3D',
  icon: 'mesh',
  abstract: true,
  properties: [
    { name: 'material', type: 'Material', default: null },
    { name: 'flip_faces', type: 'bool', default: false },
    { name: 'add_uv2', type: 'bool', default: false },
    { name: 'custom_aabb', type: 'AABB', default: null },
  ],
  brief: 'Base de las mallas primitivas (caja, esfera, cilindro…).',
});

export class BoxMesh extends PrimitiveMesh {
  constructor() {
    super();
    this.size = new Vector3(1, 1, 1);
    this.subdivide_width = 0;
    this.subdivide_height = 0;
    this.subdivide_depth = 0;
  }
  __primitive_type = 'box';
  __params() {
    return {
      s: [this.size.x, this.size.y, this.size.z],
      sub: [this.subdivide_width, this.subdivide_height, this.subdivide_depth],
      flip: this.flip_faces,
    };
  }
  get_aabb() {
    return new AABB(this.size.mul(-0.5), this.size.clone());
  }
}
register_fallback(BoxMesh, {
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
  brief: 'Malla de caja (BoxMesh).',
});

export class SphereMesh extends PrimitiveMesh {
  constructor() {
    super();
    this.radius = 0.5;
    this.height = 1.0;
    this.radial_segments = 64;
    this.rings = 32;
    this.is_hemisphere = false;
  }
  __primitive_type = 'sphere';
  __params() {
    return {
      r: this.radius, h: this.height, rs: this.radial_segments,
      rings: this.rings, hemi: this.is_hemisphere, flip: this.flip_faces,
    };
  }
  get_aabb() {
    return new AABB(new Vector3(-this.radius, -this.height * 0.5, -this.radius),
      new Vector3(this.radius * 2, this.height, this.radius * 2));
  }
}
register_fallback(SphereMesh, {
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
  brief: 'Malla de esfera (SphereMesh).',
});

export class CylinderMesh extends PrimitiveMesh {
  constructor() {
    super();
    this.top_radius = 0.5;
    this.bottom_radius = 0.5;
    this.height = 2.0;
    this.radial_segments = 64;
    this.rings = 4;
    this.cap_top = true;
    this.cap_bottom = true;
  }
  __primitive_type = 'cylinder';
  __params() {
    return {
      tr: this.top_radius, br: this.bottom_radius, h: this.height,
      rs: this.radial_segments, rings: this.rings,
      ct: this.cap_top, cb: this.cap_bottom, flip: this.flip_faces,
    };
  }
  get_aabb() {
    const r = Math.max(this.top_radius, this.bottom_radius);
    return new AABB(new Vector3(-r, -this.height * 0.5, -r), new Vector3(r * 2, this.height, r * 2));
  }
}
register_fallback(CylinderMesh, {
  name: 'CylinderMesh',
  base: 'PrimitiveMesh',
  category: 'Recursos 3D',
  icon: 'mesh',
  properties: [
    { name: 'top_radius', type: 'float', default: 0.5 },
    { name: 'bottom_radius', type: 'float', default: 0.5 },
    { name: 'height', type: 'float', default: 2.0 },
    { name: 'radial_segments', type: 'int', default: 64 },
    { name: 'rings', type: 'int', default: 4 },
    { name: 'cap_top', type: 'bool', default: true },
    { name: 'cap_bottom', type: 'bool', default: true },
  ],
  brief: 'Malla de cilindro o cono (CylinderMesh).',
});

export class CapsuleMesh extends PrimitiveMesh {
  constructor() {
    super();
    this.radius = 0.5;
    this.height = 2.0;
    this.radial_segments = 64;
    this.rings = 8;
  }
  __primitive_type = 'capsule';
  __params() {
    return { r: this.radius, h: this.height, rs: this.radial_segments, rings: this.rings, flip: this.flip_faces };
  }
  get_aabb() {
    return new AABB(new Vector3(-this.radius, -this.height * 0.5, -this.radius),
      new Vector3(this.radius * 2, this.height, this.radius * 2));
  }
}
register_fallback(CapsuleMesh, {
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
  brief: 'Malla de cápsula (CapsuleMesh).',
});

export class PlaneMesh extends PrimitiveMesh {
  constructor() {
    super();
    this.size = new Vector2(2, 2);
    this.subdivide_width = 0;
    this.subdivide_depth = 0;
    this.center_offset = new Vector3();
    this.orientation = 1; // 0 = FACE_Z, 1 = FACE_Y (suelo)
  }
  __primitive_type = 'plane';
  __params() {
    return {
      s: [this.size.x, this.size.y], sw: this.subdivide_width, sd: this.subdivide_depth,
      off: [this.center_offset.x, this.center_offset.y, this.center_offset.z],
      o: this.orientation, flip: this.flip_faces,
    };
  }
  get_aabb() {
    // Con orientación Y el plano ocupa X/Z; con FACE_Z, X/Y.
    const c = this.center_offset;
    if (this.orientation === 1) {
      return new AABB(new Vector3(c.x - this.size.x / 2, c.y, c.z - this.size.y / 2),
        new Vector3(this.size.x, 0.001, this.size.y));
    }
    return new AABB(new Vector3(c.x - this.size.x / 2, c.y - this.size.y / 2, c.z),
      new Vector3(this.size.x, this.size.y, 0.001));
  }
}
register_fallback(PlaneMesh, {
  name: 'PlaneMesh',
  base: 'PrimitiveMesh',
  category: 'Recursos 3D',
  icon: 'mesh',
  properties: [
    { name: 'size', type: 'Vector2', default: () => new Vector2(2, 2) },
    { name: 'subdivide_width', type: 'int', default: 0 },
    { name: 'subdivide_depth', type: 'int', default: 0 },
    { name: 'center_offset', type: 'Vector3', default: () => new Vector3() },
    { name: 'orientation', type: 'int', default: 1 },
  ],
  brief: 'Malla plana (PlaneMesh).',
});

export class QuadMesh extends PlaneMesh {
  constructor() {
    super();
    this.size = new Vector2(1, 1);
    this.orientation = 0; // QuadMesh mira hacia +Z
  }
  __primitive_type = 'quad';
}
register_fallback(QuadMesh, {
  name: 'QuadMesh',
  base: 'PlaneMesh',
  category: 'Recursos 3D',
  icon: 'mesh',
  properties: [
    { name: 'size', type: 'Vector2', default: () => new Vector2(1, 1) },
  ],
  brief: 'Cuadrado orientado a +Z (QuadMesh).',
});

export class TorusMesh extends PrimitiveMesh {
  constructor() {
    super();
    this.inner_radius = 0.5;
    this.outer_radius = 1.0;
    this.rings = 64;
    this.ring_segments = 32;
  }
  __primitive_type = 'torus';
  __params() {
    return {
      ir: this.inner_radius, or: this.outer_radius,
      rings: this.rings, seg: this.ring_segments, flip: this.flip_faces,
    };
  }
  get_aabb() {
    const r = this.outer_radius;
    return new AABB(new Vector3(-r, -r, -r), new Vector3(r * 2, r * 2, r * 2));
  }
}
register_fallback(TorusMesh, {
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
  brief: 'Malla de toro (TorusMesh).',
});

export class PrismMesh extends PrimitiveMesh {
  constructor() {
    super();
    this.size = new Vector3(1, 1, 1);
    this.left_to_right = 0.5;
  }
  __primitive_type = 'prism';
  __params() { return { s: [this.size.x, this.size.y, this.size.z], ltr: this.left_to_right }; }
  get_aabb() { return new AABB(this.size.mul(-0.5), this.size.clone()); }
}
register_fallback(PrismMesh, {
  name: 'PrismMesh',
  base: 'PrimitiveMesh',
  category: 'Recursos 3D',
  icon: 'mesh',
  properties: [
    { name: 'size', type: 'Vector3', default: () => new Vector3(1, 1, 1) },
    { name: 'left_to_right', type: 'float', default: 0.5 },
  ],
  brief: 'Malla de prisma triangular (PrismMesh).',
});

/**
 * ArrayMesh — malla arbitraria compuesta de superficies.
 * `add_surface_from_arrays(PRIMITIVE_TRIANGLES, arrays)` acepta el formato de
 * Godot: `arrays[ARRAY_VERTEX]` = PackedVector3Array (o Array de Vector3),
 * `arrays[ARRAY_NORMAL]`, `arrays[ARRAY_TEX_UV]`, `arrays[ARRAY_COLOR]`,
 * `arrays[ARRAY_INDEX]`.
 */
export class ArrayMesh extends Mesh {
  constructor() {
    super();
    this.__surfaces = [];
    this.blend_shape_mode = 1;
    this.custom_aabb = null;
  }

  add_surface_from_arrays(primitive, arrays, _blend_shapes = [], _lods = {}, _flags = 0) {
    const surface = {
      primitive: primitive ?? PRIMITIVE_TRIANGLES,
      arrays: arrays || {},
      material: null,
    };
    this.__surfaces.push(surface);
    this.__surface_count = this.__surfaces.length;
    this.emit_signal('changed');
    return this.__surfaces.length - 1;
  }

  add_surface(_from) {
    this.__surfaces.push({ primitive: PRIMITIVE_TRIANGLES, arrays: {}, material: null });
    this.__surface_count = this.__surfaces.length;
    return this.__surfaces.length - 1;
  }

  clear_surfaces() {
    this.__surfaces = [];
    this.__surface_count = 0;
  }

  get_surface_count() { return this.__surfaces.length; }
  surface_get_arrays(surface) { return this.__surfaces[surface]?.arrays || {}; }
  surface_get_primitive_type(surface) { return this.__surfaces[surface]?.primitive ?? PRIMITIVE_TRIANGLES; }
  surface_get_material(surface) { return this.__surfaces[surface]?.material || null; }
  surface_set_material(surface, material) {
    if (this.__surfaces[surface]) this.__surfaces[surface].material = material || null;
  }

  /** Calcula el AABB a partir de los vértices de todas las superficies. */
  get_aabb() {
    if (this.custom_aabb) return this.custom_aabb.clone();
    let mn = null, mx = null;
    for (const s of this.__surfaces) {
      const verts = s.arrays[ARRAY_VERTEX];
      if (!verts) continue;
      for (let i = 0; i < verts.length; i++) {
        const v = verts[i];
        if (!v) continue;
        if (!mn) { mn = new Vector3(v.x, v.y, v.z); mx = new Vector3(v.x, v.y, v.z); continue; }
        mn.x = Math.min(mn.x, v.x); mn.y = Math.min(mn.y, v.y); mn.z = Math.min(mn.z, v.z);
        mx.x = Math.max(mx.x, v.x); mx.y = Math.max(mx.y, v.y); mx.z = Math.max(mx.z, v.z);
      }
    }
    if (!mn) return new AABB(new Vector3(-0.5, -0.5, -0.5), new Vector3(1, 1, 1));
    return new AABB(mn, mx.sub(mn));
  }
}
register_fallback(ArrayMesh, {
  name: 'ArrayMesh',
  base: 'Mesh',
  category: 'Recursos 3D',
  icon: 'mesh',
  properties: [
    { name: 'blend_shape_mode', type: 'int', default: 1 },
    { name: 'custom_aabb', type: 'AABB', default: null },
  ],
  signals: ['changed'],
  brief: 'Malla compuesta de superficies con arrays de vértices.',
});

// ═══════════════════════════════════════════════════════════
// MULTIMESH — muchas copias de una malla con una sola llamada de dibujado
// ═══════════════════════════════════════════════════════════
export const MULTIMESH_TRANSFORM_2D = 0;
export const MULTIMESH_TRANSFORM_3D = 1;

export class MultiMesh extends Resource {
  constructor() {
    super();
    this.transform_format = MULTIMESH_TRANSFORM_3D;
    this.use_colors = false;
    this.use_custom_data = false;
    this.mesh = null;
    this.__instance_count = 0;
    this.visible_instance_count = -1;
    this.__transforms = [];
    this.__colors = [];
  }

  set_mesh(mesh) { this.mesh = mesh || null; }
  get_mesh() { return this.mesh; }

  set_instance_count(count) {
    count = Math.max(0, count | 0);
    // Preserva las transformadas existentes y rellena las nuevas con identidad.
    while (this.__transforms.length < count) this.__transforms.push(new Transform3D());
    this.__transforms.length = count;
    while (this.__colors.length < count) this.__colors.push(new Color(1, 1, 1, 1));
    this.__colors.length = count;
    this.__instance_count = count;
  }
  get_instance_count() { return this.__instance_count; }

  set_visible_instance_count(count) { this.visible_instance_count = count; }
  get_visible_instance_count() { return this.visible_instance_count; }

  set_instance_transform(instance, transform) {
    if (instance < 0 || instance >= this.__instance_count) return;
    this.__transforms[instance] = transform instanceof Transform3D ? transform.clone() : new Transform3D();
  }
  get_instance_transform(instance) {
    const t = this.__transforms[instance];
    return t ? t.clone() : new Transform3D();
  }

  set_instance_color(instance, color) {
    if (instance < 0 || instance >= this.__instance_count) return;
    this.__colors[instance] = to_color(color);
  }
  get_instance_color(instance) { return this.__colors[instance] || new Color(1, 1, 1, 1); }

  get_aabb() {
    if (this.mesh && typeof this.mesh.get_aabb === 'function') return this.mesh.get_aabb();
    return new AABB(new Vector3(-0.5, -0.5, -0.5), new Vector3(1, 1, 1));
  }
}
register_fallback(MultiMesh, {
  name: 'MultiMesh',
  base: 'Resource',
  category: 'Recursos 3D',
  icon: 'multimesh',
  properties: [
    { name: 'transform_format', type: 'int', default: 1 },
    { name: 'use_colors', type: 'bool', default: false },
    { name: 'use_custom_data', type: 'bool', default: false },
    { name: 'mesh', type: 'Mesh', default: null },
    { name: 'instance_count', type: 'int', default: 0 },
    { name: 'visible_instance_count', type: 'int', default: -1 },
  ],
  brief: 'Instancia múltiple de una malla (instancing por GPU).',
});

export class MultiMeshInstance3D extends GeometryInstance3D {
  constructor() {
    super();
    this.multimesh = null;
  }
  set_multimesh(mm) { this.multimesh = mm || null; }
  get_multimesh() { return this.multimesh; }
  get_aabb() {
    if (this.custom_aabb) return this.custom_aabb.clone();
    const mm = this.multimesh;
    if (mm && typeof mm.get_aabb === 'function') return mm.get_aabb();
    return super.get_aabb();
  }
}

ClassDB.register_class(MultiMeshInstance3D, {
  name: 'MultiMeshInstance3D',
  base: 'GeometryInstance3D',
  category: 'Nodos 3D',
  icon: 'multimesh',
  properties: [
    { name: 'multimesh', type: 'MultiMesh', default: null },
  ],
  brief: 'Dibuja un MultiMesh completo con una sola llamada de dibujado.',
});

// ═══════════════════════════════════════════════════════════
// UTILIDADES DE MATRICES 4×4 (columna mayor, convención Three.js/OpenGL)
// Se usan para la cámara: proyección, rayos y desproyección de puntos.
// ═══════════════════════════════════════════════════════════

/** Matriz identidad 4×4 en columna mayor (Float64Array de 16). */
export function mat4_identity(out = new Float64Array(16)) {
  out.fill(0);
  out[0] = out[5] = out[10] = out[15] = 1;
  return out;
}

/** Producto a·b (ambas en columna mayor). */
export function mat4_multiply(a, b, out = new Float64Array(16)) {
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] +
        a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

/** Inversa de una matriz 4×4 (algoritmo de cofactores). Devuelve identidad si es singular. */
export function mat4_invert(m, out = new Float64Array(16)) {
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
  const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
  const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];

  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;

  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (Math.abs(det) < 1e-15) return mat4_identity(out);
  det = 1.0 / det;

  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return out;
}

/** Transforma un punto homogéneo por una matriz columna mayor. */
export function mat4_transform(m, x, y, z, w = 1) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12] * w,
    m[1] * x + m[5] * y + m[9] * z + m[13] * w,
    m[2] * x + m[6] * y + m[10] * z + m[14] * w,
    m[3] * x + m[7] * y + m[11] * z + m[15] * w,
  ];
}

/** Matriz de vista (inversa de la transformada de cámara) desde una Transform3D. */
export function view_matrix_from_transform(t) {
  const b = t.basis, o = t.origin;
  // Inversa de [R|p]: Rᵀ y -Rᵀp.
  return new Float64Array([
    b.x.x, b.y.x, b.z.x, 0,
    b.x.y, b.y.y, b.z.y, 0,
    b.x.z, b.y.z, b.z.z, 0,
    -(b.x.dot(o)), -(b.y.dot(o)), -(b.z.dot(o)), 1,
  ]);
}

/** Matriz de proyección en perspectiva (fov vertical, en radianes). */
export function perspective_matrix(fovy, aspect, znear, zfar) {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (znear - zfar);
  return new Float64Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (zfar + znear) * nf, -1,
    0, 0, 2 * zfar * znear * nf, 0,
  ]);
}

/** Matriz de proyección ortográfica simétrica. */
export function orthographic_matrix(half_w, half_h, znear, zfar) {
  return new Float64Array([
    1 / half_w, 0, 0, 0,
    0, 1 / half_h, 0, 0,
    0, 0, -2 / (zfar - znear), 0,
    0, 0, -(zfar + znear) / (zfar - znear), 1,
  ]);
}

// ═══════════════════════════════════════════════════════════
// CAMERA3D — cámara del juego (perspectiva, ortográfica o frustum)
// ═══════════════════════════════════════════════════════════
export const PROJECTION_PERSPECTIVE = 0;
export const PROJECTION_ORTHOGONAL = 1;
export const PROJECTION_FRUSTUM = 2;
export const PROJECTION_CUSTOM = 3;

export const KEEP_WIDTH = 0;
export const KEEP_HEIGHT = 1;

export const DOPPLER_TRACKING_DISABLED = 0;
export const DOPPLER_TRACKING_IDLE_STEP = 1;
export const DOPPLER_TRACKING_PHYSICS_STEP = 2;

export class Camera3D extends Node3D {
  constructor() {
    super();
    this.projection = PROJECTION_PERSPECTIVE;
    this.current = false;
    this.fov = 75.0;                 // grados; vertical si keep_aspect = KEEP_HEIGHT
    this.size = 1.0;                 // metros (alto o ancho según keep_aspect)
    this.near = 0.05;
    this.far = 4000.0;
    this.keep_aspect = KEEP_HEIGHT;
    this.cull_mask = 0xFFFFF;        // 20 capas
    this.environment = null;
    this.attributes = null;
    this.compositor = null;
    this.doppler_tracking = DOPPLER_TRACKING_DISABLED;
    this.h_offset = 0.0;
    this.v_offset = 0.0;
    this.frustum_offset = new Vector2();
    this.__viewport_size = null;     // el renderizador lo fija con resize()
  }

  // ── Propiedades ───────────────────────────────────────────
  set_projection(mode) { this.projection = clamp(mode | 0, 0, 3); }
  get_projection() { return this.projection; }

  set_fov(fov) { this.fov = clamp(+fov || 75, 1, 179); }
  get_fov() { return this.fov; }

  set_size(size) { this.size = Math.max(0.001, +size || 1); }
  get_size() { return this.size; }

  set_near(near) { this.near = Math.max(0.001, +near || 0.05); }
  get_near() { return this.near; }

  set_far(far) { this.far = Math.max(this.near + 0.001, +far || 4000); }
  get_far() { return this.far; }

  set_keep_aspect_mode(mode) { this.keep_aspect = mode ? KEEP_HEIGHT : KEEP_WIDTH; }
  get_keep_aspect_mode() { return this.keep_aspect; }

  set_cull_mask(mask) { this.cull_mask = (mask | 0) >>> 0; }
  get_cull_mask() { return this.cull_mask; }

  set_cull_mask_value(layer_number, value) {
    if (layer_number < 1 || layer_number > 20) return;
    const bit = 1 << (layer_number - 1);
    if (value) this.cull_mask |= bit;
    else this.cull_mask &= ~bit;
  }
  get_cull_mask_value(layer_number) {
    if (layer_number < 1 || layer_number > 20) return false;
    return (this.cull_mask & (1 << (layer_number - 1))) !== 0;
  }

  set_h_offset(offset) { this.h_offset = +offset || 0; }
  get_h_offset() { return this.h_offset; }
  set_v_offset(offset) { this.v_offset = +offset || 0; }
  get_v_offset() { return this.v_offset; }

  set_frustum_offset(offset) { this.frustum_offset = to_vector2(offset); }
  get_frustum_offset() { return this.frustum_offset.clone(); }

  set_environment(env) { this.environment = env || null; }
  get_environment() { return this.environment; }
  set_attributes(attrs) { this.attributes = attrs || null; }
  get_attributes() { return this.attributes; }

  set_doppler_tracking(mode) { this.doppler_tracking = mode | 0; }
  get_doppler_tracking() { return this.doppler_tracking; }

  // ── Cámara actual ─────────────────────────────────────────
  make_current() {
    this.current = true;
    // En Godot solo una cámara puede ser "current" por viewport. Recorremos el
    // árbol para apagar las demás, igual que hace el motor real.
    const root = this.get_tree()?.root;
    if (root) {
      const visit = (n) => {
        for (const c of n.get_children()) {
          if (c !== this && c instanceof Camera3D && c.current) c.current = false;
          visit(c);
        }
      };
      visit(root);
      root.__camera_3d = this;
    }
    this.emit_signal('became_current');
  }

  clear_current() {
    this.current = false;
    const root = this.get_tree()?.root;
    if (root && root.__camera_3d === this) root.__camera_3d = null;
  }

  is_current() { return this.current; }
  set_current(value) { value ? this.make_current() : this.clear_current(); }

  // ── Tamaño de viewport y matrices ─────────────────────────
  /** Tamaño efectivo del viewport (Vector2): override del renderizador o raíz del árbol. */
  __get_viewport_size() {
    if (this.__viewport_size && this.__viewport_size.x > 0) return this.__viewport_size;
    const root = this.get_tree()?.root;
    if (root && root.size) {
      return new Vector2(Math.max(1, root.size.x), Math.max(1, root.size.y));
    }
    return new Vector2(1152, 648);
  }

  get_viewport_size() { return this.__get_viewport_size(); }

  /** FOV vertical en radianes (deriva del horizontal si keep_aspect = KEEP_WIDTH). */
  __get_vertical_fov(aspect = this.__get_aspect()) {
    const fov = deg_to_rad(this.fov);
    if (this.keep_aspect === KEEP_WIDTH) {
      return 2 * Math.atan(Math.tan(fov * 0.5) / Math.max(1e-6, aspect));
    }
    return fov;
  }

  __get_aspect() {
    const s = this.__get_viewport_size();
    return s.y > 0 ? s.x / s.y : 1;
  }

  /**
   * Matriz de proyección columna mayor, equivalente a `Projection` de Godot.
   * `aspect` permite recalcular con otra proporción (el renderizador usa el
   * tamaño real del canvas).
   */
  get_projection_matrix(aspect = this.__get_aspect()) {
    const znear = this.near, zfar = this.far;
    if (this.projection === PROJECTION_ORTHOGONAL) {
      let half_w, half_h;
      if (this.keep_aspect === KEEP_HEIGHT) {
        half_h = this.size * 0.5;
        half_w = half_h * aspect;
      } else {
        half_w = this.size * 0.5;
        half_h = half_w / Math.max(1e-6, aspect);
      }
      return orthographic_matrix(half_w, half_h, znear, zfar);
    }
    if (this.projection === PROJECTION_FRUSTUM) {
      const half_h = Math.tan(deg_to_rad(this.fov) * 0.5) * znear;
      const half_w = half_h * aspect;
      const off = this.frustum_offset;
      const left = -half_w + off.x, right = half_w + off.x;
      const top = half_h + off.y, bottom = -half_h + off.y;
      const x = 2 * znear / (right - left), y = 2 * znear / (top - bottom);
      const a = (right + left) / (right - left), b = (top + bottom) / (top - bottom);
      const c = -(zfar + znear) / (zfar - znear), d = -2 * zfar * znear / (zfar - znear);
      return new Float64Array([x, 0, 0, 0, 0, y, 0, 0, a, b, c, -1, 0, 0, d, 0]);
    }
    // Perspectiva (y CUSTOM como perspectiva, ya que no hay shaders personalizados).
    return perspective_matrix(this.__get_vertical_fov(aspect), aspect, znear, zfar);
  }

  get_camera_projection() { return this.get_projection_matrix(); }

  /** Transformada de la cámara con los desplazamientos h/v aplicados. */
  get_camera_transform() {
    const t = this.get_global_transform();
    if (this.h_offset === 0 && this.v_offset === 0) return t;
    const right = t.basis.x.normalized().mul(this.h_offset);
    const up = t.basis.y.normalized().mul(this.v_offset);
    return new Transform3D(t.basis, t.origin.add(right).add(up));
  }

  get_view_matrix(aspect = this.__get_aspect()) {
    return view_matrix_from_transform(this.get_camera_transform());
  }

  /** Producto proyección · vista (columna mayor). */
  get_view_projection_matrix(aspect = this.__get_aspect()) {
    return mat4_multiply(this.get_projection_matrix(aspect), this.get_view_matrix(aspect));
  }

  /** Punto en coordenadas de cámara (delante = z negativo). */
  __to_camera_space(world_point) {
    return this.get_camera_transform().affine_inverse().xform(world_point);
  }

  /** Punto del mundo -> NDC [-1,1] (o null si está sobre el plano de la cámara). */
  __world_to_ndc(world_point) {
    const vp = this.get_view_projection_matrix();
    const p = mat4_transform(vp, world_point.x, world_point.y, world_point.z, 1);
    if (Math.abs(p[3]) < 1e-12) return null;
    return new Vector3(p[0] / p[3], p[1] / p[3], p[2] / p[3]);
  }

  /** NDC -> punto del mundo sobre el plano z_ndc dado (-1 cercano, 1 lejano). */
  __ndc_to_world(ndc_x, ndc_y, ndc_z = 0) {
    const inv = mat4_invert(this.get_view_projection_matrix());
    const p = mat4_transform(inv, ndc_x, ndc_y, ndc_z, 1);
    if (Math.abs(p[3]) < 1e-12) return null;
    return new Vector3(p[0] / p[3], p[1] / p[3], p[2] / p[3]);
  }

  /** Coordenadas de viewport (píxeles, origen arriba-izquierda) -> NDC. */
  __screen_to_ndc(pos) {
    const s = this.__get_viewport_size();
    return new Vector2((pos.x / s.x) * 2 - 1, 1 - (pos.y / s.y) * 2);
  }

  /** Origen del rayo que pasa por un punto de la pantalla. */
  project_ray_origin(pos) {
    const ndc = this.__screen_to_ndc(pos);
    if (this.projection === PROJECTION_ORTHOGONAL) {
      // En ortográfica el origen se desplaza sobre el plano cercano.
      const near_pt = this.__ndc_to_world(ndc.x, ndc.y, -1);
      return near_pt || this.get_camera_transform().origin.clone();
    }
    const near_pt = this.__ndc_to_world(ndc.x, ndc.y, -1);
    return near_pt || this.get_camera_transform().origin.clone();
  }

  /** Dirección normalizada del rayo que pasa por un punto de la pantalla. */
  project_ray_normal(pos) {
    const ndc = this.__screen_to_ndc(pos);
    const origin = this.get_camera_transform().origin;
    if (this.projection === PROJECTION_ORTHOGONAL) {
      // En ortográfica todos los rayos son paralelos al eje -Z de la cámara.
      return this.get_camera_transform().basis.z.mul(-1).normalized();
    }
    const far_pt = this.__ndc_to_world(ndc.x, ndc.y, 1);
    if (!far_pt) return this.get_camera_transform().basis.z.mul(-1).normalized();
    const dir = far_pt.sub(origin);
    return dir.length_squared() > 1e-12 ? dir.normalized() : this.get_camera_transform().basis.z.mul(-1).normalized();
  }

  /** Punto del mundo -> posición en píxeles del viewport (puede quedar fuera). */
  unproject_position(world_point) {
    const ndc = this.__world_to_ndc(world_point);
    const s = this.__get_viewport_size();
    if (!ndc) return new Vector2(s.x * 0.5, s.y * 0.5);
    return new Vector2((ndc.x * 0.5 + 0.5) * s.x, (1 - (ndc.y * 0.5 + 0.5)) * s.y);
  }

  /** Posición en pantalla de un punto proyectado a una profundidad concreta. */
  project_position(world_point, z_depth) {
    if (this.projection === PROJECTION_ORTHOGONAL) {
      const cam = this.get_camera_transform();
      const local = cam.affine_inverse().xform(world_point);
      local.z = -z_depth;
      return this.unproject_position(cam.xform(local));
    }
    const cam_origin = this.get_camera_transform().origin;
    const dir = world_point.sub(cam_origin);
    const len = dir.length();
    if (len < 1e-9) return this.unproject_position(cam_origin);
    return this.unproject_position(cam_origin.add(dir.mul(z_depth / len)));
  }

  /** ¿El punto está detrás del plano de la cámara? (espacio de cámara z > 0). */
  is_position_behind(world_point) {
    return this.__to_camera_space(world_point).z > 0;
  }

  /** Planos del frustum (6) en coordenadas globales, como `Plane` del motor. */
  get_frustum() {
    const m = this.get_view_projection_matrix();
    const row = (r) => [m[r], m[4 + r], m[8 + r], m[12 + r]];
    const r0 = row(0), r1 = row(1), r2 = row(2), r3 = row(3);
    const planes = [];
    // izquierda, derecha, abajo, arriba, cercano, lejano
    planes.push(new Plane(new Vector3(r3[0] + r0[0], r3[1] + r0[1], r3[2] + r0[2]), r3[3] + r0[3]).normalized());
    planes.push(new Plane(new Vector3(r3[0] - r0[0], r3[1] - r0[1], r3[2] - r0[2]), r3[3] - r0[3]).normalized());
    planes.push(new Plane(new Vector3(r3[0] + r1[0], r3[1] + r1[1], r3[2] + r1[2]), r3[3] + r1[3]).normalized());
    planes.push(new Plane(new Vector3(r3[0] - r1[0], r3[1] - r1[1], r3[2] - r1[2]), r3[3] - r1[3]).normalized());
    planes.push(new Plane(new Vector3(r3[0] + r2[0], r3[1] + r2[1], r3[2] + r2[2]), r3[3] + r2[3]).normalized());
    planes.push(new Plane(new Vector3(r3[0] - r2[0], r3[1] - r2[1], r3[2] - r2[2]), r3[3] - r2[3]).normalized());
    return planes;
  }

  /** ¿Un AABB global intersecta el frustum? (culling manual del editor). */
  __aabb_in_frustum(aabb) {
    const planes = this.get_frustum();
    const center = aabb.get_center();
    const half = aabb.size.mul(0.5);
    for (const p of planes) {
      const r = Math.abs(p.normal.x) * half.x + Math.abs(p.normal.y) * half.y + Math.abs(p.normal.z) * half.z;
      if (p.distance_to(center) + r < 0) return false;
    }
    return true;
  }

  // ── Atajos de configuración ───────────────────────────────
  set_perspective(fov, z_near, z_far) {
    this.projection = PROJECTION_PERSPECTIVE;
    this.set_fov(rad_to_deg(fov));
    this.near = Math.max(0.001, z_near);
    this.far = Math.max(this.near + 0.001, z_far);
  }

  set_orthogonal(size, z_near, z_far) {
    this.projection = PROJECTION_ORTHOGONAL;
    this.size = Math.max(0.001, size);
    this.near = Math.max(0.001, z_near);
    this.far = Math.max(this.near + 0.001, z_far);
  }

  set_frustum(size, offset, z_near, z_far) {
    this.projection = PROJECTION_FRUSTUM;
    this.size = Math.max(0.001, size);
    this.frustum_offset = to_vector2(offset);
    this.near = Math.max(0.001, z_near);
    this.far = Math.max(this.near + 0.001, z_far);
  }

  /** Altura visible del mundo a una distancia dada (útil para colocar objetos). */
  get_world_height_at_distance(distance) {
    if (this.projection === PROJECTION_ORTHOGONAL) return this.size;
    return 2 * distance * Math.tan(this.__get_vertical_fov() * 0.5);
  }

  get_world_width_at_distance(distance) {
    return this.get_world_height_at_distance(distance) * this.__get_aspect();
  }
}

/** Copia defensiva de un Vector2 (utilidad compartida por varias clases). */
function to_vector2(v, def = null) {
  if (v instanceof Vector2) return v.clone();
  if (v && typeof v === 'object') return new Vector2(v.x || 0, v.y || 0);
  return def ? def.clone() : new Vector2();
}

ClassDB.register_class(Camera3D, {
  name: 'Camera3D',
  base: 'Node3D',
  category: 'Nodos 3D',
  icon: 'camera',
  properties: [
    { name: 'projection', type: 'int', default: 0, hint: 'Proyección' },
    { name: 'current', type: 'bool', default: false },
    { name: 'fov', type: 'float', default: 75.0, hint: 'Grados' },
    { name: 'size', type: 'float', default: 1.0 },
    { name: 'near', type: 'float', default: 0.05 },
    { name: 'far', type: 'float', default: 4000.0 },
    { name: 'keep_aspect', type: 'int', default: 1, hint: 'Mantener proporción' },
    { name: 'cull_mask', type: 'int', default: 0xFFFFF },
    { name: 'environment', type: 'Environment', default: null },
    { name: 'attributes', type: 'CameraAttributes', default: null },
    { name: 'doppler_tracking', type: 'int', default: 0 },
    { name: 'h_offset', type: 'float', default: 0.0 },
    { name: 'v_offset', type: 'float', default: 0.0 },
    { name: 'frustum_offset', type: 'Vector2', default: () => new Vector2() },
  ],
  signals: ['became_current'],
  brief: 'Cámara 3D: perspectiva/ortográfica, rayos y desproyección.',
});

// ═══════════════════════════════════════════════════════════
// LIGHT3D — base de las luces
// ═══════════════════════════════════════════════════════════
export const BAKE_MODE_DISABLED = 0;
export const BAKE_MODE_STATIC = 1;
export const BAKE_MODE_DYNAMIC = 2;

export class Light3D extends VisualInstance3D {
  constructor() {
    super();
    this.light_color = new Color(1, 1, 1, 1);
    this.light_energy = 1.0;
    this.light_indirect_energy = 1.0;
    this.light_volumetric_fog_energy = 1.0;
    this.light_specular = 0.5;
    this.light_cull_mask = 0xFFFFF;
    this.light_bake_mode = BAKE_MODE_DYNAMIC;
    this.light_negative = false;
    this.shadow_enabled = false;
    this.shadow_bias = 0.1;
    this.shadow_normal_bias = 2.0;
    this.shadow_opacity = 1.0;
    this.shadow_blur = 1.0;
    this.shadow_reverse_cull_face = false;
    this.distance_fade_enabled = false;
    this.distance_fade_begin = 40.0;
    this.distance_fade_shadow = 20.0;
    this.distance_fade_length = 10.0;
    this.editor_only = false;
    this.__editor_helper_visible = true;
  }

  set_color(color) { this.light_color = to_color(color); }
  get_color() { return this.light_color.clone(); }

  set_light_energy(energy) { this.light_energy = +energy || 0; }
  get_light_energy() { return this.light_energy; }

  set_specular(specular) { this.light_specular = +specular || 0; }
  get_specular() { return this.light_specular; }

  set_cull_mask(mask) { this.light_cull_mask = (mask | 0) >>> 0; }
  get_cull_mask() { return this.light_cull_mask; }

  set_shadow(enabled) { this.shadow_enabled = !!enabled; }
  has_shadow() { return this.shadow_enabled; }
  is_shadow_enabled() { return this.shadow_enabled; }

  set_bake_mode(mode) { this.light_bake_mode = mode | 0; }
  get_bake_mode() { return this.light_bake_mode; }

  set_editor_only(value) { this.editor_only = !!value; }
  is_editor_only() { return this.editor_only; }

  /** Color efectivo de Three (energía aplicada aparte en el renderizador). */
  get_light_color_rgb() {
    return { r: this.light_color.r, g: this.light_color.g, b: this.light_color.b };
  }
}

ClassDB.register_class(Light3D, {
  name: 'Light3D',
  base: 'VisualInstance3D',
  category: 'Nodos 3D',
  icon: 'light',
  abstract: true,
  properties: [
    { name: 'light_color', type: 'Color', default: () => new Color(1, 1, 1, 1) },
    { name: 'light_energy', type: 'float', default: 1.0 },
    { name: 'light_indirect_energy', type: 'float', default: 1.0 },
    { name: 'light_volumetric_fog_energy', type: 'float', default: 1.0 },
    { name: 'light_specular', type: 'float', default: 0.5 },
    { name: 'light_cull_mask', type: 'int', default: 0xFFFFF },
    { name: 'light_bake_mode', type: 'int', default: 2 },
    { name: 'light_negative', type: 'bool', default: false },
    { name: 'shadow_enabled', type: 'bool', default: false },
    { name: 'shadow_bias', type: 'float', default: 0.1 },
    { name: 'shadow_normal_bias', type: 'float', default: 2.0 },
    { name: 'shadow_opacity', type: 'float', default: 1.0 },
    { name: 'shadow_blur', type: 'float', default: 1.0 },
    { name: 'shadow_reverse_cull_face', type: 'bool', default: false },
    { name: 'distance_fade_enabled', type: 'bool', default: false },
    { name: 'distance_fade_begin', type: 'float', default: 40.0 },
    { name: 'distance_fade_shadow', type: 'float', default: 20.0 },
    { name: 'distance_fade_length', type: 'float', default: 10.0 },
    { name: 'editor_only', type: 'bool', default: false },
  ],
  brief: 'Base de las luces: color, energía, sombras y capas.',
});

// ── Luz direccional (sol) ──────────────────────────────────
export const DIRECTIONAL_SHADOW_ORTHOGONAL = 0;
export const DIRECTIONAL_SHADOW_PARALLEL_2_SPLITS = 1;
export const DIRECTIONAL_SHADOW_PARALLEL_4_SPLITS = 2;

export const SKY_MODE_LIGHT_AND_SKY = 0;
export const SKY_MODE_LIGHT_ONLY = 1;
export const SKY_MODE_SKY_ONLY = 2;

export class DirectionalLight3D extends Light3D {
  constructor() {
    super();
    this.directional_shadow_mode = DIRECTIONAL_SHADOW_PARALLEL_4_SPLITS;
    this.directional_shadow_split_1 = 0.1;
    this.directional_shadow_split_2 = 0.2;
    this.directional_shadow_split_3 = 0.5;
    this.directional_shadow_blend_splits = false;
    this.directional_shadow_fade_start = 0.8;
    this.directional_shadow_max_distance = 100.0;
    this.directional_shadow_pancake_size = 20.0;
    this.sky_mode = SKY_MODE_LIGHT_ONLY;
    // La luz direccional brilla a lo largo de su eje -Z local, igual que Godot.
  }
  set_shadow_mode(mode) { this.directional_shadow_mode = clamp(mode | 0, 0, 2); }
  get_shadow_mode() { return this.directional_shadow_mode; }
  set_sky_mode(mode) { this.sky_mode = clamp(mode | 0, 0, 2); }
  get_sky_mode() { return this.sky_mode; }
  set_blend_splits(value) { this.directional_shadow_blend_splits = !!value; }
  is_blend_splits_enabled() { return this.directional_shadow_blend_splits; }
  set_shadow_split_1(v) { this.directional_shadow_split_1 = clamp(+v, 0, 1); }
  set_shadow_split_2(v) { this.directional_shadow_split_2 = clamp(+v, 0, 1); }
  set_shadow_split_3(v) { this.directional_shadow_split_3 = clamp(+v, 0, 1); }
}

ClassDB.register_class(DirectionalLight3D, {
  name: 'DirectionalLight3D',
  base: 'Light3D',
  category: 'Nodos 3D',
  icon: 'sun',
  properties: [
    { name: 'directional_shadow_mode', type: 'int', default: 2, hint: 'Modo de sombra' },
    { name: 'directional_shadow_split_1', type: 'float', default: 0.1 },
    { name: 'directional_shadow_split_2', type: 'float', default: 0.2 },
    { name: 'directional_shadow_split_3', type: 'float', default: 0.5 },
    { name: 'directional_shadow_blend_splits', type: 'bool', default: false },
    { name: 'directional_shadow_fade_start', type: 'float', default: 0.8 },
    { name: 'directional_shadow_max_distance', type: 'float', default: 100.0 },
    { name: 'directional_shadow_pancake_size', type: 'float', default: 20.0 },
    { name: 'sky_mode', type: 'int', default: 1, hint: 'Modo de cielo' },
  ],
  brief: 'Luz direccional infinita (sol/luna). Brilla hacia su -Z local.',
});

// ── Luz omnidireccional (bombilla) ─────────────────────────
export const OMNI_SHADOW_CUBE = 0;
export const OMNI_SHADOW_DUAL_PARABOLOID = 1;

export class OmniLight3D extends Light3D {
  constructor() {
    super();
    this.omni_range = 5.0;
    this.omni_attenuation = 1.0;
    this.omni_shadow_mode = OMNI_SHADOW_CUBE;
  }
  set_param(param, value) {
    if (param === 0) this.omni_range = Math.max(0, +value);
    else if (param === 1) this.omni_attenuation = +value;
    else if (param === 2) this.omni_shadow_mode = value | 0;
  }
  get_param(param) {
    return param === 0 ? this.omni_range : (param === 1 ? this.omni_attenuation : this.omni_shadow_mode);
  }
  set_shadow_mode(mode) { this.omni_shadow_mode = mode | 0; }
  get_shadow_mode() { return this.omni_shadow_mode; }
}

ClassDB.register_class(OmniLight3D, {
  name: 'OmniLight3D',
  base: 'Light3D',
  category: 'Nodos 3D',
  icon: 'omni',
  properties: [
    { name: 'omni_range', type: 'float', default: 5.0 },
    { name: 'omni_attenuation', type: 'float', default: 1.0 },
    { name: 'omni_shadow_mode', type: 'int', default: 0 },
  ],
  brief: 'Luz puntual con alcance y atenuación.',
});

// ── Foco (spot) ────────────────────────────────────────────
export class SpotLight3D extends Light3D {
  constructor() {
    super();
    this.spot_range = 5.0;
    this.spot_attenuation = 1.0;
    this.spot_angle = 45.0;            // grados, ángulo total del cono
    this.spot_angle_attenuation = 1.0;
  }
  set_param(param, value) {
    switch (param) {
      case 0: this.spot_range = Math.max(0, +value); break;
      case 1: this.spot_attenuation = +value; break;
      case 2: this.spot_angle = clamp(+value, 0.01, 179.9); break;
      case 3: this.spot_angle_attenuation = +value; break;
      default: break;
    }
  }
  get_param(param) {
    return [this.spot_range, this.spot_attenuation, this.spot_angle, this.spot_angle_attenuation][param] ?? 0;
  }
  set_spot_angle(angle) { this.spot_angle = clamp(+angle, 0.01, 179.9); }
  get_spot_angle() { return this.spot_angle; }
  set_spot_range(range) { this.spot_range = Math.max(0, +range); }
  get_spot_range() { return this.spot_range; }
  set_spot_attenuation(v) { this.spot_attenuation = +v; }
  get_spot_attenuation() { return this.spot_attenuation; }
}

ClassDB.register_class(SpotLight3D, {
  name: 'SpotLight3D',
  base: 'Light3D',
  category: 'Nodos 3D',
  icon: 'spot',
  properties: [
    { name: 'spot_range', type: 'float', default: 5.0 },
    { name: 'spot_attenuation', type: 'float', default: 1.0 },
    { name: 'spot_angle', type: 'float', default: 45.0, hint: 'Grados' },
    { name: 'spot_angle_attenuation', type: 'float', default: 1.0 },
  ],
  brief: 'Foco de luz cónica orientado hacia su -Z local.',
});

// ═══════════════════════════════════════════════════════════
// SKY / ENVIRONMENT (recursos de respaldo)
// ═══════════════════════════════════════════════════════════
export const BG_CLEAR_COLOR = 0;
export const BG_COLOR = 1;
export const BG_SKY = 2;
export const BG_CANVAS = 3;
export const BG_KEEP = 4;
export const BG_CAMERA_FEED = 5;

export const AMBIENT_SOURCE_BG = 0;
export const AMBIENT_SOURCE_DISABLED = 1;
export const AMBIENT_SOURCE_COLOR = 2;
export const AMBIENT_SOURCE_SKY = 3;

export const TONE_MAPPER_LINEAR = 0;
export const TONE_MAPPER_REINHARDT = 1;
export const TONE_MAPPER_FILMIC = 2;
export const TONE_MAPPER_ACES = 3;

export class PanoramaSkyMaterial extends Resource {
  constructor() {
    super();
    this.panorama = null;
    this.filter = true;
    this.energy_multiplier = 1.0;
  }
}
register_fallback(PanoramaSkyMaterial, {
  name: 'PanoramaSkyMaterial',
  base: 'Material',
  category: 'Recursos 3D',
  icon: 'material',
  properties: [
    { name: 'panorama', type: 'Texture2D', default: null },
    { name: 'filter', type: 'bool', default: true },
    { name: 'energy_multiplier', type: 'float', default: 1.0 },
  ],
  brief: 'Material de cielo a partir de una panorámica equirectangular.',
});

export class ProceduralSkyMaterial extends Resource {
  constructor() {
    super();
    this.sky_top_color = new Color(0.385, 0.454, 0.55, 1);
    this.sky_horizon_color = new Color(0.646, 0.646, 0.646, 1);
    this.sky_curve = 0.15;
    this.sky_energy_multiplier = 1.0;
    this.ground_bottom_color = new Color(0.2, 0.169, 0.133, 1);
    this.ground_horizon_color = new Color(0.646, 0.646, 0.646, 1);
    this.ground_curve = 0.02;
    this.ground_energy_multiplier = 1.0;
    this.sun_angle_max = 30.0;
    this.sun_curve = 0.15;
    this.use_debanding = true;
  }
}
register_fallback(ProceduralSkyMaterial, {
  name: 'ProceduralSkyMaterial',
  base: 'Material',
  category: 'Recursos 3D',
  icon: 'material',
  properties: [
    { name: 'sky_top_color', type: 'Color', default: () => new Color(0.385, 0.454, 0.55, 1) },
    { name: 'sky_horizon_color', type: 'Color', default: () => new Color(0.646, 0.646, 0.646, 1) },
    { name: 'sky_curve', type: 'float', default: 0.15 },
    { name: 'sky_energy_multiplier', type: 'float', default: 1.0 },
    { name: 'ground_bottom_color', type: 'Color', default: () => new Color(0.2, 0.169, 0.133, 1) },
    { name: 'ground_horizon_color', type: 'Color', default: () => new Color(0.646, 0.646, 0.646, 1) },
    { name: 'ground_curve', type: 'float', default: 0.02 },
    { name: 'ground_energy_multiplier', type: 'float', default: 1.0 },
    { name: 'sun_angle_max', type: 'float', default: 30.0 },
    { name: 'sun_curve', type: 'float', default: 0.15 },
    { name: 'use_debanding', type: 'bool', default: true },
  ],
  brief: 'Material de cielo procedural (gradiente).',
});

export class Sky extends Resource {
  constructor() {
    super();
    this.sky_material = null;
    this.process_mode = 0;
    this.radiance_size = 3;
  }
  set_material(material) { this.sky_material = material || null; }
  get_material() { return this.sky_material; }
}
register_fallback(Sky, {
  name: 'Sky',
  base: 'Resource',
  category: 'Recursos 3D',
  icon: 'sky',
  properties: [
    { name: 'sky_material', type: 'Material', default: null },
    { name: 'process_mode', type: 'int', default: 0 },
    { name: 'radiance_size', type: 'int', default: 3 },
  ],
  brief: 'Cielo usado como fondo y fuente de luz ambiental.',
});

export class Environment extends Resource {
  constructor() {
    super();
    this.background_mode = BG_CLEAR_COLOR;
    this.background_color = new Color(0.3, 0.3, 0.3, 1);
    this.background_energy_multiplier = 1.0;
    this.background_intensity = 1.0;
    this.background_canvas_max_layer = 0;
    this.background_camera_feed_id = 0;
    this.sky = null;
    this.ambient_light_source = AMBIENT_SOURCE_BG;
    this.ambient_light_color = new Color(0, 0, 0, 1);
    this.ambient_light_sky_contribution = 1.0;
    this.ambient_light_energy = 1.0;
    this.ambient_light_reflection_color = new Color(0, 0, 0, 1);
    this.reflected_light_source = 0;
    this.tonemap_mode = TONE_MAPPER_LINEAR;
    this.tonemap_exposure = 1.0;
    this.tonemap_white = 1.0;
    this.fog_enabled = false;
    this.fog_mode = 0;
    this.fog_light_color = new Color(0.5, 0.6, 0.7, 1);
    this.fog_light_energy = 1.0;
    this.fog_sun_scatter = 0.0;
    this.fog_density = 0.01;
    this.fog_aerial_perspective = 0.0;
    this.fog_sky_affect = 1.0;
    this.fog_height = 0.0;
    this.fog_height_density = 0.0;
    this.fog_depth_curve = 1.0;
    this.fog_depth_begin = 10.0;
    this.fog_depth_end = 100.0;
    this.glow_enabled = false;
    this.glow_intensity = 0.8;
    this.glow_strength = 1.0;
    this.glow_bloom = 0.0;
    this.glow_blend_mode = 1;
    this.ssao_enabled = false;
    this.ssao_radius = 1.0;
    this.ssao_intensity = 2.0;
    this.ssil_enabled = false;
    this.sdfgi_enabled = false;
    this.volumetric_fog_enabled = false;
    this.volumetric_fog_density = 0.05;
    this.adjustment_enabled = false;
    this.adjustment_brightness = 1.0;
    this.adjustment_contrast = 1.0;
    this.adjustment_saturation = 1.0;
  }
}
register_fallback(Environment, {
  name: 'Environment',
  base: 'Resource',
  category: 'Recursos 3D',
  icon: 'environment',
  properties: [
    { name: 'background_mode', type: 'int', default: 0, hint: 'Modo de fondo' },
    { name: 'background_color', type: 'Color', default: () => new Color(0.3, 0.3, 0.3, 1) },
    { name: 'background_energy_multiplier', type: 'float', default: 1.0 },
    { name: 'background_intensity', type: 'float', default: 1.0 },
    { name: 'sky', type: 'Sky', default: null },
    { name: 'ambient_light_source', type: 'int', default: 0, hint: 'Fuente ambiental' },
    { name: 'ambient_light_color', type: 'Color', default: () => new Color(0, 0, 0, 1) },
    { name: 'ambient_light_sky_contribution', type: 'float', default: 1.0 },
    { name: 'ambient_light_energy', type: 'float', default: 1.0 },
    { name: 'tonemap_mode', type: 'int', default: 0, hint: 'Tonemapping' },
    { name: 'tonemap_exposure', type: 'float', default: 1.0 },
    { name: 'tonemap_white', type: 'float', default: 1.0 },
    { name: 'fog_enabled', type: 'bool', default: false },
    { name: 'fog_mode', type: 'int', default: 0 },
    { name: 'fog_light_color', type: 'Color', default: () => new Color(0.5, 0.6, 0.7, 1) },
    { name: 'fog_light_energy', type: 'float', default: 1.0 },
    { name: 'fog_density', type: 'float', default: 0.01 },
    { name: 'fog_aerial_perspective', type: 'float', default: 0.0 },
    { name: 'fog_sky_affect', type: 'float', default: 1.0 },
    { name: 'fog_depth_begin', type: 'float', default: 10.0 },
    { name: 'fog_depth_end', type: 'float', default: 100.0 },
    { name: 'glow_enabled', type: 'bool', default: false },
    { name: 'glow_intensity', type: 'float', default: 0.8 },
    { name: 'ssao_enabled', type: 'bool', default: false },
    { name: 'ssil_enabled', type: 'bool', default: false },
    { name: 'sdfgi_enabled', type: 'bool', default: false },
    { name: 'volumetric_fog_enabled', type: 'bool', default: false },
    { name: 'adjustment_enabled', type: 'bool', default: false },
    { name: 'adjustment_brightness', type: 'float', default: 1.0 },
    { name: 'adjustment_contrast', type: 'float', default: 1.0 },
    { name: 'adjustment_saturation', type: 'float', default: 1.0 },
  ],
  brief: 'Configuración global de entorno: fondo, ambiente, niebla y tonemapping.',
});

export class WorldEnvironment extends Node {
  constructor() {
    super();
    this.environment = null;
    this.camera_attributes = null;
    this.compositor = null;
  }
  set_environment(env) { this.environment = env || null; }
  get_environment() { return this.environment; }
  set_camera_attributes(attrs) { this.camera_attributes = attrs || null; }
  get_camera_attributes() { return this.camera_attributes; }
}

ClassDB.register_class(WorldEnvironment, {
  name: 'WorldEnvironment',
  base: 'Node',
  category: 'Nodos 3D',
  icon: 'environment',
  properties: [
    { name: 'environment', type: 'Environment', default: null },
    { name: 'camera_attributes', type: 'CameraAttributes', default: null },
    { name: 'compositor', type: 'Compositor', default: null },
  ],
  brief: 'Aplica un Environment (fondo, niebla, tonemapping) al mundo.',
});

// ═══════════════════════════════════════════════════════════
// LABEL3D — texto en el mundo 3D
// ═══════════════════════════════════════════════════════════
export const BILLBOARD_DISABLED = 0;
export const BILLBOARD_ENABLED = 1;
export const BILLBOARD_FIXED_Y = 2;

export const ALPHA_CUT_DISABLED = 0;
export const ALPHA_CUT_DISCARD = 1;
export const ALPHA_CUT_OPAQUE_PREPASS = 2;
export const ALPHA_CUT_HASH = 3;

export const HORIZONTAL_ALIGNMENT_LEFT = 0;
export const HORIZONTAL_ALIGNMENT_CENTER = 1;
export const HORIZONTAL_ALIGNMENT_RIGHT = 2;
export const HORIZONTAL_ALIGNMENT_FILL = 3;
export const VERTICAL_ALIGNMENT_TOP = 0;
export const VERTICAL_ALIGNMENT_CENTER = 1;
export const VERTICAL_ALIGNMENT_BOTTOM = 2;

export class Label3D extends GeometryInstance3D {
  constructor() {
    super();
    this.text = '';
    this.font = null;
    this.font_size = 32;
    this.outline_size = 0;
    this.modulate = new Color(1, 1, 1, 1);
    this.outline_modulate = new Color(0, 0, 0, 1);
    this.texture_filter = 0;
    this.render_priority = 0;
    this.outline_render_priority = -1;
    this.alpha_cut = ALPHA_CUT_DISABLED;
    this.alpha_scissor_threshold = 0.5;
    this.alpha_hash_scale = 1.0;
    this.alpha_antialiasing_mode = 1;
    this.billboard = BILLBOARD_DISABLED;
    this.shaded = false;
    this.double_sided = true;
    this.no_depth_test = false;
    this.fixed_size = false;
    this.depth_draw = 0;
    this.pixel_size = 0.005;
    this.offset = new Vector2();
    this.uppercase = false;
    this.line_spacing = 0;
    this.width = 500;
    this.autowrap_mode = 0;
    this.text_direction = 0;
    this.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER;
    this.vertical_alignment = VERTICAL_ALIGNMENT_CENTER;
    this.justify_flags = 3;
    this.language = '';
    this.structured_text_bidi_override = 0;
    this.__version = 0;              // se incrementa al cambiar algo visual
  }

  __bump() { this.__version++; }

  set_text(text) {
    const t = text === null || text === undefined ? '' : String(text);
    if (t !== this.text) { this.text = t; this.__bump(); }
  }
  get_text() { return this.text; }

  set_font_size(size) { this.font_size = Math.max(1, size | 0); this.__bump(); }
  get_font_size() { return this.font_size; }

  set_modulate(color) { this.modulate = to_color(color); this.__bump(); }
  get_modulate() { return this.modulate.clone(); }

  set_outline_modulate(color) { this.outline_modulate = to_color(color); this.__bump(); }
  get_outline_modulate() { return this.outline_modulate.clone(); }

  set_outline_size(size) { this.outline_size = Math.max(0, size | 0); this.__bump(); }
  get_outline_size() { return this.outline_size; }

  set_billboard(mode) { this.billboard = clamp(mode | 0, 0, 2); this.__bump(); }
  get_billboard() { return this.billboard; }

  set_pixel_size(size) { this.pixel_size = Math.max(1e-5, +size || 0.005); this.__bump(); }
  get_pixel_size() { return this.pixel_size; }

  set_uppercase(enabled) { this.uppercase = !!enabled; this.__bump(); }
  is_uppercase() { return this.uppercase; }

  set_line_spacing(spacing) { this.line_spacing = +spacing || 0; this.__bump(); }
  get_line_spacing() { return this.line_spacing; }

  set_width(px) { this.width = Math.max(1, +px || 500); this.__bump(); }
  get_width() { return this.width; }

  set_autowrap_mode(mode) { this.autowrap_mode = mode | 0; this.__bump(); }
  get_autowrap_mode() { return this.autowrap_mode; }

  set_horizontal_alignment(align) { this.horizontal_alignment = align | 0; this.__bump(); }
  set_vertical_alignment(align) { this.vertical_alignment = align | 0; this.__bump(); }

  /** Texto efectivo (aplica mayúsculas si corresponde). */
  __display_text() {
    return this.uppercase ? String(this.text).toUpperCase() : String(this.text);
  }

  /**
   * Medición aproximada del texto en píxeles de fuente. No se carga ninguna
   * fuente real aquí (el renderizador usa el canvas del navegador); esta
   * estimación sirve para el AABB, el editor y las pruebas headless.
   */
  __measure() {
    const lines = this.__display_text().split('\n');
    const line_height = this.font_size * 1.25 + this.line_spacing;
    let max_w = 0;
    for (const l of lines) max_w = Math.max(max_w, l.length * this.font_size * 0.55);
    if (max_w === 0) max_w = this.font_size * 0.55;
    const outline = this.outline_size * 2;
    return {
      width: Math.max(1, max_w + outline),
      height: Math.max(1, lines.length * line_height + outline),
      lines: lines.length,
      line_height,
    };
  }

  /** Tamaño en unidades del mundo (píxeles × pixel_size). */
  get_world_size() {
    const m = this.__measure();
    return new Vector2(m.width * this.pixel_size, m.height * this.pixel_size);
  }

  get_aabb() {
    if (this.custom_aabb) return this.custom_aabb.clone();
    const s = this.get_world_size();
    return new AABB(new Vector3(-s.x * 0.5, -s.y * 0.5, -0.01), new Vector3(s.x, s.y, 0.02));
  }

  generate_mipmaps() { this.__bump(); }
  set_texture_filter(mode) { this.texture_filter = mode | 0; this.__bump(); }
  get_texture_filter() { return this.texture_filter; }
  set_render_priority(priority) { this.render_priority = priority | 0; }
  get_render_priority() { return this.render_priority; }
}

ClassDB.register_class(Label3D, {
  name: 'Label3D',
  base: 'GeometryInstance3D',
  category: 'Nodos 3D',
  icon: 'label3d',
  properties: [
    { name: 'text', type: 'String', default: '' },
    { name: 'font', type: 'Font', default: null },
    { name: 'font_size', type: 'int', default: 32 },
    { name: 'outline_size', type: 'int', default: 0 },
    { name: 'modulate', type: 'Color', default: () => new Color(1, 1, 1, 1) },
    { name: 'outline_modulate', type: 'Color', default: () => new Color(0, 0, 0, 1) },
    { name: 'texture_filter', type: 'int', default: 0 },
    { name: 'render_priority', type: 'int', default: 0 },
    { name: 'alpha_cut', type: 'int', default: 0 },
    { name: 'alpha_scissor_threshold', type: 'float', default: 0.5 },
    { name: 'billboard', type: 'int', default: 0, hint: 'Billboard' },
    { name: 'shaded', type: 'bool', default: false },
    { name: 'double_sided', type: 'bool', default: true },
    { name: 'no_depth_test', type: 'bool', default: false },
    { name: 'fixed_size', type: 'bool', default: false },
    { name: 'pixel_size', type: 'float', default: 0.005 },
    { name: 'offset', type: 'Vector2', default: () => new Vector2() },
    { name: 'uppercase', type: 'bool', default: false },
    { name: 'line_spacing', type: 'float', default: 0 },
    { name: 'width', type: 'float', default: 500 },
    { name: 'autowrap_mode', type: 'int', default: 0 },
    { name: 'text_direction', type: 'int', default: 0 },
    { name: 'horizontal_alignment', type: 'int', default: 1 },
    { name: 'vertical_alignment', type: 'int', default: 1 },
    { name: 'language', type: 'String', default: '' },
  ],
  brief: 'Texto 3D con contorno, billboard y tamaño en píxeles.',
});

// ═══════════════════════════════════════════════════════════
// SPRITE3D — textura plana en el mundo 3D
// ═══════════════════════════════════════════════════════════
export const SPRITE3D_AXIS_X = 0;
export const SPRITE3D_AXIS_Y = 1;
export const SPRITE3D_AXIS_Z = 2;

export class Sprite3D extends GeometryInstance3D {
  constructor() {
    super();
    this.texture = null;
    this.modulate = new Color(1, 1, 1, 1);
    this.pixel_size = 0.01;
    this.axis = SPRITE3D_AXIS_Z;
    this.billboard = BILLBOARD_DISABLED;
    this.transparent = true;
    this.shaded = false;
    this.double_sided = true;
    this.no_depth_test = false;
    this.fixed_size = false;
    this.alpha_cut = ALPHA_CUT_DISABLED;
    this.texture_filter = 0;
    this.render_priority = 0;
    this.opacity = 1.0;
    this.__version = 0;
  }

  __bump() { this.__version++; }

  set_texture(texture) { this.texture = texture || null; this.__bump(); }
  get_texture() { return this.texture; }

  set_modulate(color) { this.modulate = to_color(color); this.__bump(); }
  get_modulate() { return this.modulate.clone(); }

  set_pixel_size(size) { this.pixel_size = Math.max(1e-5, +size || 0.01); this.__bump(); }
  get_pixel_size() { return this.pixel_size; }

  set_axis(axis) { this.axis = clamp(axis | 0, 0, 2); this.__bump(); }
  get_axis() { return this.axis; }

  set_billboard(mode) { this.billboard = clamp(mode | 0, 0, 2); this.__bump(); }
  get_billboard() { return this.billboard; }
  is_billboard() { return this.billboard !== BILLBOARD_DISABLED; }

  set_opacity(opacity) { this.opacity = clamp(+opacity, 0, 1); this.__bump(); }
  get_opacity() { return this.opacity; }

  /** Tamaño en píxeles de la textura (o 1×1 si aún no hay textura). */
  get_texture_size() {
    const t = this.texture;
    if (!t) return new Vector2(1, 1);
    if (t.get_size) {
      const s = t.get_size();
      if (s) return new Vector2(s.x, s.y);
    }
    if (t.__size) return new Vector2(t.__size.x, t.__size.y);
    if (t.image && t.image.width) return new Vector2(t.image.width, t.image.height);
    if (t.width) return new Vector2(t.width, t.height || 1);
    return new Vector2(1, 1);
  }

  /** Rectángulo del sprite en unidades del mundo. */
  get_rect() {
    const s = this.get_texture_size();
    return new Vector2(s.x * this.pixel_size, s.y * this.pixel_size);
  }

  get_aabb() {
    if (this.custom_aabb) return this.custom_aabb.clone();
    const r = this.get_rect();
    // Según el eje, el sprite ocupa X/Y (Z), X/Z (Y) o Y/Z (X).
    if (this.axis === SPRITE3D_AXIS_Y) {
      return new AABB(new Vector3(-r.x * 0.5, -0.001, -r.y * 0.5), new Vector3(r.x, 0.002, r.y));
    }
    if (this.axis === SPRITE3D_AXIS_X) {
      return new AABB(new Vector3(-0.001, -r.x * 0.5, -r.y * 0.5), new Vector3(0.002, r.x, r.y));
    }
    return new AABB(new Vector3(-r.x * 0.5, -r.y * 0.5, -0.001), new Vector3(r.x, r.y, 0.002));
  }
}

ClassDB.register_class(Sprite3D, {
  name: 'Sprite3D',
  base: 'GeometryInstance3D',
  category: 'Nodos 3D',
  icon: 'sprite3d',
  properties: [
    { name: 'texture', type: 'Texture2D', default: null },
    { name: 'modulate', type: 'Color', default: () => new Color(1, 1, 1, 1) },
    { name: 'pixel_size', type: 'float', default: 0.01 },
    { name: 'axis', type: 'int', default: 2 },
    { name: 'billboard', type: 'int', default: 0, hint: 'Billboard' },
    { name: 'transparent', type: 'bool', default: true },
    { name: 'shaded', type: 'bool', default: false },
    { name: 'double_sided', type: 'bool', default: true },
    { name: 'no_depth_test', type: 'bool', default: false },
    { name: 'fixed_size', type: 'bool', default: false },
    { name: 'alpha_cut', type: 'int', default: 0 },
    { name: 'texture_filter', type: 'int', default: 0 },
    { name: 'render_priority', type: 'int', default: 0 },
    { name: 'opacity', type: 'float', default: 1.0 },
  ],
  brief: 'Sprite con textura orientado en un plano 3D.',
});

// ═══════════════════════════════════════════════════════════
// MARKER3D — punto de referencia (solo visible en el editor)
// ═══════════════════════════════════════════════════════════
export class Marker3D extends Node3D {
  constructor() {
    super();
    this.gizmo_extents = 0.25;
  }
  set_gizmo_extents(extents) { this.gizmo_extents = Math.max(0.01, +extents || 0.25); }
  get_gizmo_extents() { return this.gizmo_extents; }
}

ClassDB.register_class(Marker3D, {
  name: 'Marker3D',
  base: 'Node3D',
  category: 'Nodos 3D',
  icon: 'marker',
  properties: [
    { name: 'gizmo_extents', type: 'float', default: 0.25 },
  ],
  brief: 'Marcador de posición auxiliar (no se renderiza en el juego).',
});

// ═══════════════════════════════════════════════════════════
// CURVE3D — curva de Bézier cúbica con puntos de control
// ═══════════════════════════════════════════════════════════
export class Curve3D extends Resource {
  constructor() {
    super();
    this.bake_interval = 0.2;
    this.up_vector_enabled = true;
    this.__points = [];          // {position, in, out}
    this.__baked = null;         // caché de puntos horneados
    this.__lengths = null;       // longitudes acumuladas
    this.__length = 0;
  }

  __invalidate() {
    this.__baked = null;
    this.__lengths = null;
    this.__length = 0;
    this.emit_signal('changed');
  }

  add_point(position, in_handle = null, out_handle = null, index = -1) {
    const pt = {
      position: to_vector3(position),
      in: to_vector3(in_handle),
      out: to_vector3(out_handle),
    };
    if (index < 0 || index >= this.__points.length) this.__points.push(pt);
    else this.__points.splice(index, 0, pt);
    this.__invalidate();
    return this.__points.length;
  }

  remove_point(index) {
    if (index < 0 || index >= this.__points.length) return;
    this.__points.splice(index, 1);
    this.__invalidate();
  }

  clear_points() {
    this.__points = [];
    this.__invalidate();
  }

  get_point_count() { return this.__points.length; }

  get_point_position(index) {
    return this.__points[index] ? this.__points[index].position.clone() : new Vector3();
  }
  set_point_position(index, position) {
    if (!this.__points[index]) return;
    this.__points[index].position = to_vector3(position);
    this.__invalidate();
  }

  get_point_in(index) {
    return this.__points[index] ? this.__points[index].in.clone() : new Vector3();
  }
  set_point_in(index, v) {
    if (!this.__points[index]) return;
    this.__points[index].in = to_vector3(v);
    this.__invalidate();
  }

  get_point_out(index) {
    return this.__points[index] ? this.__points[index].out.clone() : new Vector3();
  }
  set_point_out(index, v) {
    if (!this.__points[index]) return;
    this.__points[index].out = to_vector3(v);
    this.__invalidate();
  }

  set_bake_interval(interval) {
    this.bake_interval = Math.max(0.001, +interval || 0.2);
    this.__invalidate();
  }
  get_bake_interval() { return this.bake_interval; }

  /** Número de muestras por segmento, proporcional a la longitud del control. */
  __steps_for_segment(i) {
    const p0 = this.__points[i], p1 = this.__points[i + 1];
    if (!p0 || !p1) return 1;
    const a = p0.position, b = p0.position.add(p0.out);
    const c = p1.position.add(p1.in), d = p1.position;
    const rough = a.distance_to(b) + b.distance_to(c) + c.distance_to(d);
    return Math.max(1, Math.ceil(rough / this.bake_interval));
  }

  /** Hornea la polilínea (se cachea hasta que la curva cambie). */
  __bake() {
    if (this.__baked) return this.__baked;
    const pts = [];
    if (this.__points.length === 1) {
      pts.push({ position: this.__points[0].position.clone(), tangent: new Vector3(0, 0, 1), dist: 0 });
    } else {
      for (let i = 0; i < this.__points.length - 1; i++) {
        const p0 = this.__points[i], p1 = this.__points[i + 1];
        const c0 = p0.position, c1 = p0.position.add(p0.out);
        const c2 = p1.position.add(p1.in), c3 = p1.position;
        const steps = this.__steps_for_segment(i);
        for (let s = 0; s < steps; s++) {
          const t = s / steps;
          pts.push({ position: cubic_bezier_vec3(c0, c1, c2, c3, t), tangent: cubic_bezier_tangent(c0, c1, c2, c3, t), dist: 0 });
        }
      }
      const last = this.__points[this.__points.length - 1];
      const prev = this.__points[this.__points.length - 2];
      const tan = last.position.sub(prev.position.add(prev.out));
      pts.push({ position: last.position.clone(), tangent: tan, dist: 0 });
    }
    // Longitudes acumuladas.
    const lengths = [0];
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      total += pts[i].position.distance_to(pts[i - 1].position);
      lengths.push(total);
    }
    this.__baked = pts;
    this.__lengths = lengths;
    this.__length = total;
    return pts;
  }

  get_baked_length() {
    this.__bake();
    return this.__length;
  }

  get_baked_points() {
    return this.__bake().map(p => p.position.clone());
  }

  /** Punto de la polilínea horneada a una distancia dada. */
  sample_baked(offset, _cubic = true) {
    const pts = this.__bake();
    if (pts.length === 0) return new Vector3();
    if (pts.length === 1) return pts[0].position.clone();
    const total = this.__length;
    let d = clamp(offset, 0, total);
    // Búsqueda binaria de la longitud acumulada.
    let lo = 0, hi = this.__lengths.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (this.__lengths[mid] <= d) lo = mid; else hi = mid;
    }
    const seg_len = this.__lengths[hi] - this.__lengths[lo];
    const t = seg_len > 1e-9 ? (d - this.__lengths[lo]) / seg_len : 0;
    return pts[lo].position.lerp(pts[hi].position, t);
  }

  /** Punto a una fracción [0,1] de la longitud total. */
  samplef(f) {
    return this.sample_baked(clamp(f, 0, 1) * this.get_baked_length());
  }

  /** Muestra posición y tangente normalizada a una distancia dada. */
  sample_baked_tangent(offset) {
    const pts = this.__bake();
    if (pts.length === 0) return { position: new Vector3(), tangent: new Vector3(0, 0, 1) };
    if (pts.length === 1) return { position: pts[0].position.clone(), tangent: new Vector3(0, 0, 1) };
    const d = clamp(offset, 0, this.__length);
    let lo = 0, hi = this.__lengths.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (this.__lengths[mid] <= d) lo = mid; else hi = mid;
    }
    const t = this.__lengths[hi] - this.__lengths[lo] > 1e-9
      ? (d - this.__lengths[lo]) / (this.__lengths[hi] - this.__lengths[lo]) : 0;
    const position = pts[lo].position.lerp(pts[hi].position, t);
    let tangent = pts[hi].position.sub(pts[lo].position);
    if (tangent.length_squared() < 1e-12) tangent = pts[hi].tangent.clone();
    if (tangent.length_squared() < 1e-12) tangent = new Vector3(0, 0, 1);
    return { position, tangent: tangent.normalized() };
  }

  /** Transformada (posición + orientación mirando a la tangente). */
  sample_baked_with_rotation(offset, _cubic = true, _apply_tilt = false) {
    const s = this.sample_baked_tangent(offset);
    const basis = Basis.looking_at(s.tangent, new Vector3(0, 1, 0));
    return new Transform3D(basis, s.position);
  }

  /** Convierte la curva en una polilínea con un máximo de subdivisiones. */
  tessellate(max_stages = 5, tolerance = 0.2) {
    const pts = this.__bake();
    if (pts.length <= 2) return pts.map(p => p.position.clone());
    const out = [];
    let last = pts[0].position;
    out.push(last);
    for (let i = 1; i < pts.length - 1; i++) {
      if (pts[i].position.distance_to(last) >= tolerance) {
        out.push(pts[i].position);
        last = pts[i].position;
      }
    }
    out.push(pts[pts.length - 1].position);
    return out;
  }

  get_baked_length_no_cache() { return this.get_baked_length(); }
}
register_fallback(Curve3D, {
  name: 'Curve3D',
  base: 'Resource',
  category: 'Recursos 3D',
  icon: 'curve',
  properties: [
    { name: 'bake_interval', type: 'float', default: 0.2 },
    { name: 'up_vector_enabled', type: 'bool', default: true },
  ],
  signals: ['changed'],
  brief: 'Curva 3D de Bézier usada por Path3D.',
});

// ═══════════════════════════════════════════════════════════
// PATH3D — ruta en el espacio
// ═══════════════════════════════════════════════════════════
export class Path3D extends Node3D {
  constructor() {
    super();
    this.curve = new Curve3D();
    this.debug_custom_color = new Color(0, 0, 0, 1);
  }
  set_curve(curve) { this.curve = curve || new Curve3D(); }
  get_curve() { return this.curve; }
  get_curve_rid() { return this.curve; }
  set_debug_custom_color(color) { this.debug_custom_color = to_color(color); }
  get_debug_custom_color() { return this.debug_custom_color.clone(); }
}

ClassDB.register_class(Path3D, {
  name: 'Path3D',
  base: 'Node3D',
  category: 'Nodos 3D',
  icon: 'path3d',
  properties: [
    { name: 'curve', type: 'Curve3D', default: () => new Curve3D() },
    { name: 'debug_custom_color', type: 'Color', default: () => new Color(0, 0, 0, 1) },
  ],
  brief: 'Ruta 3D; sus hijos PathFollow3D se mueven a lo largo de ella.',
});

// ═══════════════════════════════════════════════════════════
// PATHFOLLOW3D — sigue la curva del Path3D padre
// ═══════════════════════════════════════════════════════════
export const PATH_ROTATION_NONE = 0;
export const PATH_ROTATION_Y = 1;
export const PATH_ROTATION_XY = 2;
export const PATH_ROTATION_XYZ = 3;

export class PathFollow3D extends Node3D {
  constructor() {
    super();
    this.progress = 0.0;
    this.progress_ratio = 0.0;
    this.loop = true;
    this.rotation_mode = PATH_ROTATION_XYZ;
    this.tilt_enabled = true;
    this.cubic_interp = true;
    this.h_offset = 0.0;
    this.v_offset = 0.0;
    this.use_model_front = false;
    this.__dirty = true;
  }

  /** Curva del Path3D ancestro más cercano (o null). */
  get_curve() {
    let p = this.get_parent();
    while (p) {
      if (p instanceof Path3D) return p.curve;
      p = p.get_parent();
    }
    return null;
  }

  __curve_length() {
    const c = this.get_curve();
    return c ? c.get_baked_length() : 0;
  }

  set_progress(progress) {
    const len = this.__curve_length();
    let p = +progress || 0;
    if (len > 0) {
      if (this.loop) p = posmod(p, len);
      else p = clamp(p, 0, len);
    } else {
      p = 0;
    }
    this.progress = p;
    this.progress_ratio = len > 0 ? p / len : 0;
    this.__dirty = true;
    this.update_progress_transform();
  }
  get_progress() { return this.progress; }

  set_progress_ratio(ratio) {
    const len = this.__curve_length();
    const r = clamp(+ratio || 0, 0, 1);
    this.progress_ratio = r;
    this.progress = r * len;
    this.__dirty = true;
    this.update_progress_transform();
  }
  get_progress_ratio() { return this.progress_ratio; }

  set_loop(enabled) { this.loop = !!enabled; }
  has_loop() { return this.loop; }

  set_rotation_mode(mode) { this.rotation_mode = clamp(mode | 0, 0, 3); this.update_progress_transform(); }
  get_rotation_mode() { return this.rotation_mode; }

  set_tilt_enabled(enabled) { this.tilt_enabled = !!enabled; this.update_progress_transform(); }
  is_tilt_enabled() { return this.tilt_enabled; }

  set_cubic_interpolation(enabled) { this.cubic_interp = !!enabled; }
  get_cubic_interpolation() { return this.cubic_interp; }

  set_h_offset(offset) { this.h_offset = +offset || 0; this.update_progress_transform(); }
  get_h_offset() { return this.h_offset; }
  set_v_offset(offset) { this.v_offset = +offset || 0; this.update_progress_transform(); }
  get_v_offset() { return this.v_offset; }

  set_use_model_front(enabled) { this.use_model_front = !!enabled; }
  is_using_model_front() { return this.use_model_front; }

  /**
   * Recalcula posición y orientación a partir de la curva. El renderizador la
   * invoca cada frame para que los cambios en la curva se reflejen al instante.
   */
  update_progress_transform() {
    const curve = this.get_curve();
    if (!curve) return;
    const len = curve.get_baked_length();
    if (len <= 0) return;
    const offset = this.loop ? posmod(this.progress, len) : clamp(this.progress, 0, len);
    const s = curve.sample_baked_tangent(offset);
    const tangent = s.tangent;
    let up = new Vector3(0, 1, 0);
    if (Math.abs(tangent.dot(up)) > 0.999) up = new Vector3(1, 0, 0);

    // Marco de referencia: derecha = tangente × arriba; arriba' = derecha × tangente.
    const right = tangent.cross(up).normalized();
    const real_up = right.cross(tangent).normalized();

    const pos = s.position
      .add(right.mul(this.h_offset))
      .add(real_up.mul(this.v_offset));
    this.position = pos;

    if (this.rotation_mode === PATH_ROTATION_NONE) {
      this.rotation = new Vector3();
      this.__dirty = false;
      return;
    }
    const look_target = this.use_model_front ? pos.add(tangent) : pos.sub(tangent);
    const basis = Basis.looking_at(look_target.sub(pos), real_up, this.use_model_front);
    let euler = basis_to_euler(basis);
    if (this.rotation_mode === PATH_ROTATION_Y) {
      euler = new Vector3(0, euler.y, 0);
    } else if (this.rotation_mode === PATH_ROTATION_XY) {
      euler = new Vector3(euler.x, euler.y, 0);
    }
    this.rotation = euler;
    this.__dirty = false;
  }

  /** Avanza el progreso (equivalente a `progress += delta`). */
  advance(delta) { this.set_progress(this.progress + delta); }

  /** Postura correctiva estática de Godot (aquí devuelve la misma transformada). */
  static correct_posture(transform, rotation_mode) {
    const euler = basis_to_euler(transform.basis);
    let e = euler;
    if (rotation_mode === PATH_ROTATION_Y) e = new Vector3(0, euler.y, 0);
    else if (rotation_mode === PATH_ROTATION_XY) e = new Vector3(euler.x, euler.y, 0);
    return new Transform3D(new Basis().from_euler(e), transform.origin);
  }
}

ClassDB.register_class(PathFollow3D, {
  name: 'PathFollow3D',
  base: 'Node3D',
  category: 'Nodos 3D',
  icon: 'pathfollow',
  properties: [
    { name: 'progress', type: 'float', default: 0.0 },
    { name: 'progress_ratio', type: 'float', default: 0.0 },
    { name: 'loop', type: 'bool', default: true },
    { name: 'rotation_mode', type: 'int', default: 3, hint: 'Modo de rotación' },
    { name: 'tilt_enabled', type: 'bool', default: true },
    { name: 'cubic_interp', type: 'bool', default: true },
    { name: 'h_offset', type: 'float', default: 0.0 },
    { name: 'v_offset', type: 'float', default: 0.0 },
    { name: 'use_model_front', type: 'bool', default: false },
  ],
  brief: 'Se mueve a lo largo de la curva del Path3D padre.',
});

// ═══════════════════════════════════════════════════════════
// PARTÍCULAS
//
// En Godot, GPUParticles3D procesa las partículas en la GPU mediante un
// ParticleProcessMaterial y CPUParticles3D las simula en la CPU. En la web
// ambas se simulan en CPU (para poder renderizarlas con THREE.Points) y
// comparten la misma base: dirección en cono, gravedad, velocidad inicial,
// escala, color, explosividad y emisión única o continua.
// ═══════════════════════════════════════════════════════════
export const EMISSION_SHAPE_POINT = 0;
export const EMISSION_SHAPE_SPHERE = 1;
export const EMISSION_SHAPE_SPHERE_SURFACE = 2;
export const EMISSION_SHAPE_BOX = 3;
export const EMISSION_SHAPE_POINTS = 4;
export const EMISSION_SHAPE_DIRECTED_POINTS = 5;
export const EMISSION_SHAPE_RING = 6;

export const PARTICLE_FLAG_ALIGN_Y_TO_VELOCITY = 0;
export const PARTICLE_FLAG_ROTATE_Y = 1;
export const PARTICLE_FLAG_DISABLE_Z = 2;

export const PARTICLE_DRAW_ORDER_INDEX = 0;
export const PARTICLE_DRAW_ORDER_LIFETIME = 1;
export const PARTICLE_DRAW_ORDER_REVERSE_LIFETIME = 2;
export const PARTICLE_DRAW_ORDER_VIEW_DEPTH = 3;

/** Generador pseudoaleatorio local (no altera la semilla global del motor). */
function prand() { return Math.random(); }
function prand_range(a, b) { return a + prand() * (b - a); }

/**
 * Base compartida de partículas. No se registra en ClassDB: lo hacen
 * GPUParticles3D y CPUParticles3D con su lista de propiedades completa.
 */
export class Particles3DBase extends GeometryInstance3D {
  constructor() {
    super();
    // Propiedades comunes (nombres idénticos a Godot 4).
    this.amount = 8;
    this.lifetime = 1.0;
    this.one_shot = false;
    this.preprocess = 0.0;
    this.explosiveness = 0.0;
    this.randomness = 0.0;
    this.fixed_fps = 30;
    this.fract_delta = true;
    this.interpolate = true;
    this.local_coords = false;
    this.draw_order = PARTICLE_DRAW_ORDER_INDEX;
    this.direction = new Vector3(1, 0, 0);
    this.spread = 45.0;
    this.gravity = new Vector3(0, -9.8, 0);
    this.initial_velocity_min = 1.0;
    this.initial_velocity_max = 1.0;
    this.scale_amount_min = 1.0;
    this.scale_amount_max = 1.0;
    this.color = new Color(1, 1, 1, 1);
    this.emitting = true;
    this.emission_shape = EMISSION_SHAPE_POINT;
    this.emission_sphere_radius = 1.0;
    this.emission_box_extents = new Vector3(1, 1, 1);
    this.emission_points = [];
    this.emission_ring_axis = new Vector3(0, 1, 0);
    this.emission_ring_radius = 1.0;
    this.emission_ring_inner_radius = 0.0;
    this.emission_ring_height = 0.0;
    // Estado de simulación.
    this.__particles = [];
    this.__time = 0;
    this.__finished = false;
    this.__version = 0;             // se incrementa si cambia el número de partículas
    this.__state = {
      positions: new Float32Array(0),
      colors: new Float32Array(0),
      sizes: new Float32Array(0),
      count: 0,
    };
  }

  // ── Configuración ────────────────────────────────────────
  set_amount(amount) {
    const n = clamp(amount | 0, 1, 100000);
    if (n === this.amount) return;
    this.amount = n;
    this.__init_particles(true);
    this.__version++;
  }
  get_amount() { return this.amount; }

  set_lifetime(lifetime) { this.lifetime = Math.max(0.01, +lifetime || 1); this.restart(); }
  get_lifetime() { return this.lifetime; }

  set_one_shot(enabled) { this.one_shot = !!enabled; this.restart(); }
  is_one_shot() { return this.one_shot; }

  set_explosiveness(ratio) { this.explosiveness = clamp(+ratio, 0, 1); }
  get_explosiveness() { return this.explosiveness; }

  set_randomness(ratio) { this.randomness = clamp(+ratio, 0, 1); }
  get_randomness() { return this.randomness; }

  set_preprocess(time) { this.preprocess = Math.max(0, +time || 0); this.restart(); }
  get_preprocess() { return this.preprocess; }

  set_emitting(enabled) {
    const was = this.emitting;
    this.emitting = !!enabled;
    if (this.emitting && !was) this.restart();
  }
  is_emitting() { return this.emitting; }

  set_direction(direction) { this.direction = to_vector3(direction, new Vector3(1, 0, 0)); }
  get_direction() { return this.direction.clone(); }

  set_spread(degrees) { this.spread = clamp(+degrees, 0, 180); }
  get_spread() { return this.spread; }

  set_gravity(gravity) { this.gravity = to_vector3(gravity); }
  get_gravity() { return this.gravity.clone(); }

  set_initial_velocity(min, max = min) {
    this.initial_velocity_min = +min || 0;
    this.initial_velocity_max = Math.max(+max || 0, this.initial_velocity_min);
  }
  get_initial_velocity() { return (this.initial_velocity_min + this.initial_velocity_max) * 0.5; }
  set_initial_velocity_min(v) { this.initial_velocity_min = +v || 0; this.initial_velocity_max = Math.max(this.initial_velocity_max, this.initial_velocity_min); }
  get_initial_velocity_min() { return this.initial_velocity_min; }
  set_initial_velocity_max(v) { this.initial_velocity_max = +v || 0; this.initial_velocity_min = Math.min(this.initial_velocity_min, this.initial_velocity_max); }
  get_initial_velocity_max() { return this.initial_velocity_max; }

  set_scale_amount(min, max = min) {
    this.scale_amount_min = +min || 0;
    this.scale_amount_max = Math.max(+max || 0, this.scale_amount_min);
  }
  get_scale_amount() { return (this.scale_amount_min + this.scale_amount_max) * 0.5; }
  set_scale_amount_min(v) { this.scale_amount_min = +v || 0; this.scale_amount_max = Math.max(this.scale_amount_max, this.scale_amount_min); }
  get_scale_amount_min() { return this.scale_amount_min; }
  set_scale_amount_max(v) { this.scale_amount_max = +v || 0; this.scale_amount_min = Math.min(this.scale_amount_min, this.scale_amount_max); }
  get_scale_amount_max() { return this.scale_amount_max; }

  set_color(color) { this.color = to_color(color); }
  get_color() { return this.color.clone(); }

  set_local_coords(enabled) { this.local_coords = !!enabled; }
  get_local_coords() { return this.local_coords; }

  set_draw_order(order) { this.draw_order = order | 0; }
  get_draw_order() { return this.draw_order; }

  set_emission_shape(shape) { this.emission_shape = shape | 0; }
  get_emission_shape() { return this.emission_shape; }

  set_emission_sphere_radius(radius) { this.emission_sphere_radius = Math.max(0, +radius || 0); }
  get_emission_sphere_radius() { return this.emission_sphere_radius; }

  set_emission_box_extents(extents) { this.emission_box_extents = to_vector3(extents, new Vector3(1, 1, 1)); }
  get_emission_box_extents() { return this.emission_box_extents.clone(); }

  set_emission_points(points) {
    this.emission_points = Array.isArray(points) ? points.map(p => to_vector3(p)) : [];
  }
  get_emission_points() { return this.emission_points.map(p => p.clone()); }

  get_particle_count() { return this.__particles.length; }

  /** Reinicia la simulación: todas las partículas nacen escalonadas. */
  restart() {
    this.__time = 0;
    this.__finished = false;
    this.__init_particles(false);
    if (this.preprocess > 0) {
      // Avanza la simulación sin dibujar para que el sistema arranque "lleno".
      const step = 1 / 30;
      let t = 0;
      while (t < this.preprocess) { this.__simulate(step); t += step; }
    }
  }

  /** Punto inicial de emisión según la forma configurada. */
  __emission_point(out = new Vector3()) {
    switch (this.emission_shape) {
      case EMISSION_SHAPE_SPHERE: {
        // Punto uniforme dentro de la esfera.
        let v;
        do { v = new Vector3(prand() * 2 - 1, prand() * 2 - 1, prand() * 2 - 1); } while (v.length_squared() > 1);
        return v.mul(this.emission_sphere_radius);
      }
      case EMISSION_SHAPE_SPHERE_SURFACE: {
        const z = prand() * 2 - 1;
        const a = prand() * TAU;
        const r = Math.sqrt(Math.max(0, 1 - z * z));
        return new Vector3(r * Math.cos(a), z, r * Math.sin(a)).mul(this.emission_sphere_radius);
      }
      case EMISSION_SHAPE_BOX: {
        const e = this.emission_box_extents;
        return new Vector3(prand_range(-e.x, e.x), prand_range(-e.y, e.y), prand_range(-e.z, e.z));
      }
      case EMISSION_SHAPE_POINTS:
      case EMISSION_SHAPE_DIRECTED_POINTS: {
        if (this.emission_points.length === 0) { out.x = 0; out.y = 0; out.z = 0; return out; }
        return this.emission_points[Math.floor(prand() * this.emission_points.length)].clone();
      }
      case EMISSION_SHAPE_RING: {
        const a = prand() * TAU;
        const r = prand_range(this.emission_ring_inner_radius, this.emission_ring_radius);
        const h = prand_range(-this.emission_ring_height * 0.5, this.emission_ring_height * 0.5);
        // El anillo vive en el plano perpendicular al eje configurado.
        const axis = this.emission_ring_axis.normalized();
        const ref = Math.abs(axis.y) > 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
        const u = ref.cross(axis).normalized();
        const v = axis.cross(u).normalized();
        return u.mul(Math.cos(a) * r).add(v.mul(Math.sin(a) * r)).add(axis.mul(h));
      }
      default:
        out.x = 0; out.y = 0; out.z = 0;
        return out;
    }
  }

  /** Dirección aleatoria dentro del cono (direction ± spread). */
  __random_direction() {
    const axis = this.direction.length_squared() > 1e-9 ? this.direction.normalized() : new Vector3(1, 0, 0);
    const spread_rad = deg_to_rad(this.spread);
    if (spread_rad <= 1e-6) return axis.clone();
    const ref = Math.abs(axis.y) > 0.99 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const u = ref.cross(axis).normalized();
    const v = axis.cross(u).normalized();
    const theta = Math.acos(1 - prand() * (1 - Math.cos(spread_rad)));
    const phi = prand() * TAU;
    return axis.mul(Math.cos(theta))
      .add(u.mul(Math.sin(theta) * Math.cos(phi)))
      .add(v.mul(Math.sin(theta) * Math.sin(phi)))
      .normalized();
  }

  /** Crea el estado inicial de las partículas (edades escalonadas). */
  __init_particles(keep_existing = false) {
    const n = this.amount;
    const arr = [];
    for (let i = 0; i < n; i++) {
      // Emisión continua: edades repartidas en el ciclo de vida.
      // Emisión única: todas nacen casi juntas, con dispersión por explosividad.
      let age;
      if (this.one_shot) {
        age = prand() * this.lifetime * this.explosiveness;
      } else {
        age = (i / Math.max(1, n)) * this.lifetime;
        if (this.explosiveness > 0) age *= (1 - this.explosiveness * prand());
      }
      const p = {
        age: keep_existing && this.__particles[i] ? this.__particles[i].age : age,
        life: this.lifetime * (1 - this.randomness * prand()),
        position: new Vector3(),
        velocity: new Vector3(),
        scale: 1,
        color: this.color.clone(),
        active: true,
      };
      p.life = Math.max(0.01, p.life);
      this.__spawn(p);
      p.age = age;
      arr.push(p);
    }
    this.__particles = arr;
    this.__finished = false;
  }

  /** Reubica una partícula como recién nacida. */
  __spawn(p) {
    p.position = this.__emission_point(new Vector3());
    p.velocity = this.__random_direction().mul(prand_range(this.initial_velocity_min, this.initial_velocity_max));
    p.scale = prand_range(this.scale_amount_min, this.scale_amount_max);
    p.color = this.color.clone();
    p.age = 0;
    p.life = Math.max(0.01, this.lifetime * (1 - this.randomness * prand()));
    p.active = true;
  }

  /** Un paso de simulación; devuelve el estado actualizado para el renderizador. */
  __simulate(dt) {
    dt = Math.min(Math.max(dt, 0), 0.1); // evita saltos enormes tras pausas
    if (!this.emitting && this.__particles.length === 0) return this.__get_state();
    this.__time += dt;
    const n = this.__particles.length;
    let alive = 0;
    for (let i = 0; i < n; i++) {
      const p = this.__particles[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.life) {
        if (this.one_shot && this.__time > this.lifetime) { p.active = false; continue; }
        if (!this.emitting && this.__time > this.lifetime) { p.active = false; continue; }
        this.__spawn(p);
        continue;
      }
      p.velocity = p.velocity.add(this.gravity.mul(dt));
      p.position = p.position.add(p.velocity.mul(dt));
      alive++;
    }
    if (this.one_shot && alive === 0) this.__finished = true;
    return this.__get_state();
  }

  /** Empaqueta el estado en arrays planos (posiciones, colores y escalas). */
  __get_state() {
    const n = this.__particles.length;
    const st = this.__state;
    if (st.positions.length !== n * 3) {
      st.positions = new Float32Array(n * 3);
      st.colors = new Float32Array(n * 3);
      st.sizes = new Float32Array(n);
    }
    let count = 0;
    for (let i = 0; i < n; i++) {
      const p = this.__particles[i];
      if (!p.active) continue;
      st.positions[count * 3] = p.position.x;
      st.positions[count * 3 + 1] = p.position.y;
      st.positions[count * 3 + 2] = p.position.z;
      st.colors[count * 3] = p.color.r;
      st.colors[count * 3 + 1] = p.color.g;
      st.colors[count * 3 + 2] = p.color.b;
      st.sizes[count] = p.scale;
      count++;
    }
    st.count = count;
    return st;
  }

  /** AABB de las partículas en coordenadas locales. */
  get_aabb() {
    if (this.custom_aabb) return this.custom_aabb.clone();
    let mn = null, mx = null;
    for (const p of this.__particles) {
      if (!p.active) continue;
      if (!mn) { mn = p.position.clone(); mx = p.position.clone(); continue; }
      mn.x = Math.min(mn.x, p.position.x); mn.y = Math.min(mn.y, p.position.y); mn.z = Math.min(mn.z, p.position.z);
      mx.x = Math.max(mx.x, p.position.x); mx.y = Math.max(mx.y, p.position.y); mx.z = Math.max(mx.z, p.position.z);
    }
    if (!mn) return new AABB(new Vector3(-0.5, -0.5, -0.5), new Vector3(1, 1, 1));
    return new AABB(mn, mx.sub(mn).add(new Vector3(0.001, 0.001, 0.001)));
  }

  /** Convierte un GPUParticles3D en CPU (equivalente a `convert_from_particles`). */
  convert_from_particles(_particles) {
    push_warning('convert_from_particles(): no se puede copiar el material de proceso GPU en esta versión.');
  }
}

/** Lista de propiedades comunes de partículas (se reutiliza en ambas clases). */
const PARTICLE_PROPERTIES = [
  { name: 'amount', type: 'int', default: 8 },
  { name: 'lifetime', type: 'float', default: 1.0 },
  { name: 'one_shot', type: 'bool', default: false },
  { name: 'preprocess', type: 'float', default: 0.0 },
  { name: 'explosiveness', type: 'float', default: 0.0 },
  { name: 'randomness', type: 'float', default: 0.0 },
  { name: 'fixed_fps', type: 'int', default: 30 },
  { name: 'fract_delta', type: 'bool', default: true },
  { name: 'local_coords', type: 'bool', default: false },
  { name: 'draw_order', type: 'int', default: 0 },
  { name: 'direction', type: 'Vector3', default: () => new Vector3(1, 0, 0) },
  { name: 'spread', type: 'float', default: 45.0, hint: 'Grados' },
  { name: 'gravity', type: 'Vector3', default: () => new Vector3(0, -9.8, 0) },
  { name: 'initial_velocity_min', type: 'float', default: 1.0 },
  { name: 'initial_velocity_max', type: 'float', default: 1.0 },
  { name: 'scale_amount_min', type: 'float', default: 1.0 },
  { name: 'scale_amount_max', type: 'float', default: 1.0 },
  { name: 'color', type: 'Color', default: () => new Color(1, 1, 1, 1) },
  { name: 'emitting', type: 'bool', default: true },
  { name: 'emission_shape', type: 'int', default: 0 },
  { name: 'emission_sphere_radius', type: 'float', default: 1.0 },
  { name: 'emission_box_extents', type: 'Vector3', default: () => new Vector3(1, 1, 1) },
  { name: 'emission_points', type: 'Array', default: () => [] },
  { name: 'emission_ring_axis', type: 'Vector3', default: () => new Vector3(0, 1, 0) },
  { name: 'emission_ring_radius', type: 'float', default: 1.0 },
  { name: 'emission_ring_inner_radius', type: 'float', default: 0.0 },
  { name: 'emission_ring_height', type: 'float', default: 0.0 },
];

export class GPUParticles3D extends Particles3DBase {
  constructor() {
    super();
    this.process_material = null;
    this.draw_pass_1 = null;
    this.draw_pass_2 = null;
    this.draw_pass_3 = null;
    this.draw_pass_4 = null;
    this.trail_enabled = false;
    this.trail_lifetime = 0.3;
    this.collision_base_size = 0.1;
    this.visibility_aabb = new AABB(new Vector3(-4, -4, -4), new Vector3(8, 8, 8));
    this.__init_particles(false);
  }
  set_process_material(material) { this.process_material = material || null; }
  get_process_material() { return this.process_material; }
  set_draw_pass_mesh(pass, mesh) {
    const key = `draw_pass_${pass + 1}`;
    if (key in this) this[key] = mesh || null;
  }
  get_draw_pass_mesh(pass) { return this[`draw_pass_${pass + 1}`] || null; }
  set_trail_enabled(enabled) { this.trail_enabled = !!enabled; }
  is_trail_enabled() { return this.trail_enabled; }
  set_visibility_aabb(aabb) { this.visibility_aabb = aabb instanceof AABB ? aabb.clone() : this.visibility_aabb; }
  get_visibility_aabb() { return this.visibility_aabb.clone(); }
}

ClassDB.register_class(GPUParticles3D, {
  name: 'GPUParticles3D',
  base: 'GeometryInstance3D',
  category: 'Nodos 3D',
  icon: 'particles',
  properties: PARTICLE_PROPERTIES.concat([
    { name: 'interpolate', type: 'bool', default: true },
    { name: 'process_material', type: 'Material', default: null },
    { name: 'draw_pass_1', type: 'Mesh', default: null },
    { name: 'trail_enabled', type: 'bool', default: false },
    { name: 'trail_lifetime', type: 'float', default: 0.3 },
    { name: 'collision_base_size', type: 'float', default: 0.1 },
  ]),
  brief: 'Sistema de partículas (simulado en CPU y dibujado con Points).',
});

export class CPUParticles3D extends Particles3DBase {
  constructor() {
    super();
    this.damping_min = 0.0;
    this.damping_max = 0.0;
    this.angle_min = 0.0;
    this.angle_max = 0.0;
    this.angular_velocity_min = 0.0;
    this.angular_velocity_max = 0.0;
    this.orbit_velocity_min = 0.0;
    this.orbit_velocity_max = 0.0;
    this.linear_accel_min = 0.0;
    this.linear_accel_max = 0.0;
    this.radial_accel_min = 0.0;
    this.radial_accel_max = 0.0;
    this.tangential_accel_min = 0.0;
    this.tangential_accel_max = 0.0;
    this.hue_variation_min = 0.0;
    this.hue_variation_max = 0.0;
    this.lifetime_randomness = 0.0;
    this.particle_flag_align_y = false;
    this.__init_particles(false);
  }

  set_param(param, value) {
    // Parámetros de CPUParticles3D::Parameter (subconjunto implementado).
    const table = {
      0: ['initial_velocity_min', 'initial_velocity_max'],
      1: ['scale_amount_min', 'scale_amount_max'],
      2: ['damping_min', 'damping_max'],
      3: ['angular_velocity_min', 'angular_velocity_max'],
      4: ['orbit_velocity_min', 'orbit_velocity_max'],
      5: ['linear_accel_min', 'linear_accel_max'],
      6: ['radial_accel_min', 'radial_accel_max'],
      7: ['tangential_accel_min', 'tangential_accel_max'],
      8: ['angle_min', 'angle_max'],
      9: ['hue_variation_min', 'hue_variation_max'],
    };
    const pair = table[param];
    if (!pair) return;
    this[pair[0]] = +value;
    this[pair[1]] = +value;
  }
  get_param(param) {
    const table = { 0: 'initial_velocity_min', 1: 'scale_amount_min', 2: 'damping_min', 3: 'angular_velocity_min', 8: 'angle_min', 9: 'hue_variation_min' };
    return table[param] !== undefined ? this[table[param]] : 0;
  }

  set_lifetime_randomness(ratio) { this.lifetime_randomness = clamp(+ratio, 0, 1); }
  get_lifetime_randomness() { return this.lifetime_randomness; }

  /** La simulación CPU añade amortiguación y variación de tono. */
  __simulate(dt) {
    const state = super.__simulate(dt);
    const damping = (this.damping_min + this.damping_max) * 0.5;
    if (damping > 0) {
      for (const p of this.__particles) {
        if (!p.active) continue;
        const f = Math.max(0, 1 - damping * dt);
        p.velocity = p.velocity.mul(f);
      }
    }
    const hue = (this.hue_variation_min + this.hue_variation_max) * 0.5;
    if (Math.abs(hue) > 1e-6) {
      for (const p of this.__particles) {
        if (!p.active) continue;
        const hsv = p.color.to_hsv();
        p.color = Color.from_hsv(posmod(hsv.x + hue, 1), hsv.y, hsv.z, p.color.a);
      }
    }
    return state;
  }
}

ClassDB.register_class(CPUParticles3D, {
  name: 'CPUParticles3D',
  base: 'GeometryInstance3D',
  category: 'Nodos 3D',
  icon: 'particles',
  properties: PARTICLE_PROPERTIES.concat([
    { name: 'damping_min', type: 'float', default: 0.0 },
    { name: 'damping_max', type: 'float', default: 0.0 },
    { name: 'angle_min', type: 'float', default: 0.0 },
    { name: 'angle_max', type: 'float', default: 0.0 },
    { name: 'angular_velocity_min', type: 'float', default: 0.0 },
    { name: 'angular_velocity_max', type: 'float', default: 0.0 },
    { name: 'orbit_velocity_min', type: 'float', default: 0.0 },
    { name: 'orbit_velocity_max', type: 'float', default: 0.0 },
    { name: 'linear_accel_min', type: 'float', default: 0.0 },
    { name: 'linear_accel_max', type: 'float', default: 0.0 },
    { name: 'radial_accel_min', type: 'float', default: 0.0 },
    { name: 'radial_accel_max', type: 'float', default: 0.0 },
    { name: 'tangential_accel_min', type: 'float', default: 0.0 },
    { name: 'tangential_accel_max', type: 'float', default: 0.0 },
    { name: 'hue_variation_min', type: 'float', default: 0.0 },
    { name: 'hue_variation_max', type: 'float', default: 0.0 },
    { name: 'lifetime_randomness', type: 'float', default: 0.0 },
    { name: 'particle_flag_align_y', type: 'bool', default: false },
  ]),
  brief: 'Partículas simuladas en CPU con amortiguación y variación de color.',
});
