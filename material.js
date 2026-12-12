/**
 * material.js — Materiales: Material, BaseMaterial3D/StandardMaterial3D, ORMMaterial3D,
 * ShaderMaterial (+ recurso Shader) y CanvasItemMaterial.
 *
 * Cada material implementa `__to_three()`, que devuelve un material de Three.js cuando el
 * módulo está registrado (ver `three_bridge.js`) o un descriptor plano con los mismos
 * parámetros en caso contrario. Así el sistema funciona en Node y en el navegador.
 *
 * El traductor de shaders cubre el subconjunto de Godot utilizado por el editor:
 * `shader_type spatial|canvas_item`, uniforms con hints, y las funciones `vertex()` y
 * `fragment()`.
 */
import { Resource, push_warning } from '../core/object.js';
import { ClassDB } from '../core/class_db.js';
import { Color, Vector2, Vector3, clamp } from '../core/variant.js';
import { get_three_module } from './three_bridge.js';

// ── Enumeraciones de BaseMaterial3D ────────────────────────
export const TRANSPARENCY_DISABLED = 0;
export const TRANSPARENCY_ALPHA = 1;
export const TRANSPARENCY_ALPHA_SCISSOR = 2;
export const TRANSPARENCY_ALPHA_HASH = 3;
export const TRANSPARENCY_ALPHA_DEPTH_PRE_PASS = 4;

export const CULL_BACK = 0;
export const CULL_FRONT = 1;
export const CULL_DISABLED = 2;

export const SHADING_MODE_UNSHADED = 0;
export const SHADING_MODE_PER_PIXEL = 1;
export const SHADING_MODE_PER_VERTEX = 2;

export const BILLBOARD_DISABLED = 0;
export const BILLBOARD_ENABLED = 1;
export const BILLBOARD_FIXED_Y = 2;
export const BILLBOARD_PARTICLES = 3;

export const DEPTH_DRAW_OPAQUE_ONLY = 0;
export const DEPTH_DRAW_ALWAYS = 1;
export const DEPTH_DRAW_NEVER = 2;

export const SPECULAR_SCHLICK_GGX = 0;
export const SPECULAR_TOON = 1;
export const SPECULAR_DISABLED = 2;

export const TEXTURE_FILTER_NEAREST = 0;
export const TEXTURE_FILTER_LINEAR = 1;
export const TEXTURE_FILTER_NEAREST_MIPMAP = 2;
export const TEXTURE_FILTER_LINEAR_MIPMAP = 3;
export const TEXTURE_FILTER_NEAREST_MIPMAP_ANISOTROPIC = 4;
export const TEXTURE_FILTER_LINEAR_MIPMAP_ANISOTROPIC = 5;

export const BLEND_MODE_MIX = 0;
export const BLEND_MODE_ADD = 1;
export const BLEND_MODE_SUB = 2;
export const BLEND_MODE_MUL = 3;
export const BLEND_MODE_PREMULT_ALPHA = 4;

export const LIGHT_MODE_NORMAL = 0;
export const LIGHT_MODE_UNSHADED = 1;
export const LIGHT_MODE_LIGHT_ONLY = 2;

/** Convierte un valor Variant de uniforme a su equivalente de Three.js. */
function to_three_value(THREE, value) {
  if (value === null || value === undefined) return value;
  if (value instanceof Color) return new THREE.Color(value.r, value.g, value.b);
  if (value instanceof Vector2) return new THREE.Vector2(value.x, value.y);
  if (value instanceof Vector3) return new THREE.Vector3(value.x, value.y, value.z);
  if (Array.isArray(value)) return value.slice();
  if (value && typeof value.__to_three === 'function') return value.__to_three();
  return value;
}

// ═══════════════════════════════════════════════════════════
// MATERIAL
// ═══════════════════════════════════════════════════════════

export class Material extends Resource {
  constructor() {
    super();
    this.render_priority = 0;
    this.next_pass = null;
    this.__three = null;
    this.__three_dirty = true;
  }

  /** Parámetros planos del material (para serialización y pruebas). */
  __to_three_params() { return {}; }

  /** Material THREE o descriptor plano. */
  __to_three() {
    if (this.__three && !this.__three_dirty) return this.__three;
    const THREE = get_three_module();
    if (!THREE) return { __descriptor: true, class: this.get_class(), params: this.__to_three_params() };
    this.__three = this.__build_three(THREE);
    this.__three_dirty = false;
    return this.__three;
  }

