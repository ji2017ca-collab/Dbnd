/**
 * environment.js — Environment, Sky y materiales de cielo (ProceduralSkyMaterial,
 * PanoramaSkyMaterial).
 *
 * El Environment es un contenedor de parámetros de renderizado. `apply_to_scene()` los
 * traslada a una escena de Three.js cuando el módulo está disponible; `__to_three_params()`
 * devuelve los mismos datos en forma plana para el inspector y las pruebas.
 */
import { Resource } from '../core/object.js';
import { ClassDB } from '../core/class_db.js';
import { Color, Vector3, clamp, lerp } from '../core/variant.js';
import { Image, FORMAT_RGBA8 } from './image.js';
import { get_three_module } from './three_bridge.js';
import { create_canvas } from './resource_utils.js';

// ── Modos de fondo ─────────────────────────────────────────
export const BG_CLEAR_COLOR = 0;
export const BG_COLOR = 1;
export const BG_SKY = 2;
export const BG_CANVAS = 3;
export const BG_KEEP = 4;
export const BG_CAMERA_FEED = 5;

// ── Fuentes de luz ambiental ───────────────────────────────
export const AMBIENT_SOURCE_BG = 0;
export const AMBIENT_SOURCE_DISABLED = 1;
export const AMBIENT_SOURCE_COLOR = 2;
export const AMBIENT_SOURCE_SKY = 3;

export const REFLECTION_SOURCE_BG = 0;
export const REFLECTION_SOURCE_DISABLED = 1;
export const REFLECTION_SOURCE_SKY = 2;

// ── Tonemapping ────────────────────────────────────────────
export const TONE_MAPPER_LINEAR = 0;
export const TONE_MAPPER_REINHARDT = 1;
export const TONE_MAPPER_FILMIC = 2;
export const TONE_MAPPER_ACES = 3;
export const TONE_MAPPER_AGX = 4;

// ── Glow ───────────────────────────────────────────────────
export const GLOW_BLEND_MODE_ADDITIVE = 0;
export const GLOW_BLEND_MODE_SCREEN = 1;
export const GLOW_BLEND_MODE_SOFTLIGHT = 2;
export const GLOW_BLEND_MODE_REPLACE = 3;
export const GLOW_BLEND_MODE_MIX = 4;

// ── Niebla ─────────────────────────────────────────────────
export const FOG_MODE_EXPONENTIAL = 0;
export const FOG_MODE_DEPTH = 1;

// ── Tamaños de radiancia del cielo ─────────────────────────
export const RADIANCE_SIZE_32 = 0;
export const RADIANCE_SIZE_64 = 1;
export const RADIANCE_SIZE_128 = 2;
export const RADIANCE_SIZE_256 = 3;
export const RADIANCE_SIZE_512 = 4;
export const RADIANCE_SIZE_1024 = 5;
export const RADIANCE_SIZE_2048 = 6;
export const RADIANCE_SIZE_MAX = 7;

const RADIANCE_SIZES = [32, 64, 128, 256, 512, 1024, 2048];

// ═══════════════════════════════════════════════════════════
// SKY MATERIALS
// ═══════════════════════════════════════════════════════════

export class SkyMaterial extends Resource {
  constructor() {
    super();
    this.__three_dirty = true;
    this.__three = null;
  }
  /** Crea el material de Three.js para la esfera del cielo. */
  __to_three() {
    const THREE = get_three_module();
    if (!THREE) return { __descriptor: true, class: this.get_class(), params: this.__to_three_params() };
    if (this.__three && !this.__three_dirty) return this.__three;
    this.__three = this.__build_three(THREE);
    this.__three_dirty = false;
    return this.__three;
  }
  __build_three(THREE) { return new THREE.MeshBasicMaterial({ color: 0x87ceeb, side: THREE.BackSide }); }
  __to_three_params() { return {}; }
  __invalidate() { this.__three_dirty = true; this.__three = null; this.emit_changed(); }
}

