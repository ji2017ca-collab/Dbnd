/**
 * nodes2d.js — Nodos 2D del canvas (equivalente a Godot 4).
 *
 * Implementa los nodos visibles del editor y del juego en 2D:
 *   Sprite2D, AnimatedSprite2D (+SpriteFrames), Camera2D, CanvasModulate,
 *   Polygon2D, Line2D, Path2D (+Curve2D), Label, CPUParticles2D/GPUParticles2D,
 *   ParallaxBackground/ParallaxLayer, Marker2D, RemoteTransform2D,
 *   PointLight2D/DirectionalLight2D, TileMapLayer (+TileSet/TileSetAtlasSource).
 *
 * Reglas de diseño:
 *  - Ningún acceso al DOM al importar el módulo (solo dentro de métodos, y el
 *    dibujo lo hace engine/render/renderer2d.js).
 *  - Los nodos que necesitan avanzar estado por frame exponen `__tick(dt)`;
 *    el renderer (o `tick_2d_tree`) los llama una vez por frame. El núcleo
 *    (node.js) solo invoca `_process` del script adjunto, por eso la simulación
 *    nativa vive en `__tick`.
 *  - Todos los recursos y nodos se registran en ClassDB con sus propiedades
 *    serializables para que el inspector y el serializador .tscn funcionen.
 */

import { Resource, push_warning, push_error } from '../core/object.js';
import { ClassDB } from '../core/class_db.js';
import { Node2D, CanvasLayer, Node } from '../core/node.js';
import {
  Vector2, Vector2i, Color, Rect2, Transform2D, NodePath,
  TAU, PI, clamp, lerp, deg_to_rad, rad_to_deg, randf, randf_range, posmod,
} from '../core/variant.js';

// ═══════════════════════════════════════════════════════════
// UTILIDADES INTERNAS
// ═══════════════════════════════════════════════════════════

/** Convierte cualquier valor (Vector2, {x,y}, [x,y], número) a Vector2 sin fallar. */
export function as_vector2(v, defx = 0, defy = 0) {
  if (v instanceof Vector2) return v.clone();
  if (Array.isArray(v)) return new Vector2(v[0] ?? defx, v[1] ?? defy);
  if (v && typeof v === 'object') return new Vector2(v.x ?? defx, v.y ?? defy);
  if (typeof v === 'number') return new Vector2(v, v);
  return new Vector2(defx, defy);
}

/** Convierte cualquier valor a Vector2i (coordenadas de celda, frames...). */
export function as_vector2i(v) {
  if (v instanceof Vector2i) return v.clone();
  if (Array.isArray(v)) return new Vector2i(v[0] ?? 0, v[1] ?? 0);
  if (v && typeof v === 'object') return new Vector2i(v.x ?? 0, v.y ?? 0);
  if (typeof v === 'number') return new Vector2i(v, v);
  return new Vector2i();
}

/** Convierte cualquier valor a Color (por defecto blanco opaco). */
export function as_color(v, def = null) {
  const d = def || new Color(1, 1, 1, 1);
  if (v instanceof Color) return v.clone();
  if (typeof v === 'string') return Color.from_string(v, d);
  if (Array.isArray(v)) return new Color(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, v[3] ?? 1);
  if (v && typeof v === 'object') return new Color(v.r ?? 0, v.g ?? 0, v.b ?? 0, v.a ?? 1);
  return d;
}

/** Normaliza un arreglo de puntos a Vector2. */
export function as_points(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const p of list) out.push(as_vector2(p));
  return out;
}

/**
 * Tamaño en píxeles de una textura, sin tocar el DOM.
 * Soporta Texture2D del motor, imágenes HTML, ImageBitmap y objetos Three.js.
 */
export function texture_get_size(texture) {
  if (!texture) return new Vector2();
  if (typeof texture.get_width === 'function' && typeof texture.get_height === 'function') {
    const w = texture.get_width(), h = texture.get_height();
    if (Number.isFinite(w) && Number.isFinite(h)) return new Vector2(w, h);
  }
  const img = texture.image || texture.__img || texture.canvas || texture.__canvas || texture;
  if (img && Number.isFinite(img.width) && Number.isFinite(img.height)) {
    return new Vector2(img.width, img.height);
  }
  if (texture.width !== undefined && texture.height !== undefined) {
    return new Vector2(texture.width || 0, texture.height || 0);
  }
  return new Vector2();
}

/** Rectángulo del área de textura (helper usado por Sprite2D/TileSet). */
function rect_from_values(x, y, w, h) {
  return new Rect2(x, y, w, h);
}

// ═══════════════════════════════════════════════════════════
// SPRITE2D
// ═══════════════════════════════════════════════════════════
/**
 * Sprite2D — dibuja una textura plana en 2D.
 * Soporta centrado, offset, volteo, región y hojas de sprites (hframes/vframes).
 */
export class Sprite2D extends Node2D {
  constructor(texture = null) {
    super();
    this.name = 'Sprite2D';
    this.__texture = null;
    this.centered = true;
    this.offset = new Vector2();
    this.flip_h = false;
    this.flip_v = false;
    this.region_enabled = false;
    this.region_rect = new Rect2(0, 0, 0, 0);
    this.region_filter_clip_enabled = false;
    this.hframes = 1;
    this.vframes = 1;
    this.__frame = 0;
    this.frame_coords = new Vector2i(0, 0);
    if (texture) this.set_texture(texture);
  }

  // ── Textura ───────────────────────────────────────────────
  set_texture(texture) { this.__texture = texture || null; }
  get_texture() { return this.__texture; }

  // ── Frames de la hoja de sprites ──────────────────────────
  set_hframes(n) {
    this.hframes = Math.max(1, Math.trunc(n) || 1);
    this.set_frame(this.__frame);
  }
  get_hframes() { return this.hframes; }
  set_vframes(n) {
    this.vframes = Math.max(1, Math.trunc(n) || 1);
    this.set_frame(this.__frame);
  }
  get_vframes() { return this.vframes; }

  set_frame(frame) {
    const total = Math.max(1, this.hframes * this.vframes);
    // Godot envuelve el frame en lugar de recortarlo (animaciones circulares).
    this.__frame = ((Math.trunc(frame) % total) + total) % total;
    this.frame_coords = new Vector2i(
      this.__frame % this.hframes,
      Math.floor(this.__frame / this.hframes));
  }
  get_frame() { return this.__frame; }

  set_frame_coords(coords) {
    const c = as_vector2i(coords);
    const x = clamp(c.x, 0, this.hframes - 1);
    const y = clamp(c.y, 0, this.vframes - 1);
    this.frame_coords = new Vector2i(x, y);
    this.__frame = y * this.hframes + x;
  }
  get_frame_coords() { return this.frame_coords.clone(); }

  set_region_rect(rect) { this.region_rect = rect instanceof Rect2 ? rect.clone() : new Rect2(rect || new Rect2()); }
  get_region_rect() { return this.region_rect.clone(); }

  // ── Geometría ─────────────────────────────────────────────
  /**
   * Región de la textura que se dibuja, en píxeles de la imagen.
   * Prioridad: región explícita > hoja de sprites > textura completa.
   */
  __get_frame_rect() {
    const tex_size = texture_get_size(this.__texture);
    if (this.region_enabled) {
      const r = this.region_rect;
      const w = r.size.x > 0 ? r.size.x : tex_size.x;
      const h = r.size.y > 0 ? r.size.y : tex_size.y;
      return new Rect2(r.position.clone(), new Vector2(w, h));
    }
    if (this.hframes > 1 || this.vframes > 1) {
      const fw = tex_size.x / this.hframes;
      const fh = tex_size.y / this.vframes;
      return new Rect2(
        this.frame_coords.x * fw,
        this.frame_coords.y * fh,
        fw, fh);
    }
    return new Rect2(0, 0, tex_size.x, tex_size.y);
  }

  /** Tamaño del sprite en unidades locales (sin escalar por la transformada). */
  get_sprite_size() {
    const r = this.__get_frame_rect();
    if (r.size.x > 0 || r.size.y > 0) return r.size.clone();
    return new Vector2(64, 64);
  }

  /** Rectángulo que ocupa el sprite en el espacio local del nodo. */
  get_rect() {
    const size = this.get_sprite_size();
    let pos = this.offset.clone();
    if (this.centered) pos = pos.sub(size.mul(0.5));
    return new Rect2(pos, size);
  }

  /** Aproximación de `is_pixel_opaque` (sin leer píxeles): comprueba el rect). */
  is_pixel_opaque(pos) { return this.get_rect().has_point(as_vector2(pos)); }
}

ClassDB.register_class(Sprite2D, {
  name: 'Sprite2D',
  base: 'Node2D',
  category: 'Nodos 2D',
  icon: 'sprite',
  properties: [
    { name: 'texture', type: 'Object', default: null },
    { name: 'centered', type: 'bool', default: true },
    { name: 'offset', type: 'Vector2', default: () => new Vector2() },
    { name: 'flip_h', type: 'bool', default: false },
    { name: 'flip_v', type: 'bool', default: false },
    { name: 'region_enabled', type: 'bool', default: false },
    { name: 'region_rect', type: 'Rect2', default: () => new Rect2(0, 0, 0, 0) },
    { name: 'region_filter_clip_enabled', type: 'bool', default: false },
    { name: 'hframes', type: 'int', default: 1 },
    { name: 'vframes', type: 'int', default: 1 },
    { name: 'frame', type: 'int', default: 0 },
    { name: 'frame_coords', type: 'Vector2i', default: () => new Vector2i(0, 0) },
  ],
  signals: ['texture_changed', 'frame_changed'],
  brief: 'Dibuja una textura 2D, con soporte de región y hojas de sprites.',
});

// ═══════════════════════════════════════════════════════════
// SPRITEFRAMES + ANIMATEDSPRITE2D
// ═══════════════════════════════════════════════════════════
/**
 * SpriteFrames — biblioteca de animaciones para AnimatedSprite2D.
 * Estructura: animation -> { frames: [{texture, duration}], speed, loop }.
 */
export class SpriteFrames extends Resource {
  constructor() {
    super();
    this.__animations = new Map();
    this.add_animation('default');
  }

  __entry(anim) { return this.__animations.get(String(anim)) || null; }

  add_animation(anim) {
    const key = String(anim);
    if (this.__animations.has(key)) { push_warning(`SpriteFrames: la animación "${key}" ya existe`); return; }
    this.__animations.set(key, { frames: [], speed: 5, loop: true });
  }
  has_animation(anim) { return this.__animations.has(String(anim)); }
  remove_animation(anim) { this.__animations.delete(String(anim)); }
  rename_animation(anim, newname) {
    const e = this.__entry(anim);
    if (!e) return;
    this.__animations.delete(String(anim));
    this.__animations.set(String(newname), e);
  }
  get_animation_names() { return Array.from(this.__animations.keys()); }

  set_animation_speed(anim, speed) { const e = this.__entry(anim); if (e) e.speed = Number(speed) || 0; }
  get_animation_speed(anim) { const e = this.__entry(anim); return e ? e.speed : 5; }
  set_animation_loop(anim, loop) { const e = this.__entry(anim); if (e) e.loop = !!loop; }
  get_animation_loop(anim) { const e = this.__entry(anim); return e ? e.loop : true; }

