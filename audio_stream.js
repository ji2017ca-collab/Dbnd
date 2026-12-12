/**
 * audio_stream.js — Recursos de audio: AudioStream, AudioStreamWAV, AudioStreamMP3,
 * AudioStreamOggVorbis y AudioStreamRandomizer.
 *
 * `load_from_file` lee los bytes con `__fs` y, si hay WebAudio, crea un AudioBuffer
 * mediante `decodeAudioData`. En Node, WAV se decodifica con un parser propio y MP3/OGG
 * estiman su duración a partir de la cabecera, de modo que el editor headless sigue
 * funcionando sin contexto de audio.
 */
import { Resource, push_warning } from '../core/object.js';
import { ClassDB } from '../core/class_db.js';
import { Vector2, clamp } from '../core/variant.js';
import { read_file_async, to_bytes, get_extension } from './resource_utils.js';

// Formatos de AudioStreamWAV
export const FORMAT_8_BITS = 0;
export const FORMAT_16_BITS = 1;
export const FORMAT_IMA_ADPCM = 2;
export const FORMAT_QOA = 3;

// Modos de bucle
export const LOOP_DISABLED = 0;
export const LOOP_FORWARD = 1;
export const LOOP_PINGPONG = 2;
export const LOOP_BACKWARD = 3;

/** Obtiene (o crea) un AudioContext compartido en el navegador. */
export function get_audio_context() {
  if (globalThis.__audio_context) return globalThis.__audio_context;
  const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!Ctor) return null;
  try {
    globalThis.__audio_context = new Ctor();
    return globalThis.__audio_context;
  } catch (e) {
    console.warn('[audio] no se pudo crear AudioContext:', e?.message || e);
    return null;
  }
}

/** Decodifica bytes de audio con WebAudio; `null` si no hay contexto. */
export async function decode_audio_bytes(bytes, ctx = null) {
  const context = ctx || get_audio_context();
  if (!context || typeof context.decodeAudioData !== 'function') return null;
  const data = to_bytes(bytes);
  // decodeAudioData consume el ArrayBuffer: entregamos una copia exacta
  const copy = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
  try {
    return await context.decodeAudioData(copy);
  } catch (e) {
    console.warn('[audio] decodeAudioData falló:', e?.message || e);
    return null;
  }
}

// ═══════════════════════════════════════════════════════════
// AUDIOSTREAM (base)
// ═══════════════════════════════════════════════════════════

export class AudioStream extends Resource {
  constructor() {
    super();
    this.__length = 0;
    this.__buffer = null;
  }
  get_length() { return this.__length; }
  is_monophonic() { return false; }
  /** Crea (y cachea) un AudioBuffer de WebAudio para este stream. */
  async __to_audio_buffer(ctx = null) {
    return this.__buffer;
  }
  /** Instancia un reproductor lógico; el sistema de audio real lo completa. */
  instantiate_playback() {
    return { stream: this, playing: false, paused: false, position: 0, __playback: true };
  }
}

ClassDB.register_class(AudioStream, {
  name: 'AudioStream',
  base: 'Resource',
  category: 'Audio',
  icon: 'audio',
  abstract: true,
  properties: [],
  brief: 'Recurso de audio base.',
});

// ═══════════════════════════════════════════════════════════
// WAV
// ═══════════════════════════════════════════════════════════

/** Lee una cadena ASCII de 4 bytes. */
function fourcc(bytes, off) {
  return String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
}

/** Parser RIFF/WAVE: devuelve {format, channels, mixRate, bits, data, loopBegin, loopEnd}. */
export function parse_wav(bytes) {
  const b = to_bytes(bytes);
  if (b.length < 12 || fourcc(b, 0) !== 'RIFF' || fourcc(b, 8) !== 'WAVE') return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let off = 12;
  let fmt = null, data = null;
  const smpl = { begin: 0, end: 0 };
  while (off + 8 <= b.length) {
    const id = fourcc(b, off);
    const size = dv.getUint32(off + 4, true);
    const body = off + 8;
    if (id === 'fmt ' && body + 16 <= b.length) {
      const audioFormat = dv.getUint16(body, true);
      const channels = dv.getUint16(body + 2, true);
      const mixRate = dv.getUint32(body + 4, true);
      const bits = dv.getUint16(body + 14, true);
      fmt = { audioFormat, channels, mixRate, bits };
    } else if (id === 'data') {
      data = b.subarray(body, Math.min(b.length, body + size));
    } else if (id === 'smpl' && body + 60 <= b.length) {
      // chunk smpl: nº de muestras en +12, loops desde +44 (cada uno 24 bytes)
      const loops = dv.getUint32(body + 28, true);
      if (loops > 0) {
        smpl.begin = dv.getUint32(body + 44 + 8, true);
        smpl.end = dv.getUint32(body + 44 + 12, true);
      }
    }
    off = body + size + (size & 1);
  }
  if (!fmt || !data) return null;
  return { ...fmt, data, loopBegin: smpl.begin, loopEnd: smpl.end };
}