ClassDB.register_class(SkyMaterial, {
  name: 'SkyMaterial',
  base: 'Resource',
  category: 'Medio ambiente',
  icon: 'sky',
  abstract: true,
  properties: [],
  brief: 'Material base para el cielo.',
});

export class ProceduralSkyMaterial extends SkyMaterial {
  constructor() {
    super();
    this.sky_top_color = new Color(0.385, 0.454, 0.55, 1);
    this.sky_horizon_color = new Color(0.6463, 0.6558, 0.6708, 1);
    this.sky_curve = 0.15;
    this.sky_energy_multiplier = 1;
    this.sky_cover = new Color(1, 1, 1, 1);
    this.sky_cover_modulate = new Color(1, 1, 1, 1);
    this.ground_bottom_color = new Color(0.2, 0.169, 0.133, 1);
    this.ground_horizon_color = new Color(0.6463, 0.6558, 0.6708, 1);
    this.ground_curve = 0.02;
    this.ground_energy_multiplier = 1;
    this.sun_angle_max = 30;
    this.sun_curve = 0.15;
    this.use_debanding = true;
    this.energy_multiplier = 1;
  }

  __to_three_params() {
    return {
      sky_top: this.sky_top_color.to_html(),
      sky_horizon: this.sky_horizon_color.to_html(),
      ground_bottom: this.ground_bottom_color.to_html(),
      ground_horizon: this.ground_horizon_color.to_html(),
      sky_curve: this.sky_curve,
      ground_curve: this.ground_curve,
      energy: this.energy_multiplier,
      sun_angle_max: this.sun_angle_max,
    };
  }

  __build_three(THREE) {
    // Esfera invertida con degradado calculado en el vertex shader
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        sky_top: { value: new THREE.Color(this.sky_top_color.r, this.sky_top_color.g, this.sky_top_color.b) },
        sky_horizon: { value: new THREE.Color(this.sky_horizon_color.r, this.sky_horizon_color.g, this.sky_horizon_color.b) },
        ground_bottom: { value: new THREE.Color(this.ground_bottom_color.r, this.ground_bottom_color.g, this.ground_bottom_color.b) },
        ground_horizon: { value: new THREE.Color(this.ground_horizon_color.r, this.ground_horizon_color.g, this.ground_horizon_color.b) },
        sky_curve: { value: this.sky_curve },
        ground_curve: { value: this.ground_curve },
      },
      vertexShader: `
        varying vec3 v_dir;
        void main() {
          v_dir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform vec3 sky_top; uniform vec3 sky_horizon;
        uniform vec3 ground_bottom; uniform vec3 ground_horizon;
        uniform float sky_curve; uniform float ground_curve;
        varying vec3 v_dir;
        void main() {
          float h = v_dir.y;
          vec3 c;
          if (h >= 0.0) c = mix(sky_horizon, sky_top, pow(clamp(h, 0.0, 1.0), 1.0 / max(sky_curve, 0.001)));
          else c = mix(ground_horizon, ground_bottom, pow(clamp(-h, 0.0, 1.0), 1.0 / max(ground_curve, 0.001)));
          gl_FragColor = vec4(c, 1.0);
        }`,
    });
    return mat;
  }

  /** Genera una imagen equirectangular aproximada del cielo (vista previa del editor). */
  get_sky_image(width = 512, height = 256) {
    const img = new Image(width, height, false, FORMAT_RGBA8);
    for (let y = 0; y < height; y++) {
      // v = 0 arriba (cenit), v = 1 abajo (nadir)
      const v = y / (height - 1);
      const h = Math.cos(v * Math.PI); // 1 en el cenit, -1 en el nadir
      let c;
      if (h >= 0) {
        const t = Math.pow(clamp(h, 0, 1), 1 / Math.max(this.sky_curve, 0.001));
        c = this.sky_horizon_color.lerp(this.sky_top_color, t);
      } else {
        const t = Math.pow(clamp(-h, 0, 1), 1 / Math.max(this.ground_curve, 0.001));
        c = this.ground_horizon_color.lerp(this.ground_bottom_color, t);
      }
      c = new Color(c.r * this.energy_multiplier, c.g * this.energy_multiplier, c.b * this.energy_multiplier, 1);
      for (let x = 0; x < width; x++) img.set_pixel(x, y, c);
    }
    return img;
  }
}

