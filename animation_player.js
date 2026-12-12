/**
 * animation_player.js — AnimationPlayer y AnimationLibrary de Godot 4 (reimplementación web).
 *
 * El reproductor evalúa una Animation cada frame, escribe los valores en las propiedades
 * de los nodos (a partir de root_node) y dispara las pistas de método. Soporta mezcla
 * (blend) entre la animación anterior y la nueva, cola de reproducción, reproducción
 * hacia atrás, escalado de velocidad y aplicación de valores RESET al entrar al árbol.
 */
import { Node } from '../core/node.js';
import { ClassDB } from '../core/class_db.js';
import { Resource, push_error, push_warning } from '../core/object.js';
import { NodePath, Vector2, Vector3, clamp, posmod, lerp, is_equal_approx } from '../core/variant.js';
import {
  Animation, LOOP_NONE, LOOP_LINEAR, LOOP_PINGPONG,
  TYPE_METHOD, TYPE_BEZIER, TYPE_POSITION_3D, TYPE_ROTATION_3D, TYPE_SCALE_3D,
  UPDATE_CAPTURE, UPDATE_DISCRETE, clone_value, interpolate_value,
} from './animation.js';

const EPS = 1e-6;

// Modo de proceso de los callbacks (pistas de método).
export const ANIMATION_CALLBACK_MODE_PROCESS_IDLE = 0;
export const ANIMATION_CALLBACK_MODE_PROCESS_PHYSICS = 1;
export const ANIMATION_CALLBACK_MODE_PROCESS_MANUAL = 2;

// Códigos de error usados por la API (coinciden con Error de Godot).
const OK = 0;
const ERR_INVALID_PARAMETER = 31;
const ERR_DOES_NOT_EXIST = 43;
const ERR_CANT_RESOLVE = 19;

// ═══════════════════════════════════════════════════════════
// ANIMATION LIBRARY
// ═══════════════════════════════════════════════════════════
export class AnimationLibrary extends Resource {
  constructor() {
    super();
    this.resource_name = 'AnimationLibrary';
    this.__animations = new Map();
  }

  add_animation(name, animation) {
    name = String(name ?? '');
    if (!name) return ERR_INVALID_PARAMETER;
    if (!(animation instanceof Animation)) return ERR_INVALID_PARAMETER;
    if (this.__animations.has(name)) return ERR_INVALID_PARAMETER;
    this.__animations.set(name, animation);
    this.emit_signal('animation_added', name);
    this.emit_changed();
    return OK;
  }

  remove_animation(name) {
    name = String(name ?? '');
    if (!this.__animations.has(name)) return ERR_DOES_NOT_EXIST;
    this.__animations.delete(name);
    this.emit_signal('animation_removed', name);
    this.emit_changed();
    return OK;
  }

  rename_animation(name, new_name) {
    name = String(name ?? '');
    new_name = String(new_name ?? '');
    if (!this.__animations.has(name) || this.__animations.has(new_name) || !new_name) return ERR_INVALID_PARAMETER;
    const anim = this.__animations.get(name);
    this.__animations.delete(name);
    this.__animations.set(new_name, anim);
    this.emit_signal('animation_renamed', name, new_name);
    this.emit_changed();
    return OK;
  }

  has_animation(name) { return this.__animations.has(String(name ?? '')); }
  get_animation(name) { return this.__animations.get(String(name ?? '')) || null; }
  get_animation_list() { return Array.from(this.__animations.keys()); }
  get_animation_count() { return this.__animations.size; }

  /** Reemplaza todas las animaciones (usado por el cargador de .tscn/.res). */
  set_animations(map) {
    this.__animations = new Map(map || []);
    this.emit_changed();
  }

  to_string() { return `AnimationLibrary(${this.__animations.size} animaciones)`; }
}

ClassDB.register_class(AnimationLibrary, {
  name: 'AnimationLibrary',
  base: 'Resource',
  category: 'Animación',
  icon: 'animation_library',
  properties: [],
  signals: ['animation_added', 'animation_removed', 'animation_renamed', 'changed'],
  brief: 'Colección de animaciones identificadas por nombre.',
});

