/**
 * scene_tree.js — SceneTree: bucle principal, grupos, temporizadores y tweens.
 * Reproduce el ciclo de vida de Godot 4 (process/physics_process a 60 Hz fijos).
 */
import { Object, print, push_error } from './object.js';
import { ClassDB } from './class_db.js';
import { Node, Window } from './node.js';
import { Signal, Callable, Variant, Vector2 } from './variant.js';

let _timerId = 1;

export class SceneTreeTimer extends Object {
  constructor(time, process_always = true, process_in_physics = false, ignore_time_scale = false) {
    super();
    this.time_left = time;
    this.process_always = process_always;
    this.process_in_physics = process_in_physics;
    this.ignore_time_scale = ignore_time_scale;
    this.__id = _timerId++;
  }
  set_time_left(t) { this.time_left = t; }
  __tick(dt) {
    this.time_left -= dt;
    if (this.time_left <= 0) {
      this.emit_signal('timeout');
      return true;
    }
    return false;
  }
}
ClassDB.register_class(SceneTreeTimer, {
  name: 'SceneTreeTimer',
  base: 'Object',
  category: 'Base',
  icon: 'timer',
  properties: [{ name: 'time_left', type: 'float', default: 0 }],
  signals: ['timeout'],
  brief: 'Temporizador de un solo disparo.',
});

export class Tween extends Object {
  constructor(tree) {
    super();
    this.__tree = tree;
    this.__tweens = [];
    this.__loop = 0;
    this.__loops_done = 0;
    this.__parallel = false;
    this.__pause_mode = 0;
    this.__running = true;
    this.__valid = true;
    this.__total = 0;
    this.__finished = false;
    this.__default_trans = 0;
    this.__default_ease = 0;
  }
  tween_property(object, property, final_val, duration) {
    const tw = {
      object, property, from: undefined, to: final_val, duration,
      elapsed: 0, trans: this.__default_trans, ease: this.__default_ease,
      parallel: this.__parallel, delay: 0, started: false,
    };
    if (object && property) {
      try { tw.from = object.get(property); } catch (e) { tw.from = null; }
    }
    this.__tweens.push(tw);
    this.__parallel = false;
    return this;
  }
  tween_method(method, from, to, duration) {
    const tw = { method, from, to, duration, elapsed: 0, trans: this.__default_trans, ease: this.__default_ease, parallel: this.__parallel, delay: 0, started: false };
    this.__tweens.push(tw);
    this.__parallel = false;
    return this;
  }
  tween_interval(time) {
    this.__tweens.push({ interval: time, elapsed: 0, parallel: this.__parallel, started: false });
    this.__parallel = false;
    return this;
  }
  tween_callback(callback) {
    this.__tweens.push({ callback, elapsed: 0, parallel: this.__parallel, started: false, duration: 0 });
    this.__parallel = false;
    return this;
  }
  set_trans(trans) { this.__default_trans = trans; return this; }
  set_ease(ease) { this.__default_ease = ease; return this; }
  set_parallel(parallel = true) { this.__parallel = parallel; return this; }
  set_loops(loops = 0) { this.__loop = loops; return this; }
  set_pause_mode(mode) { this.__pause_mode = mode; return this; }
  set_process_mode(mode) { this.__pause_mode = mode; return this; }
  set_speed_scale(scale) { return this; }
  set_ignore_time_scale(v) { return this; }
  is_running() { return this.__running; }
  is_valid() { return this.__valid; }
  is_finished() { return this.__finished; }
  play() { this.__running = true; return this; }
  pause() { this.__running = false; return this; }
  stop() { this.__running = false; this.__valid = false; this.__finished = true; return this; }
  kill() { this.__valid = false; this.__finished = true; return this; }
  custom_step(delta) { return this.__step(delta); }
  parallel() { this.__parallel = true; return this; }
  chain() { this.__parallel = false; return this; }
  get_total_elapsed_time() { return this.__tweens.reduce((a, t) => a + (t.duration || t.interval || 0), 0); }
  __step(dt) {
    if (!this.__running || !this.__valid) return false;
    let allDone = true;
    for (const tw of this.__tweens) {
      if (tw.delay && tw.delay > 0) { tw.delay -= dt; allDone = false; continue; }
      if (!tw.parallel && allDone === false && tw.started) continue;
      if (!tw.started) {
        tw.started = true;
        if (tw.object && tw.property && tw.from === undefined) {
          try { tw.from = tw.object.get(tw.property); } catch (e) {}
        }
      }
      if (tw.interval !== undefined) {
        tw.elapsed += dt;
        if (tw.elapsed < tw.interval) { allDone = false; continue; }
        continue;
      }
      if (tw.callback) {
        if (!tw.done) { tw.done = true; try { tw.callback(); } catch (e) { push_error(e.message); } }
        continue;
      }
      tw.elapsed += dt;
      const t = Math.min(1, tw.duration > 0 ? tw.elapsed / tw.duration : 1);
      const e = ease_value(t, tw.ease);
      try {
        if (tw.object) {
          const from = tw.from;
          if (from && typeof from.lerp === 'function') tw.object.set(tw.property, from.lerp(tw.to, e));
          else if (typeof from === 'number' && typeof tw.to === 'number') tw.object.set(tw.property, from + (tw.to - from) * e);
          else if (typeof from === 'boolean') tw.object.set(tw.property, t >= 1 ? tw.to : from);
          else tw.object.set(tw.property, t >= 1 ? tw.to : from);
        } else if (tw.method) {
          tw.method.call(undefined, from_lerp(tw.from, tw.to, e));
        }
      } catch (err) { push_error(err.message); }
      if (t < 1) allDone = false;
    }
    if (allDone) {
      this.__loops_done++;
      if (this.__loop === 0 || this.__loops_done < this.__loop) {
        for (const tw of this.__tweens) { tw.elapsed = 0; tw.started = false; tw.done = false; }
        return false;
      }
      this.__running = false;
      this.__finished = true;
      this.emit_signal('finished');
      this.emit_signal('loop_finished', this.__loops_done);
      return true;
    }
    return false;
  }
}
ClassDB.register_class(Tween, {
  name: 'Tween',
  base: 'Object',
  category: 'Animación',
  icon: 'tween',
  properties: [],
  signals: ['finished', 'loop_finished', 'step_finished'],
  brief: 'Interpolación programática de propiedades.',
});