export class AudioStreamWAV extends AudioStream {
  constructor() {
    super();
    this.format = FORMAT_16_BITS;
    this.mix_rate = 44100;
    this.stereo = false;
    this.loop_mode = LOOP_DISABLED;
    this.loop_begin = 0;
    this.loop_end = 0;
    this.__data = new Uint8Array(0);
  }

  set_data(data) { this.__data = to_bytes(data); this.__recompute_length(); this.__buffer = null; this.emit_changed(); }
  get_data() { return new Uint8Array(this.__data); }
  get_length() { return this.__length; }

  __bytes_per_sample() { return this.format === FORMAT_8_BITS ? 1 : 2; }

  __recompute_length() {
    const bps = this.__bytes_per_sample() * (this.stereo ? 2 : 1);
    const frames = bps > 0 ? this.__data.length / bps : 0;
    this.__length = this.mix_rate > 0 ? frames / this.mix_rate : 0;
    if (this.loop_mode !== LOOP_DISABLED && this.loop_end <= 0) this.loop_end = Math.floor(frames);
  }

  /** Carga un WAV desde disco (o URL mediante fetch). */
  async load_from_file(path) {
    let data = await read_file_async(path);
    if (!data && typeof fetch === 'function') {
      try {
        const res = await fetch(path);
        if (res.ok) data = new Uint8Array(await res.arrayBuffer());
      } catch (e) { /* sin acceso HTTP */ }
    }
    if (!data) { push_warning(`[AudioStreamWAV] no se pudo leer "${path}"`); return false; }
    this.resource_path = path;
    return this.load_from_buffer(data);
  }

  /** Carga desde bytes (WAV o PCM crudo). */
  load_from_buffer(bytes) {
    const wav = parse_wav(bytes);
    if (!wav) {
      // PCM crudo: conservamos los bytes y el formato actual
      this.__data = to_bytes(bytes);
      this.__recompute_length();
      this.__buffer = null;
      return true;
    }
    this.__data = to_bytes(wav.data);
    this.format = wav.bits === 8 ? FORMAT_8_BITS : FORMAT_16_BITS;
    this.stereo = wav.channels > 1;
    this.mix_rate = wav.mixRate || 44100;
    if (wav.loopEnd > wav.loopBegin) {
      this.loop_mode = LOOP_FORWARD;
      this.loop_begin = wav.loopBegin;
      this.loop_end = wav.loopEnd;
    }
    this.__recompute_length();
    this.__buffer = null;
    this.emit_changed();
    return true;
  }

  /** Convierte a Float32Array mono/estéreo entrelazado normalizado [-1,1]. */
  get_samples() {
    const bps = this.__bytes_per_sample();
    const channels = this.stereo ? 2 : 1;
    const count = Math.floor(this.__data.length / bps);
    const out = new Float32Array(count);
    if (this.format === FORMAT_8_BITS) {
      for (let i = 0; i < count; i++) out[i] = (this.__data[i] - 128) / 128;
    } else {
      const dv = new DataView(this.__data.buffer, this.__data.byteOffset, this.__data.byteLength);
      for (let i = 0; i < count; i++) out[i] = dv.getInt16(i * 2, true) / 32768;
    }
    return { samples: out, channels, sampleRate: this.mix_rate, frames: Math.floor(count / channels) };
  }

