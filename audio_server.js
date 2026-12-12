/**
 * audio_server.js — AudioServer de Godot 4 (reimplementación web).
 *
 * Gestiona buses de audio (Master, Music, SFX...), efectos por bus y la salida
 * mediante WebAudio. El AudioContext se crea de forma perezosa: importar este módulo
 * en Node.js (sin DOM) no rompe nada; simplemente no hay salida real y los
 * reproductores simulan el tiempo de reproducción.
 *
 * Jerarquía de señal:
 *   reproductor -> [pan] -> gain -> entrada del bus -> gain de volumen ->
 *   efectos en cadena -> bus de envío (o Master / dispositivo)
 */
import { Object as GObject, Resource, push_error, push_warning } from '../core/object.js';
import { ClassDB } from '../core/class_db.js';
import { clamp } from '../core/variant.js';

const EPS = 1e-6;

export const db_to_linear = db => Math.pow(10, db / 20);
export const linear_to_db = linear => linear <= 0 ? -80 : 20 * Math.log10(linear);

/** Ancho de banda de las 10 bandas del ecualizador (Hz). */
export const EQ_BAND_FREQUENCIES = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

// ═══════════════════════════════════════════════════════════
// EFECTOS DE AUDIO
// ═══════════════════════════════════════════════════════════
/**
 * Efecto base. Los efectos que no se pueden construir en WebAudio (por ejemplo en
 * Node.js) siguen existiendo como recursos con sus propiedades editables.
 */
export class AudioEffect extends Resource {
  constructor() {
    super();
    this.resource_name = 'AudioEffect';
    this.enabled = true;
    this.effect_name = '';
    this.__bus_index = -1;
    this.__pair = null;   // {input, output, ...nodos internos}
    this.__ctx = null;
  }

  set_enabled(v) { this.enabled = !!v; this.__rebuild_owner?.(); }
  is_enabled() { return this.enabled; }

  /** Crea los nodos WebAudio del efecto y devuelve {input, output} o null. */
  __create(ctx) { this.__ctx = ctx; return null; }

  /** Aplica los parámetros actuales a los nodos ya creados. */
  __apply() {}

  __destroy() {
    if (!this.__pair) return;
    try {
      const seen = new Set();
      const walk = n => {
        if (!n || seen.has(n)) return;
        seen.add(n);
        try { n.disconnect(); } catch (e) { /* ya desconectado */ }
      };
      walk(this.__pair.input);
      walk(this.__pair.output);
    } catch (e) { /* ignorado */ }
    this.__pair = null;
  }

  __rebuild_owner() {
    if (globalThis.__audio_server_instance) globalThis.__audio_server_instance.__rebuild();
  }
}

ClassDB.register_class(AudioEffect, {
  name: 'AudioEffect',
  base: 'Resource',
  category: 'Audio',
  icon: 'audio_effect',
  abstract: true,
  properties: [
    { name: 'enabled', type: 'bool', default: true },
    { name: 'effect_name', type: 'String', default: '' },
  ],
  brief: 'Efecto de audio aplicable a un bus.',
});

/** Genera un impulso sintético para la reverberación por convolución. */
function create_impulse(ctx, roomSize, damping) {
  const duration = clamp(0.2 + roomSize * 3.0, 0.1, 6.0);
  const length = Math.max(1, Math.floor(ctx.sampleRate * duration));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  const decay = clamp(1.0 - damping * 0.85, 0.05, 1.0);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      const t = i / length;
      // Ruido con caída exponencial; el damping oscurece la cola.
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 1 + decay * 6) * (1 - damping * t * 0.5);
    }
  }
  return buffer;
}

export class AudioEffectReverb extends AudioEffect {
  constructor() {
    super();
    this.resource_name = 'AudioEffectReverb';
    this.room_size = 0.8;
    this.damping = 0.5;
    this.spread = 1.0;
    this.hipass = 0.0;
    this.dry = 1.0;
    this.wet = 0.0;
    this.predelay_msec = 150.0;
    this.predelay_feedback = 0.7;
  }

  set_room_size(v) { this.room_size = clamp(+v || 0, 0, 1); this.__refresh_impulse(); }
  get_room_size() { return this.room_size; }
  set_damping(v) { this.damping = clamp(+v || 0, 0, 1); this.__refresh_impulse(); }
  get_damping() { return this.damping; }
  set_dry(v) { this.dry = clamp(+v || 0, 0, 1); this.__apply(); }
  get_dry() { return this.dry; }
  set_wet(v) { this.wet = clamp(+v || 0, 0, 1); this.__apply(); }
  get_wet() { return this.wet; }
  set_predelay_msec(v) { this.predelay_msec = Math.max(0, +v || 0); this.__apply(); }
  get_predelay_msec() { return this.predelay_msec; }
  set_hipass(v) { this.hipass = clamp(+v || 0, 0, 1); this.__apply(); }
  get_hipass() { return this.hipass; }