  add_frame(anim, texture, duration = 1.0, at_position = -1) {
    const e = this.__entry(anim);
    if (!e) { push_warning(`SpriteFrames.add_frame(): no existe la animación "${anim}"`); return; }
    const frame = { texture: texture || null, duration: Math.max(0.0001, Number(duration) || 1) };
    if (at_position >= 0 && at_position <= e.frames.length) e.frames.splice(at_position, 0, frame);
    else e.frames.push(frame);
  }
  get_frame_count(anim) { const e = this.__entry(anim); return e ? e.frames.length : 0; }
  set_frame_count(anim, count) {
    const e = this.__entry(anim);
    if (!e) return;
    while (e.frames.length < count) e.frames.push({ texture: null, duration: 1 });
    if (e.frames.length > count) e.frames.length = Math.max(0, count);
  }
  get_frame_texture(anim, idx) {
    const e = this.__entry(anim);
    if (!e || e.frames.length === 0) return null;
    const i = clamp(Math.trunc(idx), 0, e.frames.length - 1);
    return e.frames[i].texture;
  }
  get_frame_duration(anim, idx) {
    const e = this.__entry(anim);
    if (!e || e.frames.length === 0) return 1;
    const i = clamp(Math.trunc(idx), 0, e.frames.length - 1);
    return e.frames[i].duration;
  }
  set_frame(anim, idx, texture, duration = 1) {
    const e = this.__entry(anim);
    if (!e) return;
    if (idx < 0 || idx >= e.frames.length) { push_warning('SpriteFrames.set_frame(): índice fuera de rango'); return; }
    e.frames[idx] = { texture: texture || null, duration: Math.max(0.0001, Number(duration) || 1) };
  }
  set_frame_duration(anim, idx, duration) {
    const e = this.__entry(anim);
    if (!e || !e.frames[idx]) return;
    e.frames[idx].duration = Math.max(0.0001, Number(duration) || 1);
  }
  remove_frame(anim, idx) {
    const e = this.__entry(anim);
    if (!e) return;
    e.frames.splice(clamp(Math.trunc(idx), 0, e.frames.length - 1), 1);
  }
  clear(anim) { const e = this.__entry(anim); if (e) e.frames.length = 0; }
  clear_all() { for (const e of this.__animations.values()) e.frames.length = 0; }

  /** Duración total de una animación (suma de frames). */
  get_animation_length(anim) {
    const e = this.__entry(anim);
    if (!e) return 0;
    let t = 0;
    for (const f of e.frames) t += f.duration;
    return t;
  }
}
ClassDB.register_class(SpriteFrames, {
  name: 'SpriteFrames',
  base: 'Resource',
  category: 'Recursos 2D',
  icon: 'sprite_frames',
  properties: [],
  signals: ['changed'],
  brief: 'Colección de animaciones (frames + textura) para AnimatedSprite2D.',
});

/**
 * AnimatedSprite2D — Sprite2D que reproduce animaciones de un SpriteFrames.
 */
export class AnimatedSprite2D extends Node2D {
  constructor() {
    super();
    this.name = 'AnimatedSprite2D';
    this.sprite_frames = null;
    this.animation = 'default';
    this.frame = 0;
    this.speed_scale = 1;
    this.playing = false;
    this.autoplay = '';
    this.centered = true;
    this.offset = new Vector2();
    this.flip_h = false;
    this.flip_v = false;
    this.__frame_time = 0;
    this.__custom_speed = 1;
    this.__backwards = false;
  }

  // ── Control de reproducción ───────────────────────────────
  set_sprite_frames(frames) {
    this.sprite_frames = frames || null;
    this.__frame_time = 0;
    if (this.sprite_frames && !this.sprite_frames.has_animation(this.animation)) {
      const names = this.sprite_frames.get_animation_names();
      if (names.length) this.set_animation(names[0]);
    }
  }
  get_sprite_frames() { return this.sprite_frames; }

  set_animation(name) {
    const n = String(name);
    if (n === this.animation) return;
    this.animation = n;
    this.frame = 0;
    this.__frame_time = 0;
    this.emit_signal('animation_changed');
  }
  get_animation() { return this.animation; }

  /** play(name = "", custom_speed = 1, from_end = false) */
  play(name = '', custom_speed = 1, from_end = false) {
    if (!this.sprite_frames) { push_warning('AnimatedSprite2D.play(): falta sprite_frames'); return; }
    const anim = name ? String(name) : this.animation;
    if (!this.sprite_frames.has_animation(anim)) {
      push_warning(`AnimatedSprite2D.play(): no existe la animación "${anim}"`);
      return;
    }
    this.set_animation(anim);
    const count = this.sprite_frames.get_frame_count(this.animation);
    this.__custom_speed = Number(custom_speed) || 0;
    this.__backwards = this.__custom_speed < 0;
    this.playing = count > 0;
    this.__frame_time = 0;
    this.frame = from_end || this.__backwards ? Math.max(0, count - 1) : 0;
    this.emit_signal('frame_changed');
  }
  play_backwards(name = '') {
    this.play(name, -Math.abs(this.__custom_speed || 1), true);
  }
  pause() { this.playing = false; }
  stop() {
    this.playing = false;
    this.frame = 0;
    this.__frame_time = 0;
    this.emit_signal('frame_changed');
  }
  is_playing() { return this.playing; }
  get_playing_speed() { return this.playing ? this.__custom_speed * this.speed_scale : 0; }

  set_frame(f) {
    const count = this.__frame_count();
    this.frame = count > 0 ? clamp(Math.trunc(f), 0, count - 1) : 0;
    this.__frame_time = 0;
    this.emit_signal('frame_changed');
  }
  get_frame() { return this.frame; }

  set_frame_and_progress(frame, progress) {
    const count = this.__frame_count();
    this.frame = count > 0 ? clamp(Math.trunc(frame), 0, count - 1) : 0;
    const dur = this.sprite_frames ? this.sprite_frames.get_frame_duration(this.animation, this.frame) : 1;
    this.__frame_time = clamp(progress, 0, 1) * dur;
    this.emit_signal('frame_changed');
  }
  get_frame_progress() {
    const dur = this.sprite_frames ? this.sprite_frames.get_frame_duration(this.animation, this.frame) : 1;
    return dur > 0 ? this.__frame_time / dur : 0;
  }

  __frame_count() {
    if (!this.sprite_frames) return 0;
    return this.sprite_frames.get_frame_count(this.animation);
  }

  /** Textura del frame actual (usada por el renderer). */
  __get_texture() {
    if (!this.sprite_frames) return null;
    return this.sprite_frames.get_frame_texture(this.animation, this.frame);
  }

  /** Tamaño del frame actual en píxeles. */
  get_sprite_size() { return texture_get_size(this.__get_texture()); }

  get_rect() {
    const size = this.get_sprite_size();
    let pos = this.offset.clone();
    if (this.centered) pos = pos.sub(size.mul(0.5));
    return new Rect2(pos, size);
  }

  // ── Ciclo de vida ─────────────────────────────────────────
  __enter_tree(tree) {
    super.__enter_tree(tree);
    if (this.autoplay && this.sprite_frames && this.sprite_frames.has_animation(this.autoplay)) {
      this.play(this.autoplay);
    }
  }

  /**
   * Avance de la animación. Se llama una vez por frame desde el renderer;
   * el consumo de tiempo se hace frame a frame para no perder duraciones.
   */
  __tick(dt) {
    if (!this.playing || !this.sprite_frames) return;
    const count = this.__frame_count();
    if (count <= 0) { this.playing = false; return; }
    const speed = this.sprite_frames.get_animation_speed(this.animation) * this.speed_scale;
    const total_speed = speed * (this.__backwards ? -1 : 1);
    if (total_speed === 0) return;
    const dir = total_speed > 0 ? 1 : -1;
    let remaining = Math.abs(dt * total_speed);
    const loop = this.sprite_frames.get_animation_loop(this.animation);
    let guard = 0;
    while (remaining > 1e-9 && guard++ < 512) {
      const dur = Math.max(0.0001, this.sprite_frames.get_frame_duration(this.animation, this.frame));
      const left = dur - this.__frame_time;
      if (remaining < left) { this.__frame_time += remaining; remaining = 0; break; }
      remaining -= left;
      this.__frame_time = 0;
      let next = this.frame + dir;
      if (next >= count) {
        if (loop) { next = 0; this.emit_signal('animation_looped'); }
        else {
          this.playing = false;
          this.frame = count - 1;
          this.__frame_time = dur;
          this.emit_signal('animation_finished');
          break;
        }
      } else if (next < 0) {
        if (loop) { next = count - 1; this.emit_signal('animation_looped'); }
        else {
          this.playing = false;
          this.frame = 0;
          this.__frame_time = 0;
          this.emit_signal('animation_finished');
          break;
        }
      }
      if (next !== this.frame) {
        this.frame = next;
        this.emit_signal('frame_changed');
      }
    }
  }
}
ClassDB.register_class(AnimatedSprite2D, {
  name: 'AnimatedSprite2D',
  base: 'Node2D',
  category: 'Nodos 2D',
  icon: 'animated_sprite',
  properties: [
    { name: 'sprite_frames', type: 'Object', default: null },
    { name: 'animation', type: 'String', default: 'default' },
    { name: 'frame', type: 'int', default: 0 },
    { name: 'speed_scale', type: 'float', default: 1 },
    { name: 'playing', type: 'bool', default: false },
    { name: 'autoplay', type: 'String', default: '' },
    { name: 'centered', type: 'bool', default: true },
    { name: 'offset', type: 'Vector2', default: () => new Vector2() },
    { name: 'flip_h', type: 'bool', default: false },
    { name: 'flip_v', type: 'bool', default: false },
  ],
  signals: ['animation_finished', 'animation_changed', 'animation_looped', 'frame_changed'],
  brief: 'Sprite 2D animado mediante SpriteFrames.',
});

// ═══════════════════════════════════════════════════════════
// CAMERA2D
// ═══════════════════════════════════════════════════════════
export const CAMERA2D_ANCHOR_MODE_FIXED_TOP_LEFT = 0;
export const CAMERA2D_ANCHOR_MODE_DRAG_CENTER = 1;

/**
 * Camera2D — define qué parte del mundo 2D se ve en el viewport.
 *
 * Convenio matemático (igual que Godot):
 *   screen = viewport/2 + R(-rotación) * ((world - centro) * zoom)
 * El `offset` desplaza el centro de la cámara en unidades de mundo (útil para
 * sacudidas) y los límites recortan ese centro para que la vista no salga del
 * área permitida. El suavizado (position_smoothing) interpola el centro.
 */
export class Camera2D extends Node2D {
  constructor() {
    super();
    this.name = 'Camera2D';
    this.enabled = true;
    this.zoom = new Vector2(1, 1);
    this.offset = new Vector2();
    this.anchor_mode = CAMERA2D_ANCHOR_MODE_DRAG_CENTER;
    this.ignore_rotation = true;
    this.process_callback = 1;
    this.position_smoothing_enabled = false;
    this.position_smoothing_speed = 5;
    this.rotation_smoothing_enabled = false;
    this.rotation_smoothing_speed = 5;
    this.limit_left = -10000000;
    this.limit_top = -10000000;
    this.limit_right = 10000000;
    this.limit_bottom = 10000000;
    this.limit_smoothed = false;
    this.drag_horizontal_enabled = false;
    this.drag_vertical_enabled = false;
    this.drag_horizontal_offset = 0;
    this.drag_vertical_offset = 0;
    this.drag_left_margin = 0.2;
    this.drag_top_margin = 0.2;
    this.drag_right_margin = 0.2;
    this.drag_bottom_margin = 0.2;
    this.editor_draw_screen = true;

    // Estado interno actualizado por __update()
    this.__current = false;
    this.__viewport_size = new Vector2(1152, 648);
    this.__screen_center = new Vector2();
    this.__target = new Vector2();
    this.__screen_rotation = 0;
    this.__zoom_effective = new Vector2(1, 1);
    this.__initialized = false;
  }

  // ── Activación ────────────────────────────────────────────
  make_current() {
    const prev = Camera2D.__current;
    if (prev && prev !== this) prev.__current = false;
    this.__current = true;
    Camera2D.__current = this;
    this.emit_signal('became_current');
  }
  clear_current() {
    this.__current = false;
    if (Camera2D.__current === this) Camera2D.__current = null;
  }
  is_current() { return this.__current; }
  set_current(v) { if (v) this.make_current(); else this.clear_current(); }
  get_current() { return this.__current; }
  static get_current() { return Camera2D.__current; }

  // ── Propiedades ───────────────────────────────────────────
  set_zoom(v) {
    const z = as_vector2(v, 1, 1);
    this.zoom = new Vector2(Math.abs(z.x) || 1, Math.abs(z.y) || 1);
  }
  get_zoom() { return this.zoom.clone(); }
  set_offset(v) { this.offset = as_vector2(v); }
  get_offset() { return this.offset.clone(); }
  set_anchor_mode(mode) { this.anchor_mode = Math.trunc(mode) === 0 ? 0 : 1; }
  get_anchor_mode() { return this.anchor_mode; }

  set_position_smoothing_enabled(v) { this.position_smoothing_enabled = !!v; if (!v) this.__initialized = false; }
  is_position_smoothing_enabled() { return this.position_smoothing_enabled; }
  set_position_smoothing_speed(s) { this.position_smoothing_speed = Math.max(0.01, Number(s) || 5); }
  get_position_smoothing_speed() { return this.position_smoothing_speed; }