  async __to_audio_buffer(ctx = null) {
    if (this.__buffer) return this.__buffer;
    const context = ctx || get_audio_context();
    if (!context) return null;
    const { samples, channels, sampleRate, frames } = this.get_samples();
    if (frames <= 0) return null;
    try {
      const buffer = context.createBuffer(channels, frames, sampleRate);
      if (channels === 1) buffer.copyToChannel(samples, 0);
      else {
        const left = new Float32Array(frames), right = new Float32Array(frames);
        for (let i = 0; i < frames; i++) { left[i] = samples[i * 2] || 0; right[i] = samples[i * 2 + 1] || 0; }
        buffer.copyToChannel(left, 0);
        buffer.copyToChannel(right, 1);
      }
      this.__buffer = buffer;
      return buffer;
    } catch (e) {
      console.warn('[AudioStreamWAV] no se pudo crear AudioBuffer:', e?.message || e);
      return null;
    }
  }
}

ClassDB.register_class(AudioStreamWAV, {
  name: 'AudioStreamWAV',
  base: 'AudioStream',
  category: 'Audio',
  icon: 'audio',
  properties: [
    { name: 'format', type: 'int', default: FORMAT_16_BITS },
    { name: 'mix_rate', type: 'int', default: 44100 },
    { name: 'stereo', type: 'bool', default: false },
    { name: 'loop_mode', type: 'int', default: LOOP_DISABLED },
    { name: 'loop_begin', type: 'int', default: 0 },
    { name: 'loop_end', type: 'int', default: 0 },
  ],
  brief: 'Audio PCM en formato WAV.',
});

// ═══════════════════════════════════════════════════════════
// MP3
// ═══════════════════════════════════════════════════════════

const MPEG_BITRATES = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0],
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0],
  3: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0],
};
const MPEG_RATES = { 1: [44100, 48000, 32000], 2: [22050, 24000, 16000], 3: [11025, 12000, 8000] };

/** Estima duración de MP3 leyendo la primera cabecera de frame. */
export function estimate_mp3_length(bytes) {
  const b = to_bytes(bytes);
  let off = 0;
  // Saltar etiqueta ID3v2
  if (b.length > 10 && b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) {
    off = 10 + ((b[6] & 0x7f) << 21 | (b[7] & 0x7f) << 14 | (b[8] & 0x7f) << 7 | (b[9] & 0x7f));
  }
  while (off + 4 < b.length) {
    if (b[off] === 0xff && (b[off + 1] & 0xe0) === 0xe0) break;
    off++;
  }
  if (off + 4 >= b.length) return 0;
  const header = (b[off] << 24 | b[off + 1] << 16 | b[off + 2] << 8 | b[off + 3]) >>> 0;
  const versionBits = (header >> 19) & 0x3; // 3=MPEG1, 2=MPEG2, 0=MPEG2.5
  const version = versionBits === 3 ? 1 : versionBits === 2 ? 2 : 3;
  const layerBits = (header >> 17) & 0x3;
  const layer = 4 - layerBits; // 1..3
  const bitrateIndex = (header >> 12) & 0xf;
  const rateIndex = (header >> 10) & 0x3;
  const padding = (header >> 9) & 0x1;
  const bitrate = (MPEG_BITRATES[version] || MPEG_BITRATES[1])[bitrateIndex] * 1000;
  const rate = (MPEG_RATES[version] || MPEG_RATES[1])[rateIndex];
  if (!bitrate || !rate) return 0;
  const bytesLength = b.length - off;
  if (layer === 1) return bytesLength * 8 / bitrate;
  return bytesLength * 8 / bitrate;
}

export class AudioStreamMP3 extends AudioStream {
  constructor() {
    super();
    this.loop = false;
    this.loop_offset = 0;
    this.bpm = 0;
    this.bar_beats = 4;
    this.beat_count = 0;
    this.__data = new Uint8Array(0);
  }

  set_data(data) {
    this.__data = to_bytes(data);
    this.__length = estimate_mp3_length(this.__data);
    this.__buffer = null;
    this.emit_changed();
  }
  get_data() { return new Uint8Array(this.__data); }
  get_length() { return this.__length; }

