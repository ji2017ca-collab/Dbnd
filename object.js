/**
 * object.js — Object: raíz de todos los objetos del motor (equivalente a Object de Godot 4).
 * Implementa señales, propiedades dinámicas, metadatos, notificaciones y conexión de scripts GDScript.
 */
import { ClassDB, convert_value } from './class_db.js';
import { Callable, Signal, Variant, Vector2, Vector3, Color } from './variant.js';

let _nextInstanceId = 1;
export const NOTIFICATION_POSTINITIALIZE = 0;
export const NOTIFICATION_PREDELETE = 1;
export const NOTIFICATION_READY = 13;
export const NOTIFICATION_PROCESS = 17;
export const NOTIFICATION_PHYSICS_PROCESS = 16;
export const NOTIFICATION_ENTER_TREE = 10;
export const NOTIFICATION_EXIT_TREE = 11;
export const NOTIFICATION_DRAW = 30;
export const NOTIFICATION_VISIBILITY_CHANGED = 43;

export class Object {
  constructor() {
    this.__id = _nextInstanceId++;
    this.__signals = new Map();
    this.__meta = new Map();
    this.__script = null;
    this.__script_instance = null;
    this.__script_props = new Map();
    this.__block_signals = false;
    this.__freed = false;
    this.__editor_only = false;
    this.__editor_selected = false;
    this.__tool_script = false;
    this.__last_error = null;
  }

  // ── Identidad ──────────────────────────────────────────────
  get_class() { return this.constructor.__class || this.constructor.name; }
  get_instance_id() { return this.__id; }
  is_class(cls) {
    let c = this.get_class();
    while (c) {
      if (c === cls) return true;
      c = ClassDB.get_parent_class(c);
    }
    // clases GDScript registradas dinámicamente
    if (this.__script?.class_name) {
      let sc = this.__script.class_name;
      while (sc) {
        if (sc === cls) return true;
        sc = this.__script.get_base_class?.(sc) || null;
      }
    }
    return false;
  }
  is_queued_for_deletion() { return !!this.__queued_free; }

  // ── Señales ────────────────────────────────────────────────
  connect(signal, callable, flags = 0) {
    if (typeof callable === 'function') callable = new Callable(this, callable.name);
    if (!(callable instanceof Callable)) throw new Error(`connect(): se esperaba Callable para la señal "${signal}"`);
    const name = String(signal);
    if (!this.__signals.has(name)) this.__signals.set(name, []);
    const list = this.__signals.get(name);
    if (list.some(c => c.callable.object === callable.object && c.callable.method === callable.method)) {
      return 25; // ERR_INVALID_PARAMETER: ya conectada
    }
    list.push({ callable, flags, one_shot: (flags & 4) !== 0 });
    return 0;
  }
  connect_deferred(signal, callable) { queueMicrotask(() => this.connect(signal, callable)); return 0; }
  disconnect(signal, callable) {
    const list = this.__signals.get(String(signal));
    if (!list) return 1;
    const idx = list.findIndex(c => c.callable.object === callable?.object && c.callable.method === callable?.method);
    if (idx < 0) return 2;
    list.splice(idx, 1);
    return 0;
  }
  is_connected(signal, callable) {
    const list = this.__signals.get(String(signal)) || [];
    return list.some(c => c.callable.object === callable?.object && c.callable.method === callable?.method);
  }
  has_connections(signal) { return (this.__signals.get(String(signal)) || []).length > 0; }
  get_signal_connection_list(signal) {
    return (this.__signals.get(String(signal)) || []).map(c => ({ signal: new Signal(this, signal), callable: c.callable, flags: c.flags }));
  }
  get_incoming_connections() { return []; }
  get_signal_list() { return ClassDB.get_signals(this.get_class()).map(name => ({ name, args: [] })); }
  emit_signal(signal, ...args) {
    if (this.__block_signals) return;
    const name = String(signal);
    const list = this.__signals.get(name);
    if (!list || list.length === 0) return;
    for (const conn of list.slice()) {
      try {
        conn.callable.callv(args);
      } catch (err) {
        console.error(`[señal ${this.get_class()}.${name}]`, err);
        if (globalThis.__editor_report_error) globalThis.__editor_report_error(err);
      }
      if (conn.one_shot) this.disconnect(name, conn.callable);
    }
  }
  emit(name, ...args) { this.emit_signal(name, ...args); }
  __emit(name, ...args) { this.emit_signal(name, ...args); }