ClassDB.register_class(ProceduralSkyMaterial, {
  name: 'ProceduralSkyMaterial',
  base: 'SkyMaterial',
  category: 'Medio ambiente',
  icon: 'sky',
  properties: [
    { name: 'sky_top_color', type: 'Color', default: () => new Color(0.385, 0.454, 0.55, 1) },
    { name: 'sky_horizon_color', type: 'Color', default: () => new Color(0.6463, 0.6558, 0.6708, 1) },
    { name: 'sky_curve', type: 'float', default: 0.15 },
    { name: 'sky_energy_multiplier', type: 'float', default: 1 },
    { name: 'sky_cover', type: 'Color', default: () => new Color(1, 1, 1, 1) },
    { name: 'sky_cover_modulate', type: 'Color', default: () => new Color(1, 1, 1, 1) },
    { name: 'ground_bottom_color', type: 'Color', default: () => new Color(0.2, 0.169, 0.133, 1) },
    { name: 'ground_horizon_color', type: 'Color', default: () => new Color(0.6463, 0.6558, 0.6708, 1) },
    { name: 'ground_curve', type: 'float', default: 0.02 },
    { name: 'ground_energy_multiplier', type: 'float', default: 1 },
    { name: 'sun_angle_max', type: 'float', default: 30 },
    { name: 'sun_curve', type: 'float', default: 0.15 },
    { name: 'use_debanding', type: 'bool', default: true },
    { name: 'energy_multiplier', type: 'float', default: 1 },
  ],
  brief: 'Cielo procedural con degradado cielo/suelo.',
});

export class PanoramaSkyMaterial extends SkyMaterial {
  constructor() {
    super();
    this.panorama = null;
    this.filter = true;
    this.energy_multiplier = 1;
  }
  __to_three_params() {
    return { panorama: this.panorama, filter: this.filter, energy: this.energy_multiplier };
  }
  __build_three(THREE) {
    const tex = this.panorama?.__to_three?.({ srgb: false }) || null;
    if (tex) {
      tex.mapping = THREE.EquirectangularReflectionMapping;
      tex.colorSpace = THREE.SRGBColorSpace;
    }
    return new THREE.MeshBasicMaterial({ map: tex, side: THREE.BackSide, color: 0xffffff });
  }
}

ClassDB.register_class(PanoramaSkyMaterial, {
  name: 'PanoramaSkyMaterial',
  base: 'SkyMaterial',
  category: 'Medio ambiente',
  icon: 'sky',
  properties: [
    { name: 'panorama', type: 'Resource', default: null },
    { name: 'filter', type: 'bool', default: true },
    { name: 'energy_multiplier', type: 'float', default: 1 },
  ],
  brief: 'Cielo a partir de una textura panorámica equirectangular.',
});