function from_lerp(a, b, t) {
  if (typeof a === 'number' && typeof b === 'number') return a + (b - a) * t;
  if (a && typeof a.lerp === 'function') return a.lerp(b, t);
  return t >= 1 ? b : a;
}
function ease_value(t, ease) {
  switch (ease) {
    case 1: return t * t;
    case 2: return t * t * t;
    case 3: return Math.pow(t, 4);
    case 4: return 1 - Math.pow(1 - t, 2);
    case 5: return 1 - Math.pow(1 - t, 3);
    case 6: return 1 - Math.pow(1 - t, 4);
    case 7: return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    case 8: return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    case 9: return Math.sin(t * Math.PI / 2);
    case 10: return 1 - Math.cos(t * Math.PI / 2);
    case 11: return -(Math.cos(Math.PI * t) - 1) / 2;
    case 12: { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); }
    case 13: return t === 0 ? 0 : t === 1 ? 1 : t < 0.5 ? Math.pow(2, 20 * t - 10) / 2 : (2 - Math.pow(2, -20 * t + 10)) / 2;
    case 14: return 1 - Math.pow(1 - t, 5);
    default: return t;
  }
}

export const TWEEN_TRANS_LINEAR = 0;
export const TWEEN_TRANS_SINE = 1;
export const TWEEN_TRANS_QUINT = 2;
export const TWEEN_TRANS_QUART = 3;
export const TWEEN_TRANS_QUAD = 4;
export const TWEEN_TRANS_EXPO = 5;
export const TWEEN_TRANS_ELASTIC = 6;
export const TWEEN_TRANS_CUBIC = 7;
export const TWEEN_TRANS_CIRC = 8;
export const TWEEN_TRANS_BOUNCE = 9;
export const TWEEN_TRANS_BACK = 10;
export const TWEEN_TRANS_SPRING = 11;

export class SceneTree extends Object {
  constructor() {
    super();
    this.root = new Window();
    this.root.name = 'root';
    this.root.__tree = this;
    this.root.__entered = true;
    this.root.__ready = true;
    this.paused = false;
    this.auto_accept_quit = true;
    this.quit_on_go_back = true;
    this.debug_collisions_hint = false;
    this.debug_navigation_hint = false;
    this.multiplayer_poll = true;
    this.current_scene = null;
    this.__groups = new Map();
    this.__nodes = new Set();
    this.__deletion_queue = [];
    this.__redraw_queue = new Set();
    this.__timers = [];
    this.__tweens = [];
    this.__process_time = 0;
    this.__physics_time = 0;
    this.__physics_frame = 0;
    this.__process_frame = 0;
    this.__delta = 0;
    this.__physics_delta = 1 / 60;
    this.__accumulator = 0;
    this.__max_physics_steps = 8;
    this.__fps = 60;
    this.__fps_frames = 0;
    this.__fps_time = 0;
    this.__editor = null;
    this.__input_handled = false;
    this.__sort_queue = new Set();
    this.__paused_by_editor = false;
    this.__quit = false;
    this.__time_scale = 1;
    this.__root_ready = true;
    this.__node_added_queue = [];
    this.__autoloads = new Map();
  }

