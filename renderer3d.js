/**
 * renderer3d.js — Renderizador 3D del editor y del juego basado en Three.js r160.
 *
 * El renderizador mantiene una escena Three.js "espejo" del árbol de nodos del
 * motor. Cada nodo Node3D tiene un Object3D asociado (malla, luz, cámara,
 * etiqueta, puntos de partículas…); en cada frame se sincronizan las
 * transformadas, los materiales y los parámetros visuales, y se dibuja con la
 * cámara del editor (OrbitControls) o con la cámara del juego.
 *
 * Piezas principales:
 *   - `set_root(node)` reconstruye el grafo espejo.
 *   - `sync_node(node)` crea o actualiza el espejo de un nodo concreto.
 *   - `render(dt)` sincroniza, actualiza controles y dibuja.
 *   - `pick(x, y)` / `screen_to_ray(x, y)` para selección en el editor.
 *   - `attach_gizmo(node)` + TransformControls para mover/rotar/escalar.
 *
 * El módulo no toca el DOM al importarse y funciona en headless: si el canvas
 * no puede crear un contexto WebGL, se usa un renderizador nulo que solo
 * contabiliza estadísticas (las pruebas de `tools/test_3d.mjs` lo aprovechan).
 */
import { Vector2, Vector3, Color, Basis, Transform3D, Quaternion, AABB, deg_to_rad, rad_to_deg, clamp, TAU } from '../core/variant.js';
import { push_error, push_warning } from '../core/object.js';
import {
  Camera3D, Label3D, Sprite3D, Marker3D, Path3D, PathFollow3D, WorldEnvironment,
  MeshInstance3D, MultiMeshInstance3D, DirectionalLight3D, OmniLight3D, SpotLight3D,
  GPUParticles3D, CPUParticles3D, Particles3DBase,
  BILLBOARD_DISABLED, BILLBOARD_ENABLED, BILLBOARD_FIXED_Y,
  ALPHA_CUT_DISCARD, ALPHA_CUT_OPAQUE_PREPASS, ALPHA_CUT_HASH,
  HORIZONTAL_ALIGNMENT_LEFT, HORIZONTAL_ALIGNMENT_RIGHT,
  PROJECTION_ORTHOGONAL, quaternion_to_euler,
  ARRAY_VERTEX, ARRAY_NORMAL, ARRAY_COLOR, ARRAY_TEX_UV, ARRAY_INDEX,
  PRIMITIVE_TRIANGLES, PRIMITIVE_TRIANGLE_STRIP,
} from '../scene/nodes3d.js';

// ── Importación de Three.js ─────────────────────────────────
// En el navegador se resuelve `three` por el importmap del editor; en Node
// (pruebas headless) no existe ese mapa, así que se cae a la ruta relativa del
// vendor. Ambas rutas apuntan al mismo archivo, por lo que no se duplica.
let THREE;
try {
  THREE = await import('three');
} catch (_e) {
  try {
    THREE = await import('../../vendor/three.module.js');
  } catch (err) {
    push_error('Renderer3D: no se pudo cargar Three.js', err);
    throw err;
  }
}

/** Carga un complemento de Three (OrbitControls/TransformControls) de forma opcional. */
async function load_addon(name, relative_url) {
  try {
    return await import(`three/addons/${name}.js`);
  } catch (_e) {
    // Sin importmap (o en Node) se intenta la copia del vendor.
  }
  try {
    return await import(relative_url);
  } catch (e) {
    push_warning(`Renderer3D: no se pudo cargar el complemento ${name}`, e?.message || e);
    return null;
  }
}

export { THREE };

// ═══════════════════════════════════════════════════════════
// CONSTANTES
// ═══════════════════════════════════════════════════════════
export const COLOR_FONDO_EDITOR = 0x1f2226;
export const COLOR_SELECCION = 0xffa726;
export const COLOR_GRID_PRINCIPAL = 0x55595e;
export const COLOR_GRID_SECUNDARIO = 0x34383d;
export const TAMANO_GRID_PRINCIPAL = 1000;   // unidades totales
export const DIVISIONES_GRID_PRINCIPAL = 100; // celdas de 10 unidades

const _mat4_tmp = new THREE.Matrix4();
const _quat_tmp = new THREE.Quaternion();
const _vec3_tmp = new THREE.Vector3();
const _vec3_tmp2 = new THREE.Vector3();
const _box_tmp = new THREE.Box3();
const _sphere_tmp = new THREE.Sphere();
const _color_tmp = new THREE.Color();

// ═══════════════════════════════════════════════════════════
// CONVERSIONES BÁSICAS MOTOR <-> THREE
// ═══════════════════════════════════════════════════════════

/** Color del motor (Color) a color de Three. */
export function to_three_color(color, out = new THREE.Color()) {
  if (!color) return out.setRGB(1, 1, 1);
  if (color.isColor) return out.copy(color);
  if (typeof color === 'string') { out.setStyle(color); return out; }
  return out.setRGB(color.r ?? 0, color.g ?? 0, color.b ?? 0);
}

/** Vector3 del motor a vector de Three. */
export function to_three_vector3(v, out = new THREE.Vector3()) {
  if (!v) return out.set(0, 0, 0);
  return out.set(v.x || 0, v.y || 0, v.z || 0);
}

/** Vector3 de Three a Vector3 del motor. */
export function from_three_vector3(v) {
  return new Vector3(v.x, v.y, v.z);
}

/**
 * Matriz local de un Node3D con la convención del motor:
 * columnas = ejes de la Basis (Rz·Ry·Rx) escalados, traslación al final.
 * Se calcula a mano (sin depender de Euler de Three) para que coincida
 * exactamente con `Node3D.get_transform()`.
 */
export function local_matrix_from_node(node, out = new THREE.Matrix4()) {
  const p = node.position || { x: 0, y: 0, z: 0 };
  const r = node.rotation || { x: 0, y: 0, z: 0 };
  const s = node.scale || { x: 1, y: 1, z: 1 };
  const b = new Basis().from_euler(new Vector3(r.x || 0, r.y || 0, r.z || 0));
  const sx = s.x ?? 1, sy = s.y ?? 1, sz = s.z ?? 1;
  return out.set(
    b.x.x * sx, b.y.x * sy, b.z.x * sz, p.x || 0,
    b.x.y * sx, b.y.y * sy, b.z.y * sz, p.y || 0,
    b.x.z * sx, b.y.z * sy, b.z.z * sz, p.z || 0,
    0, 0, 0, 1);
}

/** Matriz de Three a partir de una Transform3D del motor. */
export function matrix_from_transform(t, out = new THREE.Matrix4()) {
  const b = t.basis, o = t.origin;
  return out.set(
    b.x.x, b.y.x, b.z.x, o.x,
    b.x.y, b.y.y, b.z.y, o.y,
    b.x.z, b.y.z, b.z.z, o.z,
    0, 0, 0, 1);
}

/** Transform3D del motor a partir de una matriz de Three (sin escala negativa). */
export function transform_from_matrix(m) {
  const e = m.elements;
  const b = new Basis(
    new Vector3(e[0], e[1], e[2]),
    new Vector3(e[4], e[5], e[6]),
    new Vector3(e[8], e[9], e[10]));
  return new Transform3D(b, new Vector3(e[12], e[13], e[14]));
}

// ═══════════════════════════════════════════════════════════
// GEOMETRÍA: ArrayMesh, PrimitiveMesh y mallas externas
// ═══════════════════════════════════════════════════════════

/** Convierte un array de Vector3 (o Float32Array) a Float32Array de 3 componentes. */
function pack_vec3_array(arr) {
  if (!arr) return null;
  if (arr instanceof Float32Array) return arr;
  const out = new Float32Array(arr.length * 3);
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    out[i * 3] = v.x || 0;
    out[i * 3 + 1] = v.y || 0;
    out[i * 3 + 2] = v.z || 0;
  }
  return out;
}

/** Convierte un array de Vector2 (o Float32Array) a Float32Array de 2 componentes. */
function pack_vec2_array(arr) {
  if (!arr) return null;
  if (arr instanceof Float32Array) return arr;
  const out = new Float32Array(arr.length * 2);
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    out[i * 2] = v.x || 0;
    out[i * 2 + 1] = v.y || 0;
  }
  return out;
}

/** Convierte un array de Color a Float32Array RGB(A) de 3 componentes. */
function pack_color_array(arr) {
  if (!arr) return null;
  if (arr instanceof Float32Array) return arr;
  const out = new Float32Array(arr.length * 3);
  for (let i = 0; i < arr.length; i++) {
    const c = arr[i];
    out[i * 3] = c.r ?? 1;
    out[i * 3 + 1] = c.g ?? 1;
    out[i * 3 + 2] = c.b ?? 1;
  }
  return out;
}

/** Convierte el índice de Godot (array de enteros o typed array) a typed array. */
function pack_index_array(arr) {
  if (!arr) return null;
  if (arr instanceof Uint16Array || arr instanceof Uint32Array) return arr;
  const max = arr.length;
  const out = max > 65535 ? new Uint32Array(arr.length) : new Uint16Array(arr.length);
  for (let i = 0; i < arr.length; i++) out[i] = arr[i] | 0;
  return out;
}

/** Invierte el sentido de las caras (equivale a flip_faces de PrimitiveMesh). */
export function flip_geometry_winding(geometry) {
  const index = geometry.index;
  if (index) {
    const arr = index.array;
    for (let i = 0; i + 2 < arr.length; i += 3) {
      const t = arr[i + 1];
      arr[i + 1] = arr[i + 2];
      arr[i + 2] = t;
    }
    index.needsUpdate = true;
  }
  const normal = geometry.attributes.normal;
  if (normal) {
    for (let i = 0; i < normal.array.length; i++) normal.array[i] = -normal.array[i];
    normal.needsUpdate = true;
  }
  return geometry;
}