  __create(ctx) {
    this.__ctx = ctx;
    const input = ctx.createGain();
    const output = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const predelay = ctx.createDelay(1.0);
    const conv = ctx.createConvolver();
    try { conv.buffer = create_impulse(ctx, this.room_size, this.damping); } catch (e) { conv.buffer = null; }
    input.connect(dry); dry.connect(output);
    input.connect(predelay); predelay.connect(conv); conv.connect(wet); wet.connect(output);
    this.__pair = { input, output, dry, wet, predelay, conv };
    this.__apply();
    return this.__pair;
  }

  __refresh_impulse() {
    if (!this.__pair || !this.__ctx) return;
    try { this.__pair.conv.buffer = create_impulse(this.__ctx, this.room_size, this.damping); }
    catch (e) { /* sin contexto válido */ }
  }

  __apply() {
    const p = this.__pair;
    if (!p || !this.__ctx) return;
    const t = this.__ctx.currentTime;
    p.dry.gain.setTargetAtTime(this.dry, t, 0.01);
    p.wet.gain.setTargetAtTime(this.wet, t, 0.01);
    p.predelay.delayTime.setTargetAtTime(clamp(this.predelay_msec / 1000, 0, 1), t, 0.01);
  }
}

ClassDB.register_class(AudioEffectReverb, {
  name: 'AudioEffectReverb',
  base: 'AudioEffect',
  category: 'Audio',
  icon: 'audio_effect_reverb',
  properties: [
    { name: 'room_size', type: 'float', default: 0.8 },
    { name: 'damping', type: 'float', default: 0.5 },
    { name: 'spread', type: 'float', default: 1.0 },
    { name: 'hipass', type: 'float', default: 0.0 },
    { name: 'dry', type: 'float', default: 1.0 },
    { name: 'wet', type: 'float', default: 0.0 },
    { name: 'predelay_msec', type: 'float', default: 150.0 },
    { name: 'predelay_feedback', type: 'float', default: 0.7 },
  ],
  brief: 'Reverberación por convolución con impulso sintético.',
});

export class AudioEffectCompressor extends AudioEffect {
  constructor() {
    super();
    this.resource_name = 'AudioEffectCompressor';
    this.threshold = 0.0;
    this.ratio = 4.0;
    this.gain = 0.0;
    this.attack_us = 20.0;
    this.release_ms = 250.0;
    this.mix = 1.0;
    this.sidechain = '';
  }

  set_threshold(v) { this.threshold = +v || 0; this.__apply(); }
  get_threshold() { return this.threshold; }
  set_ratio(v) { this.ratio = Math.max(1, +v || 1); this.__apply(); }
  get_ratio() { return this.ratio; }
  set_gain(v) { this.gain = +v || 0; this.__apply(); }
  get_gain() { return this.gain; }
  set_attack_us(v) { this.attack_us = Math.max(0, +v || 0); this.__apply(); }
  get_attack_us() { return this.attack_us; }
  set_release_ms(v) { this.release_ms = Math.max(0, +v || 0); this.__apply(); }
  get_release_ms() { return this.release_ms; }
  set_mix(v) { this.mix = clamp(+v || 0, 0, 1); this.__apply(); }
  get_mix() { return this.mix; }

  __create(ctx) {
    this.__ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    const makeup = ctx.createGain();
    const input = ctx.createGain();
    const output = ctx.createGain();
    input.connect(comp); comp.connect(makeup); makeup.connect(output);
    this.__pair = { input, output, comp, makeup };
    this.__apply();
    return this.__pair;
  }

  __apply() {
    const p = this.__pair;
    if (!p) return;
    p.comp.threshold.value = clamp(this.threshold, -100, 0);
    p.comp.ratio.value = clamp(this.ratio, 1, 20);
    p.comp.knee.value = 6;
    p.comp.attack.value = clamp(this.attack_us / 1e6, 0.0001, 1);
    p.comp.release.value = clamp(this.release_ms / 1000, 0.01, 1);
    p.makeup.gain.value = db_to_linear(this.gain) * this.mix;
  }
}