export class PhysicalSkyMaterial extends SkyMaterial {
  constructor() {
    super();
    this.rayleigh_coefficient = 2;
    this.rayleigh_color = new Color(0.3, 0.405, 0.6, 1);
    this.mie_coefficient = 0.005;
    this.mie_eccentricity = 0.8;
    this.mie_color = new Color(0.62, 0.62, 0.62, 1);
    this.turbidity = 0.9;
    this.sun_disk_scale = 1;
    this.ground_color = new Color(0.1, 0.07, 0.034, 1);
    this.energy_multiplier = 1;
    this.use_debanding = true;
    this.night_sky = null;
  }
  __to_three_params() {
    return { rayleigh: this.rayleigh_coefficient, turbidity: this.turbidity, mie: this.mie_coefficient, energy: this.energy_multiplier };
  }
}
ClassDB.register_class(PhysicalSkyMaterial, {
  name: 'PhysicalSkyMaterial',
  base: 'SkyMaterial',
  category: 'Medio ambiente',
  icon: 'sky',
  properties: [
    { name: 'rayleigh_coefficient', type: 'float', default: 2 },
    { name: 'rayleigh_color', type: 'Color', default: () => new Color(0.3, 0.405, 0.6, 1) },
    { name: 'mie_coefficient', type: 'float', default: 0.005 },
    { name: 'mie_eccentricity', type: 'float', default: 0.8 },
    { name: 'mie_color', type: 'Color', default: () => new Color(0.62, 0.62, 0.62, 1) },
    { name: 'turbidity', type: 'float', default: 0.9 },
    { name: 'sun_disk_scale', type: 'float', default: 1 },
    { name: 'ground_color', type: 'Color', default: () => new Color(0.1, 0.07, 0.034, 1) },
    { name: 'energy_multiplier', type: 'float', default: 1 },
    { name: 'use_debanding', type: 'bool', default: true },
    { name: 'night_sky', type: 'Resource', default: null },
  ],
  brief: 'Cielo físico (Rayleigh/Mie).',
});

// ═══════════════════════════════════════════════════════════
// SKY
// ═══════════════════════════════════════════════════════════

export class Sky extends Resource {
  constructor() {
    super();
    this.sky_material = null;
    this.process_mode = 0; // AUTOMATIC
    this.radiance_size = RADIANCE_SIZE_256;
    this.__three = null;
    this.__three_dirty = true;
  }

  set_material(material) { this.sky_material = material; this.__three_dirty = true; }
  get_material() { return this.sky_material; }
  get_radiance_size() { return RADIANCE_SIZES[this.radiance_size] || 256; }
  get_process_mode() { return this.process_mode; }
  set_process_mode(mode) { this.process_mode = mode; }

  /** Imagen equirectangular de vista previa (procedural o panorama). */
  get_preview_image(width = 512, height = 256) {
    const m = this.sky_material;
    if (m && typeof m.get_sky_image === 'function') return m.get_sky_image(width, height);
    if (m && m.panorama && typeof m.panorama.get_image === 'function') {
      const img = m.panorama.get_image();
      if (img) { const copy = new Image(); copy.copy_from(img); copy.resize(width, height); return copy; }
    }
    const img = new Image(width, height);
    img.fill(new Color(0.53, 0.81, 0.92, 1));
    return img;
  }

  /** Textura Three.js equirectangular generada con canvas. */
  __to_three() {
    if (this.__three && !this.__three_dirty) return this.__three;
    const THREE = get_three_module();
    if (!THREE) return null;
    const img = this.get_preview_image(1024, 512);
    const canvas = img.__to_canvas();
    if (!canvas) return null;
    const tex = new THREE.CanvasTexture(canvas);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    this.__three = tex;
    this.__three_dirty = false;
    return tex;
  }
}

ClassDB.register_class(Sky, {
  name: 'Sky',
  base: 'Resource',
  category: 'Medio ambiente',
  icon: 'sky',
  properties: [
    { name: 'sky_material', type: 'Resource', default: null },
    { name: 'process_mode', type: 'int', default: 0 },
    { name: 'radiance_size', type: 'int', default: RADIANCE_SIZE_256 },
  ],
  brief: 'Cielo con material procedural o panorámico.',
});

// ═══════════════════════════════════════════════════════════
// ENVIRONMENT
// ═══════════════════════════════════════════════════════════

