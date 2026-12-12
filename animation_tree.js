/**
 * animation_tree.js — AnimationTree y nodos de animación de Godot 4 (reimplementación web).
 *
 * Un AnimationTree evalúa un árbol de AnimationNode y produce una lista de capas
 * {animación, tiempo, peso} que el AnimationPlayer asociado aplica a los nodos.
 *
 * Incluye:
 *   - AnimationNodeStateMachine + AnimationNodeStateMachinePlayback (travel/start/stop)
 *   - AnimationNodeBlendTree + AnimationNodeBlend2 + AnimationNodeOneShot
 *   - AnimationNodeAnimation (hoja que referencia una animación del reproductor)
 *
 * Limitaciones (documentadas en docs/animation_audio.md): no hay mezcla de huesos
 * (skeleton), ni root motion real, ni pistas de audio del árbol; la mezcla es por
 * propiedades y pesos normalizados.
 */
import { Node } from '../core/node.js';
import { RefCounted, Resource, push_error, push_warning } from '../core/object.js';
import { ClassDB } from '../core/class_db.js';
import { Vector2, NodePath, clamp, posmod, is_equal_approx } from '../core/variant.js';
import { LOOP_NONE, LOOP_LINEAR, LOOP_PINGPONG } from './animation.js';
import { AnimationPlayer } from './animation_player.js';

const EPS = 1e-6;

// Modos de avance de una transición de máquina de estados.
export const STATE_MACHINE_TRANSITION_ENABLED = 0;
export const STATE_MACHINE_TRANSITION_AUTO = 1;
export const STATE_MACHINE_TRANSITION_DISABLED = 2;

// Modos de mezcla al viajar entre estados.
export const STATE_MACHINE_SWITCH_IMMEDIATE = 0;
export const STATE_MACHINE_SWITCH_SYNC = 1;
export const STATE_MACHINE_SWITCH_AT_END = 2;

// ═══════════════════════════════════════════════════════════
// ANIMATION NODE (base)
// ═══════════════════════════════════════════════════════════
export class AnimationNode extends Resource {
  constructor() {
    super();
    this.resource_name = 'AnimationNode';
    this.filter_enabled = false;
    this.filter_path = new NodePath();
    this.__inputs = [];
  }

  add_input(name) {
    if (this.__inputs.some(i => i.name === name)) return false;
    this.__inputs.push({ name: String(name), node: null });
    return true;
  }
  remove_input(index) {
    if (index < 0 || index >= this.__inputs.length) return;
    this.__inputs.splice(index, 1);
  }
  get_input_count() { return this.__inputs.length; }
  get_input_name(index) { return this.__inputs[index]?.name ?? ''; }
  set_input_name(index, name) { if (this.__inputs[index]) this.__inputs[index].name = String(name); }
  get_input_index(name) { return this.__inputs.findIndex(i => i.name === String(name)); }

  /** Conecta un nodo como entrada (usado por BlendTree y por el cargador). */
  set_input_node(index, node) {
    if (index < 0 || index >= this.__inputs.length) return;
    this.__inputs[index].node = node || null;
  }
  get_input_node(index) { return this.__inputs[index]?.node ?? null; }

  /** Evalúa una entrada y devuelve sus capas. */
  __eval_input(index, tree) {
    const n = this.__inputs[index]?.node;
    if (!n) return [];
    return n.__evaluate(tree) || [];
  }

  /** Devuelve [{name, weight}] — sobrescrito por cada tipo. */
  __evaluate(tree) { return []; }

  // Parámetros genéricos "parameters/..." (nivel básico)
  set_parameter(path, value) {
    const parts = String(path).split('/').filter(Boolean);
    let node = this;
    for (let i = 0; i < parts.length - 1; i++) {
      const nxt = node.get_input_node?.(node.get_input_index?.(parts[i]) ?? -1);
      if (!nxt) { node[parts[i]] = value; return; }
      node = nxt;
    }
    const last = parts[parts.length - 1] || String(path);
    node[last] = value;
  }
  get_parameter(path) {
    const parts = String(path).split('/').filter(Boolean);
    let node = this;
    for (let i = 0; i < parts.length - 1; i++) {
      const nxt = node.get_input_node?.(node.get_input_index?.(parts[i]) ?? -1);
      if (!nxt) return node[parts[i]] ?? null;
      node = nxt;
    }
    return node[parts[parts.length - 1]] ?? null;
  }
}