  async load_from_file(path) {
    let data = await read_file_async(path);
    if (!data && typeof fetch === 'function') {
      try { const res = await fetch(path); if (res.ok) data = new Uint8Array(await res.arrayBuffer()); } catch (e) { /* nada */ }
    }
    if (!data) { push_warning(`[AudioStreamMP3] no se pudo leer "${path}"`); return false; }
    this.resource_path = path;
    this.set_data(data);
    return true;
  }

  async __to_audio_buffer(ctx = null) {
    if (this.__buffer) return this.__buffer;
    const buffer = await decode_audio_bytes(this.__data, ctx);
    if (buffer) { this.__buffer = buffer; this.__length = buffer.duration; }
    return buffer;
  }
}

ClassDB.register_class(AudioStreamMP3, {
  name: 'AudioStreamMP3',
  base: 'AudioStream',
  category: 'Audio',
  icon: 'audio',
  properties: [
    { name: 'loop', type: 'bool', default: false },
    { name: 'loop_offset', type: 'float', default: 0 },
    { name: 'bpm', type: 'float', default: 0 },
    { name: 'bar_beats', type: 'int', default: 4 },
    { name: 'beat_count', type: 'int', default: 0 },
  ],
  brief: 'Audio MP3 con reproducción por WebAudio.',
});

// ═══════════════════════════════════════════════════════════
// OGG VORBIS
// ═══════════════════════════════════════════════════════════

/** Estima duración de OGG Vorbis a partir de la última página ("OggS"). */
export function estimate_ogg_length(bytes) {
  const b = to_bytes(bytes);
  if (b.length < 4) return 0;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  // Buscamos hacia atrás la última página Ogg y su granule position (muestras)
  for (let off = b.length - 27; off >= 0; off--) {
    if (b[off] === 0x4f && b[off + 1] === 0x67 && b[off + 2] === 0x67 && b[off + 3] === 0x53) {
      const low = dv.getUint32(off + 6, true);
      const high = dv.getUint32(off + 10, true);
      const granule = high * 4294967296 + low;
      if (granule > 0) return granule / 44100;
    }
  }
  return 0;
}

export class AudioStreamOggVorbis extends AudioStream {
  constructor() {
    super();
    this.loop = false;
    this.loop_offset = 0;
    this.bpm = 0;
    this.bar_beats = 4;
    this.beat_count = 0;
    this.packet_sequence = [];
    this.__data = new Uint8Array(0);
  }

  set_data(data) {
    this.__data = to_bytes(data);
    this.__length = estimate_ogg_length(this.__data);
    this.__buffer = null;
    this.emit_changed();
  }
  get_data() { return new Uint8Array(this.__data); }
  get_length() { return this.__length; }

  async load_from_file(path) {
    let data = await read_file_async(path);
    if (!data && typeof fetch === 'function') {
      try { const res = await fetch(path); if (res.ok) data = new Uint8Array(await res.arrayBuffer()); } catch (e) { /* nada */ }
    }
    if (!data) { push_warning(`[AudioStreamOggVorbis] no se pudo leer "${path}"`); return false; }
    this.resource_path = path;
    this.set_data(data);
    return true;
  }

  async __to_audio_buffer(ctx = null) {
    if (this.__buffer) return this.__buffer;
    const buffer = await decode_audio_bytes(this.__data, ctx);
    if (buffer) { this.__buffer = buffer; this.__length = buffer.duration; }
    return buffer;
  }
}

ClassDB.register_class(AudioStreamOggVorbis, {
  name: 'AudioStreamOggVorbis',
  base: 'AudioStream',
  category: 'Audio',
  icon: 'audio',
  properties: [
    { name: 'loop', type: 'bool', default: false },
    { name: 'loop_offset', type: 'float', default: 0 },
    { name: 'bpm', type: 'float', default: 0 },
    { name: 'bar_beats', type: 'int', default: 4 },
    { name: 'beat_count', type: 'int', default: 0 },
  ],
  brief: 'Audio OGG Vorbis con reproducción por WebAudio.',
});

// ═══════════════════════════════════════════════════════════
// RANDOMIZER
// ═══════════════════════════════════════════════════════════

export const PLAYBACK_RANDOM_NO_REPEATS = 0;
export const PLAYBACK_RANDOM = 1;
export const PLAYBACK_SEQUENTIAL = 2;