ClassDB.register_class(AudioEffectCompressor, {
  name: 'AudioEffectCompressor',
  base: 'AudioEffect',
  category: 'Audio',
  icon: 'audio_effect_compressor',
  properties: [
    { name: 'threshold', type: 'float', default: 0.0 },
    { name: 'ratio', type: 'float', default: 4.0 },
    { name: 'gain', type: 'float', default: 0.0 },
    { name: 'attack_us', type: 'float', default: 20.0 },
    { name: 'release_ms', type: 'float', default: 250.0 },
    { name: 'mix', type: 'float', default: 1.0 },
    { name: 'sidechain', type: 'String', default: '' },
  ],
  brief: 'Compresor dinámico (DynamicsCompressorNode).',
});

export class AudioEffectEQ extends AudioEffect {
  constructor() {
    super();
    this.resource_name = 'AudioEffectEQ';
    this.__bands = new Array(EQ_BAND_FREQUENCIES.length).fill(0);
  }

  get_band_count() { return EQ_BAND_FREQUENCIES.length; }
  set_band_gain_db(band, volume_db) {
    band |= 0;
    if (band < 0 || band >= this.__bands.length) return;
    this.__bands[band] = clamp(+volume_db || 0, -60, 24);
    this.__apply();
  }
  get_band_gain_db(band) { return this.__bands[band | 0] ?? 0; }

  __create(ctx) {
    this.__ctx = ctx;
    const input = ctx.createGain();
    const output = ctx.createGain();
    const filters = [];
    let prev = input;
    for (const f of EQ_BAND_FREQUENCIES) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'peaking';
      filter.frequency.value = f;
      filter.Q.value = 1.0;
      prev.connect(filter);
      prev = filter;
      filters.push(filter);
    }
    prev.connect(output);
    this.__pair = { input, output, filters };
    this.__apply();
    return this.__pair;
  }

  __apply() {
    const p = this.__pair;
    if (!p) return;
    for (let i = 0; i < p.filters.length; i++) p.filters[i].gain.value = this.__bands[i] || 0;
  }
}

ClassDB.register_class(AudioEffectEQ, {
  name: 'AudioEffectEQ',
  base: 'AudioEffect',
  category: 'Audio',
  icon: 'audio_effect_eq',
  properties: [],
  brief: 'Ecualizador de 10 bandas.',
});

export class AudioEffectLimiter extends AudioEffect {
  constructor() {
    super();
    this.resource_name = 'AudioEffectLimiter';
    this.ceiling_db = -0.1;
    this.threshold_db = -0.1;
    this.soft_clip_db = 2.0;
    this.soft_clip_ratio = 10.0;
  }
  set_ceiling_db(v) { this.ceiling_db = clamp(+v || 0, -24, 0); this.__apply(); }
  get_ceiling_db() { return this.ceiling_db; }
  set_threshold_db(v) { this.threshold_db = clamp(+v || 0, -24, 0); this.__apply(); }
  get_threshold_db() { return this.threshold_db; }
  set_soft_clip_db(v) { this.soft_clip_db = +v || 0; this.__apply(); }
  get_soft_clip_db() { return this.soft_clip_db; }
  set_soft_clip_ratio(v) { this.soft_clip_ratio = Math.max(1, +v || 1); this.__apply(); }
  get_soft_clip_ratio() { return this.soft_clip_ratio; }

  __create(ctx) {
    this.__ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    const input = ctx.createGain();
    const output = ctx.createGain();
    input.connect(comp); comp.connect(output);
    this.__pair = { input, output, comp };
    this.__apply();
    return this.__pair;
  }

  __apply() {
    const p = this.__pair;
    if (!p) return;
    // Un limitador se aproxima con un compresor de ratio alto y knee 0.
    p.comp.threshold.value = clamp(this.threshold_db, -60, 0);
    p.comp.knee.value = 0;
    p.comp.ratio.value = 20;
    p.comp.attack.value = 0.001;
    p.comp.release.value = 0.05;
  }
}

ClassDB.register_class(AudioEffectLimiter, {
  name: 'AudioEffectLimiter',
  base: 'AudioEffect',
  category: 'Audio',
  icon: 'audio_effect_limiter',
  properties: [
    { name: 'ceiling_db', type: 'float', default: -0.1 },
    { name: 'threshold_db', type: 'float', default: -0.1 },
    { name: 'soft_clip_db', type: 'float', default: 2.0 },
    { name: 'soft_clip_ratio', type: 'float', default: 10.0 },
  ],
  brief: 'Limitador de picos.',
});

export class AudioEffectDelay extends AudioEffect {
  constructor() {
    super();
    this.resource_name = 'AudioEffectDelay';
    this.dry = 1.0;
    this.tap1_active = true;
    this.tap1_delay_ms = 250.0;
    this.tap1_level_db = -6.0;
    this.tap1_pan = 0.2;
    this.tap2_active = false;
    this.tap2_delay_ms = 500.0;
    this.tap2_level_db = -12.0;
    this.tap2_pan = -0.4;
    this.feedback_active = false;
    this.feedback_delay_ms = 500.0;
    this.feedback_level_db = -6.0;
    this.feedback_lowpass = 16000.0;
  }