ClassDB.register_class(AnimationNode, {
  name: 'AnimationNode',
  base: 'Resource',
  category: 'Animación',
  icon: 'animation_node',
  abstract: true,
  properties: [
    { name: 'filter_enabled', type: 'bool', default: false },
    { name: 'filter_path', type: 'NodePath', default: () => new NodePath() },
  ],
  brief: 'Nodo base del árbol de animación.',
});

// ═══════════════════════════════════════════════════════════
// ANIMATION NODE ANIMATION (hoja)
// ═══════════════════════════════════════════════════════════
export class AnimationNodeAnimation extends AnimationNode {
  constructor() {
    super();
    this.resource_name = 'AnimationNodeAnimation';
    this.animation = '';
    this.play_mode = 0;
  }
  set_animation(name) { this.animation = String(name ?? ''); }
  get_animation() { return this.animation; }
  __evaluate(tree) {
    if (!this.animation) return [];
    return [{ name: this.animation, weight: 1 }];
  }
}

ClassDB.register_class(AnimationNodeAnimation, {
  name: 'AnimationNodeAnimation',
  base: 'AnimationNode',
  category: 'Animación',
  icon: 'animation_node_animation',
  properties: [
    { name: 'animation', type: 'String', default: '' },
    { name: 'play_mode', type: 'int', default: 0 },
  ],
  brief: 'Hoja del árbol que reproduce una animación concreta.',
});

// ═══════════════════════════════════════════════════════════
// ANIMATION NODE BLEND2
// ═══════════════════════════════════════════════════════════
export class AnimationNodeBlend2 extends AnimationNode {
  constructor() {
    super();
    this.resource_name = 'AnimationNodeBlend2';
    this.blend_amount = 0.0;
    this.add_input('in0');
    this.add_input('in1');
    this.filter_enabled = true;
  }
  set_blend_amount(v) { this.blend_amount = clamp(+v || 0, 0, 1); }
  get_blend_amount() { return this.blend_amount; }
  __evaluate(tree) {
    const b = clamp(this.blend_amount, 0, 1);
    const out = [];
    if (b < 1) for (const l of this.__eval_input(0, tree)) out.push({ ...l, weight: l.weight * (1 - b) });
    if (b > 0) for (const l of this.__eval_input(1, tree)) out.push({ ...l, weight: l.weight * b });
    return out;
  }
}

ClassDB.register_class(AnimationNodeBlend2, {
  name: 'AnimationNodeBlend2',
  base: 'AnimationNode',
  category: 'Animación',
  icon: 'animation_node_blend2',
  properties: [
    { name: 'blend_amount', type: 'float', default: 0.0, hint: '0..1' },
  ],
  brief: 'Mezcla lineal entre dos animaciones de entrada.',
});

// ═══════════════════════════════════════════════════════════
// ANIMATION NODE ONE SHOT
// ═══════════════════════════════════════════════════════════
export class AnimationNodeOneShot extends AnimationNode {
  constructor() {
    super();
    this.resource_name = 'AnimationNodeOneShot';
    this.fadein_time = 0.0;
    this.fadeout_time = 0.0;
    this.fadein_curve = 0;
    this.fadeout_curve = 0;
    this.break_loop_at_end = false;
    this.add_input('in0');
    this.add_input('in1');
    this.__active = false;
    this.__elapsed = 0;
    this.__fade = 0;
    this.__length = 0;
  }

  /** Dispara la reproducción única (equivalente a poner "request" a true). */
  request() {
    this.__active = true;
    this.__elapsed = 0;
    this.__fade = 0;
    this.__length = 0;
  }
  is_playing() { return this.__active; }
  set_request(v) { if (v) this.request(); else this.__active = false; }
  get_request() { return this.__active; }

  __evaluate(tree) {
    if (!this.__active) return this.__eval_input(1, tree);
    const dt = tree?.__last_dt ?? 0;
    this.__elapsed += dt;
    const base = this.__eval_input(0, tree);
    // Longitud = máximo de las animaciones de la entrada 0
    let length = 0;
    for (const l of base) {
      const a = tree?.get_animation?.(l.name);
      if (a) length = Math.max(length, a.length);
    }
    this.__length = length;
    if (length > 0 && this.__elapsed >= length) {
      this.__active = false;
      return this.__eval_input(1, tree);
    }
    const out = [];
    const wIn = this.fadein_time > 0 ? clamp(this.__elapsed / this.fadein_time, 0, 1) : 1;
    for (const l of base) out.push({ ...l, weight: l.weight * wIn });
    return out;
  }
}