  /** Construye el material de Three.js (por defecto un material básico). */
  __build_three(THREE) {
    return new THREE.MeshBasicMaterial({ color: 0xffffff });
  }

  __invalidate() { this.__three_dirty = true; this.__three = null; this.emit_changed(); }
  set_next_pass(material) { this.next_pass = material; this.__invalidate(); }
  get_next_pass() { return this.next_pass; }
  set_render_priority(priority) { this.render_priority = Math.trunc(priority); }
  get_render_priority() { return this.render_priority; }
  /** Compila el shader (no-op en materiales fijos). */
  inspect_native_shader_code() { return ''; }
}

ClassDB.register_class(Material, {
  name: 'Material',
  base: 'Resource',
  category: 'Materiales',
  icon: 'material',
  abstract: true,
  properties: [
    { name: 'render_priority', type: 'int', default: 0 },
    { name: 'next_pass', type: 'Resource', default: null },
  ],
  brief: 'Material base para superficies 2D/3D.',
});

// ═══════════════════════════════════════════════════════════
// BASEMATERIAL3D
// ═══════════════════════════════════════════════════════════

export class BaseMaterial3D extends Material {
  constructor() {
    super();
    this.albedo_color = new Color(1, 1, 1, 1);
    this.albedo_texture = null;
    this.metallic = 0.0;
    this.metallic_specular = 0.5;
    this.metallic_texture = null;
    this.metallic_texture_channel = 1;
    this.roughness = 1.0;
    this.roughness_texture = null;
    this.roughness_texture_channel = 1;
    this.orm_texture = null;
    this.ao_texture = null;
    this.ao_texture_channel = 0;
    this.ao_enabled = false;
    this.ao_light_affect = 0;
    this.emission_enabled = false;
    this.emission = new Color(0, 0, 0, 1);
    this.emission_energy_multiplier = 1.0;
    this.emission_texture = null;
    this.emission_operator = 0;
    this.normal_enabled = false;
    this.normal_texture = null;
    this.normal_scale = 1.0;
    this.transparency = TRANSPARENCY_DISABLED;
    this.alpha_scissor_threshold = 0.5;
    this.alpha_antialiasing_mode = 0;
    this.alpha_hash_scale = 1.0;
    this.alpha_antialiasing_edge = 0;
    this.cull_mode = CULL_BACK;
    this.shading_mode = SHADING_MODE_PER_PIXEL;
    this.vertex_color_use_as_albedo = false;
    this.vertex_color_is_srgb = false;
    this.uv1_scale = new Vector3(1, 1, 1);
    this.uv1_offset = new Vector3(0, 0, 0);
    this.uv1_triplanar = false;
    this.uv1_triplanar_sharpness = 1;
    this.uv1_world_triplanar = false;
    this.uv2_scale = new Vector3(1, 1, 1);
    this.uv2_offset = new Vector3(0, 0, 0);
    this.texture_filter = TEXTURE_FILTER_LINEAR_MIPMAP;
    this.texture_repeat = true;
    this.billboard_mode = BILLBOARD_DISABLED;
    this.billboard_keep_scale = false;
    this.particles_anim_h_frames = 1;
    this.particles_anim_v_frames = 1;
    this.particles_anim_loop = false;
    this.disable_receive_shadows = false;
    this.depth_draw_mode = DEPTH_DRAW_OPAQUE_ONLY;
    this.depth_test = true;
    this.no_depth_test = false;
    this.specular_mode = SPECULAR_SCHLICK_GGX;
    this.rim_enabled = false;
    this.rim = 0.5;
    this.rim_tint = 0.5;
    this.clearcoat_enabled = false;
    this.clearcoat = 0.5;
    this.clearcoat_roughness = 0.1;
    this.anisotropy_enabled = false;
    this.anisotropy = 0;
    this.ao_on_uv2 = false;
    this.heightmap_enabled = false;
    this.heightmap_texture = null;
    this.heightmap_scale = 5;
    this.heightmap_deep_parallax = false;
    this.heightmap_min_layers = 8;
    this.heightmap_max_layers = 32;
    this.detail_enabled = false;
    this.detail_mask = null;
    this.detail_blend_mode = 0;
    this.detail_uv_layer = 1;
    this.subsurf_scatter_enabled = false;
    this.subsurf_scatter_strength = 0;
    this.grow = false;
    this.grow_amount = 0;
    this.proximity_fade_enabled = false;
    this.distance_fade_mode = 0;
    this.use_point_size = false;
    this.point_size = 1;
    this.use_z_clip_scale = false;
  }