  set_dry(v) { this.dry = clamp(+v || 0, 0, 1); this.__apply(); }
  get_dry() { return this.dry; }
  set_tap1_delay_ms(v) { this.tap1_delay_ms = Math.max(0, +v || 0); this.__apply(); }
  get_tap1_delay_ms() { return this.tap1_delay_ms; }
  set_tap1_level_db(v) { this.tap1_level_db = +v || 0; this.__apply(); }
  get_tap1_level_db() { return this.tap1_level_db; }
  set_tap2_delay_ms(v) { this.tap2_delay_ms = Math.max(0, +v || 0); this.__apply(); }
  get_tap2_delay_ms() { return this.tap2_delay_ms; }
  set_feedback_delay_ms(v) { this.feedback_delay_ms = Math.max(0, +v || 0); this.__apply(); }
  get_feedback_delay_ms() { return this.feedback_delay_ms; }

  __create(ctx) {
    this.__ctx = ctx;
    const input = ctx.createGain();
    const output = ctx.createGain();
    const dry = ctx.createGain();
    input.connect(dry); dry.connect(output);

    const makeTap = (delayMs, levelDb, pan) => {
      const delay = ctx.createDelay(2.0);
      const level = ctx.createGain();
      delay.delayTime.value = clamp(delayMs / 1000, 0, 2);
      level.gain.value = db_to_linear(levelDb);
      let node = delay;
      let panner = null;
      if (ctx.createStereoPanner) {
        panner = ctx.createStereoPanner();
        panner.pan.value = clamp(pan, -1, 1);
        delay.connect(panner);
        node = panner;
      }
      node.connect(level); level.connect(output);
      input.connect(delay);
      return { delay, level, panner };
    };

    const tap1 = makeTap(this.tap1_delay_ms, this.tap1_level_db, this.tap1_pan);
    const tap2 = makeTap(this.tap2_delay_ms, this.tap2_level_db, this.tap2_pan);

    const fbDelay = ctx.createDelay(2.0);
    const fbGain = ctx.createGain();
    const fbFilter = ctx.createBiquadFilter();
    fbFilter.type = 'lowpass';
    input.connect(fbDelay); fbDelay.connect(fbFilter); fbFilter.connect(fbGain);
    fbGain.connect(fbDelay);
    fbGain.connect(output);

    this.__pair = { input, output, dry, tap1, tap2, fbDelay, fbGain, fbFilter };
    this.__apply();
    return this.__pair;
  }

  __apply() {
    const p = this.__pair;
    if (!p) return;
    p.dry.gain.value = this.dry;
    p.tap1.delay.delayTime.value = clamp(this.tap1_delay_ms / 1000, 0, 2);
    p.tap1.level.gain.value = this.tap1_active ? db_to_linear(this.tap1_level_db) : 0;
    if (p.tap1.panner) p.tap1.panner.pan.value = clamp(this.tap1_pan, -1, 1);
    p.tap2.delay.delayTime.value = clamp(this.tap2_delay_ms / 1000, 0, 2);
    p.tap2.level.gain.value = this.tap2_active ? db_to_linear(this.tap2_level_db) : 0;
    if (p.tap2.panner) p.tap2.panner.pan.value = clamp(this.tap2_pan, -1, 1);
    p.fbDelay.delayTime.value = clamp(this.feedback_delay_ms / 1000, 0, 2);
    p.fbGain.gain.value = this.feedback_active ? db_to_linear(this.feedback_level_db) : 0;
    p.fbFilter.frequency.value = clamp(this.feedback_lowpass, 20, 20000);
  }
}

ClassDB.register_class(AudioEffectDelay, {
  name: 'AudioEffectDelay',
  base: 'AudioEffect',
  category: 'Audio',
  icon: 'audio_effect_delay',
  properties: [
    { name: 'dry', type: 'float', default: 1.0 },
    { name: 'tap1_active', type: 'bool', default: true },
    { name: 'tap1_delay_ms', type: 'float', default: 250.0 },
    { name: 'tap1_level_db', type: 'float', default: -6.0 },
    { name: 'tap1_pan', type: 'float', default: 0.2 },
    { name: 'tap2_active', type: 'bool', default: false },
    { name: 'tap2_delay_ms', type: 'float', default: 500.0 },
    { name: 'tap2_level_db', type: 'float', default: -12.0 },
    { name: 'tap2_pan', type: 'float', default: -0.4 },
    { name: 'feedback_active', type: 'bool', default: false },
    { name: 'feedback_delay_ms', type: 'float', default: 500.0 },
    { name: 'feedback_level_db', type: 'float', default: -6.0 },
    { name: 'feedback_lowpass', type: 'float', default: 16000.0 },
  ],
  brief: 'Eco con dos taps y realimentación opcional.',
});