ClassDB.register_class(AnimationNodeOneShot, {
  name: 'AnimationNodeOneShot',
  base: 'AnimationNode',
  category: 'Animación',
  icon: 'animation_node_one_shot',
  properties: [
    { name: 'fadein_time', type: 'float', default: 0.0 },
    { name: 'fadeout_time', type: 'float', default: 0.0 },
    { name: 'fadein_curve', type: 'float', default: 0 },
    { name: 'fadeout_curve', type: 'float', default: 0 },
    { name: 'break_loop_at_end', type: 'bool', default: false },
  ],
  brief: 'Reproduce una entrada una sola vez y vuelve a la otra.',
});

// ═══════════════════════════════════════════════════════════
// ANIMATION NODE OUTPUT (nodo interno del BlendTree)
// ═══════════════════════════════════════════════════════════
export class AnimationNodeOutput extends AnimationNode {
  constructor() {
    super();
    this.resource_name = 'AnimationNodeOutput';
    this.add_input('in');
  }
  __evaluate(tree) { return this.__eval_input(0, tree); }
}

ClassDB.register_class(AnimationNodeOutput, {
  name: 'AnimationNodeOutput',
  base: 'AnimationNode',
  category: 'Animación',
  icon: 'animation_node_output',
  abstract: true,
  properties: [],
  brief: 'Salida del BlendTree.',
});

// ═══════════════════════════════════════════════════════════
// ANIMATION NODE BLEND TREE
// ═══════════════════════════════════════════════════════════
export class AnimationNodeBlendTree extends AnimationNode {
  constructor() {
    super();
    this.resource_name = 'AnimationNodeBlendTree';
    this.__nodes = new Map();
    this.__positions = new Map();
    this.__connections = []; // {from_node, from_port, to_node, to_port}
    const output = new AnimationNodeOutput();
    this.__nodes.set('output', output);
    this.__positions.set('output', new Vector2(300, 0));
  }

  add_node(name, node, position = new Vector2()) {
    name = String(name ?? '');
    if (!name || this.__nodes.has(name)) return false;
    this.__nodes.set(name, node);
    this.__positions.set(name, position instanceof Vector2 ? position.clone() : new Vector2());
    return true;
  }
  remove_node(name) {
    name = String(name ?? '');
    if (name === 'output') return;
    this.__nodes.delete(name);
    this.__positions.delete(name);
    this.__connections = this.__connections.filter(c => c.from_node !== name && c.to_node !== name);
  }
  has_node(name) { return this.__nodes.has(String(name ?? '')); }
  get_node(name) { return this.__nodes.get(String(name ?? '')) || null; }
  rename_node(name, new_name) {
    if (!this.__nodes.has(name) || this.__nodes.has(new_name) || name === 'output') return;
    this.__nodes.set(new_name, this.__nodes.get(name));
    this.__nodes.delete(name);
    this.__positions.set(new_name, this.__positions.get(name));
    this.__positions.delete(name);
    for (const c of this.__connections) {
      if (c.from_node === name) c.from_node = new_name;
      if (c.to_node === name) c.to_node = new_name;
    }
  }
  get_node_list() { return Array.from(this.__nodes.keys()); }
  get_node_position(name) { return this.__positions.get(String(name ?? ''))?.clone() ?? new Vector2(); }
  set_node_position(name, position) { this.__positions.set(String(name ?? ''), position.clone()); }

  connect_nodes(from_node, from_port, to_node, to_port) {
    if (!this.__nodes.has(from_node) || !this.__nodes.has(to_node)) return false;
    this.__connections = this.__connections.filter(c => !(c.to_node === to_node && c.to_port === to_port));
    this.__connections.push({ from_node, from_port: from_port | 0, to_node, to_port: to_port | 0 });
    this.__rebuild_inputs(to_node);
    return true;
  }
  disconnect_nodes(from_node, from_port, to_node, to_port) {
    const before = this.__connections.length;
    this.__connections = this.__connections.filter(c => !(c.from_node === from_node && c.from_port === from_port && c.to_node === to_node && c.to_port === to_port));
    this.__rebuild_inputs(to_node);
    return this.__connections.length !== before;
  }
  get_connection_count() { return this.__connections.length; }
  get_connection_list() { return this.__connections.map(c => ({ ...c })); }