export class Environment extends Resource {
  constructor() {
    super();
    // Fondo
    this.background_mode = BG_CLEAR_COLOR;
    this.background_color = new Color(0.3, 0.3, 0.3, 1);
    this.background_energy_multiplier = 1;
    this.background_intensity = 1;
    this.background_canvas_max_layer = 0;
    this.sky = null;
    this.sky_custom_fov = 0;
    this.sky_rotation = new Vector3();
    // Ambiente
    this.ambient_light_source = AMBIENT_SOURCE_BG;
    this.ambient_light_color = new Color(0, 0, 0, 1);
    this.ambient_light_sky_contribution = 1;
    this.ambient_light_energy = 1;
    this.reflected_light_source = REFLECTION_SOURCE_BG;
    // Tonemapping
    this.tonemap_mode = TONE_MAPPER_LINEAR;
    this.tonemap_exposure = 1;
    this.tonemap_white = 1;
    // Niebla
    this.fog_enabled = false;
    this.fog_mode = FOG_MODE_EXPONENTIAL;
    this.fog_light_color = new Color(0.5, 0.6, 0.7, 1);
    this.fog_light_energy = 1;
    this.fog_sun_scatter = 0;
    this.fog_density = 0.01;
    this.fog_aerial_perspective = 0;
    this.fog_sky_affect = 1;
    this.fog_height = 0;
    this.fog_height_density = 0;
    this.fog_depth_curve = 1;
    this.fog_depth_begin = 10;
    this.fog_depth_end = 100;
    this.volumetric_fog_enabled = false;
    this.volumetric_fog_density = 0.05;
    this.volumetric_fog_albedo = new Color(1, 1, 1, 1);
    this.volumetric_fog_emission = new Color(0, 0, 0, 1);
    this.volumetric_fog_anisotropy = 0.2;
    this.volumetric_fog_length = 64;
    // Glow
    this.glow_enabled = false;
    this.glow_normalized = false;
    this.glow_intensity = 0.8;
    this.glow_strength = 1.0;
    this.glow_bloom = 0.0;
    this.glow_blend_mode = GLOW_BLEND_MODE_SCREEN;
    this.glow_hdr_threshold = 1.0;
    this.glow_hdr_scale = 2.0;
    this.glow_hdr_luminance_cap = 12.0;
    this.glow_map = null;
    this.glow_map_strength = 0.8;
    this.glow_levels = [0, 0, 0, 0, 0, 0, 0];
    // SSAO
    this.ssao_enabled = false;
    this.ssao_radius = 1.0;
    this.ssao_intensity = 2.0;
    this.ssao_power = 1.5;
    this.ssao_detail = 0.5;
    this.ssao_horizon = 0.06;
    this.ssao_sharpness = 0.98;
    this.ssao_light_affect = 0;
    this.ssao_ao_channel_affect = 0;
    // SSR
    this.ssr_enabled = false;
    this.ssr_max_steps = 64;
    this.ssr_fade_in = 0.15;
    this.ssr_fade_out = 2.0;
    this.ssr_depth_tolerance = 0.2;
    // Ajustes de imagen
    this.adjustments_enabled = false;
    this.adjustments_brightness = 1;
    this.adjustments_contrast = 1;
    this.adjustments_saturation = 1;
    this.adjustments_use_1d_lut = false;
    this.adjustments_color_correction = null;
    this.adjustments_color_correction_brightness = 0;
    this.adjustments_gamma = 1;
    this.adjustments_white = 1;
    // SDFGI / GI
    this.sdfgi_enabled = false;
    this.sdfgi_use_occlusion = false;
    this.sdfgi_read_sky_light = false;
    this.sdfgi_bounce_feedback = 0.5;
  }