// ═══════════════════════════════════════════════════════════
// BUS DE AUDIO
// ═══════════════════════════════════════════════════════════
export class AudioBus {
  constructor(name = 'Master', volume_db = 0, send = '') {
    this.name = name;
    this.volume_db = volume_db;
    this.mute = false;
    this.solo = false;
    this.send = send;
    this.bypass_effects = false;
    this.effects = [];
    this.__input = null;
    this.__gain = null;
    this.__tail = null;
  }
}

// ═══════════════════════════════════════════════════════════
// AUDIO SERVER
// ═══════════════════════════════════════════════════════════
export class AudioServerClass extends GObject {
  constructor() {
    super();
    this.__buses = [new AudioBus('Master', 0, '')];
    this.__ctx = null;
    this.__no_context = false;
    this.__context_failed = false;
    this.__paused = false;
    this.__mix_rate = 44100;
    this.__master_volume_db = 0;
    this.__driver = 'Dummy';
    this.__graph = [];       // {input, gain, tail, effect_pairs: []}
    this.__master_gain = null;
    this.__graph_dirty = true;
    this.__tagging = false;
    this.__init_attempted = false;
    globalThis.__audio_server_instance = this;
  }

  // ── Contexto ─────────────────────────────────────────────
  /** Crea el AudioContext si el entorno lo permite (navegador). */
  __ensure_context() {
    if (this.__ctx) return this.__ctx;
    if (this.__no_context) return null;
    const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (typeof Ctor !== 'function') {
      this.__no_context = true;
      return null;
    }
    try {
      this.__ctx = new Ctor({ latencyHint: 'interactive' });
      this.__mix_rate = this.__ctx.sampleRate || this.__mix_rate;
      this.__driver = 'WebAudio';
      if (typeof this.__ctx.addEventListener === 'function') {
        this.__ctx.addEventListener('statechange', () => this.emit_signal('driver_changed', this.__driver));
      }
      this.__build_graph();
    } catch (e) {
      this.__no_context = true;
      this.__context_failed = true;
      push_warning(`AudioServer: no se pudo crear AudioContext (${e.message}); audio silencioso`);
      return null;
    }
    return this.__ctx;
  }

  has_context() { return !!this.__ctx; }
  get_context() { return this.__ensure_context(); }

  __destroy_graph() {
    for (const g of this.__graph) {
      try { g.input.disconnect(); } catch (e) {}
      try { g.gain.disconnect(); } catch (e) {}
      try { g.tail.disconnect(); } catch (e) {}
    }
    for (const bus of this.__buses) for (const e of bus.effects) e.__destroy();
    this.__graph = [];
  }

  /** Construye la cadena de nodos de todos los buses. */
  __build_graph() {
    const ctx = this.__ctx;
    if (!ctx) return;
    this.__destroy_graph();

    this.__master_gain = ctx.createGain();
    this.__master_gain.gain.value = db_to_linear(this.__master_volume_db);
    this.__master_gain.connect(ctx.destination);

    for (const bus of this.__buses) {
      const input = ctx.createGain();
      const gain = ctx.createGain();
      input.connect(gain);
      let tail = gain;
      const effect_pairs = [];
      if (!bus.bypass_effects) {
        for (const effect of bus.effects) {
          if (!effect.enabled) continue;
          let pair = null;
          try { pair = effect.__create(ctx); } catch (e) { pair = null; push_warning(`AudioServer: efecto ${effect.resource_name} falló: ${e.message}`); }
          if (!pair) continue;
          tail.connect(pair.input);
          tail = pair.output;
          effect_pairs.push({ effect, pair });
        }
      }
      this.__graph.push({ input, gain, tail, effect_pairs });
      bus.__input = input;
      bus.__gain = gain;
      bus.__tail = tail;
    }

    // Envíos: cada bus termina en su bus de envío o en el Master.
    for (let i = 0; i < this.__buses.length; i++) {
      const bus = this.__buses[i];
      const g = this.__graph[i];
      let target = this.__master_gain;
      if (i === 0) {
        target = this.__master_gain;
      } else if (bus.send) {
        const idx = this.get_bus_index(bus.send);
        if (idx >= 0 && idx !== i) target = this.__graph[idx].input;
        else if (idx === i) target = this.__master_gain;
      }
      try { g.tail.connect(target); } catch (e) { /* ciclo de envío */ }
    }

    this.__apply_volumes();
    this.__graph_dirty = false;
  }