  set_limit(side, value) {
    // side: 0 izquierda, 1 arriba, 2 derecha, 3 abajo (SIDE_LEFT...)
    const v = Number(value) || 0;
    if (side === 0) this.limit_left = v;
    else if (side === 1) this.limit_top = v;
    else if (side === 2) this.limit_right = v;
    else if (side === 3) this.limit_bottom = v;
  }
  get_limit(side) {
    if (side === 0) return this.limit_left;
    if (side === 1) return this.limit_top;
    if (side === 2) return this.limit_right;
    if (side === 3) return this.limit_bottom;
    return 0;
  }
  set_limit_left(v) { this.limit_left = Number(v) || 0; }
  set_limit_top(v) { this.limit_top = Number(v) || 0; }
  set_limit_right(v) { this.limit_right = Number(v) || 0; }
  set_limit_bottom(v) { this.limit_bottom = Number(v) || 0; }

  /** Rectángulo de límites en coordenadas de mundo. */
  get_limit_rect() {
    return new Rect2(this.limit_left, this.limit_top,
      this.limit_right - this.limit_left, this.limit_bottom - this.limit_top);
  }

  // ── Consultas ─────────────────────────────────────────────
  get_screen_center_position() { return this.__screen_center.clone(); }
  get_target_position() { return this.__target.clone(); }
  get_screen_rotation() { return this.__screen_rotation; }
  get_viewport_size() { return this.__viewport_size.clone(); }

  reset_smoothing() { this.__initialized = false; }
  align() {
    this.__screen_center = new Vector2(Math.round(this.__screen_center.x), Math.round(this.__screen_center.y));
  }
  force_update_scroll() { this.__update(0, this.__viewport_size); }

  /** Zoom efectivo (absoluto) usado en el último __update. */
  __get_zoom_effective() { return this.__zoom_effective.clone(); }

  /**
   * Recalcula el centro de pantalla (con suavizado y límites) y la rotación.
   * Llamado por el renderer antes de dibujar; también se puede llamar a mano.
   */
  __update(dt = 0, viewport_size = null) {
    if (viewport_size) this.__viewport_size = as_vector2(viewport_size, 1152, 648);
    const vs = this.__viewport_size;
    const zoom = new Vector2(Math.abs(this.zoom.x) || 1, Math.abs(this.zoom.y) || 1);
    this.__zoom_effective = zoom;

    // Centro objetivo: posición global + offset (sacudidas, "look ahead"...).
    const target = this.get_global_position().add(this.offset);
    this.__target = target.clone();

    const half = new Vector2(vs.x / (2 * zoom.x), vs.y / (2 * zoom.y));
    let desired = this.anchor_mode === CAMERA2D_ANCHOR_MODE_FIXED_TOP_LEFT
      ? target.add(half)
      : target.clone();

    // Límites: si el área es menor que la vista se centra el área completa.
    const apply_limits = (c) => {
      const out = c.clone();
      if (this.limit_right > this.limit_left) {
        if (this.limit_right - this.limit_left <= half.x * 2) out.x = (this.limit_left + this.limit_right) * 0.5;
        else out.x = clamp(out.x, this.limit_left + half.x, this.limit_right - half.x);
      }
      if (this.limit_bottom > this.limit_top) {
        if (this.limit_bottom - this.limit_top <= half.y * 2) out.y = (this.limit_top + this.limit_bottom) * 0.5;
        else out.y = clamp(out.y, this.limit_top + half.y, this.limit_bottom - half.y);
      }
      return out;
    };

    if (this.limit_smoothed) desired = apply_limits(desired);

    if (!this.__initialized || !this.position_smoothing_enabled || dt <= 0) {
      this.__screen_center = desired.clone();
      this.__initialized = true;
    } else {
      // Suavizado exponencial independiente del framerate.
      const w = 1 - Math.exp(-Math.max(0.01, this.position_smoothing_speed) * dt);
      this.__screen_center = this.__screen_center.lerp(desired, w);
    }
    if (!this.limit_smoothed) this.__screen_center = apply_limits(this.__screen_center);

    // Rotación (ignore_rotation = true por defecto, como Godot).
    const rot = this.ignore_rotation ? 0 : this.get_global_rotation();
    if (this.rotation_smoothing_enabled && dt > 0) {
      const w = 1 - Math.exp(-Math.max(0.01, this.rotation_smoothing_speed) * dt);
      let d = rot - this.__screen_rotation;
      while (d > PI) d -= TAU;
      while (d < -PI) d += TAU;
      this.__screen_rotation += d * w;
    } else {
      this.__screen_rotation = rot;
    }
  }
}
// Cámara activa global (equivale a la cámara "current" del viewport).
Camera2D.__current = null;

ClassDB.register_class(Camera2D, {
  name: 'Camera2D',
  base: 'Node2D',
  category: 'Nodos 2D',
  icon: 'camera2d',
  properties: [
    { name: 'enabled', type: 'bool', default: true },
    { name: 'zoom', type: 'Vector2', default: () => new Vector2(1, 1) },
    { name: 'offset', type: 'Vector2', default: () => new Vector2() },
    { name: 'anchor_mode', type: 'int', default: 1, hint: 'Fijo arriba-izquierda:0,Centrado:1' },
    { name: 'ignore_rotation', type: 'bool', default: true },
    { name: 'process_callback', type: 'int', default: 1 },
    { name: 'position_smoothing_enabled', type: 'bool', default: false },
    { name: 'position_smoothing_speed', type: 'float', default: 5 },
    { name: 'rotation_smoothing_enabled', type: 'bool', default: false },
    { name: 'rotation_smoothing_speed', type: 'float', default: 5 },
    { name: 'limit_left', type: 'int', default: -10000000 },
    { name: 'limit_top', type: 'int', default: -10000000 },
    { name: 'limit_right', type: 'int', default: 10000000 },
    { name: 'limit_bottom', type: 'int', default: 10000000 },
    { name: 'limit_smoothed', type: 'bool', default: false },
    { name: 'drag_horizontal_enabled', type: 'bool', default: false },
    { name: 'drag_vertical_enabled', type: 'bool', default: false },
    { name: 'drag_horizontal_offset', type: 'float', default: 0 },
    { name: 'drag_vertical_offset', type: 'float', default: 0 },
    { name: 'drag_left_margin', type: 'float', default: 0.2 },
    { name: 'drag_top_margin', type: 'float', default: 0.2 },
    { name: 'drag_right_margin', type: 'float', default: 0.2 },
    { name: 'drag_bottom_margin', type: 'float', default: 0.2 },
    { name: 'editor_draw_screen', type: 'bool', default: true },
  ],
  signals: ['became_current'],
  brief: 'Cámara 2D: zoom, offset, límites y suavizado de posición.',
});

// ═══════════════════════════════════════════════════════════
// CANVASMODULATE
// ═══════════════════════════════════════════════════════════
/**
 * CanvasModulate — tiñe todo el canvas multiplicando su color.
 * El renderer lo aplica como capa "multiply" al final de cada capa.
 */
export class CanvasModulate extends Node2D {
  constructor() {
    super();
    this.name = 'CanvasModulate';
    this.color = new Color(1, 1, 1, 1);
  }
  set_color(c) { this.color = as_color(c); }
  get_color() { return this.color.clone(); }
}
ClassDB.register_class(CanvasModulate, {
  name: 'CanvasModulate',
  base: 'Node2D',
  category: 'Nodos 2D',
  icon: 'canvas_modulate',
  properties: [{ name: 'color', type: 'Color', default: () => new Color(1, 1, 1, 1) }],
  brief: 'Tiñe (multiplica) el color de todo el canvas 2D.',
});

// ═══════════════════════════════════════════════════════════
// POLYGON2D
// ═══════════════════════════════════════════════════════════
/**
 * Polygon2D — relleno poligonal con color y/o textura mapeada por UV.
 * Los `uv` están en píxeles de la textura (igual que Godot), no normalizados.
 */
export class Polygon2D extends Node2D {
  constructor() {
    super();
    this.name = 'Polygon2D';
    this.polygon = [];
    this.uv = [];
    this.color = new Color(1, 1, 1, 1);
    this.texture = null;
    this.texture_offset = new Vector2();
    this.texture_scale = new Vector2(1, 1);
    this.texture_rotation = 0;
    this.offset = new Vector2();
    this.invert_enabled = false;
    this.invert_border = 100;
    this.antialiased = false;
    this.polygons = [];
    this.internal_vertex_count = 0;
    this.skeleton = null;
  }

  set_polygon(points) { this.polygon = as_points(points); }
  get_polygon() { return this.polygon.map(p => p.clone()); }
  set_uv(uvs) { this.uv = as_points(uvs); }
  get_uv() { return this.uv.map(p => p.clone()); }
  set_color(c) { this.color = as_color(c); }
  get_color() { return this.color.clone(); }
  set_texture(t) { this.texture = t || null; }
  get_texture() { return this.texture; }

  /** Polilínea local ya desplazada por `offset`. */
  __local_points() {
    const out = [];
    for (const p of this.polygon) out.push(p.add(this.offset));
    return out;
  }

  /** UV por defecto: las mismas coordenadas que el polígono. */
  __effective_uv() {
    if (this.uv.length === this.polygon.length && this.uv.length > 0) return this.uv;
    return this.polygon;
  }

  /** Rectángulo local del polígono (útil para el editor y para pick()). */
  get_rect() {
    const pts = this.__local_points();
    if (pts.length === 0) return new Rect2(0, 0, 0, 0);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
    return new Rect2(minX, minY, maxX - minX, maxY - minY);
  }

  /** Comprueba si un punto local cae dentro del polígono (ray casting). */
  __contains_local_point(p) {
    const pts = this.__local_points();
    if (pts.length < 3) return false;
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const a = pts[i], b = pts[j];
      if (((a.y > p.y) !== (b.y > p.y)) &&
        (p.x < (b.x - a.x) * (p.y - a.y) / ((b.y - a.y) || 1e-9) + a.x)) {
        inside = !inside;
      }
    }
    return inside;
  }
}
ClassDB.register_class(Polygon2D, {
  name: 'Polygon2D',
  base: 'Node2D',
  category: 'Nodos 2D',
  icon: 'polygon',
  properties: [
    { name: 'polygon', type: 'Array', default: () => [] },
    { name: 'uv', type: 'Array', default: () => [] },
    { name: 'color', type: 'Color', default: () => new Color(1, 1, 1, 1) },
    { name: 'texture', type: 'Object', default: null },
    { name: 'texture_offset', type: 'Vector2', default: () => new Vector2() },
    { name: 'texture_scale', type: 'Vector2', default: () => new Vector2(1, 1) },
    { name: 'texture_rotation', type: 'float', default: 0 },
    { name: 'offset', type: 'Vector2', default: () => new Vector2() },
    { name: 'invert_enabled', type: 'bool', default: false },
    { name: 'invert_border', type: 'float', default: 100 },
    { name: 'antialiased', type: 'bool', default: false },
    { name: 'polygons', type: 'Array', default: () => [] },
  ],
  brief: 'Polígono 2D relleno de color o texturizado mediante UV.',
});

// ═══════════════════════════════════════════════════════════
// GRADIENT (recurso auxiliar para Line2D y partículas)
// ═══════════════════════════════════════════════════════════
/**
 * Gradient — degradado de colores por offsets [0..1].
 * Se usa como `gradient` de Line2D y como `color_ramp` de partículas.
 */
export class Gradient extends Resource {
  constructor() {
    super();
    this.__colors = [new Color(0, 0, 0, 1), new Color(1, 1, 1, 1)];
    this.__offsets = [0, 1];
    this.interpolation_mode = 0;
    this.interpolation_color_space = 0;
  }
  get_point_count() { return this.__colors.length; }
  add_point(offset, color) {
    const o = clamp(Number(offset) || 0, 0, 1);
    let i = 0;
    while (i < this.__offsets.length && this.__offsets[i] < o) i++;
    this.__offsets.splice(i, 0, o);
    this.__colors.splice(i, 0, as_color(color));
    this.emit_signal('changed');
  }
  remove_point(idx) {
    if (this.__colors.length <= 2) return;
    this.__colors.splice(idx, 1);
    this.__offsets.splice(idx, 1);
  }
  set_color(idx, color) { if (this.__colors[idx]) this.__colors[idx] = as_color(color); }
  get_color(idx) { return this.__colors[idx] ? this.__colors[idx].clone() : new Color(); }
  set_offset(idx, offset) { if (this.__offsets[idx] !== undefined) this.__offsets[idx] = clamp(offset, 0, 1); }
  get_offset(idx) { return this.__offsets[idx] ?? 0; }
  set_colors(colors) {
    this.__colors = (colors || []).map(c => as_color(c));
    if (this.__offsets.length !== this.__colors.length) {
      this.__offsets = this.__colors.map((_, i) => this.__colors.length > 1 ? i / (this.__colors.length - 1) : 0);
    }
  }
  get_colors() { return this.__colors.map(c => c.clone()); }
  set_offsets(offsets) { this.__offsets = (offsets || []).map(o => clamp(o, 0, 1)); }
  get_offsets() { return this.__offsets.slice(); }