  set_sky(sky) { this.sky = sky; this.emit_changed(); }
  get_sky() { return this.sky; }
  set_background(mode, color = null, energy = 1) {
    this.background_mode = mode;
    if (color) this.background_color = color.clone();
    this.background_energy_multiplier = energy;
    this.emit_changed();
  }
  set_ambient_light(source, color, energy) {
    this.ambient_light_source = source;
    if (color) this.ambient_light_color = color.clone();
    this.ambient_light_energy = energy;
    this.emit_changed();
  }
  set_glow_enabled(v) { this.glow_enabled = !!v; }
  set_fog_enabled(v) { this.fog_enabled = !!v; }
  set_tonemapper(mode) { this.tonemap_mode = mode; }
  set_tonemap_exposure(e) { this.tonemap_exposure = clamp(e, 0.01, 16); }
  set_ssao_enabled(v) { this.ssao_enabled = !!v; }
  set_ssr_enabled(v) { this.ssr_enabled = !!v; }
  set_adjustments_enabled(v) { this.adjustments_enabled = !!v; }

  /** Color efectivo del ambiente (considerando la fuente). */
  get_ambient_color() {
    if (this.ambient_light_source === AMBIENT_SOURCE_COLOR) {
      return new Color(
        this.ambient_light_color.r * this.ambient_light_energy,
        this.ambient_light_color.g * this.ambient_light_energy,
        this.ambient_light_color.b * this.ambient_light_energy, 1);
    }
    if (this.ambient_light_source === AMBIENT_SOURCE_BG) {
      if (this.background_mode === BG_SKY && this.sky?.sky_material) {
        const m = this.sky.sky_material;
        if (m.sky_horizon_color) return m.sky_horizon_color.lerp(m.sky_top_color, 0.5);
      }
      return this.background_color.lerp(new Color(0, 0, 0, 1), 0.5);
    }
    return new Color(0, 0, 0, 1);
  }

  /** Parámetros planos (inspector y pruebas). */
  __to_three_params() {
    const fog = this.fog_enabled ? {
      color: this.fog_light_color.to_html(false),
      density: this.fog_density,
      energy: this.fog_light_energy,
      sky_affect: this.fog_sky_affect,
      mode: this.fog_mode,
    } : null;
    const glow = this.glow_enabled ? {
      intensity: this.glow_intensity,
      strength: this.glow_strength,
      bloom: this.glow_bloom,
      blend_mode: this.glow_blend_mode,
      hdr_threshold: this.glow_hdr_threshold,
    } : null;
    return {
      background: {
        mode: this.background_mode,
        color: this.background_color.to_html(),
        energy: this.background_energy_multiplier,
        sky: this.sky,
      },
      ambient: {
        source: this.ambient_light_source,
        color: this.ambient_light_color.to_html(false),
        energy: this.ambient_light_energy,
        sky_contribution: this.ambient_light_sky_contribution,
      },
      tonemap: { mode: this.tonemap_mode, exposure: this.tonemap_exposure, white: this.tonemap_white },
      fog,
      glow,
      ssao: this.ssao_enabled ? { radius: this.ssao_radius, intensity: this.ssao_intensity, power: this.ssao_power } : null,
      ssr: this.ssr_enabled ? { max_steps: this.ssr_max_steps, fade_in: this.ssr_fade_in, fade_out: this.ssr_fade_out } : null,
      adjustments: this.adjustments_enabled ? {
        brightness: this.adjustments_brightness,
        contrast: this.adjustments_contrast,
        saturation: this.adjustments_saturation,
        gamma: this.adjustments_gamma,
      } : null,
    };
  }