// ═══════════════════════════════════════════════════════════
// ANIMATION PLAYER
// ═══════════════════════════════════════════════════════════
export class AnimationPlayer extends Node {
  constructor() {
    super('AnimationPlayer');
    // Propiedades públicas (nombres idénticos a Godot 4)
    this.root_node = new NodePath('..');
    this.autoplay = '';
    this.speed_scale = 1.0;
    this.playback_default_blend_time = 0.0;
    this.playback_auto_capture = true;
    this.callback_mode_process = ANIMATION_CALLBACK_MODE_PROCESS_IDLE;
    this.movie_quit_on_finish = false;
    this.deterministic = true;
    this.reset_on_save = true;
    this.current_animation = '';
    this.assigned_animation = '';

    // Estado interno
    this.__libraries = new Map([['', new AnimationLibrary()]]);
    this.__position = 0;
    this.__speed = 1;
    this.__playing = false;
    this.__queue = [];
    this.__blend = null;          // {anim, name, time, prev_time, speed, elapsed, duration}
    this.__blend_times = new Map(); // "desde::hasta" -> segundos
    this.__auto_next = new Map();   // animación -> siguiente
    this.__caches = new Map();      // Animation -> {version, tracks}
    this.__root = null;
    this.__driven_by_tree = false;
    this.__autoplay_done = false;
    this.__pending_play = null;
  }

  // ── Ciclo de vida ─────────────────────────────────────────
  __enter_tree(tree) {
    super.__enter_tree(tree);
    this.__invalidate_caches();
  }

  __exit_tree() {
    // Al salir del árbol se detiene la reproducción pero se conserva la posición;
    // al volver a entrar se re-ejecuta RESET/autoplay como en Godot.
    this.__playing = false;
    this.__blend = null;
    this.__autoplay_done = false;
    this.__invalidate_caches();
    super.__exit_tree();
  }

  __maybe_ready() {
    super.__maybe_ready();
    if (!this.__ready || this.__autoplay_done) return;
    this.__autoplay_done = true;
    this.__invalidate_caches();
    this.__apply_reset_on_enter();
    if (this.autoplay) this.play(this.autoplay);
  }

  // ── Accesores de propiedades ──────────────────────────────
  set_root_node(path) {
    this.root_node = path instanceof NodePath ? path : new NodePath(path ?? '..');
    this.__invalidate_caches();
  }
  get_root_node() { return this.root_node; }
  set_autoplay(name) { this.autoplay = String(name ?? ''); }
  get_autoplay() { return this.autoplay; }
  set_speed_scale(v) { this.speed_scale = +v || 0; }
  get_speed_scale() { return this.speed_scale; }
  set_playback_default_blend_time(v) { this.playback_default_blend_time = Math.max(0, +v || 0); }
  get_playback_default_blend_time() { return this.playback_default_blend_time; }
  set_callback_mode_process(mode) { this.callback_mode_process = mode | 0; }
  get_callback_mode_process() { return this.callback_mode_process; }
  set_playback_auto_capture(v) { this.playback_auto_capture = !!v; }
  get_playback_auto_capture() { return this.playback_auto_capture; }
  set_movie_quit_on_finish(v) { this.movie_quit_on_finish = !!v; }
  get_movie_quit_on_finish() { return this.movie_quit_on_finish; }
  set_deterministic(v) { this.deterministic = !!v; }
  get_deterministic() { return this.deterministic; }

  get_current_animation() { return this.current_animation; }
  set_current_animation(name) {
    // Asignar la animación actual sin reproducirla: se coloca en el fotograma 0
    // y se aplican los valores (como el setter de la propiedad en Godot).
    name = String(name ?? '');
    if (name && !this.get_animation(name)) {
      push_error(`AnimationPlayer: no existe la animación "${name}"`);
      return;
    }
    this.current_animation = name;
    this.assigned_animation = name;
    this.__current = name;
    this.__position = 0;
    this.__invalidate_caches();
    if (name) this.__apply_layers(this.__single_layer(name, 0, undefined), 0, true);
  }
  get_assigned_animation() { return this.assigned_animation; }
  set_assigned_animation(name) { this.assigned_animation = String(name ?? ''); }