  // Accesores con nombres de Godot (textura principal)
  set_texture(param, texture) {
    const map = {
      0: 'albedo_texture', 1: 'metallic_texture', 2: 'roughness_texture', 3: 'emission_texture',
      4: 'normal_texture', 5: 'orm_texture', 6: 'ao_texture', 7: 'heightmap_texture', 8: 'detail_mask',
    };
    const key = map[param];
    if (!key) return;
    this[key] = texture;
    this.__invalidate();
  }
  get_texture(param) {
    const map = {
      0: 'albedo_texture', 1: 'metallic_texture', 2: 'roughness_texture', 3: 'emission_texture',
      4: 'normal_texture', 5: 'orm_texture', 6: 'ao_texture', 7: 'heightmap_texture', 8: 'detail_mask',
    };
    return this[map[param]] || null;
  }
  set_albedo(color) { this.albedo_color = color.clone(); this.__invalidate(); }
  get_albedo() { return this.albedo_color.clone(); }
  set_metallic(v) { this.metallic = clamp(v, 0, 1); this.__invalidate(); }
  get_metallic() { return this.metallic; }
  set_roughness(v) { this.roughness = clamp(v, 0, 1); this.__invalidate(); }
  get_roughness() { return this.roughness; }
  set_emission(color) { this.emission = color.clone(); this.__invalidate(); }
  get_emission() { return this.emission.clone(); }
  set_uv1_scale(v) { this.uv1_scale = v.clone(); this.__invalidate(); }
  set_uv1_offset(v) { this.uv1_offset = v.clone(); this.__invalidate(); }
  set_transparency(mode) { this.transparency = mode; this.__invalidate(); }
  get_transparency() { return this.transparency; }
  set_cull_mode(mode) { this.cull_mode = mode; this.__invalidate(); }
  get_cull_mode() { return this.cull_mode; }
  set_shading_mode(mode) { this.shading_mode = mode; this.__invalidate(); }
  get_shading_mode() { return this.shading_mode; }
  set_flag(flag, enabled) {
    const map = { 0: 'disable_receive_shadows', 1: 'no_depth_test', 2: 'vertex_color_use_as_albedo', 3: 'rim_enabled', 4: 'clearcoat_enabled', 5: 'anisotropy_enabled', 6: 'ao_enabled', 7: 'heightmap_enabled', 8: 'subsurf_scatter_enabled', 9: 'grow', 10: 'proximity_fade_enabled', 11: 'use_z_clip_scale', 12: 'use_point_size' };
    const key = map[flag];
    if (key) { this[key] = !!enabled; this.__invalidate(); }
  }
  get_flag(flag) {
    const map = { 0: 'disable_receive_shadows', 1: 'no_depth_test', 2: 'vertex_color_use_as_albedo', 3: 'rim_enabled', 4: 'clearcoat_enabled', 5: 'anisotropy_enabled', 6: 'ao_enabled', 7: 'heightmap_enabled', 8: 'subsurf_scatter_enabled', 9: 'grow', 10: 'proximity_fade_enabled', 11: 'use_z_clip_scale', 12: 'use_point_size' };
    return !!this[map[flag]];
  }

  /** Parámetros planos equivalentes al material de Three.js. */
  __to_three_params() {
    const transparent = this.transparency !== TRANSPARENCY_DISABLED;
    const params = {
      color: this.albedo_color.to_html(false),
      opacity: this.albedo_color.a,
      metalness: this.metallic,
      roughness: this.roughness,
      transparent,
      side: this.cull_mode === CULL_DISABLED ? 'double' : this.cull_mode === CULL_FRONT ? 'back' : 'front',
      emissive: this.emission_enabled ? this.emission.to_html(false) : '#000000',
      emissiveIntensity: this.emission_enabled ? this.emission_energy_multiplier : 0,
      vertexColors: this.vertex_color_use_as_albedo,
      alphaTest: this.transparency === TRANSPARENCY_ALPHA_SCISSOR ? this.alpha_scissor_threshold : 0,
      unshaded: this.shading_mode === SHADING_MODE_UNSHADED,
      uv1_scale: [this.uv1_scale.x, this.uv1_scale.y],
      uv1_offset: [this.uv1_offset.x, this.uv1_offset.y],
      textures: {
        albedo: this.albedo_texture, normal: this.normal_texture, orm: this.orm_texture,
        emission: this.emission_texture, ao: this.ao_texture,
      },
    };
    return params;
  }