  __rebuild_inputs(to_node) {
    const node = this.__nodes.get(to_node);
    if (!node) return;
    for (const c of this.__connections) {
      if (c.to_node !== to_node) continue;
      node.set_input_node(c.to_port, this.__nodes.get(c.from_node));
    }
  }

  /** Evalúa desde el nodo "output" (o desde `name`). */
  __evaluate(tree, name = 'output') {
    const node = this.__nodes.get(name);
    if (!node) return [];
    if (name === 'output') {
      // Reconstruimos las entradas por si el grafo se cargó desde .tscn.
      for (const c of this.__connections) {
        const to = this.__nodes.get(c.to_node);
        if (to) to.set_input_node(c.to_port, this.__nodes.get(c.from_node));
      }
    }
    return node.__evaluate(tree) || [];
  }
}

ClassDB.register_class(AnimationNodeBlendTree, {
  name: 'AnimationNodeBlendTree',
  base: 'AnimationNode',
  category: 'Animación',
  icon: 'animation_node_blend_tree',
  properties: [],
  brief: 'Grafo de nodos de mezcla con salida única.',
});

// ═══════════════════════════════════════════════════════════
// MÁQUINA DE ESTADOS
// ═══════════════════════════════════════════════════════════
export class AnimationNodeStateMachine extends AnimationNode {
  constructor() {
    super();
    this.resource_name = 'AnimationNodeStateMachine';
    this.states = new Map(); // nombre -> {node, position}
    this.transitions = [];   // ver add_transition
    this.start_node = '';
    this.end_node = '';
    this.allow_transition_to_self = false;
    this.reset_ends_on_start = false;
    this.state_machine_type = 0;
    this.__playback = null;
  }

  add_node(name, node, position = new Vector2()) {
    name = String(name ?? '');
    if (!name || this.states.has(name)) return false;
    this.states.set(name, { node, position: position instanceof Vector2 ? position.clone() : new Vector2() });
    if (!this.start_node) this.start_node = name;
    return true;
  }
  remove_node(name) {
    name = String(name ?? '');
    this.states.delete(name);
    this.transitions = this.transitions.filter(t => t.from !== name && t.to !== name);
    if (this.start_node === name) this.start_node = this.states.keys().next().value || '';
  }
  has_node(name) { return this.states.has(String(name ?? '')); }
  get_node(name) { return this.states.get(String(name ?? ''))?.node ?? null; }
  get_node_list() { return Array.from(this.states.keys()); }
  rename_node(name, new_name) {
    if (!this.states.has(name) || this.states.has(new_name)) return;
    this.states.set(new_name, this.states.get(name));
    this.states.delete(name);
    for (const t of this.transitions) {
      if (t.from === name) t.from = new_name;
      if (t.to === name) t.to = new_name;
    }
    if (this.start_node === name) this.start_node = new_name;
    if (this.end_node === name) this.end_node = new_name;
  }
  get_node_position(name) { return this.states.get(String(name ?? ''))?.position?.clone() ?? new Vector2(); }
  set_node_position(name, position) {
    const s = this.states.get(String(name ?? ''));
    if (s) s.position = position.clone();
  }