  // ── Propiedades ────────────────────────────────────────────
  get(name) {
    name = String(name);
    if (this.__script_props && this.__script_props.has(name)) return this.__script_props.get(name);
    if (this.__script_instance?.has_member?.(name)) return this.__script_instance.get_member(name);
    const info = ClassDB.get_property_info(this.get_class(), name);
    if (info && info.get && typeof this[info.get] === 'function') return this[info.get]();
    const v = this[name];
    return v === undefined ? null : v;
  }
  set(name, value) {
    name = String(name);
    if (this.__script_instance?.has_member?.(name)) { this.__script_instance.set_member(name, value); return; }
    const info = ClassDB.get_property_info(this.get_class(), name);
    if (info) value = convert_value(info.type, value);
    if (info && info.set && typeof this[info.set] === 'function') { this[info.set](value); return; }
    this[name] = value;
    if (this.__editor_notify_property) this.__editor_notify_property(name);
  }
  get_property_list() {
    return ClassDB.get_property_list(this.get_class()).map(p => ({ name: p.name, type: p.type, hint: p.hint ?? '', usage: 2 }));
  }
  set_indexed(property_path, value) {
    const parts = String(property_path).split(/[./]/).filter(Boolean);
    let obj = this;
    for (let i = 0; i < parts.length - 1; i++) obj = obj.get(parts[i]);
    obj.set(parts[parts.length - 1], value);
  }
  get_indexed(property_path) {
    const parts = String(property_path).split(/[./]/).filter(Boolean);
    let obj = this;
    for (let i = 0; i < parts.length - 1; i++) obj = obj.get(parts[i]);
    return obj.get(parts[parts.length - 1]);
  }
  property_can_revert(name) { return false; }
  property_get_revert(name) { return null; }

  // ── Metadatos ──────────────────────────────────────────────
  set_meta(name, value) { this.__meta.set(String(name), value); }
  get_meta(name, def = null) { return this.__meta.has(String(name)) ? this.__meta.get(String(name)) : def; }
  has_meta(name) { return this.__meta.has(String(name)); }
  remove_meta(name) { this.__meta.delete(String(name)); }
  get_meta_list() { return Array.from(this.__meta.keys()); }

  // ── Scripts ────────────────────────────────────────────────
  set_script(script) {
    this.__script = script || null;
    if (script && typeof script.create_instance === 'function') {
      try {
        this.__script_instance = script.create_instance(this);
      } catch (e) {
        console.error('Error creando instancia de script', e);
        this.__script_instance = null;
      }
    } else {
      this.__script_instance = null;
    }
  }
  get_script() { return this.__script; }

  // ── Llamadas ───────────────────────────────────────────────
  has_method(method) {
    method = String(method);
    if (typeof this[method] === 'function') return true;
    if (this.__script_instance?.has_method?.(method)) return true;
    if (this.__script?.has_method?.(method)) return true;
    return false;
  }
  callv(method, args = []) {
    method = String(method);
    if (this.__script_instance?.has_method?.(method)) return this.__script_instance.call_method(method, args);
    if (typeof this[method] === 'function') return this[method](...args);
    if (this.__script?.has_method?.(method)) {
      return this.__script.call(this, method, args);
    }
    throw new Error(`Objeto ${this.get_class()} no tiene el método "${method}()"`);
  }
  call(method, ...args) { return this.callv(method, args); }
  call_deferred(method, ...args) {
    queueMicrotask(() => { try { this.callv(method, args); } catch (e) { console.error(e); } });
  }