  __build_three(THREE) {
    const side = this.cull_mode === CULL_DISABLED ? THREE.DoubleSide : this.cull_mode === CULL_FRONT ? THREE.BackSide : THREE.FrontSide;
    const transparent = this.transparency !== TRANSPARENCY_DISABLED;
    let mat;
    if (this.shading_mode === SHADING_MODE_UNSHADED) {
      mat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    } else {
      mat = new THREE.MeshStandardMaterial({ color: 0xffffff });
      mat.metalness = this.metallic;
      mat.roughness = this.roughness;
    }
    mat.color = new THREE.Color(this.albedo_color.r, this.albedo_color.g, this.albedo_color.b);
    mat.opacity = this.albedo_color.a;
    mat.transparent = transparent;
    mat.side = side;
    mat.vertexColors = this.vertex_color_use_as_albedo;
    if (this.emission_enabled) {
      mat.emissive = new THREE.Color(this.emission.r, this.emission.g, this.emission.b);
      mat.emissiveIntensity = this.emission_energy_multiplier;
      if (this.emission_texture) mat.emissiveMap = this.emission_texture.__to_three?.();
    }
    if (this.transparency === TRANSPARENCY_ALPHA_SCISSOR) {
      mat.alphaTest = this.alpha_scissor_threshold;
      mat.transparent = true;
    }
    if (this.albedo_texture) {
      const tex = this.albedo_texture.__to_three?.({ repeat: this.texture_repeat });
      if (tex) {
        tex.repeat.set(this.uv1_scale.x || 1, this.uv1_scale.y || 1);
        tex.offset.set(this.uv1_offset.x || 0, this.uv1_offset.y || 0);
        mat.map = tex;
      }
    }
    if (this.normal_enabled && this.normal_texture) {
      const tex = this.normal_texture.__to_three?.({ srgb: false });
      if (tex) {
        mat.normalMap = tex;
        mat.normalScale = new THREE.Vector2(this.normal_scale, this.normal_scale);
      }
    }
    if (this.orm_texture && mat.isMeshStandardMaterial) {
      const tex = this.orm_texture.__to_three?.({ srgb: false });
      if (tex) {
        mat.roughnessMap = tex;
        mat.metalnessMap = tex;
        if (this.ao_enabled) mat.aoMap = tex;
      }
    }
    if (this.ao_texture && this.ao_enabled && mat.isMeshStandardMaterial) {
      const tex = this.ao_texture.__to_three?.({ srgb: false });
      if (tex) mat.aoMap = tex;
    }
    if (this.roughness_texture && mat.isMeshStandardMaterial) {
      const tex = this.roughness_texture.__to_three?.({ srgb: false });
      if (tex) mat.roughnessMap = tex;
    }
    if (this.metallic_texture && mat.isMeshStandardMaterial) {
      const tex = this.metallic_texture.__to_three?.({ srgb: false });
      if (tex) mat.metalnessMap = tex;
    }
    if (this.clearcoat_enabled && mat.isMeshStandardMaterial && 'clearcoat' in mat) {
      mat.clearcoat = this.clearcoat;
      mat.clearcoatRoughness = this.clearcoat_roughness;
    }
    mat.name = this.resource_name || 'BaseMaterial3D';
    return mat;
  }
}