  /** Muestrea el degradado en t ∈ [0,1]. */
  sample(t) {
    const n = this.__colors.length;
    if (n === 0) return new Color(1, 1, 1, 1);
    if (n === 1) return this.__colors[0].clone();
    const x = clamp(t, 0, 1);
    if (x <= this.__offsets[0]) return this.__colors[0].clone();
    if (x >= this.__offsets[n - 1]) return this.__colors[n - 1].clone();
    for (let i = 1; i < n; i++) {
      if (x <= this.__offsets[i]) {
        const o0 = this.__offsets[i - 1], o1 = this.__offsets[i];
        const k = o1 - o0 > 1e-9 ? (x - o0) / (o1 - o0) : 0;
        return this.__colors[i - 1].lerp(this.__colors[i], k);
      }
    }
    return this.__colors[n - 1].clone();
  }
}
ClassDB.register_class(Gradient, {
  name: 'Gradient',
  base: 'Resource',
  category: 'Recursos 2D',
  icon: 'gradient',
  properties: [
    { name: 'interpolation_mode', type: 'int', default: 0 },
    { name: 'interpolation_color_space', type: 'int', default: 0 },
  ],
  signals: ['changed'],
  brief: 'Degradado de colores usado por Line2D y emisores de partículas.',
});

// ═══════════════════════════════════════════════════════════
// LINE2D
// ═══════════════════════════════════════════════════════════
export const LINE_JOINT_SHARP = 0;
export const LINE_JOINT_BEVEL = 1;
export const LINE_JOINT_ROUND = 2;
export const LINE_CAP_NONE = 0;
export const LINE_CAP_BOX = 1;
export const LINE_CAP_ROUND = 2;

/**
 * Line2D — polilínea con grosor, color/degradado y estilos de unión y extremos.
 */
export class Line2D extends Node2D {
  constructor() {
    super();
    this.name = 'Line2D';
    this.points = [];
    this.width = 4;
    this.width_curve = null;
    this.default_color = new Color(1, 1, 1, 1);
    this.gradient = null;
    this.texture = null;
    this.texture_mode = 0;
    this.joint_mode = LINE_JOINT_SHARP;
    this.begin_cap_mode = LINE_CAP_NONE;
    this.end_cap_mode = LINE_CAP_NONE;
    this.closed = false;
    this.antialiased = false;
  }

  add_point(position, index = -1) {
    const p = as_vector2(position);
    if (index < 0 || index >= this.points.length) this.points.push(p);
    else this.points.splice(index, 0, p);
  }
  remove_point(index) { this.points.splice(index, 1); }
  set_point_position(index, position) {
    if (index >= 0 && index < this.points.length) this.points[index] = as_vector2(position);
  }
  get_point_position(index) { return this.points[index] ? this.points[index].clone() : new Vector2(); }
  get_point_count() { return this.points.length; }
  clear_points() { this.points.length = 0; }
  set_points(list) { this.points = as_points(list); }
  get_points() { return this.points.map(p => p.clone()); }
  set_default_color(c) { this.default_color = as_color(c); }
  get_default_color() { return this.default_color.clone(); }

  /** Puntos efectivos (incluye el cierre si `closed`). */
  __baked_points() {
    const pts = this.points.slice();
    if (this.closed && pts.length > 2) pts.push(pts[0]);
    return pts;
  }

  /** Color del punto i (degradado o color plano). */
  __color_at(i, count) {
    if (this.gradient && count > 1) return this.gradient.sample(i / (count - 1));
    return this.default_color;
  }

  get_rect() {
    const pts = this.points;
    if (pts.length === 0) return new Rect2(0, 0, 0, 0);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
    }
    const h = this.width * 0.5;
    return new Rect2(minX - h, minY - h, maxX - minX + this.width, maxY - minY + this.width);
  }

  /** Distancia mínima de un punto local a la polilínea (para pick). */
  __distance_to_local_point(p) {
    const pts = this.__baked_points();
    let best = Infinity;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const abx = b.x - a.x, aby = b.y - a.y;
      const len2 = abx * abx + aby * aby;
      let t = len2 > 1e-9 ? ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2 : 0;
      t = clamp(t, 0, 1);
      const dx = p.x - (a.x + abx * t), dy = p.y - (a.y + aby * t);
      best = Math.min(best, Math.hypot(dx, dy));
    }
    return best;
  }
}
ClassDB.register_class(Line2D, {
  name: 'Line2D',
  base: 'Node2D',
  category: 'Nodos 2D',
  icon: 'line2d',
  properties: [
    { name: 'points', type: 'Array', default: () => [] },
    { name: 'width', type: 'float', default: 4 },
    { name: 'width_curve', type: 'Object', default: null },
    { name: 'default_color', type: 'Color', default: () => new Color(1, 1, 1, 1) },
    { name: 'gradient', type: 'Object', default: null },
    { name: 'texture', type: 'Object', default: null },
    { name: 'texture_mode', type: 'int', default: 0 },
    { name: 'joint_mode', type: 'int', default: 0, hint: 'Recta:0,Bisel:1,Redonda:2' },
    { name: 'begin_cap_mode', type: 'int', default: 0, hint: 'Ninguno:0,Caja:1,Redonda:2' },
    { name: 'end_cap_mode', type: 'int', default: 0, hint: 'Ninguno:0,Caja:1,Redonda:2' },
    { name: 'closed', type: 'bool', default: false },
    { name: 'antialiased', type: 'bool', default: false },
  ],
  brief: 'Polilínea 2D con grosor, color, degradado y estilos de unión.',
});

// ═══════════════════════════════════════════════════════════
// CURVE2D + PATH2D
// ═══════════════════════════════════════════════════════════
/**
 * Curve2D — curva de Bézier cúbica por tramos, con horneado a polilínea.
 * Cada punto guarda su manejador de entrada y salida (igual que Godot).
 */
export class Curve2D extends Resource {
  constructor() {
    super();
    this.__points = [];
    this.bake_interval = 5;
  }
  get_point_count() { return this.__points.length; }
  clear_points() { this.__points.length = 0; }
  add_point(position, in_handle = new Vector2(), out_handle = new Vector2(), index = -1) {
    const p = {
      position: as_vector2(position),
      in: as_vector2(in_handle),
      out: as_vector2(out_handle),
    };
    if (index < 0 || index >= this.__points.length) this.__points.push(p);
    else this.__points.splice(index, 0, p);
  }
  remove_point(index) { this.__points.splice(index, 1); }
  set_point_position(i, position) { if (this.__points[i]) this.__points[i].position = as_vector2(position); }
  get_point_position(i) { return this.__points[i] ? this.__points[i].position.clone() : new Vector2(); }
  set_point_in(i, v) { if (this.__points[i]) this.__points[i].in = as_vector2(v); }
  get_point_in(i) { return this.__points[i] ? this.__points[i].in.clone() : new Vector2(); }
  set_point_out(i, v) { if (this.__points[i]) this.__points[i].out = as_vector2(v); }
  get_point_out(i) { return this.__points[i] ? this.__points[i].out.clone() : new Vector2(); }

  /** Punto sobre el tramo `idx` con parámetro t ∈ [0,1]. */
  sample(idx, t) {
    const a = this.__points[idx], b = this.__points[idx + 1];
    if (!a) return new Vector2();
    if (!b) return a.position.clone();
    const p0 = a.position, p1 = a.position.add(a.out), p2 = b.position.add(b.in), p3 = b.position;
    const u = 1 - t;
    const w0 = u * u * u, w1 = 3 * u * u * t, w2 = 3 * u * t * t, w3 = t * t * t;
    return new Vector2(
      p0.x * w0 + p1.x * w1 + p2.x * w2 + p3.x * w3,
      p0.y * w0 + p1.y * w1 + p2.y * w2 + p3.y * w3);
  }

  /** Polilínea horneada a partir de `bake_interval` píxeles por muestra. */
  get_baked_points() {
    const out = [];
    if (this.__points.length === 0) return out;
    out.push(this.__points[0].position.clone());
    for (let i = 0; i < this.__points.length - 1; i++) {
      const a = this.__points[i], b = this.__points[i + 1];
      const approx = a.position.distance_to(b.position) +
        a.out.length() + b.in.length();
      const steps = clamp(Math.ceil(approx / Math.max(1, this.bake_interval)), 2, 128);
      for (let s = 1; s <= steps; s++) out.push(this.sample(i, s / steps));
    }
    return out;
  }

  get_baked_length() {
    const pts = this.get_baked_points();
    let len = 0;
    for (let i = 1; i < pts.length; i++) len += pts[i - 1].distance_to(pts[i]);
    return len;
  }

  sample_baked(offset, cubic = false) {
    const pts = this.get_baked_points();
    if (pts.length === 0) return new Vector2();
    if (pts.length === 1) return pts[0];
    let remaining = clamp(offset, 0, this.get_baked_length());
    for (let i = 1; i < pts.length; i++) {
      const seg = pts[i - 1].distance_to(pts[i]);
      if (remaining <= seg || i === pts.length - 1) {
        const t = seg > 1e-9 ? remaining / seg : 0;
        return cubic ? pts[i - 1].cubic_interpolate(pts[i], pts[i - 1], pts[i], t) : pts[i - 1].lerp(pts[i], t);
      }
      remaining -= seg;
    }
    return pts[pts.length - 1];
  }

  get_closest_point(to) {
    const pts = this.get_baked_points();
    let best = -1, bestD = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const d = pts[i].distance_squared_to(to);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }
}
ClassDB.register_class(Curve2D, {
  name: 'Curve2D',
  base: 'Resource',
  category: 'Recursos 2D',
  icon: 'curve2d',
  properties: [{ name: 'bake_interval', type: 'float', default: 5 }],
  signals: ['changed'],
  brief: 'Curva Bézier 2D con horneado a polilínea.',
});

/**
 * Path2D — curva que otros nodos (PathFollow2D, scripts) pueden recorrer.
 * El editor dibuja su trazado; en el juego no dibuja nada por sí mismo.
 */
export class Path2D extends Node2D {
  constructor(curve = null) {
    super();
    this.name = 'Path2D';
    this.curve = curve || new Curve2D();
  }
  set_curve(curve) { this.curve = curve || new Curve2D(); }
  get_curve() { return this.curve; }
  __get_polyline() { return this.curve ? this.curve.get_baked_points() : []; }
  get_rect() {
    const pts = this.__get_polyline();
    if (pts.length === 0) return new Rect2(0, 0, 0, 0);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
    }
    return new Rect2(minX, minY, maxX - minX, maxY - minY);
  }
}
ClassDB.register_class(Path2D, {
  name: 'Path2D',
  base: 'Node2D',
  category: 'Nodos 2D',
  icon: 'path2d',
  properties: [{ name: 'curve', type: 'Object', default: null }],
  brief: 'Trazado 2D (Curve2D) que pueden recorrer otros nodos.',
});

// ═══════════════════════════════════════════════════════════
// LABEL
// ═══════════════════════════════════════════════════════════
export const HORIZONTAL_ALIGNMENT_LEFT = 0;
export const HORIZONTAL_ALIGNMENT_CENTER = 1;
export const HORIZONTAL_ALIGNMENT_RIGHT = 2;
export const HORIZONTAL_ALIGNMENT_FILL = 3;
export const VERTICAL_ALIGNMENT_TOP = 0;
export const VERTICAL_ALIGNMENT_CENTER = 1;
export const VERTICAL_ALIGNMENT_BOTTOM = 2;
export const AUTOWRAP_OFF = 0;
export const AUTOWRAP_ARBITRARY = 1;
export const AUTOWRAP_WORD = 2;
export const AUTOWRAP_WORD_SMART = 3;