  // ── Bibliotecas ──────────────────────────────────────────
  add_animation_library(name, library) {
    name = String(name ?? '');
    if (!(library instanceof AnimationLibrary)) return ERR_INVALID_PARAMETER;
    if (this.__libraries.has(name)) return ERR_INVALID_PARAMETER;
    this.__libraries.set(name, library);
    this.__invalidate_caches();
    return OK;
  }
  remove_animation_library(name) {
    name = String(name ?? '');
    if (!this.__libraries.has(name) || name === '') return ERR_INVALID_PARAMETER;
    this.__libraries.delete(name);
    this.__invalidate_caches();
    return OK;
  }
  rename_animation_library(name, new_name) {
    name = String(name ?? ''); new_name = String(new_name ?? '');
    if (!this.__libraries.has(name) || this.__libraries.has(new_name) || !new_name) return ERR_INVALID_PARAMETER;
    const lib = this.__libraries.get(name);
    this.__libraries.delete(name);
    this.__libraries.set(new_name, lib);
    return OK;
  }
  has_animation_library(name) { return this.__libraries.has(String(name ?? '')); }
  get_animation_library(name) { return this.__libraries.get(String(name ?? '')) || null; }
  get_animation_library_list() { return Array.from(this.__libraries.keys()); }

  /** Acepta "nombre" (biblioteca por defecto) o "biblioteca/nombre". */
  get_animation(name) {
    name = String(name ?? '');
    if (!name) return null;
    const slash = name.indexOf('/');
    if (slash >= 0) {
      const lib = this.__libraries.get(name.slice(0, slash));
      return lib ? lib.get_animation(name.slice(slash + 1)) : null;
    }
    for (const lib of this.__libraries.values()) {
      const a = lib.get_animation(name);
      if (a) return a;
    }
    return null;
  }

  has_animation(name) { return !!this.get_animation(name); }

  find_animation(animation) {
    for (const [libName, lib] of this.__libraries) {
      for (const n of lib.get_animation_list()) {
        if (lib.get_animation(n) === animation) return libName ? `${libName}/${n}` : n;
      }
    }
    return '';
  }

  get_animation_list() {
    const out = [];
    for (const [libName, lib] of this.__libraries) {
      for (const n of lib.get_animation_list()) out.push(libName ? `${libName}/${n}` : n);
    }
    return out;
  }

  // ── Tiempos de mezcla y encadenado ───────────────────────
  set_blend_time(animation_from, animation_to, sec) {
    const key = `${animation_from}::${animation_to}`;
    if (sec > 0) this.__blend_times.set(key, +sec); else this.__blend_times.delete(key);
  }
  get_blend_time(animation_from, animation_to) {
    return this.__blend_times.get(`${animation_from}::${animation_to}`) ?? 0;
  }
  animation_set_next(animation_from, animation_next) {
    this.__auto_next.set(String(animation_from), String(animation_next));
  }
  animation_get_next(animation_from) { return this.__auto_next.get(String(animation_from)) || ''; }

  // ── Reproducción ─────────────────────────────────────────
  /**
   * Reproduce una animación.
   * @param {string} name  nombre ("" conserva la actual)
   * @param {number} custom_blend  tiempo de mezcla (-1 usa playback_default_blend_time)
   * @param {number} custom_speed  velocidad (negativa reproduce hacia atrás)
   * @param {boolean} from_end     comienza en el final (reproduce hacia atrás)
   */
  play(name = '', custom_blend = -1, custom_speed = 1, from_end = false) {
    const animName = String(name || this.current_animation || '');
    const anim = this.get_animation(animName);
    if (!anim) {
      push_error(`AnimationPlayer: no se puede reproducir "${animName}" (no existe)`);
      return;
    }
    const oldName = this.current_animation;
    const oldAnim = oldName ? this.get_animation(oldName) : null;

    let blendTime = custom_blend >= 0 ? custom_blend : this.playback_default_blend_time;
    if (this.__blend_times.size) {
      const explicit = this.__blend_times.get(`${oldName}::${animName}`);
      if (explicit !== undefined) blendTime = explicit;
    }
    blendTime = Math.max(0, blendTime || 0);

    // Mezcla: conservamos la animación anterior durante `blendTime` segundos.
    if (this.__playing && oldAnim && oldName && oldName !== animName && blendTime > 0) {
      this.__blend = {
        anim: oldAnim,
        name: oldName,
        time: this.__position,
        prev_time: this.__position,
        speed: this.__speed,
        elapsed: 0,
        duration: blendTime,
      };
    } else if (oldName !== animName) {
      this.__blend = null;
    }

    if (this.playback_auto_capture) this.__capture_values(anim);

    this.current_animation = animName;
    this.assigned_animation = animName;
    this.__current = animName;
    this.__position = from_end ? anim.length : 0;
    this.__speed = from_end ? -Math.abs(custom_speed || 1) : (custom_speed || 1);
    this.__playing = true;
    this.__autoplay_done = true;
    this.__invalidate_caches();

    this.emit_signal('animation_changed', oldName, animName);
    if (oldName !== animName) this.emit_signal('current_animation_changed', animName);
    this.emit_signal('animation_started', animName);
  }