  // ── Notificaciones y ciclo de vida ─────────────────────────
  notification(what) {
    const handler = this._notification;
    if (typeof handler === 'function' && handler !== Object.prototype._notification) {
      try { handler.call(this, what); } catch (e) { console.error(e); }
    }
    if (this.__script_instance?.has_method?.('_notification')) {
      try { this.__script_instance.call_method('_notification', [what]); } catch (e) { console.error(e); }
    }
  }
  to_string() { return `${this.get_class()} #${this.__id}`; }
  toString() { return this.to_string(); }
  free() {
    if (this.__freed) return;
    this.__freed = true;
    if (this.get_parent) {
      const p = this.get_parent();
      if (p) p.remove_child(this);
    }
    this.notification(NOTIFICATION_PREDELETE);
    if (this.__script_instance?.has_method?.('_exit_tree')) { /* gestionado por el árbol */ }
    this.__signals.clear();
    this.__meta.clear();
  }
  duplicate(deep = false) {
    if (this.get_parent) return this.get_parent().__duplicate_node?.(this, deep);
    return null;
  }

  // ── Utilidades de depuración ───────────────────────────────
  print_tree_pretty() { console.log(this.to_string()); }
}

ClassDB.register_class(Object, {
  name: 'Object',
  base: null,
  category: 'Base',
  icon: 'object',
  properties: [],
  brief: 'Clase base de todos los objetos del motor.',
});

export class RefCounted extends Object {
  constructor() {
    super();
    this.__refcount = 0;
  }
  reference() { this.__refcount++; return true; }
  unreference() { this.__refcount--; return this.__refcount <= 0; }
  get_reference_count() { return this.__refcount; }
}
ClassDB.register_class(RefCounted, {
  name: 'RefCounted',
  base: 'Object',
  category: 'Base',
  icon: 'resource',
  properties: [],
  brief: 'Objeto con conteo de referencias.',
});

export class Resource extends RefCounted {
  constructor() {
    super();
    this.__resource = true;
    this.resource_name = '';
    this.resource_path = '';
    this.resource_local_to_scene = false;
    this.__changed = false;
  }
  duplicate(subresources = false) { return this; }
  take_over_path(path) { this.resource_path = path; }
  emit_changed() { this.__changed = true; this.emit_signal('changed'); }
  get_rid() { return null; }
}
ClassDB.register_class(Resource, {
  name: 'Resource',
  base: 'RefCounted',
  category: 'Recursos',
  icon: 'resource',
  properties: [
    { name: 'resource_name', type: 'String', default: '' },
    { name: 'resource_path', type: 'String', default: '' },
    { name: 'resource_local_to_scene', type: 'bool', default: false },
  ],
  signals: ['changed'],
  brief: 'Recurso base serializable.',
});

// ── Utilidades globales de impresión y errores ─────────────
export function print(...args) {
  const text = args.map(a => Variant.to_str(a)).join('');
  if (globalThis.__gd_print) globalThis.__gd_print(text);
  else console.log(text);
  return text;
}
export function printerr(...args) { return print(...args); }
export function print_rich(...args) { return print(...args); }
export function print_verbose(...args) { if (globalThis.__verbose) return print(...args); }
export function push_error(...args) {
  const text = args.map(a => Variant.to_str(a)).join('');
  if (globalThis.__gd_error) globalThis.__gd_error(text);
  else console.error(text);
}
export function push_warning(...args) {
  const text = args.map(a => Variant.to_str(a)).join('');
  if (globalThis.__gd_warning) globalThis.__gd_warning(text);
  else console.warn(text);
}
export function type_convert(value, type) {
  if (value === null) return null;
  if (typeof type !== 'string') type = type?.get_class?.() || String(type);
  return convert_value(type, value);
}
export function typeof_value(v) { return Variant.type_of(v); }
export function str(...args) { return args.map(a => Variant.to_str(a)).join(''); }
export function bool(v) {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string') return v.length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof Map) return v.size > 0;
  return !!v;
}
export function float(v) { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; }
export function int(v) {
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof Vector2) return Math.trunc(v.x);
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : 0;
}
export function StringName_value(s) { return s; }