/**
 * Label — texto 2D con fuente, tamaño, color, contorno y alineación.
 *
 * En Godot 4 Label es un Control; aquí se implementa como Node2D para que el
 * renderer Canvas2D lo dibuje directamente en el canvas del juego/editor.
 * La medición exacta la hace el renderer con `measureText`; las consultas de
 * tamaño de este nodo usan una aproximación sin DOM (0.55 em por carácter).
 */
export class Label extends Node2D {
  constructor(text = '') {
    super();
    this.name = 'Label';
    this.text = String(text);
    this.font = null;
    this.font_size = 16;
    this.color = new Color(1, 1, 1, 1);
    this.outline_size = 0;
    this.outline_color = new Color(0, 0, 0, 1);
    this.horizontal_alignment = HORIZONTAL_ALIGNMENT_LEFT;
    this.vertical_alignment = VERTICAL_ALIGNMENT_TOP;
    this.autowrap_mode = AUTOWRAP_OFF;
    this.autowrap_width = 0;
    this.uppercase = false;
    this.line_spacing = 0;
    this.max_lines_visible = -1;
    this.visible_characters = -1;
    this.shadow_offset = new Vector2(1, 1);
    this.shadow_color = new Color(0, 0, 0, 0.5);
    this.shadow_outline_size = 0;
    this.paragraph_separation = 0;
    this.language = '';
  }

  set_text(t) { this.text = t === null || t === undefined ? '' : String(t); }
  get_text() { return this.text; }
  set_font(f) { this.font = f || null; }
  get_font() { return this.font; }
  set_font_size(s) { this.font_size = Math.max(1, Math.trunc(s) || 16); }
  get_font_size() { return this.font_size; }
  set_color(c) { this.color = as_color(c); }
  get_color() { return this.color.clone(); }

  /** Familia CSS de la fuente: acepta string, FontFile ({font_name}) o null. */
  __font_family() {
    const f = this.font;
    if (!f) return '"Noto Sans", "DejaVu Sans", sans-serif';
    if (typeof f === 'string') return f;
    if (typeof f.get_font_family === 'function') return f.get_font_family();
    if (f.font_family) return f.font_family;
    if (f.font_name) return `"${f.font_name}", sans-serif`;
    if (f.family) return f.family;
    return '"Noto Sans", "DejaVu Sans", sans-serif';
  }

  __is_bold() { return !!(this.font && (this.font.bold || this.font.font_weight === 'bold')); }
  __is_italic() { return !!(this.font && (this.font.italic || this.font.font_style === 'italic')); }

  /** Texto efectivo (aplica mayúsculas y caracteres visibles). */
  __effective_text() {
    let t = this.uppercase ? this.text.toUpperCase() : this.text;
    if (this.visible_characters >= 0) t = t.slice(0, this.visible_characters);
    return t;
  }

  __lines() {
    let lines = this.__effective_text().split('\n');
    if (this.max_lines_visible > 0) lines = lines.slice(0, this.max_lines_visible);
    return lines;
  }

  get_line_count() { return this.__lines().length; }
  get_total_character_count() { return this.__effective_text().length; }
  get_line_height() { return Math.round(this.font_size * 1.2 + this.line_spacing); }

  /** Ancho aproximado de una línea (sin canvas). */
  __approx_line_width(line) { return line.length * this.font_size * 0.55; }

  get_minimum_size() {
    const lines = this.__lines();
    let w = 0;
    for (const l of lines) w = Math.max(w, this.__approx_line_width(l));
    return new Vector2(Math.ceil(w), lines.length * this.get_line_height());
  }

  /** Tamaño aproximado del bloque de texto (usado por pick y focus_on). */
  get_rect() {
    const size = this.get_minimum_size();
    return new Rect2(0, 0, size.x, size.y);
  }
}
ClassDB.register_class(Label, {
  name: 'Label',
  base: 'Node2D',
  category: 'Nodos 2D',
  icon: 'label',
  properties: [
    { name: 'text', type: 'String', default: '' },
    { name: 'font', type: 'Object', default: null },
    { name: 'font_size', type: 'int', default: 16 },
    { name: 'color', type: 'Color', default: () => new Color(1, 1, 1, 1) },
    { name: 'outline_size', type: 'int', default: 0 },
    { name: 'outline_color', type: 'Color', default: () => new Color(0, 0, 0, 1) },
    { name: 'horizontal_alignment', type: 'int', default: 0, hint: 'Izquierda:0,Centro:1,Derecha:2,Justificado:3' },
    { name: 'vertical_alignment', type: 'int', default: 0, hint: 'Arriba:0,Centro:1,Abajo:2' },
    { name: 'autowrap_mode', type: 'int', default: 0, hint: 'Desactivado:0,Arbitrario:1,Palabra:2,Palabra inteligente:3' },
    { name: 'autowrap_width', type: 'float', default: 0 },
    { name: 'uppercase', type: 'bool', default: false },
    { name: 'line_spacing', type: 'float', default: 0 },
    { name: 'max_lines_visible', type: 'int', default: -1 },
    { name: 'visible_characters', type: 'int', default: -1 },
    { name: 'shadow_offset', type: 'Vector2', default: () => new Vector2(1, 1) },
    { name: 'shadow_color', type: 'Color', default: () => new Color(0, 0, 0, 0.5) },
    { name: 'shadow_outline_size', type: 'int', default: 0 },
    { name: 'paragraph_separation', type: 'float', default: 0 },
  ],
  brief: 'Texto 2D con fuente, tamaño, color, contorno y alineación.',
});

// ═══════════════════════════════════════════════════════════
// PARTÍCULAS 2D (CPUParticles2D y GPUParticles2D)
// ═══════════════════════════════════════════════════════════
export const EMISSION_SHAPE_POINT = 0;
export const EMISSION_SHAPE_SPHERE = 1;
export const EMISSION_SHAPE_BOX = 2;
export const EMISSION_SHAPE_POINTS = 3;

/**
 * CPUParticles2D — emisor de partículas simuladas en CPU.
 *
 * La simulación vive en `__tick(dt)` y el dibujo en el renderer (círculos o
 * textura, con el color/tamaño interpolados por `color_ramp`/`scale_amount_curve`).
 * El pool de partículas se reutiliza para no asignar memoria por frame.
 */
export class CPUParticles2D extends Node2D {
  constructor() {
    super();
    this.name = 'CPUParticles2D';
    this.emitting = true;
    this.amount = 8;
    this.lifetime = 1;
    this.one_shot = false;
    this.preprocess = 0;
    this.speed_scale = 1;
    this.explosiveness = 0;
    this.randomness = 0;
    this.fixed_fps = 30;
    this.fract_delta = true;
    this.local_coords = false;
    this.draw_order = 0;
    this.emission_shape = EMISSION_SHAPE_POINT;
    this.emission_sphere_radius = 1;
    this.emission_box_extents = new Vector2(1, 1);
    this.emission_points = [];
    this.direction = new Vector2(1, 0);
    this.spread = 45;
    this.gravity = new Vector2(0, 980);
    this.initial_velocity_min = 0;
    this.initial_velocity_max = 0;
    this.angular_velocity_min = 0;
    this.angular_velocity_max = 0;
    this.damping_min = 0;
    this.damping_max = 0;
    this.scale_amount_min = 1;
    this.scale_amount_max = 1;
    this.scale_amount_curve = null;
    this.color = new Color(1, 1, 1, 1);
    this.color_ramp = null;
    this.hue_variation_min = 0;
    this.hue_variation_max = 0;
    this.particle_flag_align_y = false;
    this.visibility_rect = new Rect2(-100, -100, 200, 200);

    // Estado de simulación
    this.__pool = [];
    this.__alive = 0;
    this.__emit_acc = 0;
    this.__burst_done = false;
    this.__started = false;
    this.__pre_time = 0;
  }

  // ── Configuración ─────────────────────────────────────────
  set_emitting(v) {
    const was = this.emitting;
    this.emitting = !!v;
    if (this.emitting && !was) this.restart();
  }
  is_emitting() { return this.emitting; }
  set_amount(n) { this.amount = Math.max(1, Math.trunc(n) || 1); }
  get_amount() { return this.amount; }
  set_lifetime(l) { this.lifetime = Math.max(0.01, Number(l) || 1); }
  get_lifetime() { return this.lifetime; }
  set_one_shot(v) { this.one_shot = !!v; }
  set_direction(v) { this.direction = as_vector2(v, 1, 0); }
  set_gravity(v) { this.gravity = as_vector2(v, 0, 980); }
  set_color(c) { this.color = as_color(c); }
  get_color() { return this.color.clone(); }
  set_initial_velocity(min_v, max_v) { this.initial_velocity_min = min_v; this.initial_velocity_max = max_v; }
  set_scale_amount_range(min_v, max_v) { this.scale_amount_min = min_v; this.scale_amount_max = max_v; }
  set_angular_velocity_range(min_v, max_v) { this.angular_velocity_min = min_v; this.angular_velocity_max = max_v; }

  /** Reinicia la simulación (partículas muertas y emisión desde cero). */
  restart() {
    for (const p of this.__pool) p.active = false;
    this.__alive = 0;
    this.__emit_acc = 0;
    this.__burst_done = false;
    this.__started = false;
    this.__pre_time = 0;
    this.emit_signal('restarted');
  }

  get_particle_count() { return this.__alive; }

  // ── Simulación ────────────────────────────────────────────
  __ensure_pool() {
    while (this.__pool.length < this.amount) {
      this.__pool.push({
        active: false, x: 0, y: 0, vx: 0, vy: 0, rot: 0, av: 0,
        age: 0, life: 1, scale: 1, r: 1, g: 1, b: 1, a: 1,
      });
    }
    // Si baja `amount` se recorta el pool (las sobrantes se desactivan).
    if (this.__pool.length > this.amount) {
      for (let i = this.amount; i < this.__pool.length; i++) {
        if (this.__pool[i].active) { this.__pool[i].active = false; this.__alive--; }
      }
      this.__pool.length = this.amount;
    }
  }

  __get_free() {
    for (const p of this.__pool) if (!p.active) return p;
    return null;
  }

  /** Punto de emisión según la forma configurada. */
  __emission_point() {
    switch (this.emission_shape) {
      case EMISSION_SHAPE_SPHERE: {
        const a = randf() * TAU;
        const r = Math.sqrt(randf()) * this.emission_sphere_radius;
        return new Vector2(Math.cos(a) * r, Math.sin(a) * r);
      }
      case EMISSION_SHAPE_BOX:
        return new Vector2(
          randf_range(-this.emission_box_extents.x, this.emission_box_extents.x),
          randf_range(-this.emission_box_extents.y, this.emission_box_extents.y));
      case EMISSION_SHAPE_POINTS: {
        if (this.emission_points.length === 0) return new Vector2();
        return as_vector2(this.emission_points[Math.floor(randf() * this.emission_points.length)]);
      }
      default:
        return new Vector2();
    }
  }

  /** Crea una partícula; `age` permite repartir la emisión (explosividad). */
  __spawn(age = 0) {
    const p = this.__get_free();
    if (!p) return null;
    const ep = this.__emission_point();
    p.active = true;
    p.x = ep.x; p.y = ep.y;
    const base = this.direction.angle();
    const half = deg_to_rad(this.spread) * 0.5;
    const ang = base + randf_range(-half, half);
    const speed = randf_range(this.initial_velocity_min, this.initial_velocity_max);
    p.vx = Math.cos(ang) * speed;
    p.vy = Math.sin(ang) * speed;
    if (this.randomness > 0) {
      const j = speed * this.randomness;
      p.vx += randf_range(-j, j);
      p.vy += randf_range(-j, j);
    }
    p.rot = randf() * TAU;
    p.av = randf_range(this.angular_velocity_min, this.angular_velocity_max);
    p.scale = randf_range(this.scale_amount_min, this.scale_amount_max);
    const hue = randf_range(this.hue_variation_min, this.hue_variation_max);
    const hsv = this.color.to_hsv();
    const c = Color.from_hsv(hsv.x + hue, hsv.y, hsv.z, this.color.a);
    p.r = c.r; p.g = c.g; p.b = c.b; p.a = c.a;
    p.life = Math.max(0.01, this.lifetime);
    p.age = clamp(age, 0, p.life);
    this.__alive++;
    return p;
  }