ClassDB.register_class(BaseMaterial3D, {
  name: 'BaseMaterial3D',
  base: 'Material',
  category: 'Materiales',
  icon: 'material',
  properties: [
    { name: 'albedo_color', type: 'Color', default: () => new Color(1, 1, 1, 1) },
    { name: 'albedo_texture', type: 'Resource', default: null },
    { name: 'metallic', type: 'float', default: 0 },
    { name: 'metallic_specular', type: 'float', default: 0.5 },
    { name: 'metallic_texture', type: 'Resource', default: null },
    { name: 'roughness', type: 'float', default: 1 },
    { name: 'roughness_texture', type: 'Resource', default: null },
    { name: 'orm_texture', type: 'Resource', default: null },
    { name: 'ao_enabled', type: 'bool', default: false },
    { name: 'ao_texture', type: 'Resource', default: null },
    { name: 'emission_enabled', type: 'bool', default: false },
    { name: 'emission', type: 'Color', default: () => new Color(0, 0, 0, 1) },
    { name: 'emission_energy_multiplier', type: 'float', default: 1 },
    { name: 'emission_texture', type: 'Resource', default: null },
    { name: 'normal_enabled', type: 'bool', default: false },
    { name: 'normal_texture', type: 'Resource', default: null },
    { name: 'normal_scale', type: 'float', default: 1 },
    { name: 'transparency', type: 'int', default: TRANSPARENCY_DISABLED },
    { name: 'alpha_scissor_threshold', type: 'float', default: 0.5 },
    { name: 'cull_mode', type: 'int', default: CULL_BACK },
    { name: 'shading_mode', type: 'int', default: SHADING_MODE_PER_PIXEL },
    { name: 'vertex_color_use_as_albedo', type: 'bool', default: false },
    { name: 'uv1_scale', type: 'Vector3', default: () => new Vector3(1, 1, 1) },
    { name: 'uv1_offset', type: 'Vector3', default: () => new Vector3() },
    { name: 'uv1_triplanar', type: 'bool', default: false },
    { name: 'uv1_world_triplanar', type: 'bool', default: false },
    { name: 'uv2_scale', type: 'Vector3', default: () => new Vector3(1, 1, 1) },
    { name: 'uv2_offset', type: 'Vector3', default: () => new Vector3() },
    { name: 'texture_filter', type: 'int', default: TEXTURE_FILTER_LINEAR_MIPMAP },
    { name: 'texture_repeat', type: 'bool', default: true },
    { name: 'billboard_mode', type: 'int', default: BILLBOARD_DISABLED },
    { name: 'disable_receive_shadows', type: 'bool', default: false },
    { name: 'depth_draw_mode', type: 'int', default: DEPTH_DRAW_OPAQUE_ONLY },
    { name: 'no_depth_test', type: 'bool', default: false },
    { name: 'specular_mode', type: 'int', default: SPECULAR_SCHLICK_GGX },
    { name: 'rim_enabled', type: 'bool', default: false },
    { name: 'rim', type: 'float', default: 0.5 },
    { name: 'rim_tint', type: 'float', default: 0.5 },
    { name: 'clearcoat_enabled', type: 'bool', default: false },
    { name: 'clearcoat', type: 'float', default: 0.5 },
    { name: 'clearcoat_roughness', type: 'float', default: 0.1 },
    { name: 'anisotropy_enabled', type: 'bool', default: false },
    { name: 'anisotropy', type: 'float', default: 0 },
    { name: 'heightmap_enabled', type: 'bool', default: false },
    { name: 'heightmap_texture', type: 'Resource', default: null },
    { name: 'heightmap_scale', type: 'float', default: 5 },
    { name: 'grow', type: 'bool', default: false },
    { name: 'grow_amount', type: 'float', default: 0 },
    { name: 'use_point_size', type: 'bool', default: false },
    { name: 'point_size', type: 'float', default: 1 },
  ],
  brief: 'Material PBR estándar (albedo, metal, rugosidad, emisión).',
});

// Alias clásico de Godot 3 mantenido por compatibilidad
export class StandardMaterial3D extends BaseMaterial3D {}
ClassDB.register_class(StandardMaterial3D, {
  name: 'StandardMaterial3D',
  base: 'BaseMaterial3D',
  category: 'Materiales',
  icon: 'material',
  properties: [],
  brief: 'Alias de BaseMaterial3D.',
});

export class ORMMaterial3D extends BaseMaterial3D {
  constructor() {
    super();
    this.ao_enabled = true;
  }
  __build_three(THREE) {
    const mat = super.__build_three(THREE);
    // En ORM, una única textura empaqueta AO (R), rugosidad (G) y metal (B)
    if (this.orm_texture) {
      const tex = this.orm_texture.__to_three?.({ srgb: false });
      if (tex) {
        mat.roughnessMap = tex;
        mat.metalnessMap = tex;
        mat.aoMap = tex;
      }
    }
    return mat;
  }
}
ClassDB.register_class(ORMMaterial3D, {
  name: 'ORMMaterial3D',
  base: 'BaseMaterial3D',
  category: 'Materiales',
  icon: 'material',
  properties: [],
  brief: 'Material con textura ORM empaquetada.',
});