  play_backwards(name = '', custom_blend = -1) {
    this.play(name, custom_blend, -1);
  }

  /** Asigna una animación para que se reproduzca al terminar la actual. */
  queue(name) {
    name = String(name ?? '');
    if (!name) return;
    if (!this.__playing && !this.current_animation) { this.play(name); return; }
    if (!this.__playing && this.current_animation === name) { this.play(name); return; }
    this.__queue.push(name);
  }
  get_queue() { return this.__queue.slice(); }
  clear_queue() { this.__queue.length = 0; }

  pause() {
    if (!this.__playing) return;
    this.__playing = false;
  }

  stop(keep_state = false) {
    this.__playing = false;
    this.__blend = null;
    this.__queue.length = 0;
    if (!keep_state) {
      this.__position = 0;
      const anim = this.get_animation(this.current_animation);
      if (anim) this.__apply_layers(this.__single_layer(this.current_animation, 0, undefined), 0, true);
    }
  }

  /** Cambia la posición de reproducción (en segundos). */
  seek(seconds, update = true) {
    const anim = this.get_animation(this.current_animation);
    const len = anim ? Math.max(anim.length, EPS) : 0;
    let t = +seconds || 0;
    if (anim && anim.loop_mode === LOOP_LINEAR) t = posmod(t, len);
    else if (anim && anim.loop_mode === LOOP_PINGPONG) t = clamp(t, 0, len);
    else t = clamp(t, 0, len);
    this.__position = t;
    if (update && anim) {
      // Al buscar no se disparan métodos (igual que Godot con update=true).
      this.__apply_layers(this.__single_layer(this.current_animation, t, undefined), 0, true);
    }
  }

  is_playing() { return this.__playing; }
  get_playing_speed() { return this.__playing ? this.__speed * this.speed_scale : 0; }
  get_current_animation_length() {
    const anim = this.get_animation(this.current_animation);
    return anim ? anim.length : 0;
  }
  get_current_animation_position() { return this.__position; }
  get_current_animation() { return this.current_animation; }

  /** Fuerza la invalidación de las cachés de pistas y avisa con la señal. */
  clear_caches() { this.__invalidate_caches(); }

  // ── Bucle de proceso ─────────────────────────────────────
  __process(dt) {
    super.__process(dt);
    if (this.callback_mode_process === ANIMATION_CALLBACK_MODE_PROCESS_IDLE) this.__advance(dt);
  }

  __physics_process(dt) {
    super.__physics_process(dt);
    if (this.callback_mode_process === ANIMATION_CALLBACK_MODE_PROCESS_PHYSICS) this.__advance(dt);
  }

  /** Avance manual (callback_mode_process = MANUAL). */
  advance(dt) { this.__advance(+dt || 0); }