/** Geometría a partir de un ArrayMesh (una o varias superficies con grupos). */
export function geometry_from_array_mesh(mesh) {
  const surfaces = mesh.__surfaces || [];
  if (surfaces.length === 0) return null;

  // Si solo hay una superficie se evita el merge y se devuelve directamente.
  if (surfaces.length === 1) {
    const geo = geometry_from_surface(surfaces[0]);
    if (geo && mesh.custom_aabb) geo.boundingBox = to_three_box(mesh.custom_aabb);
    return geo;
  }

  const positions = [];
  const normals = [];
  const uvs = [];
  const colors = [];
  const indices = [];
  let vertex_offset = 0;
  const groups = [];
  let has_normals = false, has_uvs = false, has_colors = false;

  for (let si = 0; si < surfaces.length; si++) {
    const s = surfaces[si];
    const arrays = s.arrays || {};
    const pos = pack_vec3_array(arrays[ARRAY_VERTEX]);
    if (!pos) continue;
    const nrm = pack_vec3_array(arrays[ARRAY_NORMAL]);
    const uv = pack_vec2_array(arrays[ARRAY_TEX_UV]);
    const col = pack_color_array(arrays[ARRAY_COLOR]);
    const idx = pack_index_array(arrays[ARRAY_INDEX]);
    const vcount = pos.length / 3;

    for (let i = 0; i < pos.length; i++) positions.push(pos[i]);
    if (nrm) { has_normals = true; for (let i = 0; i < nrm.length; i++) normals.push(nrm[i]); }
    else { has_normals = false; }
    if (uv) { has_uvs = true; for (let i = 0; i < uv.length; i++) uvs.push(uv[i]); }
    if (col) { has_colors = true; for (let i = 0; i < col.length; i++) colors.push(col[i]); }

    const start = indices.length;
    if (idx) {
      for (let i = 0; i < idx.length; i++) indices.push(idx[i] + vertex_offset);
    } else {
      for (let i = 0; i < vcount; i++) indices.push(i + vertex_offset);
    }
    groups.push({ start, count: indices.length - start, materialIndex: si });
    vertex_offset += vcount;
  }

  if (positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  if (has_normals && normals.length === positions.length) {
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  } else {
    geo.computeVertexNormals();
  }
  if (has_uvs && uvs.length / 2 === positions.length / 3) {
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  }
  if (has_colors && colors.length === positions.length) {
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  }
  const max_index = positions.length / 3;
  geo.setIndex(indices.length > 65535 || max_index > 65535
    ? new THREE.Uint32BufferAttribute(indices, 1)
    : new THREE.Uint16BufferAttribute(indices, 1));
  for (const g of groups) geo.addGroup(g.start, g.count, g.materialIndex);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** Geometría a partir de una superficie de ArrayMesh. */
export function geometry_from_surface(surface) {
  const arrays = surface.arrays || {};
  const pos = pack_vec3_array(arrays[ARRAY_VERTEX]);
  if (!pos) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const nrm = pack_vec3_array(arrays[ARRAY_NORMAL]);
  if (nrm && nrm.length === pos.length) geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  const uv = pack_vec2_array(arrays[ARRAY_TEX_UV]);
  if (uv) geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  const col = pack_color_array(arrays[ARRAY_COLOR]);
  if (col && col.length === pos.length) geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const idx = pack_index_array(arrays[ARRAY_INDEX]);
  if (idx) geo.setIndex(new THREE.BufferAttribute(idx, 1));
  if (!nrm) geo.computeVertexNormals();
  // Modo de dibujo según el tipo de primitiva de Godot.
  const prim = surface.primitive ?? PRIMITIVE_TRIANGLES;
  if (prim === 0) geo.setDrawRange(0, pos.length / 3);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/** AABB del motor a Box3 de Three. */
export function to_three_box(aabb) {
  return new THREE.Box3(
    new THREE.Vector3(aabb.position.x, aabb.position.y, aabb.position.z),
    new THREE.Vector3(aabb.position.x + aabb.size.x, aabb.position.y + aabb.size.y, aabb.position.z + aabb.size.z));
}

/** Prisma triangular (PrismMesh) como BufferGeometry. */
function build_prism_geometry(size, left_to_right = 0.5) {
  const w = size.x, h = size.y, d = size.z;
  const ltr = clamp(left_to_right, 0, 1);
  // Triángulo frontal en el plano X/Y (ápice desplazado según left_to_right).
  const x0 = -w / 2, x1 = w / 2;
  const apex = new Vector3(x0 + w * ltr, h / 2, 0);
  const verts = [
    // cara frontal (+Z)
    new Vector3(x0, -h / 2, d / 2), new Vector3(x1, -h / 2, d / 2), apex.clone(),
    // cara trasera (-Z)
    new Vector3(x0, -h / 2, -d / 2), apex.clone(), new Vector3(x1, -h / 2, -d / 2),
    // base
    new Vector3(x0, -h / 2, -d / 2), new Vector3(x1, -h / 2, -d / 2), new Vector3(x1, -h / 2, d / 2),
    new Vector3(x0, -h / 2, -d / 2), new Vector3(x1, -h / 2, d / 2), new Vector3(x0, -h / 2, d / 2),
    // lateral izquierdo
    new Vector3(x0, -h / 2, -d / 2), new Vector3(x0, -h / 2, d / 2), apex.clone(),
    // lateral derecho
    new Vector3(x1, -h / 2, d / 2), new Vector3(x1, -h / 2, -d / 2), apex.clone(),
  ];
  const geo = new THREE.BufferGeometry();
  const arr = new Float32Array(verts.length * 3);
  for (let i = 0; i < verts.length; i++) {
    arr[i * 3] = verts[i].x; arr[i * 3 + 1] = verts[i].y; arr[i * 3 + 2] = verts[i].z;
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
  geo.computeVertexNormals();
  return geo;
}

/** Geometría a partir de una PrimitiveMesh (por clase o por `__primitive_type`). */
export function geometry_from_primitive(mesh) {
  const cls = mesh.get_class ? mesh.get_class() : (mesh.constructor?.name || '');
  const kind = mesh.__primitive_type || ({
    BoxMesh: 'box', SphereMesh: 'sphere', CylinderMesh: 'cylinder',
    CapsuleMesh: 'capsule', PlaneMesh: 'plane', QuadMesh: 'quad',
    TorusMesh: 'torus', PrismMesh: 'prism',
  })[cls];
  let geo = null;
  switch (kind) {
    case 'box': {
      const s = mesh.size || new Vector3(1, 1, 1);
      geo = new THREE.BoxGeometry(s.x, s.y, s.z,
        Math.max(1, (mesh.subdivide_width | 0) + 1),
        Math.max(1, (mesh.subdivide_height | 0) + 1),
        Math.max(1, (mesh.subdivide_depth | 0) + 1));
      break;
    }
    case 'sphere': {
      const radius = mesh.radius ?? 0.5;
      const height = mesh.height ?? radius * 2;
      const thetaLength = mesh.is_hemisphere ? Math.PI / 2 : Math.PI;
      geo = new THREE.SphereGeometry(radius,
        Math.max(3, mesh.radial_segments | 0), Math.max(2, mesh.rings | 0), 0, TAU, 0, thetaLength);
      // Godot permite esferas "aplastadas" (height < 2·radius).
      if (height > 0 && Math.abs(height - radius * 2) > 1e-6) {
        const sy = height / (radius * 2 * (mesh.is_hemisphere ? 0.5 : 1));
        geo.scale(1, Math.max(1e-4, sy), 1);
      }
      break;
    }
    case 'cylinder': {
      geo = new THREE.CylinderGeometry(
        mesh.top_radius ?? 0.5, mesh.bottom_radius ?? 0.5, mesh.height ?? 2,
        Math.max(3, mesh.radial_segments | 0), Math.max(1, mesh.rings | 0),
        mesh.cap_top === false || mesh.cap_bottom === false);
      break;
    }
    case 'capsule': {
      const r = mesh.radius ?? 0.5;
      const h = Math.max(0.001, (mesh.height ?? 2) - r * 2);
      geo = new THREE.CapsuleGeometry(r, h, Math.max(1, mesh.rings | 0), Math.max(3, mesh.radial_segments | 0));
      break;
    }
    case 'plane': {
      const s = mesh.size || new Vector2(2, 2);
      geo = new THREE.PlaneGeometry(s.x, s.y,
        Math.max(1, (mesh.subdivide_width | 0) + 1),
        Math.max(1, (mesh.subdivide_depth | 0) + 1));
      if ((mesh.orientation ?? 1) === 1) geo.rotateX(-Math.PI / 2);
      const off = mesh.center_offset;
      if (off) geo.translate(off.x || 0, off.y || 0, off.z || 0);
      break;
    }
    case 'quad': {
      const s = mesh.size || new Vector2(1, 1);
      geo = new THREE.PlaneGeometry(s.x, s.y);
      break;
    }
    case 'torus': {
      const inner = mesh.inner_radius ?? 0.5;
      const outer = mesh.outer_radius ?? 1.0;
      const ring = (inner + outer) * 0.5;
      const tube = Math.max(0.001, (outer - inner) * 0.5);
      geo = new THREE.TorusGeometry(ring, tube, Math.max(3, mesh.rings | 0), Math.max(3, mesh.ring_segments | 0));
      break;
    }
    case 'prism': {
      geo = build_prism_geometry(mesh.size || new Vector3(1, 1, 1), mesh.left_to_right ?? 0.5);
      break;
    }
    default:
      return null;
  }
  if (mesh.flip_faces) flip_geometry_winding(geo);
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Geometría de Three a partir de cualquier recurso de malla del motor.
 * Prioriza `__three_geometry()` (extensión), luego ArrayMesh y PrimitiveMesh.
 */
export function geometry_from_mesh(mesh) {
  if (!mesh) return null;
  if (mesh.isBufferGeometry) return mesh;                  // ya es de Three
  if (typeof mesh.__three_geometry === 'function') {
    const g = mesh.__three_geometry();
    if (g) return g;
  }
  const cls = mesh.get_class ? mesh.get_class() : (mesh.constructor?.name || '');
  if (cls === 'ArrayMesh' || Array.isArray(mesh.__surfaces)) {
    return geometry_from_array_mesh(mesh);
  }
  if (cls === 'PrimitiveMesh' || mesh.__primitive_type || /Mesh$/.test(cls)) {
    const g = geometry_from_primitive(mesh);
    if (g) return g;
  }
  return null;
}

/** Clave de caché de la geometría de una malla (cambia si cambian sus parámetros). */
export function geometry_key_for_mesh(mesh) {
  if (!mesh) return 'null';
  if (typeof mesh.__geometry_key === 'function') return mesh.__geometry_key();
  const cls = mesh.get_class ? mesh.get_class() : (mesh.constructor?.name || 'mesh');
  if (cls === 'ArrayMesh' || Array.isArray(mesh.__surfaces)) {
    const surfaces = mesh.__surfaces || [];
    let key = `arraymesh:${surfaces.length}:${mesh.__revision || 0}`;
    for (const s of surfaces) {
      key += `:${(s.arrays?.[ARRAY_VERTEX]?.length || 0)}`;
    }
    return key;
  }
  return `${cls}:${mesh.get_instance_id ? mesh.get_instance_id() : 'x'}:${mesh.__version || 0}`;
}

// ═══════════════════════════════════════════════════════════
// TEXTURAS
// ═══════════════════════════════════════════════════════════

/**
 * Convierte un recurso de textura del motor en THREE.Texture.
 * Soporta: texturas ya creadas por Three, `__three_texture()`, texturas con
 * `image` (HTMLImageElement/Canvas/ImageData), `canvas`, `__url` y
 * `resource_path` (cargadas con TextureLoader).
 */
export function texture_from_resource(texture, loader_cache = null) {
  if (!texture) return null;
  if (texture.isTexture) return texture;
  if (typeof texture.__three_texture === 'function') {
    const t = texture.__three_texture();
    if (t) return t;
  }
  let tex = null;
  const image = texture.image || texture.canvas || texture.bitmap || null;
  if (image) {
    tex = new THREE.Texture(image);
    tex.needsUpdate = true;
  } else {
    const url = texture.__url || texture.resource_path || texture.path || '';
    if (url && typeof document !== 'undefined') {
      const cache = loader_cache || new Map();
      if (cache.has(url)) return cache.get(url);
      tex = new THREE.TextureLoader().load(url, (t) => { t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true; });
      cache.set(url, tex);
    }
  }
  if (!tex) return null;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = texture.repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.wrapT = texture.repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  tex.magFilter = texture.filter === 0 ? THREE.NearestFilter : THREE.LinearFilter;
  return tex;
}

// ═══════════════════════════════════════════════════════════
// MATERIALES
// ═══════════════════════════════════════════════════════════

/** Material por defecto (MeshStandardMaterial gris, como el de Godot). */
export function default_material() {
  return new THREE.MeshStandardMaterial({
    color: 0xcccccc,
    roughness: 0.9,
    metalness: 0.0,
    flatShading: false,
  });
}

/** Mapea el modo de transparencia de Godot (0..4) a propiedades de Three. */
function apply_transparency(mat, transparency) {
  switch (transparency | 0) {
    case 1: // ALPHA
      mat.transparent = true;
      mat.depthWrite = false;
      break;
    case 2: // ALPHA_SCISSOR
      mat.alphaTest = 0.5;
      mat.transparent = false;
      break;
    case 3: // ALPHA_HASH
      mat.alphaTest = 0.33;
      mat.transparent = false;
      break;
    case 4: // ALPHA_DEPTH_PRE_PASS
      mat.transparent = true;
      mat.depthWrite = true;
      break;
    default:
      mat.transparent = false;
      break;
  }
  return mat;
}

/** Material a partir de un descriptor plano `__material_params()`. */
export function material_from_params(params = {}) {
  const color = params.albedo_color || params.color || { r: 1, g: 1, b: 1, a: 1 };
  const opts = {
    color: new THREE.Color(color.r ?? 1, color.g ?? 1, color.b ?? 1),
    roughness: params.roughness ?? 0.9,
    metalness: params.metallic ?? 0.0,
    side: params.cull_mode === 2 ? THREE.DoubleSide : THREE.FrontSide,
  };
  let mat;
  if (params.shading_mode === 2) {
    // Sin iluminación (unshaded): material básico, como BaseMaterial3D unshaded.
    mat = new THREE.MeshBasicMaterial({ color: opts.color, side: opts.side });
  } else {
    mat = new THREE.MeshStandardMaterial(opts);
    if (params.emission_enabled && params.emission) {
      mat.emissive = new THREE.Color(params.emission.r, params.emission.g, params.emission.b);
      mat.emissiveIntensity = params.emission_energy_multiplier ?? 1;
    }
  }
  if (color.a !== undefined && color.a < 1) {
    mat.transparent = true;
    mat.opacity = color.a;
    mat.depthWrite = false;
  }
  apply_transparency(mat, params.transparency || 0);
  if (params.albedo_texture) {
    const t = texture_from_resource(params.albedo_texture);
    if (t) mat.map = t;
  }
  if (params.vertex_color_use_as_albedo) mat.vertexColors = true;
  mat.name = params.name || 'material';
  return mat;
}

/** Material a partir de las propiedades de un StandardMaterial3D/ORMMaterial3D. */
export function material_from_standard(material) {
  const albedo = material.albedo_color || material.albedo || { r: 1, g: 1, b: 1, a: 1 };
  const shading = material.shading_mode ?? 1; // 0 unshaded, 1 per-pixel, 2 per-vertex
  const cull = material.cull_mode ?? 0;
  const side = cull === 2 ? THREE.DoubleSide : (cull === 1 ? THREE.BackSide : THREE.FrontSide);
  const base = { color: new THREE.Color(albedo.r ?? 1, albedo.g ?? 1, albedo.b ?? 1), side };
  let mat;
  if (shading === 0) {
    mat = new THREE.MeshBasicMaterial(base);
  } else {
    mat = new THREE.MeshStandardMaterial({
      ...base,
      roughness: material.roughness ?? 1.0,
      metalness: material.metallic ?? 0.0,
    });
    if (material.emission_enabled) {
      const e = material.emission || { r: 0, g: 0, b: 0 };
      mat.emissive = new THREE.Color(e.r ?? 0, e.g ?? 0, e.b ?? 0);
      mat.emissiveIntensity = material.emission_energy_multiplier ?? 1;
    }
  }
  if ((albedo.a ?? 1) < 1) {
    mat.transparent = true;
    mat.opacity = albedo.a;
    mat.depthWrite = false;
  }
  if (material.transparency) apply_transparency(mat, material.transparency);
  const tex = material.albedo_texture || material.texture;
  if (tex) {
    const t = texture_from_resource(tex);
    if (t) mat.map = t;
  }
  if (material.vertex_color_use_as_albedo) mat.vertexColors = true;
  if (material.uv1_scale) mat.map && (mat.map.repeat.set(material.uv1_scale.x ?? 1, material.uv1_scale.y ?? 1));
  if (material.no_depth_test) mat.depthTest = false;
  mat.name = material.resource_name || 'StandardMaterial3D';
  return mat;
}

/**
 * Convierte un material del motor a THREE.Material.
 * Prioridad: `__to_three()` > `__material_params()` > propiedades de
 * StandardMaterial3D > MeshStandardMaterial por defecto.
 */
export function material_from_resource(material, opts = {}) {
  if (!material) return default_material();
  if (material.isMaterial) return material;                 // ya es de Three
  if (typeof material.__to_three === 'function') {
    try {
      const m = material.__to_three();
      if (m) return m;
    } catch (e) {
      push_warning('material.__to_three() falló; se usa el material por defecto', e?.message || e);
    }
  }
  if (typeof material.__material_params === 'function') {
    return material_from_params(material.__material_params());
  }
  const cls = material.get_class ? material.get_class() : (material.constructor?.name || '');
  if (/Material3D$/.test(cls) || material.albedo_color) {
    return material_from_standard(material);
  }
  const m = default_material();
  if (material.albedo_color) to_three_color(material.albedo_color, m.color);
  return m;
}

// ═══════════════════════════════════════════════════════════
// RENDERIZADOR NULO (sin WebGL, para pruebas y degradación)
// ═══════════════════════════════════════════════════════════

/**
 * Sustituto de WebGLRenderer cuando no hay canvas o no se puede crear el
 * contexto. Cuenta triángulos y llamadas para que `get_stats()` siga siendo
 * útil y permite que toda la lógica de sincronización se ejecute en headless.
 */
export class NullRenderer {
  constructor() {
    this.isNullRenderer = true;
    this.domElement = null;
    this.outputColorSpace = THREE.SRGBColorSpace;
    this.toneMapping = THREE.NoToneMapping;
    this.toneMappingExposure = 1;
    this.shadowMap = { enabled: false, type: THREE.PCFSoftShadowMap, autoUpdate: true };
    this.capabilities = { isWebGL2: false, maxTextureSize: 0 };
    this.info = {
      render: { calls: 0, triangles: 0, points: 0, lines: 0, frame: 0 },
      memory: { geometries: 0, textures: 0 },
      programs: [],
    };
    this.__size = { width: 1, height: 1 };
    this.__pixel_ratio = 1;
  }
  setSize(width, height) { this.__size.width = width; this.__size.height = height; }
  getSize(target = {}) { target.width = this.__size.width; target.height = this.__size.height; return target; }
  setPixelRatio(ratio) { this.__pixel_ratio = ratio; }
  getPixelRatio() { return this.__pixel_ratio; }
  setClearColor() {}
  setScissorTest() {}
  clear() {}
  render(scene, _camera) {
    let triangles = 0, calls = 0, points = 0, lines = 0;
    scene.traverseVisible((obj) => {
      if (obj.isMesh || obj.isPoints || obj.isLine || obj.isSprite) {
        calls++;
        const g = obj.geometry;
        if (obj.isMesh && g) {
          const n = g.index ? g.index.count : (g.attributes.position ? g.attributes.position.count : 0);
          const instances = obj.isInstancedMesh ? obj.count : 1;
          triangles += Math.floor(n / 3) * instances;
        } else if (obj.isPoints && g && g.attributes.position) {
          points += g.attributes.position.count;
        } else if (obj.isLine && g && g.attributes.position) {
          lines += g.attributes.position.count;
        }
      }
    });
    this.info.render.calls = calls;
    this.info.render.triangles = triangles;
    this.info.render.points = points;
    this.info.render.lines = lines;
    this.info.render.frame++;
  }
  compile() {}
  dispose() {}
  forceContextLoss() {}
  forceContextRestore() {}
  getContext() { return null; }
  getRenderTarget() { return null; }
  setRenderTarget() {}
  setAnimationLoop() {}
}

// ═══════════════════════════════════════════════════════════
// RENDERER3D
// ═══════════════════════════════════════════════════════════
export class Renderer3D {
  /**
   * @param {HTMLCanvasElement|null} canvas Canvas donde dibujar. Si es null o no
   *   hay WebGL, se usa un renderizador nulo (útil en headless).
   * @param {object} opts Opciones opcionales:
   *   - editor_mode: arranca en modo editor (por defecto true)
   *   - antialias, shadows, pixelRatio
   *   - background: color de fondo por defecto (hex)
   *   - grid: muestra la cuadrícula del editor
   *   - on_gizmo_change: callback(node, modo) al mover el gizmo
   *   - on_selection_changed: callback(node)
   */
  constructor(canvas = null, opts = {}) {
    this.canvas = canvas || null;
    this.opts = Object.assign({
      editor_mode: true,
      antialias: true,
      shadows: true,
      pixelRatio: 0,
      background: COLOR_FONDO_EDITOR,
      grid: true,
      on_gizmo_change: null,
      on_selection_changed: null,
    }, opts || {});

    // Estado del editor.
    this.editor_mode = this.opts.editor_mode !== false;
    this.grid_visible = this.opts.grid !== false;
    this.helpers_visible = true;
    this.snap_enabled = false;
    this.snap_translate = 0.5;
    this.snap_rotate = 15;
    this.snap_scale = 0.1;
    this.root = null;
    this.game_camera = null;
    this.selected = null;
    this.on_gizmo_change = this.opts.on_gizmo_change;
    this.on_selection_changed = this.opts.on_selection_changed;

    // Dimensiones y estadísticas.
    this.width = 1;
    this.height = 1;
    this.__stats = {
      triangles: 0, draw_calls: 0, objects: 0, visible_objects: 0,
      nodes: 0, fps: 0, geometries: 0, textures: 0, lights: 0,
      points: 0, lines: 0,
    };
    this.__fps = 0;
    this.__fps_accum = 0;
    this.__fps_frames = 0;
    this.__frame = 0;

    // Registros nodo -> espejo.
    this.__records = new Map();
    this.__geometry_cache = new Map();
    // Los recursos compatibles web pueden ser valores primitivos; Map evita
    // el error "Invalid value used as weak map key" al renderizar.
    this.__material_cache = new Map();
    this.__texture_cache = new Map();

    // Estado de gizmo/controles.
    this.__gizmo_node = null;
    this.__gizmo_mode = 'translate';
    this.__gizmo_space = 'world';
    this.__gizmo_ready = false;
    this.__dragging_gizmo = false;
    this.__pending_gizmo_node = null;
    this.controls = null;
    this.gizmo = null;
    this.TransformControls = null;
    this.__controls_promise = null;

    // Entorno y banderas.
    this.__environment_node = null;
    this.__env_signature = '';
    this.__environment_override = null;
    this.__disposed = false;
    this.__context_lost = false;
    this.__context_lost_count = 0;
    this.__context_restored_count = 0;
    this.__needs_render = true;
    this.__selection_dirty = true;
    this.__selection_box = null;
    this.__selection_outline = null;

    // Escena y ayudas.
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(this.opts.background);
    this.scene_root = new THREE.Group();
    this.scene_root.name = '__escena';
    this.scene.add(this.scene_root);
    this.helpers = new THREE.Group();
    this.helpers.name = '__ayudas';
    this.helpers.userData.__helper = true;
    this.scene.add(this.helpers);

    // Luces internas del renderizador.
    this.__editor_light = new THREE.HemisphereLight(0xffffff, 0x33363a, 1.1);
    this.__editor_light.userData.__helper = true;
    this.helpers.add(this.__editor_light);
    this.__ambient_light = new THREE.AmbientLight(0xffffff, 0.0);
    this.__ambient_light.userData.__helper = true;
    this.scene.add(this.__ambient_light);

    // Cámara de editor y cuadrícula.
    this.editor_camera = new THREE.PerspectiveCamera(60, 1, 0.05, 5000);
    this.editor_camera.position.set(6, 5, 6);
    this.editor_camera.lookAt(0, 0, 0);
    this.__grid = new THREE.Group();
    this.__grid.name = '__cuadricula';
    this.__grid.userData.__helper = true;
    this.__build_grid();
    this.helpers.add(this.__grid);
    this.__grid.visible = this.grid_visible && this.editor_mode;

    // Grupo de selección (caja + contorno).
    this.__selection_group = new THREE.Group();
    this.__selection_group.name = '__seleccion';
    this.__selection_group.userData.__helper = true;
    this.helpers.add(this.__selection_group);

    // Renderizador WebGL (o nulo).
    this.renderer = this.__create_renderer(canvas);
    this.__register_context_events();
    this.resize(
      canvas && canvas.width ? canvas.width : 1,
      canvas && canvas.height ? canvas.height : 1);

    // Controles del editor (carga asíncrona de los complementos).
    this.__controls_promise = this.__init_editor_controls();
  }

  // ── Inicialización interna ────────────────────────────────
  __create_renderer(canvas) {
    if (!canvas || typeof canvas.getContext !== 'function') {
      return new NullRenderer();
    }
    try {
      const renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: this.opts.antialias !== false,
        alpha: false,
        stencil: false,
        powerPreference: 'high-performance',
        preserveDrawingBuffer: false,
      });
      const ratio = this.opts.pixelRatio || (typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1);
      renderer.setPixelRatio(ratio);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.0;
      renderer.shadowMap.enabled = this.opts.shadows !== false;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      return renderer;
    } catch (e) {
      push_error('Renderer3D: no se pudo crear el contexto WebGL', e?.message || e);
      return new NullRenderer();
    }
  }

  /** Construye la cuadrícula infinita (dos rejillas + ejes). */
  __build_grid() {
    const principal = new THREE.GridHelper(
      TAMANO_GRID_PRINCIPAL, DIVISIONES_GRID_PRINCIPAL,
      COLOR_GRID_PRINCIPAL, COLOR_GRID_SECUNDARIO);
    principal.material.transparent = true;
    principal.material.opacity = 0.55;
    principal.material.depthWrite = false;
    principal.userData.__helper = true;
    principal.name = '__cuadricula_principal';
    this.__grid.add(principal);

    // Rejilla fina de 1 unidad para precisión en el origen.
    const fina = new THREE.GridHelper(100, 100, 0x4a4f55, 0x30343a);
    fina.material.transparent = true;
    fina.material.opacity = 0.35;
    fina.material.depthWrite = false;
    fina.userData.__helper = true;
    fina.name = '__cuadricula_fina';
    this.__grid.add(fina);

    const ejes = new THREE.AxesHelper(5);
    ejes.userData.__helper = true;
    ejes.name = '__ejes';
    ejes.material.depthWrite = false;
    this.__grid.add(ejes);
    this.__grid.traverse(o => { o.userData.__helper = true; });
  }

  /** Escucha pérdida/restauración de contexto WebGL (SwiftShader incluido). */
  __register_context_events() {
    if (!this.canvas || typeof this.canvas.addEventListener !== 'function') return;
    this.__on_context_lost = (event) => {
      // Sin preventDefault el navegador no intenta restaurar el contexto.
      if (event && event.preventDefault) event.preventDefault();
      this.__context_lost = true;
      this.__context_lost_count++;
      push_warning('Renderer3D: contexto WebGL perdido; se reanudará al restaurarse.');
    };
    this.__on_context_restored = () => {
      this.__context_lost = false;
      this.__context_restored_count++;
      // Three re-inicializa su estado interno al recibir el evento. Aquí
      // invalidamos las cachés propias y forzamos re-subida de recursos.
      this.__geometry_cache.clear();
      this.__material_cache = new Map();
      this.__texture_cache.clear();
      this.__env_signature = '';
      for (const rec of this.__records.values()) {
        rec.__force = true;
        rec.last.geometry = null;
        rec.last.material = null;
      }
      this.__needs_render = true;
    };
    this.canvas.addEventListener('webglcontextlost', this.__on_context_lost, false);
    this.canvas.addEventListener('webglcontextrestored', this.__on_context_restored, false);
  }

  /** Carga OrbitControls y TransformControls (sin bloquear el constructor). */
  async __init_editor_controls() {
    const [orbitMod, transformMod] = await Promise.all([
      load_addon('controls/OrbitControls', '../../vendor/OrbitControls.js'),
      load_addon('controls/TransformControls', '../../vendor/TransformControls.js'),
    ]);
    if (this.__disposed) return;
    const OrbitControls = orbitMod?.OrbitControls;
    const TransformControls = transformMod?.TransformControls;
    if (OrbitControls && this.canvas) {
      try {
        this.controls = new OrbitControls(this.editor_camera, this.canvas);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.12;
        this.controls.screenSpacePanning = true;
        this.controls.minDistance = 0.05;
        this.controls.maxDistance = 10000;
        this.controls.target.set(0, 0, 0);
        this.controls.addEventListener('change', () => { this.__needs_render = true; });
        this.controls.update();
      } catch (e) {
        push_error('Renderer3D: OrbitControls no se pudo inicializar', e?.message || e);
        this.controls = null;
      }
    }
    if (TransformControls && this.canvas) {
      try {
        this.TransformControls = TransformControls;
        this.gizmo = new TransformControls(this.editor_camera, this.canvas);
        this.gizmo.setMode(this.__gizmo_mode);
        this.gizmo.setSpace(this.__gizmo_space);
        this.gizmo.setSize(0.9);
        this.gizmo.visible = false;
        this.gizmo.userData.__helper = true;
        this.gizmo.addEventListener('dragging-changed', (e) => {
          this.__dragging_gizmo = !!e.value;
          if (this.controls) this.controls.enabled = !e.value;
          if (!e.value) this.__commit_gizmo(true);
        });
        this.gizmo.addEventListener('objectChange', () => this.__commit_gizmo(false));
        this.scene.add(this.gizmo);
        this.__gizmo_ready = true;
        this.__apply_snap();
        if (this.__pending_gizmo_node) {
          const n = this.__pending_gizmo_node;
          this.__pending_gizmo_node = null;
          this.attach_gizmo(n);
        }
      } catch (e) {
        push_error('Renderer3D: TransformControls no se pudo inicializar', e?.message || e);
        this.gizmo = null;
        this.__gizmo_ready = false;
      }
    }
    this.__needs_render = true;
  }

  /** Espera a que los controles estén listos (para pruebas o editor). */
  async ready() {
    try { await this.__controls_promise; } catch (_e) { /* ignorado */ }
    return this;
  }

  // ── Árbol de escena ───────────────────────────────────────
  /**
   * Reconstruye el grafo espejo a partir de un nodo raíz. Los nodos que no son
   * Node3D (WorldEnvironment, Node de agrupación…) no crean Object3D, pero sus
   * hijos 3D se cuelgan del ancestro 3D más cercano.
   */
  set_root(root) {
    this.__dispose_records();
    this.root = root || null;
    this.__environment_node = null;
    this.__env_signature = '';
    this.__needs_render = true;
    if (!this.root) return this;
    this.sync_node(this.root);
    this.__apply_mode_visibility();
    return this;
  }

  /** Sincroniza un nodo concreto (y crea sus ancestros si faltan). */
  sync_node(node) {
    if (!node) return null;
    const chain = [];
    let p = node;
    while (p && p !== this.root) { chain.unshift(p); p = p.get_parent ? p.get_parent() : null; }
    if (p === this.root) chain.unshift(this.root);
    else if (this.root && !chain.includes(this.root)) chain.unshift(this.root);
    let parentObj = this.scene_root;
    let rec = null;
    for (const n of chain) {
      let r = this.__records.get(n);
      if (!r) r = this.__ensure_record(n, parentObj);
      if (r.obj && !r.node.top_level && r.obj.parent !== parentObj) parentObj.add(r.obj);
      if (r.obj) {
        this.__sync_transform(n, r);
        this.__update_record(n, r, 0);
        parentObj = r.obj;
      }
      r.seen = this.__frame;
      rec = r;
    }
    return rec;
  }

  /** Crea el registro y el Object3D espejo de un nodo. */
  __ensure_record(node, parentObj) {
    let obj = null;
    let kind = 'node';
    if (node.is_class && node.is_class('WorldEnvironment')) {
      kind = 'environment';
      this.__environment_node = node;
      this.__env_signature = '';
    } else if (!node.is_class || node.is_class('Node3D')) {
      const created = this.__create_object(node);
      obj = created.obj;
      kind = created.kind;
      if (obj) {
        obj.userData.godot_node = node;
        obj.userData.__kind = kind;
        obj.name = node.name || node.get_class();
        if (node.top_level) this.scene_root.add(obj);
        else parentObj.add(obj);
      }
    }
    const rec = {
      node, obj, kind, parentObj,
      seen: this.__frame,
      state: {},
      last: {
        p: [NaN, NaN, NaN], r: [NaN, NaN, NaN], s: [NaN, NaN, NaN],
        visible: null, geometry: null, material: null, params: '',
      },
    };
    this.__records.set(node, rec);
    this.__apply_visibility(node, rec);
    return rec;
  }

  /** Crea el Object3D adecuado según el tipo de nodo. */
  __create_object(node) {
    if (node.is_class('MeshInstance3D')) return { obj: this.__create_mesh(node), kind: 'mesh' };
    if (node.is_class('MultiMeshInstance3D')) return { obj: this.__create_multimesh(node), kind: 'multimesh' };
    if (node.is_class('Camera3D')) return { obj: this.__create_camera_object(node), kind: 'camera' };
    if (node.is_class('DirectionalLight3D')) return { obj: this.__create_directional_light(node), kind: 'directional' };
    if (node.is_class('OmniLight3D')) return { obj: this.__create_omni_light(node), kind: 'omni' };
    if (node.is_class('SpotLight3D')) return { obj: this.__create_spot_light(node), kind: 'spot' };
    if (node.is_class('Label3D')) return { obj: this.__create_label_object(node), kind: 'label' };
    if (node.is_class('Sprite3D')) return { obj: this.__create_sprite_object(node), kind: 'sprite' };
    if (node.is_class('Marker3D')) return { obj: this.__create_marker_object(node), kind: 'marker' };
    if (node.is_class('Path3D')) return { obj: this.__create_path_object(node), kind: 'path' };
    if (node.is_class('PathFollow3D')) return { obj: new THREE.Object3D(), kind: 'follow' };
    if (node.is_class('GPUParticles3D') || node.is_class('CPUParticles3D')) {
      return { obj: this.__create_particles_object(node), kind: 'particles' };
    }
    return { obj: new THREE.Object3D(), kind: 'group' };
  }

  // ── Sincronización de transformadas y visibilidad ─────────
  /** Copia position/rotation/scale del nodo al Object3D (solo si cambiaron). */
  __sync_transform(node, rec) {
    const obj = rec.obj;
    if (!obj) return;
    if (this.__dragging_gizmo && this.__gizmo_node === node) return;
    const p = node.position || { x: 0, y: 0, z: 0 };
    const r = node.rotation || { x: 0, y: 0, z: 0 };
    const s = node.scale || { x: 1, y: 1, z: 1 };
    const l = rec.last;
    if (l.p[0] === p.x && l.p[1] === p.y && l.p[2] === p.z &&
        l.r[0] === r.x && l.r[1] === r.y && l.r[2] === r.z &&
        l.s[0] === s.x && l.s[1] === s.y && l.s[2] === s.z) {
      return;
    }
    local_matrix_from_node(node, _mat4_tmp);
    _mat4_tmp.decompose(obj.position, obj.quaternion, obj.scale);
    l.p[0] = p.x; l.p[1] = p.y; l.p[2] = p.z;
    l.r[0] = r.x; l.r[1] = r.y; l.r[2] = r.z;
    l.s[0] = s.x; l.s[1] = s.y; l.s[2] = s.z;
  }

  /** Aplica visibilidad del nodo y del modo (editor/juego) al espejo. */
  __apply_visibility(node, rec) {
    if (!rec.obj) return;
    let visible = node.visible !== false;
    if (rec.kind === 'marker' || rec.kind === 'path') visible = visible && this.editor_mode && this.helpers_visible;
    if (rec.kind === 'directional' || rec.kind === 'omni' || rec.kind === 'spot') {
      if (node.editor_only) visible = visible && this.editor_mode;
    }
    if (rec.kind === 'mesh' && !node.mesh) visible = false;
    rec.obj.visible = visible;
    if (rec.helper) rec.helper.visible = visible && this.editor_mode && this.helpers_visible;
    rec.last.visible = visible;
  }

  /** Revisa el árbol completo y elimina registros de nodos que ya no existen. */
  __purge_missing_records() {
    const frame = this.__frame;
    for (const [node, rec] of this.__records) {
      if (rec.seen === frame) continue;
      this.__dispose_record(rec);
      this.__records.delete(node);
      if (node === this.__environment_node) {
        this.__environment_node = null;
        this.__env_signature = '';
      }
    }
  }

  /** Libera geometrías/materiales propios de un registro. */
  __dispose_record(rec) {
    if (!rec) return;
    if (rec.state) {
      if (rec.state.texture) rec.state.texture.dispose();
      if (rec.state.material) rec.state.material.dispose();
      if (rec.state.geometry && !rec.state.geometry.__shared) rec.state.geometry.dispose();
    }
    if (rec.obj) {
      if (rec.obj.parent) rec.obj.parent.remove(rec.obj);
      // Las geometrías de malla viven en la caché compartida: no se liberan aquí.
      if (rec.kind === 'label' || rec.kind === 'sprite' || rec.kind === 'particles') {
        if (rec.obj.geometry) rec.obj.geometry.dispose();
      }
      if (rec.kind === 'multimesh' && rec.obj.dispose) rec.obj.dispose();
    }
    if (rec.helper && rec.helper.parent) rec.helper.parent.remove(rec.helper);
    if (rec.node && this.__gizmo_node === rec.node) this.detach_gizmo();
    if (rec.node && this.selected === rec.node) this.select(null);
  }

  /** Libera todos los registros (al cambiar de raíz o cerrar). */
  __dispose_records() {
    for (const rec of this.__records.values()) this.__dispose_record(rec);
    this.__records.clear();
    this.detach_gizmo();
    this.selected = null;
    this.__selection_dirty = true;
  }

  /** Devuelve el registro de un nodo (o null). */
  get_record(node) { return this.__records.get(node) || null; }

  /** Devuelve el Object3D espejo de un nodo (o null). */
  get_object(node) { const r = this.__records.get(node); return r ? r.obj : null; }

  /** Nodo del motor asociado a un Object3D (sube por los ancestros). */
  __node_for_object(obj) {
    let o = obj;
    while (o) {
      if (o.userData && o.userData.godot_node) return o.userData.godot_node;
      if (o.userData && o.userData.__helper) return null;
      o = o.parent;
    }
    return null;
  }

  // ── Mallas y MultiMesh ────────────────────────────────────
  /** Geometría cacheada de una malla del motor. */
  __geometry_for(mesh) {
    if (!mesh) return null;
    const key = geometry_key_for_mesh(mesh);
    const cached = this.__geometry_cache.get(key);
    if (cached) return cached;
    let geo = null;
    try {
      geo = geometry_from_mesh(mesh);
    } catch (e) {
      push_error('Renderer3D: no se pudo construir la geometría', e?.message || e);
    }
    if (!geo) return null;
    geo.__shared = true;
    geo.__key = key;
    this.__geometry_cache.set(key, geo);
    // Límite defensivo para escenas con muchas mallas únicas.
    if (this.__geometry_cache.size > 2048) {
      const firstKey = this.__geometry_cache.keys().next().value;
      if (firstKey !== key) {
        const old = this.__geometry_cache.get(firstKey);
        old?.dispose?.();
        this.__geometry_cache.delete(firstKey);
      }
    }
    return geo;
  }

  /** Material (o lista de materiales) de una MeshInstance3D. */
  __material_for_node(node) {
    if (node.material_override) return this.__material_from_cached(node.material_override, node);
    const count = typeof node.get_surface_override_material_count === 'function'
      ? Math.max(1, node.get_surface_override_material_count()) : 1;
    if (count <= 1) {
      const src = typeof node.get_active_material === 'function' ? node.get_active_material(0) : null;
      return this.__material_from_cached(src, node);
    }
    const arr = [];
    for (let i = 0; i < count; i++) {
      arr.push(this.__material_from_cached(node.get_active_material(i), node));
    }
    return arr;
  }

  /** Material cacheado a partir de un recurso; aplica la transparencia del nodo. */
  __material_from_cached(src, node = null) {
    if (!src) {
      if (!this.__default_material) this.__default_material = default_material();
      return this.__default_material;
    }
    let mat = this.__material_cache.get(src);
    if (!mat) {
      mat = material_from_resource(src);
      this.__material_cache.set(src, mat);
    }
    const transparency = node ? clamp(node.transparency || 0, 0, 1) : 0;
    if (transparency > 0) {
      const clone = mat.clone();
      clone.transparent = true;
      clone.opacity = 1 - transparency;
      clone.depthWrite = transparency < 0.99;
      return clone;
    }
    return mat;
  }

  __create_mesh(node) {
    const geo = this.__geometry_for(node.mesh);
    const mat = this.__material_for_node(node);
    const mesh = new THREE.Mesh(geo || new THREE.BufferGeometry(), mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.visible = !!geo;
    if (geo && geo.boundingBox) mesh.geometry.boundingBox = geo.boundingBox;
    return mesh;
  }

  /** Refresca geometría/material si el recurso o sus parámetros cambiaron. */
  __update_mesh(node, rec) {
    const obj = rec.obj;
    const geo = this.__geometry_for(node.mesh);
    const geoKey = geo ? (geo.__key || '') : '';
    if (geo && rec.last.geometry !== geo) {
      obj.geometry = geo;
      rec.last.geometry = geo;
      rec.last.params = geoKey;
    }
    // Cambio de material (override, material de superficie o del nodo).
    const src = node.material_override
      || (typeof node.get_active_material === 'function' ? node.get_active_material(0) : null);
    const matKey = `${src ? (src.get_instance_id ? src.get_instance_id() : 'x') : 'def'}:${node.transparency || 0}`;
    if (rec.last.material_key !== matKey) {
      obj.material = this.__material_for_node(node);
      rec.last.material_key = matKey;
      rec.last.material = src || null;
    }
    const cast = node.cast_shadow | 0;
    obj.castShadow = cast === 1 || cast === 2;
    obj.receiveShadow = cast !== 3;
    obj.visible = !!geo && node.visible !== false;
  }

  __create_multimesh(node) {
    const mm = node.multimesh;
    const geo = mm ? this.__geometry_for(mm.mesh) : null;
    const mat = this.__material_for_node(node);
    const count = Math.max(1, mm ? mm.get_instance_count() : 1);
    const inst = new THREE.InstancedMesh(geo || new THREE.BufferGeometry(), mat, count);
    inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    inst.castShadow = true;
    inst.receiveShadow = true;
    inst.frustumCulled = false;
    inst.visible = !!mm;
    return inst;
  }

  __update_multimesh(node, rec) {
    const mm = node.multimesh;
    if (!mm) { rec.obj.visible = false; return; }
    const count = Math.max(1, mm.get_instance_count());
    if (rec.state.count !== count) {
      // Recrea el InstancedMesh cuando cambia el número de instancias.
      const old = rec.obj;
      const inst = new THREE.InstancedMesh(old.geometry, old.material, count);
      inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      inst.castShadow = true;
      inst.receiveShadow = true;
      inst.frustumCulled = false;
      inst.userData.godot_node = node;
      inst.userData.__kind = 'multimesh';
      inst.position.copy(old.position);
      inst.quaternion.copy(old.quaternion);
      inst.scale.copy(old.scale);
      old.parent?.add(inst);
      old.parent?.remove(old);
      old.dispose?.();
      rec.obj = inst;
      rec.state.count = count;
    }
    const inst = rec.obj;
    for (let i = 0; i < count; i++) {
      matrix_from_transform(mm.get_instance_transform(i), _mat4_tmp);
      inst.setMatrixAt(i, _mat4_tmp);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.visible = node.visible !== false;
    if (mm.use_colors && inst.setColorAt) {
      for (let i = 0; i < count; i++) {
        const c = mm.get_instance_color(i);
        _color_tmp.setRGB(c.r, c.g, c.b);
        inst.setColorAt(i, _color_tmp);
      }
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    }
  }

  // ── Cámaras ───────────────────────────────────────────────
  __create_camera_object(node) {
    const aspect = this.width / Math.max(1, this.height);
    let cam;
    if (node.projection === PROJECTION_ORTHOGONAL) {
      cam = new THREE.OrthographicCamera(-aspect, aspect, 1, -1, node.near, node.far);
    } else {
      cam = new THREE.PerspectiveCamera(node.fov, aspect, node.near, node.far);
    }
    cam.userData.godot_camera = node;
    node.__viewport_size = new Vector2(this.width, this.height);
    return cam;
  }

  __update_camera(node, rec) {
    const cam = rec.obj;
    const aspect = this.width / Math.max(1, this.height);
    node.__viewport_size = new Vector2(this.width, this.height);
    const key = `${node.projection}|${node.fov}|${node.size}|${node.keep_aspect}|${node.near}|${node.far}|${aspect.toFixed(5)}`;
    if (rec.state.key === key) return;
    rec.state.key = key;
    if (node.projection === PROJECTION_ORTHOGONAL) {
      let half_w, half_h;
      if (node.keep_aspect === 1) {
        half_h = node.size * 0.5;
        half_w = half_h * aspect;
      } else {
        half_w = node.size * 0.5;
        half_h = half_w / Math.max(1e-6, aspect);
      }
      cam.left = -half_w; cam.right = half_w;
      cam.top = half_h; cam.bottom = -half_h;
    } else {
      cam.fov = rad_to_deg(node.__get_vertical_fov(aspect));
    }
    cam.near = node.near;
    cam.far = node.far;
    cam.updateProjectionMatrix();
  }

  // ── Luces ─────────────────────────────────────────────────
  __configure_shadow(light, node, type) {
    light.castShadow = node.shadow_enabled && this.opts.shadows !== false;
    light.shadow.bias = -0.0005;
    light.shadow.normalBias = 0.02;
    if (type === 'directional') {
      light.shadow.mapSize.set(2048, 2048);
      const d = Math.max(5, Math.min(200, node.directional_shadow_max_distance || 100) * 0.25);
      const cam = light.shadow.camera;
      cam.left = -d; cam.right = d; cam.top = d; cam.bottom = -d;
      cam.near = 0.05; cam.far = Math.max(50, (node.directional_shadow_max_distance || 100) * 2);
      cam.updateProjectionMatrix();
    } else if (type === 'spot') {
      light.shadow.mapSize.set(1024, 1024);
      light.shadow.camera.near = 0.05;
      light.shadow.camera.far = Math.max(1, node.spot_range || 5);
      light.shadow.camera.updateProjectionMatrix();
    } else {
      light.shadow.mapSize.set(512, 512);
      light.shadow.camera.near = 0.05;
      light.shadow.camera.far = Math.max(1, node.omni_range || 5);
      light.shadow.camera.updateProjectionMatrix();
    }
  }

  __create_directional_light(node) {
    // La luz direccional brilla hacia su -Z local; el objetivo se coloca en
    // (0,0,-1) dentro del grupo para replicar esa dirección.
    const group = new THREE.Group();
    const light = new THREE.DirectionalLight(0xffffff, 1);
    light.position.set(0, 0, 0);
    light.target.position.set(0, 0, -1);
    group.add(light);
    group.add(light.target);
    light.userData.godot_light = node;
    group.userData.__light = light;
    this.__configure_shadow(light, node, 'directional');
    return group;
  }

  __create_omni_light(node) {
    const light = new THREE.PointLight(0xffffff, 1, node.omni_range, 2);
    light.userData.godot_light = node;
    light.userData.__light = light;
    this.__configure_shadow(light, node, 'omni');
    return light;
  }

  __create_spot_light(node) {
    const group = new THREE.Group();
    const light = new THREE.SpotLight(0xffffff, 1, node.spot_range,
      deg_to_rad(node.spot_angle) * 0.5, 0.4, 2);
    light.position.set(0, 0, 0);
    light.target.position.set(0, 0, -1);
    group.add(light);
    group.add(light.target);
    light.userData.godot_light = node;
    group.userData.__light = light;
    this.__configure_shadow(light, node, 'spot');
    return group;
  }

  __light_of(rec) {
    if (!rec.obj) return null;
    return rec.obj.userData.__light || (rec.obj.isLight ? rec.obj : null);
  }

  __update_light(node, rec) {
    const light = this.__light_of(rec);
    if (!light) return;
    const c = node.light_color || { r: 1, g: 1, b: 1 };
    light.color.setRGB(c.r, c.g, c.b);
    light.intensity = Math.max(0, node.light_energy || 0);
    if (rec.kind === 'omni') {
      light.distance = Math.max(0, node.omni_range || 0);
      light.decay = clamp((node.omni_attenuation ?? 1) * 2, 0.0, 4.0);
    } else if (rec.kind === 'spot') {
      light.distance = Math.max(0, node.spot_range || 0);
      light.decay = clamp((node.spot_attenuation ?? 1) * 2, 0.0, 4.0);
      light.angle = clamp(deg_to_rad(node.spot_angle || 45) * 0.5, 0.001, Math.PI / 2);
      light.penumbra = clamp(1 - (node.spot_angle_attenuation ?? 1) * 0.5, 0, 1);
      if (light.shadow) light.shadow.camera.far = Math.max(1, node.spot_range || 5);
    }
    const shadow = !!node.shadow_enabled && this.opts.shadows !== false;
    if (light.castShadow !== shadow) {
      light.castShadow = shadow;
      this.__configure_shadow(light, node, rec.kind);
    }
    light.visible = node.visible !== false && (!node.editor_only || this.editor_mode);
    this.__stats.lights = (this.__stats.lights || 0) + 1;
  }

  // ── Etiquetas 3D (texto dibujado en canvas) ───────────────
  __create_label_object(node) {
    if (typeof document === 'undefined') {
      // Sin DOM (headless) el nodo se sincroniza pero no genera textura.
      const placeholder = new THREE.Group();
      placeholder.userData.__label_placeholder = true;
      return placeholder;
    }
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 4;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = false;
    const material = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      side: THREE.DoubleSide,
      depthTest: true,
      depthWrite: false,
    });
    const geometry = new THREE.PlaneGeometry(1, 1);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.userData.__label_state = { canvas, texture, material, geometry };
    return mesh;
  }

  /** Color del motor a cadena CSS para el canvas 2D. */
  __color_css(color, alpha_scale = 1) {
    const c = color || { r: 1, g: 1, b: 1, a: 1 };
    const a = clamp((c.a ?? 1) * alpha_scale, 0, 1);
    return `rgba(${Math.round((c.r ?? 1) * 255)},${Math.round((c.g ?? 1) * 255)},${Math.round((c.b ?? 1) * 255)},${a})`;
  }

  __render_label_canvas(node, state) {
    const canvas = state.canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = clamp((typeof window !== 'undefined' ? window.devicePixelRatio : 1) || 1, 1, 3);
    const m = node.__measure();
    const pad = Math.max(2, (node.outline_size || 0) + 2);
    const w = Math.max(2, Math.ceil(m.width + pad * 2));
    const h = Math.max(2, Math.ceil(m.height + pad * 2));
    const pw = Math.ceil(w * dpr), ph = Math.ceil(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const family = node.font?.__family || node.font?.family || 'sans-serif';
    ctx.font = `${node.font_size}px ${family}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = node.horizontal_alignment === HORIZONTAL_ALIGNMENT_LEFT ? 'left'
      : (node.horizontal_alignment === HORIZONTAL_ALIGNMENT_RIGHT ? 'right' : 'center');
    const lines = node.__display_text().split('\n');
    const total_h = lines.length * m.line_height;
    let y = pad + m.line_height * 0.5;
    if (node.vertical_alignment === 1) y = pad + (h - pad * 2 - total_h) * 0.5 + m.line_height * 0.5;
    else if (node.vertical_alignment === 2) y = h - pad - total_h + m.line_height * 0.5;
    const x = ctx.textAlign === 'left' ? pad : (ctx.textAlign === 'right' ? w - pad : w * 0.5);
    ctx.lineJoin = 'round';
    for (const line of lines) {
      if (node.outline_size > 0) {
        ctx.lineWidth = node.outline_size * 2;
        ctx.strokeStyle = this.__color_css(node.outline_modulate);
        ctx.strokeText(line, x, y);
      }
      ctx.fillStyle = this.__color_css(node.modulate);
      ctx.fillText(line, x, y);
      y += m.line_height;
    }
    state.texture.needsUpdate = true;
    state.material.map = state.texture;
    state.material.opacity = clamp(node.modulate?.a ?? 1, 0, 1);
    state.material.depthTest = !node.no_depth_test;
    state.material.side = node.double_sided ? THREE.DoubleSide : THREE.FrontSide;
    if (node.alpha_cut === ALPHA_CUT_DISCARD || node.alpha_cut === ALPHA_CUT_HASH) {
      state.material.alphaTest = node.alpha_scissor_threshold || 0.5;
      state.material.transparent = false;
    } else if (node.alpha_cut === ALPHA_CUT_OPAQUE_PREPASS) {
      state.material.alphaTest = 0.5;
      state.material.transparent = true;
    } else {
      state.material.alphaTest = 0;
      state.material.transparent = true;
    }
    const obj = state.mesh;
    if (obj) obj.scale.set(w * node.pixel_size, h * node.pixel_size, 1);
  }

  __update_label(node, rec) {
    const obj = rec.obj;
    if (!obj || obj.userData.__label_placeholder) return;
    const state = obj.userData.__label_state;
    state.mesh = obj;
    const key = [
      node.__version, node.text, node.font_size, node.outline_size,
      node.modulate?.r, node.modulate?.g, node.modulate?.b, node.modulate?.a,
      node.outline_modulate?.r, node.outline_modulate?.g, node.outline_modulate?.b,
      node.horizontal_alignment, node.vertical_alignment, node.alpha_cut,
      node.double_sided, node.no_depth_test, node.pixel_size, node.uppercase,
      node.line_spacing,
    ].join('|');
    if (rec.state.text_key !== key) {
      rec.state.text_key = key;
      this.__render_label_canvas(node, state);
    }
    this.__apply_billboard(node, obj);
    obj.visible = node.visible !== false;
  }

  /** Orientación tipo billboard (0 desactivado, 1 completo, 2 solo eje Y). */
  __apply_billboard(node, obj) {
    const mode = node.billboard | 0;
    if (mode === BILLBOARD_DISABLED) return;
    const camera = this.__render_camera || this.editor_camera;
    if (!camera) return;
    if (mode === BILLBOARD_ENABLED) {
      // El plano mira a +Z; la cuaternión de la cámara ya tiene -Z hacia delante.
      obj.quaternion.copy(camera.quaternion);
    } else if (mode === BILLBOARD_FIXED_Y) {
      const local = camera.position.clone();
      if (obj.parent) obj.parent.worldToLocal(local);
      const dx = local.x - obj.position.x;
      const dz = local.z - obj.position.z;
      obj.rotation.set(0, Math.atan2(dx, dz), 0);
    }
  }

  // ── Sprites 3D ────────────────────────────────────────────
  __create_sprite_object(node) {
    const geometry = new THREE.PlaneGeometry(1, 1);
    const material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      side: THREE.DoubleSide,
      depthTest: true,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.userData.__sprite_state = { geometry, material };
    return mesh;
  }

  __update_sprite(node, rec) {
    const obj = rec.obj;
    const state = obj.userData.__sprite_state;
    const texKey = node.texture ? (node.texture.get_instance_id ? node.texture.get_instance_id() : 't') : 'none';
    if (rec.state.tex_key !== texKey) {
      rec.state.tex_key = texKey;
      const tex = texture_from_resource(node.texture, this.__texture_cache);
      state.material.map = tex;
      state.material.needsUpdate = true;
    }
    const c = node.modulate || { r: 1, g: 1, b: 1, a: 1 };
    state.material.color.setRGB(c.r, c.g, c.b);
    state.material.opacity = clamp((c.a ?? 1) * (node.opacity ?? 1), 0, 1);
    state.material.transparent = state.material.opacity < 1 || !!node.texture || node.transparent;
    state.material.depthTest = !node.no_depth_test;
    state.material.side = node.double_sided ? THREE.DoubleSide : THREE.FrontSide;
    if (node.alpha_cut) {
      state.material.alphaTest = 0.5;
      state.material.transparent = false;
    } else {
      state.material.alphaTest = 0;
    }
    const rect = node.get_rect();
    obj.scale.set(rect.x, rect.y, 1);
    if (node.axis === 1) obj.rotation.set(-Math.PI / 2, 0, 0);
    else if (node.axis === 0) obj.rotation.set(0, Math.PI / 2, 0);
    this.__apply_billboard(node, obj);
    obj.visible = node.visible !== false;
  }

  // ── Marcadores (solo editor) ──────────────────────────────
  __create_marker_object(node) {
    const group = new THREE.Group();
    const axes = new THREE.AxesHelper(0.5);
    axes.userData.__helper = true;
    group.add(axes);
    const geo = new THREE.OctahedronGeometry(0.12);
    const mat = new THREE.MeshBasicMaterial({ color: 0xffcc33, wireframe: true, depthTest: false });
    const diamond = new THREE.Mesh(geo, mat);
    diamond.userData.__helper = true;
    group.add(diamond);
    group.userData.__marker_geo = geo;
    group.userData.__marker_mat = mat;
    return group;
  }

  __update_marker(node, rec) {
    const s = Math.max(0.01, node.gizmo_extents || 0.25) / 0.25;
    rec.obj.scale.setScalar(s);
  }

  // ── Rutas (solo editor) ───────────────────────────────────
  __create_path_object(_node) {
    const geometry = new THREE.BufferGeometry();
    const material = new THREE.LineBasicMaterial({ color: 0x4aa3ff, depthTest: true });
    const line = new THREE.Line(geometry, material);
    line.userData.__helper = false; // seleccionable como nodo de escena
    return line;
  }

  __update_path(node, rec) {
    const curve = node.curve;
    const baked = curve ? curve.__baked : null;
    const count = curve ? curve.get_point_count() : 0;
    if (rec.state.baked === baked && rec.state.count === count) return;
    rec.state.baked = baked;
    rec.state.count = count;
    const points = curve ? curve.get_baked_points() : [];
    if (points.length === 0) {
      rec.obj.geometry.setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0)]);
    } else if (points.length === 1) {
      rec.obj.geometry.setFromPoints([new THREE.Vector3(points[0].x, points[0].y, points[0].z),
        new THREE.Vector3(points[0].x, points[0].y, points[0].z)]);
    } else {
      rec.obj.geometry.setFromPoints(points.map(p => new THREE.Vector3(p.x, p.y, p.z)));
    }
    rec.obj.geometry.computeBoundingSphere();
    rec.obj.material.color.setRGB(
      node.debug_custom_color.r || 0.29,
      node.debug_custom_color.g || 0.64,
      node.debug_custom_color.b || 1);
  }

  // ── Partículas (Points) ───────────────────────────────────
  __create_particles_object(node) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(node.amount * 3), 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(node.amount * 3), 3));
    const mat = new THREE.PointsMaterial({
      size: Math.max(0.01, node.get_scale_amount ? node.get_scale_amount() : 1),
      vertexColors: true,
      transparent: true,
      opacity: 0.95,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    if (node.restart) node.restart();
    return points;
  }

  __update_particles(node, rec, dt) {
    const obj = rec.obj;
    const amount = Math.max(1, node.amount | 0);
    if (rec.state.amount !== amount) {
      rec.state.amount = amount;
      const pos = new Float32Array(amount * 3);
      const col = new Float32Array(amount * 3);
      obj.geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      obj.geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
    }
    const state = node.__simulate ? node.__simulate(dt) : null;
    if (!state) return;
    const posAttr = obj.geometry.getAttribute('position');
    const colAttr = obj.geometry.getAttribute('color');
    const n = Math.min(state.count, posAttr.array.length / 3);
    posAttr.array.set(state.positions.subarray(0, n * 3));
    colAttr.array.set(state.colors.subarray(0, n * 3));
    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
    obj.geometry.setDrawRange(0, n);
    obj.geometry.computeBoundingSphere();
    obj.material.size = Math.max(0.005, node.get_scale_amount ? node.get_scale_amount() : 1);
    obj.visible = node.visible !== false && (node.emitting || n > 0);
  }

  // ── Despachador de actualización por tipo ─────────────────
  __update_record(node, rec, dt) {
    rec.seen = this.__frame;
    if (!rec.obj) {
      if (rec.kind === 'environment') this.__env_signature = '';
      return;
    }
    this.__apply_visibility(node, rec);
    switch (rec.kind) {
      case 'mesh': this.__update_mesh(node, rec); break;
      case 'multimesh': this.__update_multimesh(node, rec); break;
      case 'camera': this.__update_camera(node, rec); break;
      case 'directional':
      case 'omni':
      case 'spot': this.__update_light(node, rec); break;
      case 'label': this.__update_label(node, rec); break;
      case 'sprite': this.__update_sprite(node, rec); break;
      case 'marker': this.__update_marker(node, rec); break;
      case 'path': this.__update_path(node, rec); break;
      case 'follow': if (node.update_progress_transform) node.update_progress_transform(); break;
      case 'particles': this.__update_particles(node, rec, dt); break;
      default: break;
    }
  }

  // ── Entorno (WorldEnvironment) ────────────────────────────
  __environment_signature(env) {
    if (!env) return 'none';
    const c = (x) => x ? `${x.r ?? 0},${x.g ?? 0},${x.b ?? 0},${x.a ?? 1}` : '';
    const sky = env.sky || null;
    const skyMat = sky ? (sky.sky_material || sky.material || null) : null;
    return [
      env.background_mode, c(env.background_color), env.background_energy_multiplier,
      env.ambient_light_source, c(env.ambient_light_color), env.ambient_light_energy,
      env.ambient_light_sky_contribution,
      env.fog_enabled, env.fog_mode, c(env.fog_light_color), env.fog_density,
      env.fog_depth_begin, env.fog_depth_end,
      env.tonemap_mode, env.tonemap_exposure, env.tonemap_white,
      sky ? (sky.get_instance_id ? sky.get_instance_id() : 'sky') : '',
      skyMat ? (skyMat.get_instance_id ? skyMat.get_instance_id() : 'mat') : '',
      skyMat ? (skyMat.panorama ? (skyMat.panorama.get_instance_id?.() ?? 'tex') : '') : '',
    ].join('|');
  }

  /** Restaura el entorno por defecto del renderizador (editor). */
  __reset_environment() {
    this.scene.background = new THREE.Color(this.opts.background);
    this.scene.environment = null;
    this.scene.fog = null;
    this.__ambient_light.color.setRGB(1, 1, 1);
    this.__ambient_light.intensity = 0;
    this.__editor_light.visible = this.editor_mode;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
  }

  /** Aplica el Environment de WorldEnvironment (o el override del editor). */
  __apply_environment() {
    const node = this.__environment_node;
    const env = this.__environment_override || (node ? node.environment : null);
    const sig = env ? this.__environment_signature(env) : 'none';
    if (sig === this.__env_signature && !this.__force_environment) return;
    this.__env_signature = sig;
    this.__force_environment = false;
    if (!env) { this.__reset_environment(); return; }

    // ── Fondo ────────────────────────────────────────────────
    const mode = env.background_mode | 0;
    let bgColor = env.background_color || { r: 0.3, g: 0.3, b: 0.3, a: 1 };
    const energy = env.background_energy_multiplier ?? 1;
    let skyTexture = null;
    let skyColor = null;
    if (mode === 2 && env.sky) {
      const mat = env.sky.sky_material || env.sky.material || null;
      if (mat && mat.panorama) {
        skyTexture = texture_from_resource(mat.panorama, this.__texture_cache);
      } else if (mat && mat.sky_horizon_color) {
        // Cielo procedural: se aproxima por el color del horizonte (sin shader
        // de gradiente), suficiente para el editor.
        skyColor = mat.sky_horizon_color;
      }
    }
    if (skyTexture) {
      skyTexture.mapping = THREE.EquirectangularReflectionMapping;
      skyTexture.colorSpace = THREE.SRGBColorSpace;
      this.scene.background = skyTexture;
      this.scene.environment = skyTexture;
    } else if (mode === 2 && skyColor) {
      _color_tmp.setRGB(skyColor.r, skyColor.g, skyColor.b);
      this.scene.background = _color_tmp.clone().multiplyScalar(energy);
      this.scene.environment = null;
    } else if (mode === 1 || (mode === 2 && !env.sky)) {
      _color_tmp.setRGB(bgColor.r, bgColor.g, bgColor.b);
      this.scene.background = _color_tmp.clone().multiplyScalar(energy);
      this.scene.environment = null;
    } else {
      // BG_CLEAR_COLOR / BG_CANVAS / BG_KEEP: fondo transparente (o negro).
      this.scene.background = null;
      this.scene.environment = null;
    }

    // ── Luz ambiental ───────────────────────────────────────
    let ambColor = null;
    let ambEnergy = 0;
    switch (env.ambient_light_source | 0) {
      case 1: // desactivada
        break;
      case 2: // color
        ambColor = env.ambient_light_color;
        ambEnergy = env.ambient_light_energy ?? 1;
        break;
      case 3: // cielo
        ambColor = skyColor || bgColor;
        ambEnergy = (env.ambient_light_energy ?? 1) * (env.ambient_light_sky_contribution ?? 1);
        break;
      default: // fondo
        ambColor = bgColor;
        ambEnergy = energy * 0.5;
        break;
    }
    if (ambColor) {
      this.__ambient_light.color.setRGB(ambColor.r, ambColor.g, ambColor.b);
      this.__ambient_light.intensity = Math.max(0, ambEnergy);
    } else {
      this.__ambient_light.intensity = 0;
    }
    // La luz de editor se mantiene mientras no haya entorno propio.
    this.__editor_light.visible = this.editor_mode && this.helpers_visible && mode === 0;

    // ── Niebla ──────────────────────────────────────────────
    if (env.fog_enabled) {
      const fc = env.fog_light_color || { r: 0.5, g: 0.6, b: 0.7 };
      const color = new THREE.Color(fc.r, fc.g, fc.b);
      if ((env.fog_mode | 0) === 1) {
        this.scene.fog = new THREE.Fog(color, env.fog_depth_begin ?? 10, env.fog_depth_end ?? 100);
      } else {
        this.scene.fog = new THREE.FogExp2(color, Math.max(0, env.fog_density ?? 0.01));
      }
    } else {
      this.scene.fog = null;
    }

    // ── Tonemapping ─────────────────────────────────────────
    const modes = [THREE.NoToneMapping, THREE.ReinhardToneMapping, THREE.CineonToneMapping, THREE.ACESFilmicToneMapping];
    this.renderer.toneMapping = modes[clamp(env.tonemap_mode | 0, 0, 3)];
    this.renderer.toneMappingExposure = Math.max(0, env.tonemap_exposure ?? 1);
  }

  /** Permite al editor forzar un Environment sin nodo WorldEnvironment. */
  set_environment_override(env) {
    this.__environment_override = env || null;
    this.__env_signature = '';
    this.__force_environment = true;
    return this;
  }

  // ── Bucle de render ───────────────────────────────────────
  __update_fps(dt) {
    if (!(dt > 0)) return;
    this.__fps_accum += dt;
    this.__fps_frames++;
    if (this.__fps_accum >= 0.5) {
      this.__fps = this.__fps_frames / this.__fps_accum;
      this.__fps_accum = 0;
      this.__fps_frames = 0;
    }
  }

  /** Recorre el árbol del motor y sincroniza cada espejo. */
  __sync_tree(root) {
    const dt = this.__last_dt || 0;
    const stack = [[root, this.scene_root]];
    let nodes = 0;
    while (stack.length) {
      const [node, parentObj] = stack.pop();
      let rec = this.__records.get(node);
      if (!rec) rec = this.__ensure_record(node, parentObj);
      else {
        rec.parentObj = parentObj;
        if (rec.obj && !node.top_level && rec.obj.parent !== parentObj) parentObj.add(rec.obj);
      }
      rec.seen = this.__frame;
      if (rec.obj) {
        this.__sync_transform(node, rec);
        this.__update_record(node, rec, dt);
        nodes++;
      }
      const children = node.get_children ? node.get_children() : [];
      for (let i = children.length - 1; i >= 0; i--) {
        stack.push([children[i], rec.obj || parentObj]);
      }
    }
    this.__purge_missing_records();
    this.__stats.nodes = nodes;
  }

  /** Cámara activa: la del editor o la del juego (si no estamos en editor). */
  __active_camera() {
    if (!this.editor_mode) {
      const camNode = this.game_camera || this.__find_current_camera();
      if (camNode) {
        let rec = this.__records.get(camNode);
        if (!rec) rec = this.sync_node(camNode);
        if (rec && rec.obj && rec.obj.isCamera) return rec.obj;
      }
    }
    return this.editor_camera;
  }

  __find_current_camera() {
    if (!this.root) return null;
    let found = null;
    const visit = (n) => {
      if (found) return;
      if (n.is_class && n.is_class('Camera3D') && n.current) { found = n; return; }
      const kids = n.get_children ? n.get_children() : [];
      for (const c of kids) visit(c);
    };
    visit(this.root);
    return found;
  }

  /**
   * Dibuja un frame: sincroniza transformadas, actualiza el entorno y los
   * controles, elige la cámara activa y renderiza. `dt` en segundos.
   */
  render(dt = 1 / 60) {
    if (this.__disposed) return this;
    this.__frame++;
    this.__last_dt = dt;
    this.__stats.lights = 0;
    this.__update_fps(dt);
    if (this.__context_lost) {
      this.__stats.fps = 0;
      return this;
    }
    this.__render_camera = this.__active_camera();
    if (this.root) this.__sync_tree(this.root);
    this.__apply_environment();
    if (this.controls && this.editor_mode) {
      try { this.controls.update(); } catch (_e) { /* control no disponible */ }
    }
    const camera = this.__active_camera();
    this.__render_camera = camera;
    if (this.gizmo && this.gizmo.camera !== camera) this.gizmo.camera = camera;
    if (this.gizmo && this.gizmo.object && this.gizmo.object.matrixWorld) {
      // El gizmo recalcula su tamaño en función de la distancia a la cámara.
      this.gizmo.visible = this.editor_mode;
    }
    this.__update_selection_visual(dt);
    try {
      this.renderer.render(this.scene, camera);
    } catch (e) {
      push_error('Renderer3D.render(): fallo al dibujar', e?.message || e);
    }
    this.__update_stats();
    return this;
  }

  __update_stats() {
    const info = this.renderer.info;
    if (!info) return;
    this.__stats.triangles = info.render.triangles || 0;
    this.__stats.draw_calls = info.render.calls || 0;
    this.__stats.points = info.render.points || 0;
    this.__stats.lines = info.render.lines || 0;
    this.__stats.geometries = info.memory.geometries || 0;
    this.__stats.textures = info.memory.textures || 0;
    this.__stats.objects = this.__records.size;
    this.__stats.fps = Math.round(this.__fps);
    if (this.__frame % 10 === 1) this.__stats.visible_objects = this.__count_visible_objects();
  }

  __count_visible_objects() {
    let n = 0;
    this.scene_root.traverseVisible((o) => {
      if (o.isMesh || o.isPoints || o.isLine || o.isSprite) n++;
    });
    return n;
  }

  /** Estadísticas actuales (triángulos, draw calls, objetos, FPS…). */
  get_stats() {
    return {
      triangles: this.__stats.triangles,
      draw_calls: this.__stats.draw_calls,
      objects: this.__stats.objects,
      visible_objects: this.__stats.visible_objects,
      nodes: this.__stats.nodes,
      fps: this.__stats.fps,
      geometries: this.__stats.geometries,
      textures: this.__stats.textures,
      lights: this.__stats.lights,
      points: this.__stats.points,
      lines: this.__stats.lines,
      editor_mode: this.editor_mode,
      context_lost: this.__context_lost,
      records: this.__records.size,
      triangles_per_call: this.__stats.draw_calls > 0 ? Math.round(this.__stats.triangles / this.__stats.draw_calls) : 0,
    };
  }

  // ── Selección ─────────────────────────────────────────────
  /** Selecciona un nodo (o null) y actualiza el contorno del editor. */
  select(node) {
    if (this.selected === node) return;
    this.selected = node || null;
    this.__selection_dirty = true;
    if (typeof this.on_selection_changed === 'function') {
      try { this.on_selection_changed(this.selected); } catch (e) { push_error('on_selection_changed:', e); }
    }
  }

  get_selected() { return this.selected; }

  __clear_selection_visual() {
    for (const child of this.__selection_group.children.slice()) {
      if (child.geometry) child.geometry.dispose?.();
      if (child.material) child.material.dispose?.();
      this.__selection_group.remove(child);
    }
    this.__selection_box = null;
    this.__selection_outline = null;
    this.__selection_outline_target = null;
  }

  __update_selection_visual(_dt = 0) {
    if (!this.editor_mode) {
      if (this.__selection_group.visible) { this.__selection_group.visible = false; this.__clear_selection_visual(); }
      return;
    }
    this.__selection_group.visible = true;
    if (this.__selection_dirty) {
      this.__selection_dirty = false;
      this.__clear_selection_visual();
      const node = this.selected;
      if (!node) return;
      const rec = this.__records.get(node);
      if (!rec || !rec.obj) return;
      const obj = rec.obj;
      obj.updateWorldMatrix(true, true);
      // Caja de selección (BoxHelper) en naranja, sin prueba de profundidad.
      const box = new THREE.BoxHelper(obj, COLOR_SELECCION);
      box.material.depthTest = false;
      box.material.transparent = true;
      box.material.opacity = 0.95;
      box.userData.__helper = true;
      this.__selection_group.add(box);
      this.__selection_box = box;
      // Contorno (cáscara invertida) para mallas.
      if (obj.isMesh && obj.geometry && obj.geometry.attributes.position) {
        const mat = new THREE.MeshBasicMaterial({
          color: COLOR_SELECCION,
          side: THREE.BackSide,
          transparent: true,
          opacity: 0.35,
          depthTest: false,
        });
        const outline = new THREE.Mesh(obj.geometry, mat);
        outline.matrixAutoUpdate = false;
        outline.matrix.copy(obj.matrixWorld);
        outline.matrix.scale(new THREE.Vector3(1.03, 1.03, 1.03));
        outline.userData.__helper = true;
        this.__selection_group.add(outline);
        this.__selection_outline = outline;
        this.__selection_outline_target = obj;
      }
    } else {
      if (this.__selection_box) this.__selection_box.update();
      if (this.__selection_outline && this.__selection_outline_target) {
        const obj = this.__selection_outline_target;
        obj.updateWorldMatrix(true, false);
        this.__selection_outline.matrix.copy(obj.matrixWorld);
        this.__selection_outline.matrix.scale(new THREE.Vector3(1.03, 1.03, 1.03));
        this.__selection_outline.matrixWorldNeedsUpdate = true;
      }
    }
  }

  // ── Picking ───────────────────────────────────────────────
  __canvas_rect() {
    if (this.canvas && typeof this.canvas.getBoundingClientRect === 'function') {
      const r = this.canvas.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return r;
    }
    return { width: Math.max(1, this.width), height: Math.max(1, this.height) };
  }

  /** Rayo del mundo que pasa por un punto del canvas (píxeles). */
  screen_to_ray(x, y, camera = null) {
    const cam = camera || (this.editor_mode ? this.editor_camera : this.__active_camera());
    const rect = this.__canvas_rect();
    const nx = (x / rect.width) * 2 - 1;
    const ny = -(y / rect.height) * 2 + 1;
    if (!this.__raycaster) this.__raycaster = new THREE.Raycaster();
    this.__raycaster.setFromCamera(new THREE.Vector2(nx, ny), cam);
    return {
      origin: from_three_vector3(this.__raycaster.ray.origin),
      direction: from_three_vector3(this.__raycaster.ray.direction),
    };
  }

  /** Devuelve el Node3D bajo el cursor (o null). */
  pick(x, y, opts = {}) {
    const cam = this.editor_mode ? this.editor_camera : this.__active_camera();
    const rect = this.__canvas_rect();
    const nx = (x / rect.width) * 2 - 1;
    const ny = -(y / rect.height) * 2 + 1;
    if (!this.__raycaster) this.__raycaster = new THREE.Raycaster();
    this.__raycaster.setFromCamera(new THREE.Vector2(nx, ny), cam);
    this.__raycaster.params.Line.threshold = 0.15;
    this.__raycaster.params.Points.threshold = 0.15;
    let hits = [];
    try {
      hits = this.__raycaster.intersectObjects([this.scene_root], true);
    } catch (e) {
      push_error('Renderer3D.pick():', e?.message || e);
      return null;
    }
    for (const hit of hits) {
      if (!hit.object.visible) continue;
      const node = this.__node_for_object(hit.object);
      if (node) return node;
    }
    return null;
  }

  // ── Encuadre ──────────────────────────────────────────────
  /** Encuadra un nodo (o todo el árbol si es null) en la cámara del editor. */
  focus_on(node = null, padding = 1.8, dirArr = null) {
    const target = new THREE.Vector3();
    let radius = 1;
    if (node) {
      let rec = this.__records.get(node);
      if (!rec) rec = this.sync_node(node);
      if (rec && rec.obj) {
        rec.obj.updateWorldMatrix(true, true);
        _box_tmp.setFromObject(rec.obj);
        if (_box_tmp.isEmpty()) {
          rec.obj.getWorldPosition(target);
          radius = 0.5;
        } else {
          _box_tmp.getBoundingSphere(_sphere_tmp);
          target.copy(_sphere_tmp.center);
          radius = Math.max(0.25, _sphere_tmp.radius);
        }
      } else if (node.get_global_position) {
        const p = node.get_global_position();
        target.set(p.x, p.y, p.z);
        radius = 0.5;
      }
    } else {
      _box_tmp.setFromObject(this.scene_root);
      if (_box_tmp.isEmpty()) { target.set(0, 0, 0); radius = 5; }
      else {
        _box_tmp.getBoundingSphere(_sphere_tmp);
        target.copy(_sphere_tmp.center);
        radius = Math.max(1, _sphere_tmp.radius);
      }
    }
    const cam = this.editor_camera;
    const dir = cam.position.clone().sub(this.controls ? this.controls.target : new THREE.Vector3());
    if (Array.isArray(dirArr) && dirArr.length === 3) dir.set(dirArr[0], dirArr[1], dirArr[2]);
    if (dir.lengthSq() < 1e-8) dir.set(1, 0.85, 1);
    dir.normalize();
    const dist = (radius / Math.tan(deg_to_rad(cam.fov * 0.5))) * padding + radius;
    cam.position.copy(target).addScaledVector(dir, dist);
    cam.near = Math.max(0.005, dist / 1000);
    cam.far = Math.max(1000, dist * 20);
    cam.updateProjectionMatrix();
    if (this.controls) {
      this.controls.target.copy(target);
      this.controls.update();
    } else {
      cam.lookAt(target);
    }
    this.__needs_render = true;
    return this;
  }

  /** Mueve la cámara del editor a una posición y objetivo concretos. */
  set_editor_camera_position(position, target = null) {
    this.editor_camera.position.set(position.x, position.y, position.z);
    if (target) {
      if (this.controls) this.controls.target.set(target.x, target.y, target.z);
      this.editor_camera.lookAt(target.x, target.y, target.z);
    }
    if (this.controls) this.controls.update();
    this.editor_camera.updateProjectionMatrix();
    this.__needs_render = true;
    return this;
  }

  get_editor_camera() { return this.editor_camera; }

  /** Fija la cámara del juego que se usará en modo juego. */
  set_game_camera(camera3d) {
    this.game_camera = camera3d || null;
    if (this.game_camera) this.sync_node(this.game_camera);
    this.__needs_render = true;
    return this;
  }

  get_game_camera() { return this.game_camera; }

  // ── Gizmo (TransformControls) ─────────────────────────────
  /** Adjunta el gizmo a un nodo (crea el espejo si hace falta). */
  attach_gizmo(node) {
    if (!node) { this.detach_gizmo(); return; }
    const rec = this.__records.get(node) || this.sync_node(node);
    if (!rec || !rec.obj) return;
    this.select(node);
    this.__gizmo_node = node;
    if (!this.gizmo) {
      this.__pending_gizmo_node = node;
      return;
    }
    try {
      this.gizmo.attach(rec.obj);
      this.gizmo.visible = this.editor_mode;
      this.gizmo.setMode(this.__gizmo_mode);
      this.gizmo.setSpace(this.__gizmo_space);
      this.__apply_snap();
    } catch (e) {
      push_error('attach_gizmo():', e?.message || e);
    }
  }

  detach_gizmo() {
    if (this.gizmo) {
      try { this.gizmo.detach(); } catch (_e) { /* ya estaba suelto */ }
      this.gizmo.visible = false;
    }
    this.__gizmo_node = null;
    this.__pending_gizmo_node = null;
  }

  get_gizmo_node() { return this.__gizmo_node; }

  set_gizmo_mode(mode) {
    const m = String(mode || 'translate');
    if (m === 'select') { this.detach_gizmo(); return; }
    if (m !== 'translate' && m !== 'rotate' && m !== 'scale') return;
    this.__gizmo_mode = m;
    if (this.gizmo) this.gizmo.setMode(m);
  }

  get_gizmo_mode() { return this.__gizmo_mode; }

  set_gizmo_space(space) {
    const s = space === 'local' ? 'local' : 'world';
    this.__gizmo_space = s;
    if (this.gizmo) this.gizmo.setSpace(s);
  }

  get_gizmo_space() { return this.__gizmo_space; }

  /** Activa/desactiva el ajuste (snap) de traslación y rotación. */
  set_snap(enabled, translate = this.snap_translate, rotate = this.snap_rotate) {
    this.snap_enabled = !!enabled;
    if (translate > 0) this.snap_translate = translate;
    if (rotate > 0) this.snap_rotate = rotate;
    this.__apply_snap();
  }

  __apply_snap() {
    if (!this.gizmo) return;
    this.gizmo.translationSnap = this.snap_enabled ? this.snap_translate : null;
    this.gizmo.rotationSnap = this.snap_enabled ? deg_to_rad(this.snap_rotate) : null;
    this.gizmo.scaleSnap = this.snap_enabled ? this.snap_scale : null;
  }

  get_snap() {
    return { enabled: this.snap_enabled, translate: this.snap_translate, rotate: this.snap_rotate };
  }

  /**
   * Escribe la transformada del Object3D del gizmo en el nodo del motor.
   * Se llama durante el arrastre (final = false) y al soltar (final = true).
   */
  __commit_gizmo(final) {
    const node = this.__gizmo_node;
    if (!node) return;
    const rec = this.__records.get(node);
    if (!rec || !rec.obj) return;
    const obj = rec.obj;
    node.position = new Vector3(obj.position.x, obj.position.y, obj.position.z);
    node.rotation = quaternion_to_euler(new Quaternion(
      obj.quaternion.x, obj.quaternion.y, obj.quaternion.z, obj.quaternion.w));
    node.scale = new Vector3(obj.scale.x, obj.scale.y, obj.scale.z);
    if (typeof node.__mark_dirty === 'function') node.__mark_dirty();
    rec.last.p = [node.position.x, node.position.y, node.position.z];
    rec.last.r = [node.rotation.x, node.rotation.y, node.rotation.z];
    rec.last.s = [node.scale.x, node.scale.y, node.scale.z];
    this.__selection_dirty = true;
    this.__needs_render = true;
    if (typeof this.on_gizmo_change === 'function') {
      try { this.on_gizmo_change(node, this.__gizmo_mode, !!final); }
      catch (e) { push_error('on_gizmo_change():', e?.message || e); }
    }
    if (final) node.emit_signal?.('transform_changed');
  }

  // ── Modo, cuadrícula y ayudas ─────────────────────────────
  set_editor_mode(value) {
    const v = !!value;
    if (this.editor_mode === v) return;
    this.editor_mode = v;
    this.__apply_mode_visibility();
    if (!v) this.detach_gizmo();
    else if (this.selected) this.attach_gizmo(this.selected);
    this.__needs_render = true;
  }

  is_editor_mode() { return this.editor_mode; }

  __apply_mode_visibility() {
    this.__grid.visible = this.editor_mode && this.grid_visible;
    this.__editor_light.visible = this.editor_mode && this.helpers_visible;
    this.__selection_group.visible = this.editor_mode;
    for (const [node, rec] of this.__records) this.__apply_visibility(node, rec);
    this.__needs_render = true;
  }

  set_grid_visible(visible) {
    this.grid_visible = !!visible;
    this.__grid.visible = this.grid_visible && this.editor_mode;
    this.__needs_render = true;
  }

  is_grid_visible() { return this.grid_visible; }

  set_show_helpers(visible) {
    this.helpers_visible = !!visible;
    this.__apply_mode_visibility();
  }

  /** Fondo del editor (hex o Color). */
  set_background_color(color) {
    if (typeof color === 'number') this.scene.background = new THREE.Color(color);
    else this.scene.background = to_three_color(color);
    this.__env_signature = '';
    return this;
  }

  // ── Redimensionado y cierre ───────────────────────────────
  /** Ajusta el canvas y la cámara al nuevo tamaño en píxeles CSS. */
  resize(width, height) {
    const w = Math.max(1, Math.round(width || 1));
    const h = Math.max(1, Math.round(height || 1));
    this.width = w;
    this.height = h;
    if (this.renderer && this.renderer.setSize) this.renderer.setSize(w, h, false);
    this.editor_camera.aspect = w / h;
    this.editor_camera.updateProjectionMatrix();
    if (this.game_camera) this.game_camera.__viewport_size = new Vector2(w, h);
    for (const rec of this.__records.values()) {
      if (rec.kind === 'camera') rec.state.key = '';
    }
    this.__needs_render = true;
    return this;
  }

  /** Indica si el contexto WebGL está perdido en este momento. */
  is_context_lost() { return this.__context_lost; }

  /** Fuerza la pérdida de contexto (pruebas de robustez). */
  lose_context() {
    try { this.renderer?.forceContextLoss?.(); } catch (_e) { /* sin extensión */ }
  }

  /** Fuerza la restauración de contexto (pruebas de robustez). */
  restore_context() {
    try { this.renderer?.forceContextRestore?.(); } catch (_e) { /* sin extensión */ }
    if (this.__on_context_restored) this.__on_context_restored();
  }

  /** Acceso a la escena Three (uso avanzado del editor). */
  get_scene() { return this.scene; }

  /** Acceso al renderizador Three (o al nulo en headless). */
  get_renderer() { return this.renderer; }

  /** Libera todos los recursos y desconecta eventos. */
  dispose() {
    if (this.__disposed) return;
    this.__disposed = true;
    if (this.canvas && typeof this.canvas.removeEventListener === 'function') {
      if (this.__on_context_lost) this.canvas.removeEventListener('webglcontextlost', this.__on_context_lost, false);
      if (this.__on_context_restored) this.canvas.removeEventListener('webglcontextrestored', this.__on_context_restored, false);
    }
    this.__dispose_records();
    if (this.gizmo) {
      try { this.gizmo.detach(); this.gizmo.dispose(); } catch (_e) { /* ya liberado */ }
      this.scene.remove(this.gizmo);
      this.gizmo = null;
    }
    if (this.controls) {
      try { this.controls.dispose(); } catch (_e) { /* ya liberado */ }
      this.controls = null;
    }
    this.__clear_selection_visual();
    this.scene.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose?.();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) m?.dispose?.();
      }
    });
    for (const geo of this.__geometry_cache.values()) geo.dispose?.();
    this.__geometry_cache.clear();
    this.__material_cache = new Map();
    for (const tex of this.__texture_cache.values()) tex.dispose?.();
    this.__texture_cache.clear();
    this.scene.clear();
    try { this.renderer?.dispose?.(); } catch (_e) { /* sin contexto */ }
    this.renderer = null;
    this.root = null;
    this.game_camera = null;
    this.selected = null;
  }
}

/** Versión corta de la API pública del renderizador (documentada en docs/3d.md). */
export const RENDERER3D_API = [
  'constructor(canvas, opts)', 'set_root(root)', 'sync_node(node)', 'render(dt)',
  'resize(w, h)', 'pick(x, y)', 'screen_to_ray(x, y)', 'focus_on(node)',
  'attach_gizmo(node)', 'detach_gizmo()', 'set_gizmo_mode(mode)', 'set_gizmo_space(space)',
  'set_grid_visible(v)', 'set_editor_mode(v)', 'get_stats()', 'dispose()',
];
