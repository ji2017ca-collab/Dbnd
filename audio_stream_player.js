/**
 * audio_stream_player.js — AudioStreamPlayer, AudioStreamPlayer2D/3D y listeners.
 *
 * Los reproductores aceptan cualquier objeto que actúe como stream:
 *   - Un AudioBuffer de WebAudio.
 *   - Un objeto con `__audio_buffer()` que devuelve un AudioBuffer.
 *   - Un objeto con `data` (ArrayBuffer/TypedArray) que se decodifica con decodeAudioData.
 *   - Un objeto con `path`/`url`/`resource_path`, o directamente un string URL.
 *
 * En entornos sin WebAudio (Node.js) la reproducción se simula con un reloj interno:
 * `playing`, `get_playback_position()` y la señal `finished` funcionan igual, pero no
 * suena nada. Esto permite probar la lógica de audio en el arnés de Node.
 */
import { Node, Node2D, Node3D } from '../core/node.js';
import { ClassDB } from '../core/class_db.js';
import { push_error, push_warning } from '../core/object.js';
import { Vector2, Vector3, clamp } from '../core/variant.js';
import { AudioServer, db_to_linear, linear_to_db } from './audio_server.js';

const EPS = 1e-6;

// Modelos de atenuación de AudioStreamPlayer3D.
export const ATTENUATION_INVERSE_DISTANCE = 0;
export const ATTENUATION_INVERSE_SQUARE_DISTANCE = 1;
export const ATTENUATION_LOGARITHMIC = 2;
export const ATTENUATION_DISABLED = 3;

// Seguimiento Doppler.
export const DOPPLER_TRACKING_DISABLED = 0;
export const DOPPLER_TRACKING_IDLE_STEP = 1;
export const DOPPLER_TRACKING_PHYSICS_STEP = 2;

// ═══════════════════════════════════════════════════════════
// Utilidades de streams
// ═══════════════════════════════════════════════════════════
const __buffer_cache = new WeakMap();
const __string_cache = new Map();

function is_audio_buffer(v) {
  return !!v && typeof v === 'object' && typeof v.duration === 'number' &&
    typeof v.sampleRate === 'number' && typeof v.getChannelData === 'function';
}

/**
 * Devuelve un AudioBuffer de forma síncrona si el stream ya lo expone.
 * En caso contrario devuelve null (hará falta `load_stream_buffer`).
 */
export function stream_audio_buffer(stream) {
  if (!stream) return null;
  if (is_audio_buffer(stream)) return stream;
  if (typeof stream.__audio_buffer === 'function') {
    try {
      const b = stream.__audio_buffer();
      if (is_audio_buffer(b)) return b;
    } catch (e) { /* stream roto: se ignora */ }
  }
  if (stream.buffer && is_audio_buffer(stream.buffer)) return stream.buffer;
  if (stream.__buffer && is_audio_buffer(stream.__buffer)) return stream.__buffer;
  return null;
}

/** Longitud del stream en segundos (0 si se desconoce). */
export function get_stream_length(stream) {
  if (!stream) return 0;
  if (typeof stream === 'string') return 0;
  if (typeof stream.get_length === 'function') {
    const l = +stream.get_length();
    if (Number.isFinite(l) && l > 0) return l;
  }
  if (typeof stream.__length === 'number') return stream.__length;
  if (typeof stream.length === 'number') return stream.length;
  if (typeof stream.duration === 'number') return stream.duration;
  const buf = stream_audio_buffer(stream);
  if (buf) return buf.duration;
  return 0;
}

/** ¿El stream pide bucle? */
export function stream_loop_enabled(stream) {
  return !!(stream && (stream.loop === true || stream.loop_mode > 0 || stream.loop_mode === 'forward'));
}