  __rebuild() {
    this.__graph_dirty = true;
    if (this.__ctx) this.__build_graph();
  }

  /** Recalcula ganancias de bus (volumen, mute y solo). */
  __apply_volumes() {
    if (!this.__ctx) return;
    const anySolo = this.__buses.some(b => b.solo);
    for (let i = 0; i < this.__buses.length; i++) {
      const bus = this.__buses[i];
      const g = this.__graph[i];
      if (!g) continue;
      const audible = !bus.mute && (!anySolo || bus.solo || i === 0);
      g.gain.gain.value = audible ? db_to_linear(bus.volume_db) : 0;
    }
    if (this.__master_gain) this.__master_gain.gain.value = db_to_linear(this.__master_volume_db);
  }

  // ── Buses ────────────────────────────────────────────────
  get_bus_count() { return this.__buses.length; }
  get_bus_name(index) { return this.__buses[index]?.name ?? ''; }
  set_bus_name(index, name) {
    const bus = this.__buses[index];
    if (!bus) return;
    const old = bus.name;
    bus.name = String(name);
    this.emit_signal('bus_renamed', index, old, bus.name);
    this.emit_signal('bus_layout_changed');
  }
  get_bus_index(name) {
    name = String(name ?? '');
    for (let i = 0; i < this.__buses.length; i++) if (this.__buses[i].name === name) return i;
    return -1;
  }

  add_bus(at_position = -1) {
    const name = this.__make_bus_name();
    const bus = new AudioBus(name, 0, '');
    if (at_position < 0 || at_position >= this.__buses.length) this.__buses.push(bus);
    else this.__buses.splice(at_position, 0, bus);
    this.__rebuild();
    this.emit_signal('bus_layout_changed');
    return at_position < 0 ? this.__buses.length - 1 : at_position;
  }

  __make_bus_name() {
    let i = this.__buses.length;
    let name = `Bus ${i}`;
    while (this.get_bus_index(name) >= 0) name = `Bus ${++i}`;
    return name;
  }

  remove_bus(index) {
    if (index <= 0 || index >= this.__buses.length) return false;
    const bus = this.__buses[index];
    for (const e of bus.effects) e.__destroy();
    this.__buses.splice(index, 1);
    this.__rebuild();
    this.emit_signal('bus_layout_changed');
    return true;
  }

  set_bus_volume_db(index, volume_db) {
    const bus = this.__buses[index];
    if (!bus) return;
    bus.volume_db = +volume_db || 0;
    this.__apply_volumes();
  }
  get_bus_volume_db(index) { return this.__buses[index]?.volume_db ?? 0; }

  set_bus_volume_linear(index, linear) {
    this.set_bus_volume_db(index, linear_to_db(Math.max(0, +linear || 0)));
  }
  get_bus_volume_linear(index) { return db_to_linear(this.get_bus_volume_db(index)); }

  set_bus_mute(index, mute) {
    const bus = this.__buses[index];
    if (!bus) return;
    bus.mute = !!mute;
    this.__apply_volumes();
  }
  is_bus_mute(index) { return !!this.__buses[index]?.mute; }

  set_bus_solo(index, solo) {
    const bus = this.__buses[index];
    if (!bus) return;
    bus.solo = !!solo;
    this.__apply_volumes();
  }
  is_bus_solo(index) { return !!this.__buses[index]?.solo; }

  set_bus_send(index, send) {
    const bus = this.__buses[index];
    if (!bus) return;
    bus.send = String(send ?? '');
    this.__rebuild();
  }
  get_bus_send(index) { return this.__buses[index]?.send ?? ''; }

  set_bus_bypass_effects(index, bypass) {
    const bus = this.__buses[index];
    if (!bus) return;
    bus.bypass_effects = !!bypass;
    this.__rebuild();
  }
  is_bus_bypassing_effects(index) { return !!this.__buses[index]?.bypass_effects; }

  /** Entrada WebAudio de un bus (null sin contexto). */
  get_bus_input(bus) {
    const idx = typeof bus === 'number' ? bus : this.get_bus_index(bus);
    if (idx < 0) return null;
    this.__ensure_context();
    return this.__graph[idx]?.input ?? null;
  }