  add_transition(from, to, transition) {
    if (!this.states.has(from) || !this.states.has(to)) return false;
    const t = {
      from, to,
      advance_mode: transition?.advance_mode ?? STATE_MACHINE_TRANSITION_ENABLED,
      advance_condition: transition?.advance_condition ?? '',
      advance_expression: transition?.advance_expression ?? '',
      xfade_time: Math.max(0, transition?.xfade_time ?? 0),
      priority: transition?.priority ?? 0,
      switch_mode: transition?.switch_mode ?? STATE_MACHINE_SWITCH_IMMEDIATE,
      reset: transition?.reset ?? true,
    };
    this.transitions.push(t);
    return true;
  }
  remove_transition(from, to) {
    const n = this.transitions.length;
    this.transitions = this.transitions.filter(t => !(t.from === from && t.to === to));
    return this.transitions.length !== n;
  }
  has_transition(from, to) { return !!this.__find_transition(from, to); }
  __find_transition(from, to) {
    // Prioridad: mayor priority gana entre varias transiciones posibles.
    let best = null;
    for (const t of this.transitions) {
      if (t.from !== from || t.to !== to) continue;
      if (t.advance_mode === STATE_MACHINE_TRANSITION_DISABLED) continue;
      if (!best || t.priority > best.priority) best = t;
    }
    return best;
  }
  get_transition_count() { return this.transitions.length; }
  get_transition_from(idx) { return this.transitions[idx]?.from ?? ''; }
  get_transition_to(idx) { return this.transitions[idx]?.to ?? ''; }
  set_transition_xfade_time(idx, time) { if (this.transitions[idx]) this.transitions[idx].xfade_time = Math.max(0, +time || 0); }
  get_transition_xfade_time(idx) { return this.transitions[idx]?.xfade_time ?? 0; }
  set_transition_priority(idx, priority) { if (this.transitions[idx]) this.transitions[idx].priority = priority | 0; }
  get_transition_priority(idx) { return this.transitions[idx]?.priority ?? 0; }
  set_transition_advance_mode(idx, mode) { if (this.transitions[idx]) this.transitions[idx].advance_mode = mode | 0; }
  get_transition_advance_mode(idx) { return this.transitions[idx]?.advance_mode ?? 0; }
  set_start_node(name) { if (this.states.has(name)) this.start_node = name; }
  get_start_node() { return this.start_node; }
  set_end_node(name) { if (this.states.has(name)) this.end_node = name; }
  get_end_node() { return this.end_node; }

  /** Ruta más corta de estados mediante BFS sobre las transiciones habilitadas. */
  __find_path(from, to) {
    if (from === to) return [from];
    const prev = new Map([[from, null]]);
    const queue = [from];
    while (queue.length) {
      const cur = queue.shift();
      for (const t of this.transitions) {
        if (t.from !== cur || t.advance_mode === STATE_MACHINE_TRANSITION_DISABLED) continue;
        if (prev.has(t.to)) continue;
        prev.set(t.to, cur);
        if (t.to === to) {
          const path = [to];
          let n = cur;
          while (n !== null) { path.unshift(n); n = prev.get(n); }
          return path;
        }
        queue.push(t.to);
      }
    }
    return [];
  }

  get_playback() {
    if (!this.__playback) this.__playback = new AnimationNodeStateMachinePlayback(this);
    return this.__playback;
  }
  set_playback(p) { this.__playback = p; }

  __evaluate(tree) {
    if (!this.__playback) this.__playback = new AnimationNodeStateMachinePlayback(this);
    return this.__playback.__evaluate(tree);
  }
}

ClassDB.register_class(AnimationNodeStateMachine, {
  name: 'AnimationNodeStateMachine',
  base: 'AnimationNode',
  category: 'Animación',
  icon: 'animation_node_state_machine',
  properties: [
    { name: 'allow_transition_to_self', type: 'bool', default: false },
    { name: 'reset_ends_on_start', type: 'bool', default: false },
  ],
  brief: 'Máquina de estados de animaciones con transiciones.',
});

// ═══════════════════════════════════════════════════════════
// PLAYBACK DE LA MÁQUINA DE ESTADOS
// ═══════════════════════════════════════════════════════════
export class AnimationNodeStateMachinePlayback extends RefCounted {
  constructor(stateMachine = null) {
    super();
    this.__sm = stateMachine;
    this.__current = stateMachine?.start_node || '';
    this.__playing = false;
    this.__position = 0;
    this.__transition = null; // {from, to, elapsed, duration, from_position}
    this.__path = [];
    this.__travel_target = '';
  }

  set_state_machine(sm) { this.__sm = sm; }