// ═══════════════════════════════════════════════════════════
// SHADER
// ═══════════════════════════════════════════════════════════

const UNIFORM_TYPES = ['float', 'int', 'bool', 'vec2', 'vec3', 'vec4', 'ivec2', 'ivec3', 'ivec4', 'mat2', 'mat3', 'mat4', 'sampler2D', 'sampler2DArray', 'sampler3D', 'samplerCube'];

/** Extrae la lista de uniforms declarados en un shader de Godot. */
export function parse_shader_uniforms(code) {
  const out = [];
  const re = /uniform\s+(\w+)\s+(\w+)\s*(?::\s*([^;=]+?))?\s*(?:=\s*([^;]+))?;/g;
  let m;
  while ((m = re.exec(String(code || '')))) {
    const hint = (m[3] || '').trim();
    out.push({ name: m[2], type: m[1], hint, default: m[4] !== undefined ? m[4].trim() : null });
  }
  return out;
}

/** Convierte la declaración de un uniforme a GLSL. */
function uniform_declaration(u) {
  if (u.type === 'sampler2D' || u.type === 'sampler2DArray' || u.type === 'sampler3D' || u.type === 'samplerCube') {
    return `uniform ${u.type} ${u.name};`;
  }
  const def = u.default ? ` = ${u.default}` : '';
  return `uniform ${u.type} ${u.name}${def};`;
}

/**
 * Traduce el subconjunto habitual del lenguaje de shaders de Godot a GLSL ES 3.0.
 * Devuelve {vertex, fragment, uniforms, shaderType}.
 */
export function translate_shader(code) {
  const src = String(code || '');
  const typeMatch = src.match(/shader_type\s+(\w+)\s*;/);
  const shaderType = typeMatch ? typeMatch[1] : 'spatial';
  const uniforms = parse_shader_uniforms(src);
  const decls = uniforms.map(uniform_declaration).join('\n');

  const extract = (name) => {
    const re = new RegExp(`void\\s+${name}\\s*\\(\\s*(?:in\\s+)?[^)]*\\)\\s*\\{`, 'g');
    const m = re.exec(src);
    if (!m) return '';
    let depth = 1, i = re.lastIndex;
    const start = i;
    while (i < src.length && depth > 0) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') depth--;
      i++;
    }
    return src.slice(start, i - 1);
  };

  const vertexBody = extract('vertex');
  const fragmentBody = extract('fragment');

  // Reemplazos mínimos de variables de Godot por variables locales de GLSL
  const adapt = (body) => body
    .replace(/\bMODEL_MATRIX\b/g, 'modelMatrix')
    .replace(/\bVIEW_MATRIX\b/g, 'viewMatrix')
    .replace(/\bPROJECTION_MATRIX\b/g, 'projectionMatrix')
    .replace(/\bMODELVIEW_MATRIX\b/g, '(viewMatrix * modelMatrix)')
    .replace(/\bTIME\b/g, 'gd_time')
    .replace(/\bUV\b/g, 'v_uv')
    .replace(/\bCOLOR\b/g, 'v_color')
    .replace(/\bNORMAL\b/g, 'v_normal')
    .replace(/\bVERTEX\b/g, 'gd_vertex')
    .replace(/\bALBEDO\b/g, 'gd_albedo')
    .replace(/\bALPHA\b/g, 'gd_alpha')
    .replace(/\bEMISSION\b/g, 'gd_emission')
    .replace(/\bROUGHNESS\b/g, 'gd_roughness')
    .replace(/\bMETALLIC\b/g, 'gd_metallic')
    .replace(/\bNORMAL_MAP\b/g, 'gd_normal_map')
    .replace(/\bNORMAL_MAP_DEPTH\b/g, 'gd_normal_depth');

  let vertex, fragment;
  if (shaderType === 'canvas_item') {
    vertex = `#version 300 es
precision highp float;
${decls}
uniform float gd_time;
in vec4 vertex;
in vec2 uv;
in vec4 color;
out vec2 v_uv;
out vec4 v_color;
void main() {
  v_uv = uv;
  v_color = color;
  gl_Position = projectionMatrix * modelViewMatrix * vertex;
}`;
    fragment = `#version 300 es
precision highp float;
${decls}
uniform float gd_time;
uniform sampler2D TEXTURE;
in vec2 v_uv;
in vec4 v_color;
out vec4 fragColor;
void main() {
  vec4 gd_albedo = vec4(1.0);
  float gd_alpha = 1.0;
  ${adapt(fragmentBody)}
  fragColor = vec4(gd_albedo.rgb, gd_albedo.a * gd_alpha) * v_color;
}`;
  } else {
    vertex = `#version 300 es
precision highp float;
${decls}
uniform float gd_time;
in vec3 position;
in vec3 normal;
in vec2 uv;
out vec3 v_normal;
out vec2 v_uv;
out vec3 v_world;
void main() {
  v_uv = uv;
  vec3 gd_vertex = position;
  v_normal = normal;
  ${adapt(vertexBody)}
  v_world = (modelMatrix * vec4(gd_vertex, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(gd_vertex, 1.0);
}`;
    fragment = `#version 300 es
precision highp float;
${decls}
uniform float gd_time;
in vec3 v_normal;
in vec2 v_uv;
in vec3 v_world;
out vec4 fragColor;
void main() {
  vec4 gd_albedo = vec4(1.0);
  float gd_alpha = 1.0;
  vec3 gd_emission = vec3(0.0);
  float gd_roughness = 1.0;
  float gd_metallic = 0.0;
  vec3 gd_normal_map = vec3(0.0, 0.0, 1.0);
  float gd_normal_depth = 1.0;
  ${adapt(fragmentBody)}
  fragColor = vec4(gd_albedo.rgb + gd_emission, gd_albedo.a * gd_alpha);
}`;
  }
  return { vertex, fragment, uniforms, shaderType };
}