async function fetch_array_buffer(url) {
  if (typeof fetch !== 'function') return null;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} al cargar ${url}`);
  return await res.arrayBuffer();
}

/**
 * Carga y decodifica un stream de forma asíncrona. Devuelve null si no hay
 * WebAudio o no se puede obtener el buffer. El resultado se cachea por stream.
 */
export function load_stream_buffer(stream) {
  if (!stream) return Promise.resolve(null);
  const direct = stream_audio_buffer(stream);
  if (direct) return Promise.resolve(direct);
  const cache = typeof stream === 'string' ? __string_cache : __buffer_cache;
  if (cache.has(stream)) return cache.get(stream);

  const promise = (async () => {
    const ctx = AudioServer.__ensure_context();
    if (!ctx) return null;
    let data = null;
    try {
      if (typeof stream === 'string') {
        data = await fetch_array_buffer(stream);
      } else if (typeof stream.array_buffer === 'function') {
        data = await stream.array_buffer();
      } else if (stream.data instanceof ArrayBuffer) {
        data = stream.data;
      } else if (stream.data && stream.data.buffer instanceof ArrayBuffer) {
        // Copiamos para no "detachar" el búfer del recurso original.
        data = stream.data.buffer.slice(stream.data.byteOffset, stream.data.byteOffset + stream.data.byteLength);
      } else {
        const url = stream.url || stream.path || stream.resource_path || '';
        if (!url) return null;
        data = await fetch_array_buffer(url);
      }
      if (!data) return null;
      const copy = data instanceof ArrayBuffer ? data.slice(0) : data;
      return await ctx.decodeAudioData(copy);
    } catch (e) {
      push_warning(`AudioStreamPlayer: no se pudo decodificar el stream (${e.message})`);
      return null;
    }
  })();
  cache.set(stream, promise);
  return promise;
}

// ═══════════════════════════════════════════════════════════
// Localización de cámaras y listeners
// ═══════════════════════════════════════════════════════════
function find_camera_2d(tree) {
  if (!tree) return null;
  let fallback = null;
  try {
    for (const n of tree.__nodes) {
      if (typeof n.is_class !== 'function' || !n.is_class('Camera2D')) continue;
      if (n.enabled === false) continue;
      if (n.current || n.__current) return n;
      if (!fallback) fallback = n;
    }
  } catch (e) { /* árbol en construcción */ }
  const viewport = tree.root;
  if (viewport?.get_camera_2d) {
    const c = viewport.get_camera_2d();
    if (c) return c;
  }
  return fallback;
}

function find_camera_3d(tree) {
  if (!tree) return null;
  let fallback = null;
  try {
    for (const n of tree.__nodes) {
      if (typeof n.is_class !== 'function' || !n.is_class('Camera3D')) continue;
      if (n.current || n.__current) return n;
      if (!fallback) fallback = n;
    }
  } catch (e) { /* árbol en construcción */ }
  const viewport = tree.root;
  if (viewport?.get_camera_3d) {
    const c = viewport.get_camera_3d();
    if (c) return c;
  }
  return fallback;
}

function camera_2d_center(cam) {
  if (!cam) return new Vector2();
  if (typeof cam.get_screen_center_position === 'function') {
    const p = cam.get_screen_center_position();
    if (p instanceof Vector2) return p;
  }
  if (typeof cam.get_global_position === 'function') return cam.get_global_position();
  return cam.position instanceof Vector2 ? cam.position : new Vector2();
}

// ═══════════════════════════════════════════════════════════
// LISTENERS
// ═══════════════════════════════════════════════════════════
export class AudioListener2D extends Node2D {
  constructor() {
    super();
    this.name = 'AudioListener2D';
    this.__current = false;
    this.enabled = true;
  }
  make_current() {
    const prev = AudioListener2D.__current;
    if (prev && prev !== this) prev.__current = false;
    AudioListener2D.__current = this;
    this.__current = true;
  }
  clear_current() {
    if (AudioListener2D.__current === this) AudioListener2D.__current = null;
    this.__current = false;
  }
  is_current() { return AudioListener2D.__current === this; }
  get_listener_position() { return this.get_global_position(); }
  __exit_tree() {
    if (this.is_current()) this.clear_current();
    super.__exit_tree();
  }
}
AudioListener2D.__current = null;

ClassDB.register_class(AudioListener2D, {
  name: 'AudioListener2D',
  base: 'Node2D',
  category: 'Audio',
  icon: 'audio_listener2d',
  properties: [{ name: 'enabled', type: 'bool', default: true }],
  brief: 'Punto de escucha 2D para audio posicional.',
});

export class AudioListener3D extends Node3D {
  constructor() {
    super();
    this.name = 'AudioListener3D';
    this.__current = false;
    this.enabled = true;
  }
  make_current() {
    const prev = AudioListener3D.__current;
    if (prev && prev !== this) prev.__current = false;
    AudioListener3D.__current = this;
    this.__current = true;
  }
  clear_current() {
    if (AudioListener3D.__current === this) AudioListener3D.__current = null;
    this.__current = false;
  }
  is_current() { return AudioListener3D.__current === this; }
  get_listener_position() { return this.get_global_position(); }
  get_listener_transform() { return this.get_global_transform(); }
  __exit_tree() {
    if (this.is_current()) this.clear_current();
    super.__exit_tree();
  }
}
AudioListener3D.__current = null;

ClassDB.register_class(AudioListener3D, {
  name: 'AudioListener3D',
  base: 'Node3D',
  category: 'Audio',
  icon: 'audio_listener3d',
  properties: [{ name: 'enabled', type: 'bool', default: true }],
  brief: 'Punto de escucha 3D para audio posicional.',
});

function get_listener_2d(tree) {
  const l = AudioListener2D.__current;
  if (l && l.is_inside_tree?.() && l.enabled !== false) return l.get_global_position();
  const cam = find_camera_2d(tree);
  return camera_2d_center(cam);
}

function get_listener_3d(tree) {
  const l = AudioListener3D.__current;
  if (l && l.is_inside_tree?.() && l.enabled !== false) return l.get_global_position();
  const cam = find_camera_3d(tree);
  if (!cam) return new Vector3();
  if (typeof cam.get_global_position === 'function') return cam.get_global_position();
  return cam.position instanceof Vector3 ? cam.position : new Vector3();
}

// ═══════════════════════════════════════════════════════════
// MIXIN DE REPRODUCCIÓN (compartido por los tres reproductores)
// ═══════════════════════════════════════════════════════════
const PlaybackMixin = {
  /** Inicializa el estado de reproducción (lo llaman los constructores). */
  __init_playback() {
    this.stream = null;
    this.volume_db = 0.0;
    this.pitch_scale = 1.0;
    this.bus = 'Master';
    this.autoplay = false;
    this.playing = false;
    this.stream_paused = false;
    this.max_polyphony = 1;
    this.mix_target = 0;
    this.__voices = [];
    this.__next_voice_id = 1;
    this.__autoplay_done = false;
    this.__has_played = false;
    this.__last_dt = 0;
  },

  // ── Propiedades ──────────────────────────────────────────
  set_stream(stream) {
    const changed = this.stream !== stream;
    this.stream = stream || null;
    if (changed) this.__has_played = false;
  },
  get_stream() { return this.stream; },
  set_volume_db(db) {
    this.volume_db = +db || 0;
    this.__refresh_voices();
  },
  get_volume_db() { return this.volume_db; },
  set_volume_linear(v) { this.set_volume_db(linear_to_db(Math.max(0, +v || 0))); },
  get_volume_linear() { return db_to_linear(this.volume_db); },
  set_pitch_scale(p) { this.pitch_scale = clamp(+p || 1, 0.01, 4); },
  get_pitch_scale() { return this.pitch_scale; },
  set_bus(bus) {
    this.bus = String(bus ?? 'Master');
    this.__refresh_voices();
  },
  get_bus() { return this.bus; },
  set_autoplay(v) { this.autoplay = !!v; },
  get_autoplay() { return this.autoplay; },
  set_stream_paused(v) { this.stream_paused = !!v; },
  get_stream_paused() { return this.stream_paused; },
  set_max_polyphony(n) { this.max_polyphony = Math.max(1, n | 0); },
  get_max_polyphony() { return this.max_polyphony; },
  set_mix_target(t) { this.mix_target = t | 0; },
  get_mix_target() { return this.mix_target; },
  is_playing() { return this.playing; },
  has_stream_played() { return this.__has_played; },
  get_playback_position() {
    if (!this.__voices.length) return 0;
    let max = 0;
    for (const v of this.__voices) max = Math.max(max, v.position);
    return max;
  },

  // ── Control ─────────────────────────────────────────────
  /** Reproduce el stream desde `from_position` segundos. */
  play(from_position = 0) {
    if (!this.stream) {
      push_warning(`${this.get_class()}.play(): no hay stream asignado`);
      return;
    }
    const length = get_stream_length(this.stream);
    const loop = stream_loop_enabled(this.stream);
    const offset = Math.max(0, +from_position || 0);

    // Policomía: si se supera el máximo, se corta la voz más antigua.
    while (this.__voices.length >= Math.max(1, this.max_polyphony)) {
      const old = this.__voices.shift();
      this.__stop_voice(old);
    }

    const voice = {
      id: this.__next_voice_id++,
      position: offset,
      length: length > 0 ? length : 0,
      loop,
      handle: null,
      buffer: null,
      done: false,
      pan: 0,
      volume_db: this.volume_db,
      pitch_factor: 1,
    };
    this.__voices.push(voice);
    this.playing = true;
    this.stream_paused = false;
    this.__has_played = true;

    // Ajuste espacial inicial (2D/3D lo sobrescriben).
    if (typeof this.__compute_spatial === 'function') this.__compute_spatial(voice);

    const direct = stream_audio_buffer(this.stream);
    if (direct) {
      this.__create_handle(voice, direct);
    } else {
      load_stream_buffer(this.stream).then(buffer => {
        if (!buffer || voice.done) return;
        voice.buffer = buffer;
        if (!(voice.length > 0)) voice.length = buffer.duration;
        this.__create_handle(voice, buffer);
      }).catch(() => { /* sin audio real */ });
    }
  },

  __create_handle(voice, buffer) {
    voice.buffer = buffer;
    const handle = AudioServer.create_playback(buffer, {
      bus: this.bus,
      volume_db: voice.volume_db ?? this.volume_db,
      pitch: this.pitch_scale * (voice.pitch_factor ?? 1),
      pan: voice.pan ?? 0,
      loop: voice.loop,
      offset: voice.position,
      onended: () => this.__on_handle_ended(voice),
    });
    voice.handle = handle;
  },

  __on_handle_ended(voice) {
    // El nodo WebAudio terminó: si el reloj aún no lo marcó, lo cerramos aquí.
    if (voice.done) return;
    if (voice.loop) return;
    if (voice.position >= voice.length - 0.05) this.__finish_voice(voice);
  },

  __stop_voice(voice) {
    if (!voice || voice.done) return;
    voice.done = true;
    if (voice.handle) {
      try { voice.handle.stop(); } catch (e) { /* ignorado */ }
      voice.handle = null;
    }
  },

  __finish_voice(voice) {
    if (voice.done) return;
    voice.done = true;
    if (voice.handle) {
      try { voice.handle.stop(); } catch (e) { /* ignorado */ }
      voice.handle = null;
    }
    const idx = this.__voices.indexOf(voice);
    if (idx >= 0) this.__voices.splice(idx, 1);
    if (this.__voices.length === 0) {
      this.playing = false;
      this.emit_signal('finished');
    }
  },

  stop() {
    for (const v of this.__voices) this.__stop_voice(v);
    this.__voices.length = 0;
    this.playing = false;
  },

  /** Salta a una posición; reinicia las voces activas en ese punto. */
  seek(to_position) {
    const t = Math.max(0, +to_position || 0);
    for (const v of this.__voices) {
      v.position = t;
      if (v.handle) { try { v.handle.stop(); } catch (e) {} v.handle = null; }
      if (v.buffer) this.__create_handle(v, v.buffer);
    }
  },

  __refresh_voices() {
    for (const v of this.__voices) {
      if (!v.handle) continue;
      v.handle.set_volume_db(v.volume_db ?? this.volume_db);
      v.handle.set_pan(v.pan ?? 0);
      v.handle.set_pitch(this.pitch_scale * (v.pitch_factor ?? 1));
    }
  },

  // ── Ciclo de vida ────────────────────────────────────────
  __maybe_ready() {
    Node.prototype.__maybe_ready.call(this);
    if (!this.__ready || this.__autoplay_done) return;
    this.__autoplay_done = true;
    if (this.autoplay) this.play();
  },

  __exit_tree() {
    this.stop();
    this.__autoplay_done = false;
    Node.prototype.__exit_tree.call(this);
  },

  __process(dt) {
    Node.prototype.__process.call(this, dt);
    this.__last_dt = dt;
    this.__update_audio(dt);
  },

  // ── Avance de reproducción ──────────────────────────────
  __update_audio(dt) {
    if (this.stream_paused) return;
    if (AudioServer.is_paused()) return;
    if (!this.__voices.length) { if (this.playing) this.playing = false; return; }
    for (const v of this.__voices.slice()) {
      if (v.done) continue;
      if (typeof this.__compute_spatial === 'function') {
        const spatial = this.__compute_spatial(v);
        if (v.handle && spatial) {
          v.handle.set_volume_db(spatial.volume_db);
          v.handle.set_pan(spatial.pan);
        }
      }
      const pitch = this.pitch_scale * (v.pitch_factor ?? 1);
      v.position += dt * Math.max(pitch, 0.01);
      if (v.handle) v.handle.set_pitch(pitch);
      if (v.length > 0 && !v.loop && v.position >= v.length) {
        this.__finish_voice(v);
      }
    }
    if (this.__voices.length === 0) this.playing = false;
  },

  /** Mueve todas las voces un delta fijo (útil en pruebas). */
  advance_time(dt) { this.__update_audio(+dt || 0); },
};

// ═══════════════════════════════════════════════════════════
// AUDIO STREAM PLAYER (no posicional)
// ═══════════════════════════════════════════════════════════
export class AudioStreamPlayer extends Node {
  constructor() {
    super('AudioStreamPlayer');
    this.__init_playback();
  }
}
Object.assign(AudioStreamPlayer.prototype, PlaybackMixin);

ClassDB.register_class(AudioStreamPlayer, {
  name: 'AudioStreamPlayer',
  base: 'Node',
  category: 'Audio',
  icon: 'audio_stream_player',
  properties: [
    { name: 'stream', type: 'Resource', default: null },
    { name: 'volume_db', type: 'float', default: 0.0 },
    { name: 'pitch_scale', type: 'float', default: 1.0 },
    { name: 'playing', type: 'bool', default: false },
    { name: 'autoplay', type: 'bool', default: false },
    { name: 'stream_paused', type: 'bool', default: false },
    { name: 'mix_target', type: 'int', default: 0 },
    { name: 'max_polyphony', type: 'int', default: 1 },
    { name: 'bus', type: 'String', default: 'Master' },
  ],
  signals: ['finished'],
  brief: 'Reproductor de audio no posicional.',
});

// ═══════════════════════════════════════════════════════════
// AUDIO STREAM PLAYER 2D
// ═══════════════════════════════════════════════════════════
export class AudioStreamPlayer2D extends Node2D {
  constructor() {
    super();
    this.name = 'AudioStreamPlayer2D';
    this.__init_playback();
    this.attenuation = 1.0;
    this.max_distance = 2000.0;
    this.panning_strength = 1.0;
    this.area_mask = 1;
    this.area = null;
  }

  set_attenuation(v) { this.attenuation = Math.max(0, +v || 0); }
  get_attenuation() { return this.attenuation; }
  set_max_distance(v) { this.max_distance = Math.max(1, +v || 1); }
  get_max_distance() { return this.max_distance; }
  set_panning_strength(v) { this.panning_strength = Math.max(0, +v || 0); }
  get_panning_strength() { return this.panning_strength; }
  set_area_mask(mask) { this.area_mask = mask | 0; }
  get_area_mask() { return this.area_mask; }

  /**
   * Calcula pan (-1..1) y volumen efectivo respecto a la cámara 2D activa
   * (o al AudioListener2D actual si existe).
   */
  __compute_spatial(voice) {
    const tree = this.get_tree();
    const listener = get_listener_2d(tree);
    const source = this.get_global_position();
    const dx = source.x - listener.x;
    const dy = source.y - listener.y;
    const dist = Math.sqrt(dx * dx + dy * dy);

    let halfWidth = 576;
    if (tree) {
      const rect = tree.get_viewport_rect?.();
      if (rect?.size?.x) halfWidth = rect.size.x * 0.5;
    }
    const pan = clamp((dx / Math.max(halfWidth, 1)) * this.panning_strength, -1, 1);

    const maxd = Math.max(this.max_distance, 1);
    let gain = 1;
    if (dist > 0) gain = Math.pow(clamp(1 - dist / maxd, 0, 1), Math.max(this.attenuation, 0.001));
    const volume_db = this.volume_db + (gain > 0 ? linear_to_db(gain) : -80);
    if (voice) { voice.pan = pan; voice.volume_db = volume_db; }
    return { pan, volume_db, distance: dist };
  }
}
Object.assign(AudioStreamPlayer2D.prototype, PlaybackMixin);

ClassDB.register_class(AudioStreamPlayer2D, {
  name: 'AudioStreamPlayer2D',
  base: 'Node2D',
  category: 'Audio',
  icon: 'audio_stream_player2d',
  properties: [
    { name: 'stream', type: 'Resource', default: null },
    { name: 'volume_db', type: 'float', default: 0.0 },
    { name: 'pitch_scale', type: 'float', default: 1.0 },
    { name: 'playing', type: 'bool', default: false },
    { name: 'autoplay', type: 'bool', default: false },
    { name: 'stream_paused', type: 'bool', default: false },
    { name: 'max_polyphony', type: 'int', default: 1 },
    { name: 'bus', type: 'String', default: 'Master' },
    { name: 'attenuation', type: 'float', default: 1.0 },
    { name: 'max_distance', type: 'float', default: 2000.0 },
    { name: 'panning_strength', type: 'float', default: 1.0 },
    { name: 'area_mask', type: 'int', default: 1 },
  ],
  signals: ['finished'],
  brief: 'Reproductor 2D con atenuación y paneo según la cámara.',
});

// ═══════════════════════════════════════════════════════════
// AUDIO STREAM PLAYER 3D
// ═══════════════════════════════════════════════════════════
export class AudioStreamPlayer3D extends Node3D {
  constructor() {
    super();
    this.name = 'AudioStreamPlayer3D';
    this.__init_playback();
    this.unit_size = 10.0;
    this.max_distance = 0.0; // 0 = sin límite (Godot 4 usa max_distance)
    this.attenuation_model = ATTENUATION_INVERSE_DISTANCE;
    this.doppler_tracking = DOPPLER_TRACKING_DISABLED;
    this.panning_strength = 1.0;
    this.emission_angle_enabled = false;
    this.emission_angle_degrees = 45.0;
    this.emission_angle_filter_attenuation_db = -12.0;
    this.max_db = 3.0;
    this.area_mask = 1;
    this.area = null;
    this.__prev_distance = -1;
    this.__doppler_pitch = 1;
  }

  set_unit_size(v) { this.unit_size = Math.max(0.01, +v || 0.01); }
  get_unit_size() { return this.unit_size; }
  set_max_distance(v) { this.max_distance = Math.max(0, +v || 0); }
  get_max_distance() { return this.max_distance; }
  set_attenuation_model(m) { this.attenuation_model = m | 0; }
  get_attenuation_model() { return this.attenuation_model; }
  set_doppler_tracking(m) { this.doppler_tracking = m | 0; }
  get_doppler_tracking() { return this.doppler_tracking; }
  set_panning_strength(v) { this.panning_strength = Math.max(0, +v || 0); }
  get_panning_strength() { return this.panning_strength; }
  set_emission_angle_enabled(v) { this.emission_angle_enabled = !!v; }
  is_emission_angle_enabled() { return this.emission_angle_enabled; }

  /** Ganancia lineal según el modelo de atenuación y la distancia. */
  __attenuation_gain(dist) {
    const unit = Math.max(this.unit_size, 0.01);
    if (this.attenuation_model === ATTENUATION_DISABLED) return 1;
    if (this.max_distance > 0 && dist >= this.max_distance) return 0;
    if (dist <= unit) return 1;
    switch (this.attenuation_model) {
      case ATTENUATION_INVERSE_SQUARE_DISTANCE: {
        const g = unit / (unit + (dist - unit));
        return g * g;
      }
      case ATTENUATION_LOGARITHMIC: {
        const maxd = this.max_distance > unit ? this.max_distance : unit * 100;
        const t = Math.log(dist / unit) / Math.log(maxd / unit);
        return clamp(1 - t, 0, 1);
      }
      case ATTENUATION_INVERSE_DISTANCE:
      default:
        return unit / (unit + (dist - unit));
    }
  }

  /**
   * Calcula pan/volumen respecto a la Camera3D activa (o AudioListener3D actual).
   * El paneo usa la proyección sobre el eje derecho de la cámara.
   */
  __compute_spatial(voice) {
    const tree = this.get_tree();
    const listener = get_listener_3d(tree);
    const source = this.get_global_position();
    const delta = source.sub(listener);
    const dist = delta.length();

    // Eje derecho de la cámara para el paneo.
    let right = new Vector3(1, 0, 0);
    const cam = find_camera_3d(tree);
    if (cam && typeof cam.get_global_transform === 'function') {
      try { right = cam.get_global_transform().basis.x.normalized(); } catch (e) { /* basis no válida */ }
    }
    const pan = clamp(delta.dot(right) / Math.max(dist, this.unit_size) * this.panning_strength, -1, 1);

    let gain = this.__attenuation_gain(dist);
    // Ángulo de emisión: atenúa si el oyente está fuera del cono.
    if (this.emission_angle_enabled && dist > EPS) {
      const forward = this.get_global_transform().basis.z.mul(-1).normalized();
      const toListener = delta.mul(-1).normalized();
      const cosAngle = forward.dot(toListener);
      const cosLimit = Math.cos((this.emission_angle_degrees * Math.PI / 180) * 0.5);
      if (cosAngle < cosLimit) gain *= db_to_linear(this.emission_angle_filter_attenuation_db);
    }

    // Doppler simple: variación de distancia por segundo.
    let pitch = 1;
    if (this.doppler_tracking !== DOPPLER_TRACKING_DISABLED) {
      const dt = this.__last_dt || 0;
      if (dt > 0 && this.__prev_distance >= 0) {
        const radialSpeed = (dist - this.__prev_distance) / dt;
        pitch = clamp(343 / (343 + radialSpeed), 0.25, 4);
      }
      this.__prev_distance = dist;
      this.__doppler_pitch = pitch;
    }

    const volume_db = clamp(this.volume_db + (gain > 0 ? linear_to_db(gain) : -80), -80, this.max_db);
    if (voice) { voice.pan = pan; voice.volume_db = volume_db; voice.pitch_factor = pitch; }
    return { pan, volume_db, distance: dist, pitch };
  }
}
Object.assign(AudioStreamPlayer3D.prototype, PlaybackMixin);

ClassDB.register_class(AudioStreamPlayer3D, {
  name: 'AudioStreamPlayer3D',
  base: 'Node3D',
  category: 'Audio',
  icon: 'audio_stream_player3d',
  properties: [
    { name: 'stream', type: 'Resource', default: null },
    { name: 'volume_db', type: 'float', default: 0.0 },
    { name: 'pitch_scale', type: 'float', default: 1.0 },
    { name: 'playing', type: 'bool', default: false },
    { name: 'autoplay', type: 'bool', default: false },
    { name: 'stream_paused', type: 'bool', default: false },
    { name: 'max_polyphony', type: 'int', default: 1 },
    { name: 'bus', type: 'String', default: 'Master' },
    { name: 'unit_size', type: 'float', default: 10.0 },
    { name: 'max_distance', type: 'float', default: 0.0 },
    { name: 'attenuation_model', type: 'int', default: 0 },
    { name: 'doppler_tracking', type: 'int', default: 0 },
    { name: 'panning_strength', type: 'float', default: 1.0 },
    { name: 'emission_angle_enabled', type: 'bool', default: false },
    { name: 'emission_angle_degrees', type: 'float', default: 45.0 },
    { name: 'emission_angle_filter_attenuation_db', type: 'float', default: -12.0 },
    { name: 'max_db', type: 'float', default: 3.0 },
    { name: 'area_mask', type: 'int', default: 1 },
  ],
  signals: ['finished'],
  brief: 'Reproductor 3D con atenuación, paneo y Doppler básico.',
});