  __kill(p) { p.active = false; this.__alive = Math.max(0, this.__alive - 1); }

  __tick(dt) {
    if (dt <= 0 && this.__started) return;
    this.__ensure_pool();
    if (!this.__started) {
      this.__started = true;
      // Preproceso: simula el tiempo indicado antes de mostrar el primer frame.
      if (this.preprocess > 0) {
        const step = 1 / 30;
        for (let t = 0; t < this.preprocess; t += step) this.__step(step, true);
      }
    }
    this.__step(dt * this.speed_scale, false);
  }

  __step(dt, silent) {
    const life = Math.max(0.01, this.lifetime);

    // 1) Emisión
    if (this.emitting) {
      if (this.one_shot) {
        if (!this.__burst_done) {
          this.__burst_done = true;
          const n = this.amount;
          for (let i = 0; i < n; i++) {
            // explosiveness=1 → todas a la vez; 0 → repartidas en `lifetime`.
            const age = (1 - clamp(this.explosiveness, 0, 1)) * life * (n > 1 ? i / n : 0);
            this.__spawn(age);
          }
        }
      } else {
        this.__emit_acc += dt * this.amount / life;
        let n = Math.floor(this.__emit_acc);
        this.__emit_acc -= n;
        let guard = 0;
        while (n-- > 0 && guard++ < this.amount * 4) this.__spawn(0);
      }
    }

    // 2) Integración
    const dampMin = Math.max(0, this.damping_min), dampMax = Math.max(0, this.damping_max);
    const damp = (dampMin + dampMax) * 0.5;
    const gx = this.gravity.x, gy = this.gravity.y;
    for (const p of this.__pool) {
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.life) { this.__kill(p); continue; }
      if (damp > 0) {
        const k = Math.exp(-damp * dt);
        p.vx *= k; p.vy *= k;
      }
      p.vx += gx * dt;
      p.vy += gy * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.av * dt;
    }
  }

  /** Progreso normalizado [0,1] de una partícula. */
  __progress(p) { return p.life > 0 ? clamp(p.age / p.life, 0, 1) : 1; }

  /** Color final de la partícula (color base * rampa). */
  __particle_color(p) {
    const t = this.__progress(p);
    let r = p.r, g = p.g, b = p.b, a = p.a;
    if (this.color_ramp) {
      const c = this.color_ramp.sample(t);
      r *= c.r; g *= c.g; b *= c.b; a *= c.a;
    }
    return { r, g, b, a: a * (1 - t * 0.9) };
  }

  /** Escala final de la partícula (curva opcional). */
  __particle_scale(p) {
    const t = this.__progress(p);
    let s = p.scale;
    if (this.scale_amount_curve) s *= this.scale_amount_curve.sample(t);
    return s;
  }
}
ClassDB.register_class(CPUParticles2D, {
  name: 'CPUParticles2D',
  base: 'Node2D',
  category: 'Nodos 2D',
  icon: 'particles2d',
  properties: [
    { name: 'emitting', type: 'bool', default: true },
    { name: 'amount', type: 'int', default: 8 },
    { name: 'lifetime', type: 'float', default: 1 },
    { name: 'one_shot', type: 'bool', default: false },
    { name: 'preprocess', type: 'float', default: 0 },
    { name: 'speed_scale', type: 'float', default: 1 },
    { name: 'explosiveness', type: 'float', default: 0 },
    { name: 'randomness', type: 'float', default: 0 },
    { name: 'fixed_fps', type: 'int', default: 30 },
    { name: 'fract_delta', type: 'bool', default: true },
    { name: 'local_coords', type: 'bool', default: false },
    { name: 'draw_order', type: 'int', default: 0 },
    { name: 'emission_shape', type: 'int', default: 0 },
    { name: 'emission_sphere_radius', type: 'float', default: 1 },
    { name: 'emission_box_extents', type: 'Vector2', default: () => new Vector2(1, 1) },
    { name: 'direction', type: 'Vector2', default: () => new Vector2(1, 0) },
    { name: 'spread', type: 'float', default: 45 },
    { name: 'gravity', type: 'Vector2', default: () => new Vector2(0, 980) },
    { name: 'initial_velocity_min', type: 'float', default: 0 },
    { name: 'initial_velocity_max', type: 'float', default: 0 },
    { name: 'angular_velocity_min', type: 'float', default: 0 },
    { name: 'angular_velocity_max', type: 'float', default: 0 },
    { name: 'damping_min', type: 'float', default: 0 },
    { name: 'damping_max', type: 'float', default: 0 },
    { name: 'scale_amount_min', type: 'float', default: 1 },
    { name: 'scale_amount_max', type: 'float', default: 1 },
    { name: 'scale_amount_curve', type: 'Object', default: null },
    { name: 'color', type: 'Color', default: () => new Color(1, 1, 1, 1) },
    { name: 'color_ramp', type: 'Object', default: null },
    { name: 'hue_variation_min', type: 'float', default: 0 },
    { name: 'hue_variation_max', type: 'float', default: 0 },
    { name: 'particle_flag_align_y', type: 'bool', default: false },
  ],
  signals: ['restarted'],
  brief: 'Emisor de partículas 2D simulado en CPU.',
});

/**
 * GPUParticles2D — emisor de partículas "de GPU".
 * En la web se simula en CPU (misma matemática que CPUParticles2D) y se dibuja
 * con Canvas2D; el nombre y las propiedades se mantienen por compatibilidad.
 */
export class GPUParticles2D extends CPUParticles2D {
  constructor() {
    super();
    this.name = 'GPUParticles2D';
    this.texture = null;
    this.process_material = null;
    this.trails_enabled = false;
    this.trail_lifetime = 0.3;
    this.use_fixed_seed = false;
    this.seed = 0;
    this.interpolate = true;
    this.fixed_fps = 30;
    this.visibility_rect = new Rect2(-100, -100, 200, 200);
  }
  set_texture(t) { this.texture = t || null; }
  get_texture() { return this.texture; }
  set_use_fixed_seed(v) { this.use_fixed_seed = !!v; }
}
ClassDB.register_class(GPUParticles2D, {
  name: 'GPUParticles2D',
  base: 'CPUParticles2D',
  category: 'Nodos 2D',
  icon: 'particles2d',
  properties: [
    { name: 'texture', type: 'Object', default: null },
    { name: 'process_material', type: 'Object', default: null },
    { name: 'trails_enabled', type: 'bool', default: false },
    { name: 'trail_lifetime', type: 'float', default: 0.3 },
    { name: 'use_fixed_seed', type: 'bool', default: false },
    { name: 'seed', type: 'int', default: 0 },
    { name: 'interpolate', type: 'bool', default: true },
  ],
  brief: 'Emisor de partículas 2D (simulado en CPU y dibujado con Canvas2D).',
});

// ═══════════════════════════════════════════════════════════
// LUCES 2D
// ═══════════════════════════════════════════════════════════
export const LIGHT2D_BLEND_ADD = 0;
export const LIGHT2D_BLEND_SUB = 1;
export const LIGHT2D_BLEND_MIX = 2;

/**
 * Light2D — base de las luces 2D. El renderer las dibuja con gradientes
 * radiales (aditivo por defecto) al final de cada capa de canvas.
 */
export class Light2D extends Node2D {
  constructor() {
    super();
    this.name = 'Light2D';
    this.enabled = true;
    this.editor_only = false;
    this.color = new Color(1, 1, 1, 1);
    this.energy = 1;
    this.blend_mode = LIGHT2D_BLEND_ADD;
    this.range_z_min = -1024;
    this.range_z_max = 1024;
    this.range_item_cull_mask = 1;
    this.shadow_enabled = false;
    this.shadow_color = new Color(0, 0, 0, 0);
    this.shadow_filter = 0;
    this.shadow_filter_smooth = 0;
    this.shadow_item_cull_mask = 1;
  }
  set_color(c) { this.color = as_color(c); }
  get_color() { return this.color.clone(); }
  set_energy(e) { this.energy = Number(e) || 0; }
  get_energy() { return this.energy; }
  set_enabled(v) { this.enabled = !!v; }
  is_enabled() { return this.enabled; }
  set_shadow_enabled(v) { this.shadow_enabled = !!v; }
  is_shadow_enabled() { return this.shadow_enabled; }
}
ClassDB.register_class(Light2D, {
  name: 'Light2D',
  base: 'Node2D',
  category: 'Nodos 2D',
  icon: 'light2d',
  abstract: true,
  properties: [
    { name: 'enabled', type: 'bool', default: true },
    { name: 'editor_only', type: 'bool', default: false },
    { name: 'color', type: 'Color', default: () => new Color(1, 1, 1, 1) },
    { name: 'energy', type: 'float', default: 1 },
    { name: 'blend_mode', type: 'int', default: 0 },
    { name: 'range_z_min', type: 'int', default: -1024 },
    { name: 'range_z_max', type: 'int', default: 1024 },
    { name: 'range_item_cull_mask', type: 'int', default: 1 },
    { name: 'shadow_enabled', type: 'bool', default: false },
    { name: 'shadow_color', type: 'Color', default: () => new Color(0, 0, 0, 0) },
    { name: 'shadow_filter', type: 'int', default: 0 },
    { name: 'shadow_filter_smooth', type: 'float', default: 0 },
    { name: 'shadow_item_cull_mask', type: 'int', default: 1 },
  ],
  brief: 'Luz 2D base (puntual o direccional).',
});

/**
 * PointLight2D — luz radial. El radio sale de la textura (si existe) o de
 * `range`; `texture_scale` y `offset` ajustan tamaño y posición.
 */
export class PointLight2D extends Light2D {
  constructor() {
    super();
    this.name = 'PointLight2D';
    this.texture = null;
    this.texture_scale = 1;
    this.offset = new Vector2();
    this.height = 0;
    this.range = 0;
    this.range_z_min = -1024;
    this.range_z_max = 1024;
  }
  set_texture(t) { this.texture = t || null; }
  get_texture() { return this.texture; }
  set_texture_scale(s) { this.texture_scale = Math.max(0.001, Number(s) || 1); }
  set_offset(v) { this.offset = as_vector2(v); }
  set_range(r) { this.range = Math.max(0, Number(r) || 0); }
  get_range() { return this.range; }

  /** Radio efectivo en unidades de mundo. */
  get_radius() {
    if (this.range > 0) return this.range;
    const size = texture_get_size(this.texture);
    if (size.x > 0 || size.y > 0) return Math.max(size.x, size.y) * 0.5 * this.texture_scale;
    return 100;
  }
  /** Centro de la luz en coordenadas globales. */
  get_light_center() { return this.get_global_position().add(this.offset); }
}
ClassDB.register_class(PointLight2D, {
  name: 'PointLight2D',
  base: 'Light2D',
  category: 'Nodos 2D',
  icon: 'light2d',
  properties: [
    { name: 'texture', type: 'Object', default: null },
    { name: 'texture_scale', type: 'float', default: 1 },
    { name: 'offset', type: 'Vector2', default: () => new Vector2() },
    { name: 'height', type: 'float', default: 0 },
    { name: 'range', type: 'float', default: 0 },
  ],
  brief: 'Luz puntual 2D con textura o radio (range).',
});

/**
 * DirectionalLight2D — luz ambiental direccional (sin posición efectiva).
 * El renderer la aplica como un velo uniforme sobre la capa.
 */
export class DirectionalLight2D extends Light2D {
  constructor() {
    super();
    this.name = 'DirectionalLight2D';
    this.height = 0;
    this.max_distance = 10000;
    this.shadow_enabled = true;
    this.shadow_color = new Color(0, 0, 0, 0.2);
  }
}
ClassDB.register_class(DirectionalLight2D, {
  name: 'DirectionalLight2D',
  base: 'Light2D',
  category: 'Nodos 2D',
  icon: 'light2d',
  properties: [
    { name: 'height', type: 'float', default: 0 },
    { name: 'max_distance', type: 'float', default: 10000 },
  ],
  brief: 'Luz direccional 2D (ambiental).',
});

// ═══════════════════════════════════════════════════════════
// PARALLAX
// ═══════════════════════════════════════════════════════════
/**
 * ParallaxBackground — capa de canvas que se desplaza más despacio que la cámara.
 * Vive en la capa -100 (detrás del canvas principal) y reparte su scroll entre
 * sus hijos ParallaxLayer.
 */