  // ── Núcleo de reproducción ───────────────────────────────
  __advance(dt) {
    if (!this.__playing || this.__driven_by_tree) return;
    const anim = this.get_animation(this.current_animation);
    if (!anim) { this.__playing = false; return; }

    const len = Math.max(anim.length, EPS);
    const prev = this.__position;
    const step = dt * this.__speed * this.speed_scale;
    let pos = prev + step;

    // Capa de mezcla (se desvanece de 1 a 0)
    let blendLayer = null;
    if (this.__blend) {
      const b = this.__blend;
      b.prev_time = b.time;
      b.time += dt * b.speed * this.speed_scale;
      b.elapsed += Math.abs(dt);
      const w = clamp(b.elapsed / Math.max(b.duration, EPS), 0, 1);
      if (w < 1) blendLayer = { anim: b.anim, name: b.name, time: b.time, prev_time: b.prev_time, weight: 1 - w };
      else this.__blend = null;
    }

    const layers = (extra) => {
      const out = [];
      if (blendLayer) out.push(blendLayer);
      out.push({ anim, name: this.current_animation, time: extra.time, prev_time: extra.prev_time, weight: 1 });
      return out;
    };

    let finished = false;
    const loop = anim.loop_mode;

    if (loop === LOOP_NONE) {
      if (this.__speed >= 0 && pos >= len) { pos = len; finished = true; }
      else if (this.__speed < 0 && pos <= 0) { pos = 0; finished = true; }
      this.__apply_layers(layers({ time: pos, prev_time: prev }), dt, false);
    } else if (loop === LOOP_LINEAR) {
      if (pos >= len || pos < 0) {
        // Cruzamos el punto de bucle: primero hasta el borde, luego desde el otro.
        const boundary = pos >= len ? len : 0;
        this.__apply_layers(layers({ time: boundary, prev_time: prev }), dt, false);
        pos = posmod(pos, len);
        this.__apply_layers(layers({ time: pos, prev_time: pos >= len ? 0 : len }), dt, false);
      } else {
        this.__apply_layers(layers({ time: pos, prev_time: prev }), dt, false);
      }
    } else {
      // LOOP_PINGPONG: rebote en los extremos invirtiendo la dirección.
      if (pos > len) {
        pos = len - (pos - len);
        this.__speed = -Math.abs(this.__speed);
      } else if (pos < 0) {
        pos = -pos;
        this.__speed = Math.abs(this.__speed);
      }
      pos = clamp(pos, 0, len);
      this.__apply_layers(layers({ time: pos, prev_time: prev }), dt, false);
    }

    this.__position = pos;
    if (finished) this.__finish();
  }

  __finish() {
    this.__playing = false;
    this.__blend = null;
    const name = this.current_animation;
    this.emit_signal('animation_finished', name);

    const next = this.__auto_next.get(name);
    if (next && this.get_animation(next)) { this.play(next); return; }
    if (this.__queue.length) {
      const queued = this.__queue.shift();
      if (this.get_animation(queued)) this.play(queued);
      else push_warning(`AnimationPlayer: animación en cola inexistente "${queued}"`);
    }
  }

  // ── Capas para el AnimationTree ──────────────────────────
  /** El AnimationTree controla el tiempo; el reproductor solo aplica los valores. */
  __set_tree_driven(v) { this.__driven_by_tree = !!v; }
  is_driven_by_tree() { return this.__driven_by_tree; }

  /** Aplica capas calculadas externamente (AnimationTree). */
  __apply_tree_layers(layers, dt = 0) {
    if (!layers || layers.length === 0) return;
    this.__apply_layers(layers, dt, false);
    let main = null;
    for (const l of layers) if (!main || l.weight > main.weight) main = l;
    if (main && main.name) {
      this.current_animation = main.name;
      this.assigned_animation = main.name;
      this.__current = main.name;
      this.__position = main.time;
    }
  }

  __single_layer(name, time, prev_time) {
    const anim = this.get_animation(name);
    if (!anim) return [];
    return [{ anim, name, time, prev_time, weight: 1 }];
  }

  // ── Captura de valores (UPDATE_CAPTURE) ──────────────────
  __capture_values(anim) {
    let cache;
    try { cache = this.__get_cache(anim); } catch (e) { return; }
    for (let i = 0; i < anim.get_track_count(); i++) {
      const track = anim.__tracks[i];
      if (track.update_mode !== UPDATE_CAPTURE || track.type === TYPE_METHOD) continue;
      const info = cache[i];
      if (!info || !info.node) continue;
      try { track.captured = clone_value(info.node.get_indexed(info.prop)); }
      catch (e) { track.captured = undefined; }
    }
  }