export class Shader extends Resource {
  constructor(code = '') {
    super();
    this.__code = code;
    this.mode = 0;
    this.__uniforms = parse_shader_uniforms(code);
  }
  set_code(code) { this.__code = String(code ?? ''); this.__uniforms = parse_shader_uniforms(this.__code); this.emit_changed(); }
  get_code() { return this.__code; }
  get_shader_uniform_list(get_groups = false) { return this.__uniforms.map(u => ({ ...u })); }
  get_mode() { return this.mode; }
  set_mode(mode) { this.mode = mode; }
  /** Código GLSL traducido (cacheado). */
  __translate() {
    if (!this.__translated || this.__translated_code !== this.__code) {
      this.__translated = translate_shader(this.__code);
      this.__translated_code = this.__code;
    }
    return this.__translated;
  }
}

ClassDB.register_class(Shader, {
  name: 'Shader',
  base: 'Resource',
  category: 'Materiales',
  icon: 'shader',
  properties: [
    { name: 'code', type: 'String', default: '', get: 'get_code', set: 'set_code' },
    { name: 'mode', type: 'int', default: 0 },
  ],
  brief: 'Código de shader de Godot.',
});

// ═══════════════════════════════════════════════════════════
// SHADERMATERIAL
// ═══════════════════════════════════════════════════════════

export class ShaderMaterial extends Material {
  constructor() {
    super();
    this.shader = null;
    this.__uniforms = new Map();
  }

  set_shader(shader) { this.shader = shader; this.__invalidate(); }
  get_shader() { return this.shader; }

  set_shader_parameter(param, value) {
    this.__uniforms.set(String(param), value);
    if (this.__three && this.__three.uniforms && this.__three.uniforms[param]) {
      const THREE = get_three_module();
      if (THREE) this.__three.uniforms[param].value = to_three_value(THREE, value);
      this.__three.needsUpdate = true;
    } else {
      this.__invalidate();
    }
    this.emit_changed();
  }
  get_shader_parameter(param) { return this.__uniforms.has(String(param)) ? this.__uniforms.get(String(param)) : null; }
  get_shader_parameter_list() {
    return Array.from(this.__uniforms.keys()).map(name => ({ name, type: 'float', value: this.__uniforms.get(name) }));
  }