export class ParallaxBackground extends CanvasLayer {
  constructor() {
    super();
    this.name = 'ParallaxBackground';
    this.layer = -100;
    this.scroll_base_offset = new Vector2();
    this.scroll_base_scale = new Vector2(1, 1);
    this.scroll_ignore_camera_zoom = false;
    this.scroll_offset = new Vector2();
    this.scroll_limit_begin = new Vector2(-10000000, -10000000);
    this.scroll_limit_end = new Vector2(10000000, 10000000);
    this.__camera_center = new Vector2();
    this.__zoom = new Vector2(1, 1);
    this.__viewport = new Vector2(1152, 648);
  }

  /** Recalcula el scroll a partir del centro de cámara (lo llama el renderer). */
  __update_scroll(camera_center, zoom, viewport_size) {
    if (camera_center) this.__camera_center = as_vector2(camera_center);
    if (zoom) this.__zoom = as_vector2(zoom, 1, 1);
    if (viewport_size) this.__viewport = as_vector2(viewport_size, 1152, 648);

    let ofs = this.__camera_center.clone();
    if (!this.scroll_ignore_camera_zoom) {
      // Sin zoom ignorado, el scroll se escala con el zoom para compensar.
      ofs = new Vector2(ofs.x * this.__zoom.x, ofs.y * this.__zoom.y);
    }
    ofs = new Vector2(
      clamp(ofs.x, this.scroll_limit_begin.x, this.scroll_limit_end.x),
      clamp(ofs.y, this.scroll_limit_begin.y, this.scroll_limit_end.y));
    this.scroll_offset = ofs;

    for (const child of this.get_children()) {
      if (child && typeof child.__update_scroll === 'function') {
        child.__update_scroll(this.scroll_offset, this.__zoom, this.__viewport, this.scroll_base_offset, this.scroll_base_scale);
      }
    }
  }
}
ClassDB.register_class(ParallaxBackground, {
  name: 'ParallaxBackground',
  base: 'CanvasLayer',
  category: 'Nodos 2D',
  icon: 'parallax',
  properties: [
    { name: 'scroll_base_offset', type: 'Vector2', default: () => new Vector2() },
    { name: 'scroll_base_scale', type: 'Vector2', default: () => new Vector2(1, 1) },
    { name: 'scroll_ignore_camera_zoom', type: 'bool', default: false },
    { name: 'scroll_limit_begin', type: 'Vector2', default: () => new Vector2(-10000000, -10000000) },
    { name: 'scroll_limit_end', type: 'Vector2', default: () => new Vector2(10000000, 10000000) },
  ],
  brief: 'Fondo con parallax; reparte el scroll entre sus ParallaxLayer.',
});

/**
 * ParallaxLayer — capa de parallax. Su contenido se desplaza `motion_scale`
 * veces el scroll de cámara y puede repetirse con `motion_mirroring`.
 */
export class ParallaxLayer extends Node2D {
  constructor() {
    super();
    this.name = 'ParallaxLayer';
    this.motion_mirroring = new Vector2();
    this.motion_scale = new Vector2(1, 1);
    this.motion_offset = new Vector2();
    this.__mirror_offsets = [new Vector2()];
  }

  __update_scroll(scroll, zoom, viewport, base_offset = null, base_scale = null) {
    const z = zoom || new Vector2(1, 1);
    const bs = base_scale || new Vector2(1, 1);
    const bo = base_offset || new Vector2();
    // Desplazamiento del contenido: el scroll se resta (la capa "se queda atrás").
    this.motion_offset = new Vector2(
      -(scroll.x * bs.x + bo.x) * this.motion_scale.x,
      -(scroll.y * bs.y + bo.y) * this.motion_scale.y);

    // Repetición (mirroring) para cubrir la pantalla con copias del contenido.
    this.__mirror_offsets.length = 0;
    this.__mirror_offsets.push(new Vector2());
    const mx = this.motion_mirroring.x, my = this.motion_mirroring.y;
    if (mx <= 0 && my <= 0) return;
    const vp = viewport || new Vector2(1152, 648);
    const view = new Vector2(vp.x / (z.x || 1), vp.y / (z.y || 1));
    const nx = mx > 0 ? Math.min(4, Math.ceil(view.x / (2 * mx)) + 1) : 0;
    const ny = my > 0 ? Math.min(4, Math.ceil(view.y / (2 * my)) + 1) : 0;
    for (let i = -nx; i <= nx; i++) {
      for (let j = -ny; j <= ny; j++) {
        if (i === 0 && j === 0) continue;
        this.__mirror_offsets.push(new Vector2(i * mx, j * my));
      }
    }
  }

  /** Desplazamiento de parallax que el renderer suma a la matriz de la capa. */
  __get_motion_offset() { return this.motion_offset.clone(); }
  get_mirror_offsets() { return this.__mirror_offsets.slice(); }
}
ClassDB.register_class(ParallaxLayer, {
  name: 'ParallaxLayer',
  base: 'Node2D',
  category: 'Nodos 2D',
  icon: 'parallax',
  properties: [
    { name: 'motion_mirroring', type: 'Vector2', default: () => new Vector2() },
    { name: 'motion_scale', type: 'Vector2', default: () => new Vector2(1, 1) },
    { name: 'motion_offset', type: 'Vector2', default: () => new Vector2() },
  ],
  brief: 'Capa de parallax con escala de movimiento y repetición.',
});

// ═══════════════════════════════════════════════════════════
// MARKER2D
// ═══════════════════════════════════════════════════════════
/**
 * Marker2D — punto de referencia sin contenido visual (solo gizmo en el editor).
 */
export class Marker2D extends Node2D {
  constructor() {
    super();
    this.name = 'Marker2D';
    this.gizmo_extents = 10;
  }
  set_gizmo_extents(v) { this.gizmo_extents = Math.max(1, Number(v) || 10); }
  get_gizmo_extents() { return this.gizmo_extents; }
  get_rect() {
    const e = this.gizmo_extents;
    return new Rect2(-e, -e, e * 2, e * 2);
  }
}
ClassDB.register_class(Marker2D, {
  name: 'Marker2D',
  base: 'Node2D',
  category: 'Nodos 2D',
  icon: 'marker2d',
  properties: [{ name: 'gizmo_extents', type: 'float', default: 10 }],
  brief: 'Marca de posición 2D (punto de referencia).',
});

// ═══════════════════════════════════════════════════════════
// REMOTETRANSFORM2D
// ═══════════════════════════════════════════════════════════
/**
 * RemoteTransform2D — copia su transformada a otro nodo remoto.
 * Permite, por ejemplo, que una cámara siga a un objeto sin ser su hijo.
 */
export class RemoteTransform2D extends Node2D {
  constructor() {
    super();
    this.name = 'RemoteTransform2D';
    this.remote_path = new NodePath('');
    this.use_global_coordinates = true;
    this.update_position = true;
    this.update_rotation = true;
    this.update_scale = true;
    this.__cache = null;
  }

  set_remote_node(path) {
    this.remote_path = path instanceof NodePath ? path : new NodePath(path || '');
    this.__cache = null;
  }
  get_remote_node() { return this.remote_path; }
  force_update_cache() { this.__cache = null; }

  __resolve_target() {
    if (this.__cache && this.__cache.get_parent() !== null) return this.__cache;
    const path = this.remote_path && this.remote_path.to_string ? this.remote_path.to_string() : String(this.remote_path || '');
    if (!path) { this.__cache = null; return null; }
    try {
      this.__cache = this.get_node_or_null(path);
    } catch (e) {
      this.__cache = null;
    }
    return this.__cache;
  }

  /** Aplica ahora la transformada al nodo remoto (sin esperar al siguiente tick). */
  update() {
    const target = this.__resolve_target();
    if (!target) return;
    const gt = this.get_global_transform();
    if (this.use_global_coordinates) {
      if (typeof target.set_global_position === 'function') {
        if (this.update_position) target.set_global_position(gt.origin.clone());
        if (this.update_rotation) target.set_global_rotation(gt.get_rotation());
        if (this.update_scale) target.set_global_scale(gt.get_scale());
      }
    } else {
      if (this.update_position) target.set('position', gt.origin.clone());
      if (this.update_rotation) target.set('rotation', gt.get_rotation());
      if (this.update_scale) target.set('scale', gt.get_scale());
    }
  }

  __tick(dt) {
    if (!this.update_position && !this.update_rotation && !this.update_scale) return;
    this.update();
  }
}
ClassDB.register_class(RemoteTransform2D, {
  name: 'RemoteTransform2D',
  base: 'Node2D',
  category: 'Nodos 2D',
  icon: 'remote_transform',
  properties: [
    { name: 'remote_path', type: 'NodePath', default: () => new NodePath('') },
    { name: 'use_global_coordinates', type: 'bool', default: true },
    { name: 'update_position', type: 'bool', default: true },
    { name: 'update_rotation', type: 'bool', default: true },
    { name: 'update_scale', type: 'bool', default: true },
  ],
  brief: 'Copia su transformada a un nodo remoto (seguimiento sin jerarquía).',
});

// ═══════════════════════════════════════════════════════════
// TILESET / TILEMAPLAYER
// ═══════════════════════════════════════════════════════════
/** Clave de diccionario para coordenadas de celda. */
export function cell_key(coords) {
  const c = as_vector2i(coords);
  return `${c.x},${c.y}`;
}

/**
 * TileSetAtlasSource — atlas simple: una textura y una rejilla de celdas.
 * Cada tile puede tener tamaño propio (en celdas), colisión y alternativas.
 */
export class TileSetAtlasSource extends Resource {
  constructor(texture = null) {
    super();
    this.texture = texture || null;
    this.texture_region_size = new Vector2i(16, 16);
    this.margins = new Vector2i(0, 0);
    this.separation = new Vector2i(0, 0);
    this.use_texture_padding = true;
    this.__tiles = new Map(); // "x,y" -> { size: Vector2i, collision: [Vector2][], alternatives: Set }
  }

  set_texture(t) { this.texture = t || null; }
  get_texture() { return this.texture; }
  set_texture_region_size(v) { this.texture_region_size = as_vector2i(v); }
  get_texture_region_size() { return this.texture_region_size.clone(); }

  create_tile(atlas_coords, size = new Vector2i(1, 1)) {
    const key = cell_key(atlas_coords);
    if (this.__tiles.has(key)) { push_warning(`TileSetAtlasSource: ya existe el tile ${key}`); return; }
    this.__tiles.set(key, { size: as_vector2i(size), collision: null, alternatives: new Set([0]) });
    this.emit_signal('changed');
  }
  has_tile(atlas_coords) { return this.__tiles.has(cell_key(atlas_coords)); }
  remove_tile(atlas_coords) {
    this.__tiles.delete(cell_key(atlas_coords));
    this.emit_signal('changed');
  }
  get_tiles_count() { return this.__tiles.size; }
  get_tile_id(index) {
    const keys = Array.from(this.__tiles.keys());
    return keys[index] ? as_vector2i(keys[index].split(',').map(Number)) : new Vector2i();
  }
  get_tile_size_in_atlas(atlas_coords) {
    const t = this.__tiles.get(cell_key(atlas_coords));
    return t ? t.size.clone() : new Vector2i(1, 1);
  }

  /** Región de la textura (en píxeles) que ocupa un tile. */
  get_tile_texture_region(atlas_coords, frame = 0) {
    const c = as_vector2i(atlas_coords);
    const size = this.get_tile_size_in_atlas(c);
    const rs = this.texture_region_size;
    const x = this.margins.x + c.x * (rs.x + this.separation.x);
    const y = this.margins.y + c.y * (rs.y + this.separation.y);
    return new Rect2(x, y, rs.x * size.x, rs.y * size.y);
  }

  create_alternative_tile(atlas_coords, id = -1) {
    const t = this.__tiles.get(cell_key(atlas_coords));
    if (!t) return -1;
    const next = id >= 0 ? id : t.alternatives.size;
    t.alternatives.add(next);
    return next;
  }
  get_alternative_tiles_count(atlas_coords) {
    const t = this.__tiles.get(cell_key(atlas_coords));
    return t ? t.alternatives.size : 0;
  }