  // ── Aplicación de valores ────────────────────────────────
  /**
   * Aplica un conjunto de capas {anim, time, prev_time, weight} sobre los nodos.
   * Las capas se mezclan secuencialmente por peso; las pistas de método se disparan
   * al cruzar su tiempo (salvo en búsquedas/seek).
   */
  __apply_layers(layers, dt, seeking) {
    if (!layers || layers.length === 0) return;
    const accum = new Map(); // "nodeId|prop" -> {node, prop, value, weight}

    for (const layer of layers) {
      if (!layer || !layer.anim || !(layer.weight > 0)) continue;
      const anim = layer.anim;
      const cache = this.__get_cache(anim);
      const tracks = anim.__tracks;
      const time = layer.time;
      for (let i = 0; i < tracks.length; i++) {
        const track = tracks[i];
        if (!track.enabled) continue;
        const info = cache[i];
        if (!info || !info.node) continue;

        if (track.type === TYPE_METHOD) {
          if (!seeking && layer.prev_time !== undefined && layer.prev_time !== null) {
            this.__call_methods(track, info, layer.prev_time, time, anim);
          }
          continue;
        }

        let value;
        try {
          if (track.type === TYPE_BEZIER) value = anim.bezier_track_interpolate(i, time);
          else value = anim.__sample_track(track, time);
        } catch (e) {
          push_error(`AnimationPlayer: error muestreando pista ${i}: ${e.message}`);
          continue;
        }
        if (value === null || value === undefined) continue;
        if (track.update_mode === UPDATE_CAPTURE && track.captured !== undefined) {
          const firstTime = track.keys[0]?.time ?? 0;
          if (time <= firstTime + EPS) value = clone_value(track.captured);
        }

        const key = `${info.node.__id}|${info.prop}`;
        const prev = accum.get(key);
        if (!prev) {
          accum.set(key, { node: info.node, prop: info.prop, value: clone_value(value), weight: layer.weight });
        } else {
          const total = prev.weight + layer.weight;
          prev.value = interpolate_value(prev.value, value, layer.weight / total);
          prev.weight = total;
        }
      }
    }

    for (const entry of accum.values()) {
      try {
        entry.node.set_indexed(entry.prop, entry.value);
        // Node2D/Node3D cachean su transformada: hay que invalidarla al escribir.
        if (typeof entry.node.__mark_dirty === 'function') entry.node.__mark_dirty();
      } catch (e) {
        push_error(`AnimationPlayer: no se pudo asignar "${entry.prop}": ${e.message}`);
      }
    }
  }

  /** Dispara las claves de método de una pista dentro del intervalo (from, to]. */
  __call_methods(track, info, from, to, anim) {
    const method = info.prop;
    const forward = to >= from;
    for (const key of track.keys) {
      const hit = forward
        ? (key.time > from + EPS && key.time <= to + EPS)
        : (key.time <= from + EPS && key.time > to - EPS);
      if (!hit) continue;
      const args = Array.isArray(key.value) ? key.value : [];
      try {
        if (typeof info.node[method] === 'function' || info.node.has_method?.(method)) {
          info.node.callv(method, args);
        } else {
          push_warning(`AnimationPlayer: el nodo "${info.node.name}" no tiene el método "${method}"`);
        }
      } catch (e) {
        push_error(`AnimationPlayer: error en método "${method}": ${e.message}`);
      }
    }
  }

  // ── RESET ────────────────────────────────────────────────
  /**
   * Aplica los valores de reinicio declarados en las pistas y, si existe la
   * animación "RESET", su primer fotograma. Se llama al entrar al árbol.
   */
  __apply_reset_on_enter() {
    const resetAnim = this.get_animation('RESET');
    if (resetAnim) {
      this.__apply_layers(this.__single_layer('RESET', 0, undefined), 0, true);
      return;
    }
    const anim = this.get_animation(this.current_animation) || this.get_animation(this.autoplay);
    if (!anim) return;
    const cache = this.__get_cache(anim);
    for (let i = 0; i < anim.get_track_count(); i++) {
      const track = anim.__tracks[i];
      if (track.reset === undefined || track.type === TYPE_METHOD) continue;
      const info = cache[i];
      if (!info || !info.node) continue;
      try {
        info.node.set_indexed(info.prop, clone_value(track.reset));
        if (typeof info.node.__mark_dirty === 'function') info.node.__mark_dirty();
      } catch (e) {
        push_error(`AnimationPlayer: RESET de "${info.prop}": ${e.message}`);
      }
    }
  }