  /**
   * Viaja al estado indicado siguiendo el camino más corto de transiciones.
   * @param {string} to_node estado destino
   * @param {boolean} reset_on_teleport reinicia el estado actual si no hay camino
   */
  travel(to_node, reset_on_teleport = true) {
    const sm = this.__sm;
    if (!sm) return;
    to_node = String(to_node ?? '');
    if (!sm.states.has(to_node)) {
      push_error(`StateMachinePlayback.travel(): no existe el estado "${to_node}"`);
      return;
    }
    if (!this.__current) { this.start(to_node); return; }
    if (!sm.allow_transition_to_self && to_node === this.__current && !this.__transition) return;

    const path = sm.__find_path(this.__current, to_node);
    if (path.length === 0) {
      if (reset_on_teleport) {
        push_warning(`StateMachinePlayback: sin camino "${this.__current}" -> "${to_node}", teletransporte`);
        this.__current = to_node;
        this.__position = 0;
        this.__transition = null;
        this.emit_signal('state_changed', to_node);
      }
      return;
    }
    this.__path = path.slice(1);
    this.__travel_target = to_node;
    if (!this.__playing) this.__playing = true;
    this.__begin_transition(this.__path.shift());
  }

  /** Comienza la máquina (opcionalmente en un estado concreto). */
  start(node = '') {
    const sm = this.__sm;
    node = String(node ?? '');
    if (node && sm && !sm.states.has(node)) {
      push_error(`StateMachinePlayback.start(): no existe el estado "${node}"`);
      return;
    }
    if (node) this.__current = node;
    else if (!this.__current && sm) this.__current = sm.start_node;
    this.__playing = true;
    this.__position = 0;
    this.__transition = null;
    this.__path = [];
    if (sm?.reset_ends_on_start && sm.end_node && this.__current === sm.end_node) this.__current = sm.start_node;
    this.emit_signal('state_changed', this.__current);
  }

  stop() {
    this.__playing = false;
    this.__transition = null;
    this.__path = [];
    this.__travel_target = '';
  }

  is_playing() { return this.__playing; }
  get_current_node() { return this.__current; }
  get_current_play_position() { return this.__position; }
  get_travel_path() { return this.__path.slice(); }
  get_blend_left() { return this.__transition ? Math.max(0, this.__transition.duration - this.__transition.elapsed) : 0; }
  is_state_playing(state = '') { return this.__current === state && this.__playing && !this.__transition; }

  /** Avanza hacia el siguiente estado del camino (útil con transiciones manuales). */
  next() {
    if (!this.__sm) return;
    if (this.__transition) { this.__arrive(this.__transition.to); return; }
    const auto = this.__sm.transitions.find(t => t.from === this.__current && t.advance_mode === STATE_MACHINE_TRANSITION_AUTO);
    if (auto) this.__begin_transition(auto.to);
  }

  __begin_transition(next) {
    const sm = this.__sm;
    if (!sm || !next) return;
    const t = sm.__find_transition(this.__current, next);
    const duration = t ? t.xfade_time : 0;
    this.__transition = {
      from: this.__current,
      to: next,
      elapsed: 0,
      duration,
      from_position: this.__position,
    };
    if (duration <= 0) this.__arrive(next);
  }

  __arrive(name) {
    this.__current = name;
    this.__position = 0;
    this.__transition = null;
    this.emit_signal('state_changed', name);
    if (this.__path.length) {
      const nxt = this.__path.shift();
      this.__begin_transition(nxt);
    } else {
      this.__travel_target = '';
    }
  }

  /** Avance por frame: tiempos y transiciones automáticas. */
  __update(dt, tree) {
    if (!this.__playing || !this.__sm) return;
    this.__position += dt;
    if (this.__transition) {
      this.__transition.elapsed += dt;
      if (this.__transition.elapsed >= this.__transition.duration) this.__arrive(this.__transition.to);
      return;
    }
    // Transición automática (advance_mode AUTO) si existe.
    const auto = this.__sm.transitions.find(t => t.from === this.__current && t.advance_mode === STATE_MACHINE_TRANSITION_AUTO);
    if (auto) { this.__begin_transition(auto.to); return; }
    // Fin de la animación del estado: si hay transición automática o fin de máquina.
    const layers = this.__state_layers(this.__current);
    let length = 0, loop = false;
    for (const l of layers) {
      const a = tree?.get_animation?.(l.name);
      if (!a) continue;
      length = Math.max(length, a.length);
      loop = loop || a.loop_mode !== LOOP_NONE;
    }
    if (length > 0 && !loop && this.__position >= length) {
      const nextAuto = this.__sm.transitions.find(t => t.from === this.__current && t.advance_mode === STATE_MACHINE_TRANSITION_AUTO);
      if (nextAuto) this.__begin_transition(nextAuto.to);
      else if (this.__sm.end_node) this.__current = this.__sm.end_node;
    }
  }