  // ── Colisión opcional por tile ────────────────────────────
  set_tile_collision_polygon(atlas_coords, polygon) {
    const t = this.__tiles.get(cell_key(atlas_coords));
    if (!t) return;
    t.collision = polygon ? as_points(polygon) : null;
  }
  get_tile_collision_polygon(atlas_coords) {
    const t = this.__tiles.get(cell_key(atlas_coords));
    return t && t.collision ? t.collision.map(p => p.clone()) : [];
  }
  has_tile_collision(atlas_coords) {
    const t = this.__tiles.get(cell_key(atlas_coords));
    return !!(t && t.collision && t.collision.length >= 3);
  }
}
ClassDB.register_class(TileSetAtlasSource, {
  name: 'TileSetAtlasSource',
  base: 'Resource',
  category: 'Recursos 2D',
  icon: 'tileset',
  properties: [
    { name: 'texture', type: 'Object', default: null },
    { name: 'texture_region_size', type: 'Vector2i', default: () => new Vector2i(16, 16) },
    { name: 'margins', type: 'Vector2i', default: () => new Vector2i(0, 0) },
    { name: 'separation', type: 'Vector2i', default: () => new Vector2i(0, 0) },
    { name: 'use_texture_padding', type: 'bool', default: true },
  ],
  signals: ['changed'],
  brief: 'Fuente de tiles tipo atlas (textura + rejilla de celdas).',
});

/**
 * TileSet — colección de fuentes de tiles y tamaño de celda global.
 * El editor puede añadir varias fuentes; TileMapLayer referencia por id.
 */
export class TileSet extends Resource {
  constructor() {
    super();
    this.tile_size = new Vector2i(16, 16);
    this.tile_shape = 0;
    this.tile_layout = 1;
    this.tile_offset_axis = 0;
    this.uv_clipping = false;
    this.__sources = new Map(); // id -> source
    this.__next_id = 0;
  }

  set_tile_size(v) { this.tile_size = as_vector2i(v); }
  get_tile_size() { return this.tile_size.clone(); }

  add_source(source, id = -1) {
    let sid = id >= 0 ? id : this.__next_id;
    while (this.__sources.has(sid)) sid++;
    this.__sources.set(sid, source);
    this.__next_id = Math.max(this.__next_id, sid + 1);
    if (source) source.__tile_set_id = sid;
    this.emit_signal('changed');
    return sid;
  }
  has_source(id) { return this.__sources.has(id); }
  get_source(id) { return this.__sources.get(id) || null; }
  remove_source(id) {
    this.__sources.delete(id);
    this.emit_signal('changed');
  }
  get_source_count() { return this.__sources.size; }
  get_source_id(index) { return Array.from(this.__sources.keys())[index] ?? -1; }
  get_source_ids() { return Array.from(this.__sources.keys()); }
  get_next_source_id() { return this.__next_id; }

  /** Devuelve la fuente como atlas si lo es (o null). */
  get_source_atlas(id) {
    const s = this.__sources.get(id);
    return s instanceof TileSetAtlasSource ? s : null;
  }
}
ClassDB.register_class(TileSet, {
  name: 'TileSet',
  base: 'Resource',
  category: 'Recursos 2D',
  icon: 'tileset',
  properties: [
    { name: 'tile_size', type: 'Vector2i', default: () => new Vector2i(16, 16) },
    { name: 'tile_shape', type: 'int', default: 0 },
    { name: 'tile_layout', type: 'int', default: 1 },
    { name: 'tile_offset_axis', type: 'int', default: 0 },
    { name: 'uv_clipping', type: 'bool', default: false },
  ],
  signals: ['changed'],
  brief: 'Conjunto de tiles (fuentes + tamaño de celda).',
});

/**
 * TileMapLayer — mapa de tiles por celdas sobre un TileSet.
 *
 * `tile_map_data` es un Map "x,y" -> {source_id, atlas_coords, alternative_tile}.
 * El renderer dibuja cada celda centrada en `map_to_local(coords)`.
 * La colisión es opcional: polígonos por tile del atlas o, si no hay, el
 * rectángulo completo de la celda (`use_full_cell_collision`).
 */
export class TileMapLayer extends Node2D {
  constructor() {
    super();
    this.name = 'TileMapLayer';
    this.tile_set = null;
    this.enabled = true;
    this.collision_enabled = true;
    this.use_full_cell_collision = true;
    this.navigation_enabled = false;
    this.use_kinematic_bodies = false;
    this.collision_visibility_mode = 1;
    this.rendering_quadrant_size = 16;
    this.tile_map_data = new Map();
    this.__cache_used_rect = null;
  }

  set_tile_set(ts) {
    this.tile_set = ts || null;
    this.__cache_used_rect = null;
  }
  get_tile_set() { return this.tile_set; }

  get_tile_size() {
    if (this.tile_set) return this.tile_set.tile_size.clone();
    return new Vector2i(16, 16);
  }

  // ── Celdas ────────────────────────────────────────────────
  set_cell(coords, source_id = -1, atlas_coords = new Vector2i(-1, -1), alternative_tile = 0) {
    const key = cell_key(coords);
    if (source_id < 0) {
      this.tile_map_data.delete(key);
    } else {
      this.tile_map_data.set(key, {
        source_id: Math.trunc(source_id),
        atlas_coords: as_vector2i(atlas_coords),
        alternative_tile: Math.trunc(alternative_tile) || 0,
      });
    }
    this.__cache_used_rect = null;
  }
  erase_cell(coords) { this.set_cell(coords, -1); }
  get_cell_source_id(coords) {
    const c = this.tile_map_data.get(cell_key(coords));
    return c ? c.source_id : -1;
  }
  get_cell_atlas_coords(coords) {
    const c = this.tile_map_data.get(cell_key(coords));
    return c ? c.atlas_coords.clone() : new Vector2i(-1, -1);
  }
  get_cell_alternative_tile(coords) {
    const c = this.tile_map_data.get(cell_key(coords));
    return c ? c.alternative_tile : -1;
  }
  get_cell_tile_data(coords) {
    const c = this.tile_map_data.get(cell_key(coords));
    if (!c || !this.tile_set) return null;
    const src = this.tile_set.get_source(c.source_id);
    if (!src) return null;
    return {
      source: src,
      source_id: c.source_id,
      atlas_coords: c.atlas_coords.clone(),
      region: src.get_tile_texture_region ? src.get_tile_texture_region(c.atlas_coords) : null,
    };
  }
  clear() { this.tile_map_data.clear(); this.__cache_used_rect = null; }
  get_used_cells() {
    const out = [];
    for (const k of this.tile_map_data.keys()) {
      const [x, y] = k.split(',').map(Number);
      out.push(new Vector2i(x, y));
    }
    return out;
  }
  get_used_cells_by_id(source_id, atlas_coords = null) {
    return this.get_used_cells().filter(c => {
      if (this.get_cell_source_id(c) !== source_id) return false;
      if (atlas_coords) {
        const a = this.get_cell_atlas_coords(c);
        const b = as_vector2i(atlas_coords);
        return a.x === b.x && a.y === b.y;
      }
      return true;
    });
  }
  get_used_rect() {
    if (this.__cache_used_rect) return this.__cache_used_rect.clone();
    if (this.tile_map_data.size === 0) {
      this.__cache_used_rect = new Rect2(0, 0, 0, 0);
      return this.__cache_used_rect.clone();
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const k of this.tile_map_data.keys()) {
      const [x, y] = k.split(',').map(Number);
      minX = Math.min(minX, x); minY = Math.min(minY, y);
      maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    }
    this.__cache_used_rect = new Rect2(minX, minY, maxX - minX + 1, maxY - minY + 1);
    return this.__cache_used_rect.clone();
  }

  // ── Conversión de coordenadas ─────────────────────────────
  map_to_local(map_position) {
    const c = as_vector2i(map_position);
    const ts = this.get_tile_size();
    return new Vector2((c.x + 0.5) * ts.x, (c.y + 0.5) * ts.y);
  }
  local_to_map(local_position) {
    const p = as_vector2(local_position);
    const ts = this.get_tile_size();
    return new Vector2i(Math.floor(p.x / ts.x), Math.floor(p.y / ts.y));
  }

  /** Rectángulo local que ocupa una celda. */
  get_cell_rect(coords) {
    const ts = this.get_tile_size();
    const c = as_vector2i(coords);
    return new Rect2(c.x * ts.x, c.y * ts.y, ts.x, ts.y);
  }

  /** Rectángulo local del mapa completo (usado por pick/focus). */
  get_rect() {
    const used = this.get_used_rect();
    const ts = this.get_tile_size();
    return new Rect2(used.position.x * ts.x, used.position.y * ts.y, used.size.x * ts.x, used.size.y * ts.y);
  }

  update_internals() { this.__cache_used_rect = null; }

  /**
   * Formas de colisión (opcional) en coordenadas locales del nodo.
   * Devuelve [{ coords, polygon }] donde polygon son Vector2 locales.
   */
  __get_collision_shapes() {
    const out = [];
    if (!this.collision_enabled || !this.tile_set) return out;
    const ts = this.get_tile_size();
    for (const [key, cell] of this.tile_map_data) {
      const [cx, cy] = key.split(',').map(Number);
      const src = this.tile_set.get_source(cell.source_id);
      if (!src) continue;
      const poly = src.get_tile_collision_polygon ? src.get_tile_collision_polygon(cell.atlas_coords) : [];
      if (poly.length >= 3) {
        const ox = cx * ts.x, oy = cy * ts.y;
        out.push({ coords: new Vector2i(cx, cy), polygon: poly.map(p => new Vector2(p.x + ox, p.y + oy)) });
      } else if (this.use_full_cell_collision) {
        const ox = cx * ts.x, oy = cy * ts.y;
        out.push({
          coords: new Vector2i(cx, cy),
          polygon: [new Vector2(ox, oy), new Vector2(ox + ts.x, oy),
            new Vector2(ox + ts.x, oy + ts.y), new Vector2(ox, oy + ts.y)],
        });
      }
    }
    return out;
  }
}
ClassDB.register_class(TileMapLayer, {
  name: 'TileMapLayer',
  base: 'Node2D',
  category: 'Nodos 2D',
  icon: 'tilemap',
  properties: [
    { name: 'tile_set', type: 'Object', default: null },
    { name: 'enabled', type: 'bool', default: true },
    { name: 'collision_enabled', type: 'bool', default: true },
    { name: 'use_full_cell_collision', type: 'bool', default: true },
    { name: 'navigation_enabled', type: 'bool', default: false },
    { name: 'use_kinematic_bodies', type: 'bool', default: false },
    { name: 'collision_visibility_mode', type: 'int', default: 1 },
    { name: 'rendering_quadrant_size', type: 'int', default: 16 },
  ],
  signals: ['changed'],
  brief: 'Mapa de tiles por celdas (atlas simple) con colisión opcional.',
});

// ═══════════════════════════════════════════════════════════
// HELPERS DE PROCESO
// ═══════════════════════════════════════════════════════════
/**
 * Avanza el estado nativo de los nodos 2D que lo necesitan (animaciones,
 * partículas, remote transforms y parallax) una vez por frame.
 *
 * El renderer llama a esto automáticamente; se exporta para que el bucle
 * principal pueda hacerlo cuando no hay renderer (headless, tests, servidor).
 */
export function tick_2d_tree(root, dt, camera = null, viewport_size = null) {
  if (!root) return;
  const cam = camera || Camera2D.__current;
  const center = cam && typeof cam.get_screen_center_position === 'function'
    ? cam.get_screen_center_position() : null;
  const zoom = cam && typeof cam.__get_zoom_effective === 'function'
    ? cam.__get_zoom_effective() : new Vector2(1, 1);

  const walk = (node) => {
    if (!node) return;
    if (typeof node.__tick === 'function') {
      try { node.__tick(dt); } catch (e) { push_error(`__tick en ${node.name}: ${e.message}`); }
    }
    if (node instanceof ParallaxBackground && center) {
      try { node.__update_scroll(center, zoom, viewport_size); } catch (e) { /* ignorado */ }
    }
    for (const c of node.get_children ? node.get_children() : []) walk(c);
  };
  walk(root);
}

/** Lista plana de todos los nodos del subárbol (útil para el editor). */
export function collect_nodes(root) {
  const out = [];
  const walk = (n) => {
    if (!n) return;
    out.push(n);
    for (const c of n.get_children ? n.get_children() : []) walk(c);
  };
  walk(root);
  return out;
}