  /** Código del shader (acepta un Shader o una cadena). */
  __get_code() {
    if (typeof this.shader === 'string') return this.shader;
    if (this.shader && typeof this.shader.get_code === 'function') return this.shader.get_code();
    return '';
  }

  __to_three_params() {
    const code = this.__get_code();
    const uniforms = {};
    for (const [k, v] of this.__uniforms) uniforms[k] = v;
    return { code, uniforms, shaderType: translate_shader(code).shaderType };
  }

  __build_three(THREE) {
    const code = this.__get_code();
    const translated = translate_shader(code);
    const uniforms = {
      gd_time: { value: 0 },
    };
    for (const u of translated.uniforms) {
      const provided = this.__uniforms.has(u.name) ? this.__uniforms.get(u.name) : null;
      uniforms[u.name] = { value: provided !== null ? to_three_value(THREE, provided) : null };
    }
    for (const [k, v] of this.__uniforms) {
      if (!uniforms[k]) uniforms[k] = { value: to_three_value(THREE, v) };
    }
    const mat = new THREE.ShaderMaterial({
      vertexShader: translated.vertex,
      fragmentShader: translated.fragment,
      uniforms,
      transparent: true,
    });
    mat.name = this.resource_name || 'ShaderMaterial';
    return mat;
  }
}

ClassDB.register_class(ShaderMaterial, {
  name: 'ShaderMaterial',
  base: 'Material',
  category: 'Materiales',
  icon: 'shader',
  properties: [
    { name: 'shader', type: 'Resource', default: null },
  ],
  brief: 'Material controlado por un Shader personalizado con uniforms.',
});

// ═══════════════════════════════════════════════════════════
// CANVASITEMMATERIAL
// ═══════════════════════════════════════════════════════════

export class CanvasItemMaterial extends Material {
  constructor() {
    super();
    this.blend_mode = BLEND_MODE_MIX;
    this.light_mode = LIGHT_MODE_NORMAL;
    this.particles_animation = false;
    this.particles_anim_h_frames = 1;
    this.particles_anim_v_frames = 1;
    this.particles_anim_loop = false;
  }

  set_blend_mode(mode) { this.blend_mode = mode; this.__invalidate(); }
  get_blend_mode() { return this.blend_mode; }
  set_light_mode(mode) { this.light_mode = mode; this.__invalidate(); }
  get_light_mode() { return this.light_mode; }

  __to_three_params() {
    return {
      blend_mode: this.blend_mode,
      light_mode: this.light_mode,
      unshaded: this.light_mode === LIGHT_MODE_UNSHADED,
      particles_animation: this.particles_animation,
      frames: [this.particles_anim_h_frames, this.particles_anim_v_frames],
    };
  }

  __build_three(THREE) {
    const blending = this.blend_mode === BLEND_MODE_ADD ? THREE.AdditiveBlending
      : this.blend_mode === BLEND_MODE_SUB ? THREE.SubtractiveBlending
        : this.blend_mode === BLEND_MODE_MUL ? THREE.MultiplyBlending
          : THREE.NormalBlending;
    const mat = new THREE.MeshBasicMaterial({
      transparent: this.blend_mode !== BLEND_MODE_MIX,
      blending,
      depthWrite: this.blend_mode === BLEND_MODE_MIX,
    });
    mat.name = this.resource_name || 'CanvasItemMaterial';
    return mat;
  }
}

ClassDB.register_class(CanvasItemMaterial, {
  name: 'CanvasItemMaterial',
  base: 'Material',
  category: 'Materiales',
  icon: 'material',
  properties: [
    { name: 'blend_mode', type: 'int', default: BLEND_MODE_MIX },
    { name: 'light_mode', type: 'int', default: LIGHT_MODE_NORMAL },
    { name: 'particles_animation', type: 'bool', default: false },
    { name: 'particles_anim_h_frames', type: 'int', default: 1 },
    { name: 'particles_anim_v_frames', type: 'int', default: 1 },
    { name: 'particles_anim_loop', type: 'bool', default: false },
  ],
  brief: 'Material para elementos de canvas 2D.',
});

/** Material por defecto para el editor. */
export function make_default_material(color = new Color(0.8, 0.8, 0.8, 1)) {
  const m = new StandardMaterial3D();
  m.albedo_color = color;
  return m;
}

export { push_warning };