  // ── Efectos de bus ──────────────────────────────────────
  add_bus_effect(bus_idx, effect, at_position = -1) {
    const bus = this.__buses[bus_idx];
    if (!bus || !(effect instanceof AudioEffect)) return -1;
    if (at_position < 0 || at_position >= bus.effects.length) bus.effects.push(effect);
    else bus.effects.splice(at_position, 0, effect);
    effect.__bus_index = bus_idx;
    this.__rebuild();
    return at_position < 0 ? bus.effects.length - 1 : at_position;
  }
  remove_bus_effect(bus_idx, effect_idx) {
    const bus = this.__buses[bus_idx];
    if (!bus) return;
    const e = bus.effects[effect_idx];
    if (!e) return;
    e.__destroy();
    bus.effects.splice(effect_idx, 1);
    this.__rebuild();
  }
  clear_bus_effects(bus_idx) {
    const bus = this.__buses[bus_idx];
    if (!bus) return;
    for (const e of bus.effects) e.__destroy();
    bus.effects = [];
    this.__rebuild();
  }
  get_bus_effect(bus_idx, effect_idx) { return this.__buses[bus_idx]?.effects[effect_idx] ?? null; }
  get_bus_effect_count(bus_idx) { return this.__buses[bus_idx]?.effects.length ?? 0; }
  get_bus_effect_instance(bus_idx, effect_idx, channel = 0) {
    const e = this.__buses[bus_idx]?.effects[effect_idx];
    return e ? { effect: e, channel } : null;
  }

  // ── Volumen maestro / dispositivo ───────────────────────
  set_master_volume_db(db) {
    this.__master_volume_db = +db || 0;
    this.__apply_volumes();
  }
  get_master_volume_db() { return this.__master_volume_db; }
  set_master_volume_linear(v) { this.set_master_volume_db(linear_to_db(Math.max(0, +v || 0))); }
  get_master_volume_linear() { return db_to_linear(this.__master_volume_db); }

  get_mix_rate() { return this.__ctx?.sampleRate ?? this.__mix_rate; }
  set_mix_rate(rate) {
    if (this.__ctx) { push_warning('AudioServer: no se puede cambiar mix_rate con contexto activo'); return; }
    this.__mix_rate = Math.max(8000, +rate || 44100);
  }
  get_output_latency() { return this.__ctx?.baseLatency ?? 0; }
  get_driver_name() { return this.__ctx ? 'WebAudio' : 'Dummy'; }
  get_output_device_list() { return [{ name: 'Predeterminado', id: 'default' }]; }
  get_output_device() { return 'default'; }
  set_output_device(device) { /* WebAudio usa el dispositivo del sistema */ }

  /** Pausa global: suspende el contexto (y los reproductores congelan su reloj). */
  set_pause(paused) {
    this.__paused = !!paused;
    if (this.__ctx) {
      try {
        if (this.__paused) this.__ctx.suspend(); else this.__ctx.resume();
      } catch (e) { /* el navegador puede requerir gesto de usuario */ }
    }
    this.emit_signal('pause_changed', this.__paused);
    return true;
  }
  is_paused() { return this.__paused; }

  set_enable_tagging_used_audio_streams(v) { this.__tagging = !!v; }
  is_tagging_used_audio_streams_enabled() { return this.__tagging; }
  get_time_to_next_mix() { return 0; }
  get_time_since_last_mix() { return 0; }

  // ── Reproducción de buffers (usado por AudioStreamPlayer) ──
  /**
   * Crea una fuente de audio conectada a un bus.
   * @returns {object|null} handle con source, gain, panner y controles
   */
  create_playback(buffer, opts = {}) {
    const ctx = this.__ensure_context();
    if (!ctx || !buffer) return null;
    const busInput = this.get_bus_input(opts.bus ?? 'Master');
    if (!busInput) return null;
    try {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = clamp(opts.pitch ?? 1, 0.01, 4);
      source.loop = !!opts.loop;
      let tail = source;
      let panner = null;
      if (typeof ctx.createStereoPanner === 'function') {
        panner = ctx.createStereoPanner();
        panner.pan.value = clamp(opts.pan ?? 0, -1, 1);
        source.connect(panner);
        tail = panner;
      }
      const gain = ctx.createGain();
      gain.gain.value = db_to_linear(opts.volume_db ?? 0);
      tail.connect(gain);
      gain.connect(busInput);
      const handle = {
        source, gain, panner, ctx,
        started_at: ctx.currentTime,
        offset: Math.max(0, opts.offset ?? 0),
        set_volume_db(db) { gain.gain.value = db_to_linear(db); },
        set_pan(p) { if (panner) panner.pan.value = clamp(p, -1, 1); },
        set_pitch(p) { source.playbackRate.value = clamp(p, 0.01, 4); },
        stop() {
          try { source.stop(); } catch (e) { /* ya parado */ }
          try { source.disconnect(); gain.disconnect(); panner?.disconnect(); } catch (e) {}
        },
        get_position() {
          return this.offset + (ctx.currentTime - this.started_at) * source.playbackRate.value;
        },
      };
      source.onended = () => {
        try { handle.onended?.(); } catch (e) { /* ignorado */ }
      };
      handle.onended = opts.onended;
      source.start(0, clamp(opts.offset ?? 0, 0, Math.max(buffer.duration - 1e-4, 0)));
      return handle;
    } catch (e) {
      push_error(`AudioServer: error creando reproducción: ${e.message}`);
      return null;
    }
  }