  __state_layers(name) {
    const st = this.__sm?.states.get(name);
    if (!st || !st.node) return [];
    return st.node.__evaluate(this.__tree || {}) || [];
  }

  /** Devuelve las capas con sus tiempos para aplicar este frame. */
  __evaluate(tree) {
    this.__tree = tree;
    if (!this.__playing) return [];
    const out = [];
    const pos = this.__position;
    if (this.__transition) {
      const tr = this.__transition;
      const w = tr.duration > 0 ? clamp(tr.elapsed / tr.duration, 0, 1) : 1;
      const fromTime = tr.from_position + tr.elapsed;
      for (const l of this.__state_layers(tr.from)) out.push({ ...l, weight: l.weight * (1 - w), time: fromTime, prev_time: tr.from_position });
      for (const l of this.__state_layers(tr.to)) out.push({ ...l, weight: l.weight * w, time: pos, prev_time: 0 });
    } else {
      for (const l of this.__state_layers(this.__current)) out.push({ ...l, weight: l.weight, time: pos, prev_time: Math.max(0, pos - (tree?.__last_dt ?? 0)) });
    }
    return out;
  }
}

ClassDB.register_class(AnimationNodeStateMachinePlayback, {
  name: 'AnimationNodeStateMachinePlayback',
  base: 'RefCounted',
  category: 'Animación',
  icon: 'animation_node_state_machine_playback',
  properties: [],
  signals: ['state_changed', 'state_started', 'travel_path_changed'],
  brief: 'Control de reproducción de una máquina de estados.',
});

// ═══════════════════════════════════════════════════════════
// ANIMATION TREE
// ═══════════════════════════════════════════════════════════
export class AnimationTree extends Node {
  constructor() {
    super('AnimationTree');
    this.tree_root = null;
    this.anim_player = new NodePath('..');
    this.active = true;
    this.callback_mode_process = 0; // 0 idle, 1 physics, 2 manual
    this.audio_max_polyphony = 32;
    this.root_motion_track = new NodePath();
    this.advance_expression_base_node = new NodePath('.');
    this.__player = null;
    this.__last_dt = 0;
    this.__clocks = new Map(); // animación -> tiempo local
    this.__prev_clocks = new Map();
    this.__time = 0;
  }

  // ── Propiedades ──────────────────────────────────────────
  set_tree_root(node) {
    this.tree_root = node || null;
    this.__clocks.clear();
    this.emit_signal('tree_changed');
  }
  get_tree_root() { return this.tree_root; }
  set_anim_player(path) { this.anim_player = path instanceof NodePath ? path : new NodePath(path); this.__player = null; }
  get_anim_player() { return this.anim_player; }
  set_active(v) {
    this.active = !!v;
    const p = this.__get_player();
    if (p) p.__set_tree_driven(this.active);
  }
  is_active() { return this.active; }
  set_callback_mode_process(mode) { this.callback_mode_process = mode | 0; }
  get_callback_mode_process() { return this.callback_mode_process; }
  set_audio_max_polyphony(n) { this.audio_max_polyphony = Math.max(1, n | 0); }
  get_audio_max_polyphony() { return this.audio_max_polyphony; }

  /** Reproductor asociado (resuelto por anim_player). */
  get_animation_player() { return this.__get_player(); }

  /** Playback de la máquina de estados raíz (si tree_root es una de ellas). */
  get_playback() {
    if (this.tree_root instanceof AnimationNodeStateMachine) return this.tree_root.get_playback();
    return null;
  }