  /**
   * Aplica el entorno a una escena de Three.js: fondo, niebla y ambiente aproximado.
   * Devuelve la escena (o `null` si Three.js no está disponible).
   */
  apply_to_scene(scene) {
    const THREE = get_three_module();
    if (!THREE || !scene) return null;
    if (this.background_mode === BG_COLOR || this.background_mode === BG_CLEAR_COLOR) {
      scene.background = new THREE.Color(
        this.background_color.r * this.background_energy_multiplier,
        this.background_color.g * this.background_energy_multiplier,
        this.background_color.b * this.background_energy_multiplier);
    } else if (this.background_mode === BG_SKY && this.sky) {
      const tex = this.sky.__to_three();
      if (tex) scene.background = tex;
    }
    if (this.fog_enabled) {
      if (this.fog_mode === FOG_MODE_DEPTH) {
        scene.fog = new THREE.Fog(new THREE.Color(this.fog_light_color.r, this.fog_light_color.g, this.fog_light_color.b), this.fog_depth_begin, this.fog_depth_end);
      } else {
        scene.fog = new THREE.FogExp2(new THREE.Color(this.fog_light_color.r, this.fog_light_color.g, this.fog_light_color.b), this.fog_density);
      }
    } else {
      scene.fog = null;
    }
    scene.environmentIntensity = this.ambient_light_energy;
    return scene;
  }

  /** THREE.Fog equivalente o `null`. */
  __to_three_fog() {
    const THREE = get_three_module();
    if (!THREE || !this.fog_enabled) return null;
    const c = new THREE.Color(this.fog_light_color.r, this.fog_light_color.g, this.fog_light_color.b);
    return this.fog_mode === FOG_MODE_DEPTH ? new THREE.Fog(c, this.fog_depth_begin, this.fog_depth_end) : new THREE.FogExp2(c, this.fog_density);
  }
}