  // ── Registro de nodos ──────────────────────────────────────
  __register_node(node) {
    this.__nodes.add(node);
    for (const g of node.__groups) {
      if (!this.__groups.has(g)) this.__groups.set(g, new Set());
      this.__groups.get(g).add(node);
    }
    this.__node_added_queue.push(node);
  }
  __unregister_node(node) {
    this.__nodes.delete(node);
    for (const set of this.__groups.values()) set.delete(node);
    this.emit_signal('node_removed', node);
  }
  __queue_redraw(item) { this.__redraw_queue.add(item); }
  __queue_sort(node) { this.__sort_queue.add(node); }

  // ── Bucle principal ────────────────────────────────────────
  process(delta) {
    const scaled = delta * this.__time_scale;
    this.__delta = scaled;
    this.__process_time += scaled;
    this.__process_frame++;
    this.__input_handled = false;
    this.emit_signal('process_frame');

    // 1) procesamiento de nodos
    for (const node of Array.from(this.__nodes)) {
      if (node.__freed || node.__queued_free) continue;
      if (node.__process_input) continue;
      try { node.__process(scaled); } catch (e) { this.__report(e, node); }
    }
    for (const node of Array.from(this.__nodes)) {
      if (node.__freed) continue;
      if (node.__script_instance?.has_method?.('_process')) {
        // ya se llamó vía __process
      }
    }

    // 2) temporizadores
    for (let i = this.__timers.length - 1; i >= 0; i--) {
      const t = this.__timers[i];
      const dt = t.ignore_time_scale ? delta : scaled;
      if (t.__tick(dt)) {
        this.__timers.splice(i, 1);
      }
    }

    // 3) tweens
    for (let i = this.__tweens.length - 1; i >= 0; i--) {
      const tw = this.__tweens[i];
      if (tw.__step(scaled)) this.__tweens.splice(i, 1);
    }

    // 4) física a paso fijo
    this.__accumulator = Math.min(this.__accumulator + scaled, this.__physics_delta * this.__max_physics_steps);
    let steps = 0;
    while (this.__accumulator >= this.__physics_delta && steps++ < this.__max_physics_steps) {
      this.physics_process(this.__physics_delta);
      this.__accumulator -= this.__physics_delta;
    }

    // 5) limpieza de nodos eliminados
    this.__flush_deletions();

    // 6) FPS
    this.__fps_frames++;
    this.__fps_time += delta;
    if (this.__fps_time >= 0.5) {
      this.__fps = this.__fps_frames / this.__fps_time;
      this.__fps_frames = 0;
      this.__fps_time = 0;
    }
    this.__node_added_queue.length = 0;
  }

  physics_process(delta) {
    this.__physics_time += delta;
    this.__physics_frame++;
    this.emit_signal('physics_frame');
    for (const node of Array.from(this.__nodes)) {
      if (node.__freed || node.__queued_free) continue;
      try { node.__physics_process(delta); } catch (e) { this.__report(e, node); }
    }
  }

  __report(err, node) {
    console.error(err);
    if (globalThis.__editor_report_error) globalThis.__editor_report_error(err, node);
  }

  __flush_deletions() {
    if (this.__deletion_queue.length === 0) return;
    const list = this.__deletion_queue;
    this.__deletion_queue = [];
    for (const n of list) {
      if (!n.__freed) {
        try { n.free(); } catch (e) { console.error(e); }
      }
    }
  }