  /** Aplicación explícita del estado RESET (útil en el editor). */
  apply_reset() { this.__apply_reset_on_enter(); }

  // ── Caché de pistas ──────────────────────────────────────
  __resolve_root() {
    const raw = this.root_node instanceof NodePath ? this.root_node.path : String(this.root_node ?? '..');
    if (!raw || raw === '.') return this;
    let node = null;
    try { node = this.get_node_or_null(raw); } catch (e) { node = null; }
    if (!node) {
      // Si la ruta no se resuelve todavía (nodo fuera del árbol) usamos el padre.
      node = this.get_parent() || this;
    }
    return node;
  }

  __invalidate_caches() {
    const had = this.__caches.size > 0;
    this.__caches.clear();
    this.__root = null;
    if (had) this.emit_signal('caches_cleared');
  }

  /** Devuelve el array de pistas resueltas {node, prop} para una animación. */
  __get_cache(anim) {
    const hit = this.__caches.get(anim);
    if (hit && hit.version === anim.__version) return hit.tracks;

    const root = this.__resolve_root();
    const tracks = [];
    for (let i = 0; i < anim.get_track_count(); i++) {
      const track = anim.__tracks[i];
      const raw = String(track.path || '');
      const colon = raw.indexOf(':');
      const nodePath = colon >= 0 ? raw.slice(0, colon) : raw;
      let prop = colon >= 0 ? raw.slice(colon + 1) : '';
      // Los subnombres de propiedad se separan con ':' en las rutas de Godot.
      prop = prop.replace(/:/g, '/');
      if (!prop) {
        if (track.type === TYPE_POSITION_3D) prop = 'position';
        else if (track.type === TYPE_ROTATION_3D) prop = 'rotation';
        else if (track.type === TYPE_SCALE_3D) prop = 'scale';
      }
      let node = null;
      try {
        node = (!nodePath || nodePath === '.') ? root : root.get_node_or_null(nodePath);
      } catch (e) { node = null; }
      if (!node && track.type !== TYPE_METHOD) {
        push_warning(`AnimationPlayer: pista ${i} apunta a un nodo inexistente "${nodePath}"`);
      }
      tracks.push({ node, prop, node_path: nodePath, type: track.type });
    }
    this.__caches.set(anim, { version: anim.__version, tracks });
    return tracks;
  }

  to_string() {
    return `AnimationPlayer(${this.current_animation || 'ninguna'}, ${this.__position.toFixed(3)}s, ${this.__playing ? 'reproduciendo' : 'parado'})`;
  }
}

ClassDB.register_class(AnimationPlayer, {
  name: 'AnimationPlayer',
  base: 'Node',
  category: 'Animación',
  icon: 'animation_player',
  properties: [
    { name: 'root_node', type: 'NodePath', default: () => new NodePath('..') },
    { name: 'autoplay', type: 'String', default: '' },
    { name: 'current_animation', type: 'String', default: '' },
    { name: 'assigned_animation', type: 'String', default: '' },
    { name: 'speed_scale', type: 'float', default: 1.0 },
    { name: 'playback_default_blend_time', type: 'float', default: 0.0 },
    { name: 'playback_auto_capture', type: 'bool', default: true },
    { name: 'callback_mode_process', type: 'int', default: 0 },
    { name: 'movie_quit_on_finish', type: 'bool', default: false },
    { name: 'deterministic', type: 'bool', default: true },
    { name: 'reset_on_save', type: 'bool', default: true },
  ],
  signals: ['animation_finished', 'animation_changed', 'current_animation_changed', 'animation_started', 'caches_cleared'],
  brief: 'Reproduce animaciones de Animation sobre un subárbol de nodos.',
});