  // ── Layout serializable ─────────────────────────────────
  generate_bus_layout() {
    return {
      buses: this.__buses.map(bus => ({
        name: bus.name,
        volume_db: bus.volume_db,
        mute: bus.mute,
        solo: bus.solo,
        send: bus.send,
        bypass_effects: bus.bypass_effects,
        effects: bus.effects.map(e => ({
          type: e.resource_name,
          enabled: e.enabled,
          props: serialize_effect(e),
        })),
      })),
    };
  }
  set_bus_layout(layout) {
    if (!layout || !Array.isArray(layout.buses)) return;
    for (const bus of this.__buses) for (const e of bus.effects) e.__destroy();
    this.__buses = layout.buses.map((b, i) => {
      const bus = new AudioBus(b.name ?? (i === 0 ? 'Master' : `Bus ${i}`), b.volume_db ?? 0, b.send ?? '');
      bus.mute = !!b.mute;
      bus.solo = !!b.solo;
      bus.bypass_effects = !!b.bypass_effects;
      bus.effects = (b.effects || []).map(ed => deserialize_effect(ed)).filter(Boolean);
      return bus;
    });
    if (this.__buses.length === 0) this.__buses = [new AudioBus('Master', 0, '')];
    this.__rebuild();
    this.emit_signal('bus_layout_changed');
  }
  get_bus_layout() { return this.generate_bus_layout(); }

  get_bus_peak_volume_left_db(bus_idx, channel = 0) { return -80; }
  get_bus_peak_volume_right_db(bus_idx, channel = 0) { return -80; }
  lock() {}
  unlock() {}

  to_string() { return `AudioServer(${this.__buses.length} buses, ${this.get_driver_name()})`; }
}

/** Serializa las propiedades numéricas/booleanas de un efecto. */
function serialize_effect(effect) {
  const out = {};
  for (const k of Object.keys(effect)) {
    if (k.startsWith('__') || k === 'resource_name' || k === 'effect_name') continue;
    const v = effect[k];
    if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') out[k] = v;
  }
  if (effect instanceof AudioEffectEQ) out.band_gains = effect.__bands.slice();
  return out;
}

const EFFECT_CLASSES = {
  AudioEffectReverb, AudioEffectCompressor, AudioEffectEQ, AudioEffectLimiter, AudioEffectDelay,
};

/** Reconstruye un efecto desde un layout serializado. */
function deserialize_effect(desc) {
  const Cls = EFFECT_CLASSES[desc?.type];
  if (!Cls) return null;
  const e = new Cls();
  if (desc.enabled !== undefined) e.enabled = !!desc.enabled;
  for (const [k, v] of Object.entries(desc.props || {})) {
    if (k === 'band_gains') continue;
    if (k in e) e[k] = v;
  }
  if (e instanceof AudioEffectEQ && Array.isArray(desc.props?.band_gains)) {
    desc.props.band_gains.forEach((db, i) => e.set_band_gain_db(i, db));
  }
  return e;
}

ClassDB.register_class(AudioServerClass, {
  name: 'AudioServer',
  base: 'Object',
  category: 'Audio',
  icon: 'audio_server',
  properties: [
    { name: 'bus_count', type: 'int', default: 1 },
    { name: 'output_device', type: 'String', default: 'default' },
  ],
  signals: ['bus_layout_changed', 'bus_renamed', 'driver_changed', 'pause_changed'],
  brief: 'Gestor global de buses, efectos y salida de audio.',
});

/** Instancia única (singleton) del servidor de audio. */
export const AudioServer = new AudioServerClass();

// Los efectos avisan al servidor para reconstruir la cadena cuando cambian.
for (const Cls of Object.values(EFFECT_CLASSES)) {
  Cls.prototype.__rebuild_owner = function () {
    if (globalThis.__audio_server_instance) globalThis.__audio_server_instance.__rebuild();
  };
}

ClassDB.register_global('AudioServer', AudioServer);