export class AudioStreamRandomizer extends AudioStream {
  constructor() {
    super();
    this.playback_mode = PLAYBACK_RANDOM;
    this.random_pitch = new Vector2(1, 1);
    this.random_volume_offset_db = new Vector2(0, 0);
    /** @type {(AudioStream|null)[]} */
    this.__streams = [];
    this.__index = -1;
    this.__last_pick = -1;
    this.__shuffle = [];
  }

  add_stream(index, stream) {
    const i = Math.max(0, Math.trunc(index));
    while (this.__streams.length < i) this.__streams.push(null);
    this.__streams[i] = stream || null;
    this.__recompute_length();
  }
  set_stream(index, stream) { this.add_stream(index, stream); }
  get_stream(index) { return this.__streams[index] || null; }
  remove_stream(index) { if (index >= 0 && index < this.__streams.length) { this.__streams.splice(index, 1); this.__recompute_length(); } }
  get_streams_count() { return this.__streams.length; }
  get_streams() { return this.__streams.slice(); }

  __recompute_length() {
    let max = 0;
    for (const s of this.__streams) if (s && typeof s.get_length === 'function') max = Math.max(max, s.get_length());
    this.__length = max;
  }
  get_length() { this.__recompute_length(); return this.__length; }

  /** Elige un stream según el modo de reproducción. */
  pick_random_stream() {
    const valid = this.__streams.map((s, i) => s ? i : -1).filter(i => i >= 0);
    if (valid.length === 0) return null;
    if (this.playback_mode === PLAYBACK_SEQUENTIAL) {
      this.__index = (this.__index + 1) % valid.length;
      return this.__streams[valid[this.__index]];
    }
    if (this.playback_mode === PLAYBACK_RANDOM_NO_REPEATS) {
      if (this.__shuffle.length === 0) {
        this.__shuffle = valid.slice();
        for (let i = this.__shuffle.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [this.__shuffle[i], this.__shuffle[j]] = [this.__shuffle[j], this.__shuffle[i]];
        }
        if (this.__shuffle.length > 1 && this.__shuffle[0] === this.__last_pick) {
          [this.__shuffle[0], this.__shuffle[1]] = [this.__shuffle[1], this.__shuffle[0]];
        }
      }
      const pick = this.__shuffle.shift();
      this.__last_pick = pick;
      return this.__streams[pick];
    }
    const pick = valid[Math.floor(Math.random() * valid.length)];
    return this.__streams[pick];
  }

  /** Variación aleatoria de tono/volumen para una reproducción. */
  get_random_pitch_scale() {
    const a = this.random_pitch.x, b = this.random_pitch.y;
    return a + Math.random() * (b - a);
  }
  get_random_volume_offset_db() {
    const a = this.random_volume_offset_db.x, b = this.random_volume_offset_db.y;
    return a + Math.random() * (b - a);
  }

  instantiate_playback() {
    const stream = this.pick_random_stream();
    return {
      stream: this, picked: stream, playing: false, paused: false, position: 0,
      pitch_scale: this.get_random_pitch_scale(),
      volume_db: this.get_random_volume_offset_db(),
      __playback: true,
    };
  }
}

ClassDB.register_class(AudioStreamRandomizer, {
  name: 'AudioStreamRandomizer',
  base: 'AudioStream',
  category: 'Audio',
  icon: 'audio',
  properties: [
    { name: 'playback_mode', type: 'int', default: PLAYBACK_RANDOM },
    { name: 'random_pitch', type: 'Vector2', default: () => new Vector2(1, 1) },
    { name: 'random_volume_offset_db', type: 'Vector2', default: () => new Vector2(0, 0) },
  ],
  brief: 'Elige aleatoriamente entre varios streams con variación de tono y volumen.',
});

/** Carga un stream de audio según la extensión del archivo. */
export async function load_audio_stream(path) {
  const ext = get_extension(path);
  let stream;
  if (ext === 'wav') stream = new AudioStreamWAV();
  else if (ext === 'mp3') stream = new AudioStreamMP3();
  else if (ext === 'ogg') stream = new AudioStreamOggVorbis();
  else { push_warning(`[audio] extensión no soportada: ${ext}`); return null; }
  const ok = await stream.load_from_file(path);
  if (!ok) return null;
  stream.resource_path = path;
  return stream;
}