  // Interceptamos las rutas mágicas "parameters/playback" que usan los scripts.
  get(name) {
    if (name === 'playback' || name === 'parameters/playback') return this.get_playback();
    return super.get(name);
  }
  set(name, value) {
    if (name === 'playback') return;
    super.set(name, value);
  }
  set_parameter(path, value) {
    const p = String(path).replace(/^parameters\//, '');
    if (p === 'playback') return;
    if (this.tree_root) this.tree_root.set_parameter(p, value);
  }
  get_parameter(path) {
    const p = String(path).replace(/^parameters\//, '');
    if (p === 'playback') return this.get_playback();
    return this.tree_root ? this.tree_root.get_parameter(p) : null;
  }

  /** Longitud de una animación del reproductor asociado. */
  get_animation(name) {
    const p = this.__get_player();
    return p ? p.get_animation(name) : null;
  }

  // ── Ciclo de vida ────────────────────────────────────────
  __maybe_ready() {
    super.__maybe_ready();
    if (!this.__ready) return;
    const p = this.__get_player();
    if (p) p.__set_tree_driven(this.active);
  }
  __exit_tree() {
    const p = this.__get_player();
    if (p) p.__set_tree_driven(false);
    super.__exit_tree();
  }

  __get_player() {
    if (this.__player && !this.__player.__freed) return this.__player;
    const raw = this.anim_player instanceof NodePath ? this.anim_player.path : String(this.anim_player ?? '..');
    let node = null;
    try { node = this.get_node_or_null(raw); } catch (e) { node = null; }
    if (!node) node = this.get_parent() instanceof AnimationPlayer ? this.get_parent() : null;
    this.__player = node instanceof AnimationPlayer ? node : null;
    if (!this.__player && node) push_warning(`AnimationTree: "${node.name}" no es un AnimationPlayer`);
    return this.__player;
  }

  // ── Proceso ──────────────────────────────────────────────
  __process(dt) {
    super.__process(dt);
    if (this.callback_mode_process === 0) this.__update(dt);
  }
  __physics_process(dt) {
    super.__physics_process(dt);
    if (this.callback_mode_process === 1) this.__update(dt);
  }
  /** Avance manual (callback_mode_process = 2). */
  advance(dt) { this.__update(+dt || 0); }

  __update(dt) {
    if (!this.active || !this.tree_root) return;
    const player = this.__get_player();
    if (!player) return;
    const speed = player.speed_scale ?? 1;
    const sdt = dt * speed;
    this.__last_dt = sdt;
    this.__time += sdt;

    // 1) Actualizar máquinas de estado / one-shots
    const playback = this.get_playback();
    if (playback) playback.__update(sdt, this);

    // 2) Evaluar el árbol -> capas {name, weight, time?}
    const raw = this.tree_root.__evaluate(this) || [];
    const layers = [];
    this.__prev_clocks.clear();
    for (const [k, v] of this.__clocks) this.__prev_clocks.set(k, v);

    for (const l of raw) {
      if (!l || !l.name || !(l.weight > 0)) continue;
      const anim = player.get_animation(l.name);
      if (!anim) continue;
      let time = l.time;
      let prevTime = l.prev_time;
      if (time === undefined) {
        const prev = this.__clocks.get(l.name) ?? 0;
        prevTime = prev;
        time = this.__advance_clock(anim, prev, sdt);
        this.__clocks.set(l.name, time);
      }
      layers.push({ anim, name: l.name, time, prev_time: prevTime, weight: l.weight });
    }

    player.__set_tree_driven(true);
    if (layers.length) player.__apply_tree_layers(layers, sdt);
  }

  /** Reloj local por animación: aplica bucle y clamp según loop_mode. */
  __advance_clock(anim, prev, dt) {
    const len = Math.max(anim.length, EPS);
    let t = prev + dt;
    if (anim.loop_mode === LOOP_LINEAR) return posmod(t, len);
    if (anim.loop_mode === LOOP_PINGPONG) {
      t = Math.abs(t);
      const cycle = t % (len * 2);
      return cycle <= len ? cycle : len * 2 - cycle;
    }
    return clamp(t, 0, len);
  }

  to_string() {
    return `AnimationTree(${this.tree_root?.resource_name || 'sin raíz'}, ${this.active ? 'activo' : 'inactivo'})`;
  }
}

ClassDB.register_class(AnimationTree, {
  name: 'AnimationTree',
  base: 'Node',
  category: 'Animación',
  icon: 'animation_tree',
  properties: [
    { name: 'tree_root', type: 'Resource', default: null },
    { name: 'anim_player', type: 'NodePath', default: () => new NodePath('..') },
    { name: 'active', type: 'bool', default: true },
    { name: 'callback_mode_process', type: 'int', default: 0 },
    { name: 'audio_max_polyphony', type: 'int', default: 32 },
    { name: 'root_motion_track', type: 'NodePath', default: () => new NodePath() },
    { name: 'advance_expression_base_node', type: 'NodePath', default: () => new NodePath('.') },
  ],
  signals: ['animation_player_changed', 'tree_changed'],
  brief: 'Árbol de mezcla y máquinas de estados que controla un AnimationPlayer.',
});