ClassDB.register_class(Environment, {
  name: 'Environment',
  base: 'Resource',
  category: 'Medio ambiente',
  icon: 'environment',
  properties: [
    { name: 'background_mode', type: 'int', default: BG_CLEAR_COLOR },
    { name: 'background_color', type: 'Color', default: () => new Color(0.3, 0.3, 0.3, 1) },
    { name: 'background_energy_multiplier', type: 'float', default: 1 },
    { name: 'background_intensity', type: 'float', default: 1 },
    { name: 'background_canvas_max_layer', type: 'int', default: 0 },
    { name: 'sky', type: 'Resource', default: null },
    { name: 'sky_custom_fov', type: 'float', default: 0 },
    { name: 'sky_rotation', type: 'Vector3', default: () => new Vector3() },
    { name: 'ambient_light_source', type: 'int', default: AMBIENT_SOURCE_BG },
    { name: 'ambient_light_color', type: 'Color', default: () => new Color(0, 0, 0, 1) },
    { name: 'ambient_light_sky_contribution', type: 'float', default: 1 },
    { name: 'ambient_light_energy', type: 'float', default: 1 },
    { name: 'reflected_light_source', type: 'int', default: REFLECTION_SOURCE_BG },
    { name: 'tonemap_mode', type: 'int', default: TONE_MAPPER_LINEAR },
    { name: 'tonemap_exposure', type: 'float', default: 1 },
    { name: 'tonemap_white', type: 'float', default: 1 },
    { name: 'fog_enabled', type: 'bool', default: false },
    { name: 'fog_mode', type: 'int', default: FOG_MODE_EXPONENTIAL },
    { name: 'fog_light_color', type: 'Color', default: () => new Color(0.5, 0.6, 0.7, 1) },
    { name: 'fog_light_energy', type: 'float', default: 1 },
    { name: 'fog_sun_scatter', type: 'float', default: 0 },
    { name: 'fog_density', type: 'float', default: 0.01 },
    { name: 'fog_aerial_perspective', type: 'float', default: 0 },
    { name: 'fog_sky_affect', type: 'float', default: 1 },
    { name: 'fog_height', type: 'float', default: 0 },
    { name: 'fog_height_density', type: 'float', default: 0 },
    { name: 'fog_depth_curve', type: 'float', default: 1 },
    { name: 'fog_depth_begin', type: 'float', default: 10 },
    { name: 'fog_depth_end', type: 'float', default: 100 },
    { name: 'volumetric_fog_enabled', type: 'bool', default: false },
    { name: 'volumetric_fog_density', type: 'float', default: 0.05 },
    { name: 'volumetric_fog_albedo', type: 'Color', default: () => new Color(1, 1, 1, 1) },
    { name: 'volumetric_fog_emission', type: 'Color', default: () => new Color(0, 0, 0, 1) },
    { name: 'volumetric_fog_anisotropy', type: 'float', default: 0.2 },
    { name: 'volumetric_fog_length', type: 'float', default: 64 },
    { name: 'glow_enabled', type: 'bool', default: false },
    { name: 'glow_normalized', type: 'bool', default: false },
    { name: 'glow_intensity', type: 'float', default: 0.8 },
    { name: 'glow_strength', type: 'float', default: 1 },
    { name: 'glow_bloom', type: 'float', default: 0 },
    { name: 'glow_blend_mode', type: 'int', default: GLOW_BLEND_MODE_SCREEN },
    { name: 'glow_hdr_threshold', type: 'float', default: 1 },
    { name: 'glow_hdr_scale', type: 'float', default: 2 },
    { name: 'glow_hdr_luminance_cap', type: 'float', default: 12 },
    { name: 'glow_map', type: 'Resource', default: null },
    { name: 'glow_map_strength', type: 'float', default: 0.8 },
    { name: 'ssao_enabled', type: 'bool', default: false },
    { name: 'ssao_radius', type: 'float', default: 1 },
    { name: 'ssao_intensity', type: 'float', default: 2 },
    { name: 'ssao_power', type: 'float', default: 1.5 },
    { name: 'ssao_detail', type: 'float', default: 0.5 },
    { name: 'ssao_horizon', type: 'float', default: 0.06 },
    { name: 'ssao_sharpness', type: 'float', default: 0.98 },
    { name: 'ssao_light_affect', type: 'float', default: 0 },
    { name: 'ssao_ao_channel_affect', type: 'float', default: 0 },
    { name: 'ssr_enabled', type: 'bool', default: false },
    { name: 'ssr_max_steps', type: 'int', default: 64 },
    { name: 'ssr_fade_in', type: 'float', default: 0.15 },
    { name: 'ssr_fade_out', type: 'float', default: 2 },
    { name: 'ssr_depth_tolerance', type: 'float', default: 0.2 },
    { name: 'adjustments_enabled', type: 'bool', default: false },
    { name: 'adjustments_brightness', type: 'float', default: 1 },
    { name: 'adjustments_contrast', type: 'float', default: 1 },
    { name: 'adjustments_saturation', type: 'float', default: 1 },
    { name: 'adjustments_use_1d_lut', type: 'bool', default: false },
    { name: 'adjustments_color_correction', type: 'Resource', default: null },
    { name: 'adjustments_color_correction_brightness', type: 'float', default: 0 },
    { name: 'adjustments_gamma', type: 'float', default: 1 },
    { name: 'adjustments_white', type: 'float', default: 1 },
    { name: 'sdfgi_enabled', type: 'bool', default: false },
    { name: 'sdfgi_use_occlusion', type: 'bool', default: false },
    { name: 'sdfgi_read_sky_light', type: 'bool', default: false },
    { name: 'sdfgi_bounce_feedback', type: 'float', default: 0.5 },
  ],
  brief: 'Entorno de renderizado: fondo, cielo, ambiente, niebla, glow y post-proceso.',
});

/** Crea un entorno por defecto con cielo procedural (como el proyecto nuevo de Godot). */
export function make_default_environment() {
  const skyMat = new ProceduralSkyMaterial();
  const sky = new Sky();
  sky.sky_material = skyMat;
  const env = new Environment();
  env.background_mode = BG_SKY;
  env.sky = sky;
  env.ambient_light_source = AMBIENT_SOURCE_SKY;
  env.tonemap_mode = TONE_MAPPER_FILMIC;
  env.tonemap_exposure = 1;
  return env;
}

export { lerp, create_canvas };