  // ── Consultas ──────────────────────────────────────────────
  get_nodes_in_group(group) { return Array.from(this.__groups.get(String(group)) || []); }
  get_first_node_in_group(group) { return this.get_nodes_in_group(group)[0] || null; }
  get_node_count() { return this.__nodes.size; }
  has_group(name) { return this.__groups.has(String(name)); }
  get_process_delta_time() { return this.__delta; }
  get_physics_process_delta_time() { return this.__physics_delta; }
  get_frame() { return this.__process_frame; }
  get_physics_frames() { return this.__physics_frame; }
  get_time() { return this.__process_time; }
  get_fps() { return this.__fps; }
  is_paused() { return this.paused; }
  set_pause(paused) {
    this.paused = !!paused;
    this.emit_signal('paused');
    for (const n of this.__nodes) n.notification(1);
  }
  call_group(group, method, ...args) {
    for (const n of this.get_nodes_in_group(group)) {
      try { n.callv(method, args); } catch (e) { this.__report(e, n); }
    }
  }
  call_group_flags(flags, group, method, ...args) { this.call_group(group, method, ...args); }
  set_group(group, property, value) { for (const n of this.get_nodes_in_group(group)) n.set(property, value); }
  set_group_flags(flags, group, property, value) { this.set_group(group, property, value); }
  notify_group(group, notification) { for (const n of this.get_nodes_in_group(group)) n.notification(notification); }
  notify_group_flags(flags, group, notification) { this.notify_group(group, notification); }
  create_timer(time_sec, process_always = true, process_in_physics = false, ignore_time_scale = false) {
    const t = new SceneTreeTimer(time_sec, process_always, process_in_physics, ignore_time_scale);
    this.__timers.push(t);
    return t;
  }
  create_tween() {
    const t = new Tween(this);
    this.__tweens.push(t);
    return t;
  }
  get_processed_tweens() { return this.__tweens.slice(); }
  quit(exit_code = 0) { this.__quit = true; this.emit_signal('quit_requested'); }
  get_quit_requested() { return this.__quit; }
  set_auto_accept_quit(v) { this.auto_accept_quit = v; }
  reload_current_scene() { if (this.current_scene) this.change_scene_to_file(this.current_scene.scene_file_path); }
  change_scene_to_file(path) {
    const loader = globalThis.__resource_loader;
    if (!loader) return 1;
    try {
      const packed = loader.load(path);
      if (!packed || !packed.instantiate) return 1;
      this.change_scene_to_packed(packed);
      return 0;
    } catch (e) { console.error(e); return 1; }
  }
  change_scene_to_packed(packed) {
    if (this.current_scene) {
      this.root.remove_child(this.current_scene);
      this.current_scene.free();
      this.current_scene = null;
    }
    const scene = packed.instantiate();
    scene.scene_file_path = packed.resource_path || '';
    this.root.add_child(scene);
    scene.__owner = scene;
    scene.__set_owner_recursive?.(scene);
    this.current_scene = scene;
    scene.__enter_tree(this);
    return 0;
  }
  unload_current_scene() {
    if (this.current_scene) { this.current_scene.queue_free(); this.current_scene = null; }
  }

  // ── Entrada ────────────────────────────────────────────────
  __dispatch_input(event, viewport = null) {
    this.__input_handled = false;
    const nodes = Array.from(this.__nodes);
    // _input en orden inverso de profundidad (primero los hijos)
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (!n.__process_input && !n.__script_instance?.has_method?.('_input')) continue;
      if (n.__script_instance?.has_method?.('_input')) {
        try { n.__script_instance.call_method('_input', [event]); } catch (e) { this.__report(e, n); }
      }
      if (this.__input_handled) return true;
    }
    // GUI / Control
    if (globalThis.__gui_dispatch_input) {
      if (globalThis.__gui_dispatch_input(event)) return true;
    }
    // _unhandled_input
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (n.__script_instance?.has_method?.('_unhandled_input')) {
        try { n.__script_instance.call_method('_unhandled_input', [event]); } catch (e) { this.__report(e, n); }
      }
      if (this.__input_handled) return true;
    }
    return false;
  }
  set_input_as_handled() { this.__input_handled = true; }
  is_input_handled() { return this.__input_handled; }
  get_viewport_rect() { return this.root.get_visible_rect(); }
  get_mouse_position() { return this.root.get_mouse_position(); }
}

ClassDB.register_class(SceneTree, {
  name: 'SceneTree',
  base: 'Object',
  category: 'Base',
  icon: 'tree',
  properties: [
    { name: 'paused', type: 'bool', default: false },
    { name: 'auto_accept_quit', type: 'bool', default: true },
    { name: 'quit_on_go_back', type: 'bool', default: true },
    { name: 'debug_collisions_hint', type: 'bool', default: false },
    { name: 'debug_navigation_hint', type: 'bool', default: false },
  ],
  signals: ['process_frame', 'physics_frame', 'node_added', 'node_removed', 'tree_changed', 'quit_requested', 'paused'],
  brief: 'Contenedor del árbol de escena y bucle del juego.',
});
