/**
 * resource_cache.js — Caché de recursos con conteo de referencias.
 *
 * Cada entrada guarda el recurso, el número de referencias lógicas y el instante del
 * último acceso. ResourceLoader lo usa como caché principal; el editor puede liberar
 * recursos sin referencias con `purge_unused()`.
 *
 * Modos de caché (compatibles con ResourceLoader):
 *   CACHE_MODE_IGNORE     no usa caché
 *   CACHE_MODE_REUSE      reutiliza el recurso cacheado (por defecto)
 *   CACHE_MODE_REPLACE    reemplaza la entrada existente
 */
import { RefCounted } from '../core/object.js';
import { ClassDB } from '../core/class_db.js';
import { normalize_path } from './resource_utils.js';

export const CACHE_MODE_IGNORE = 0;
export const CACHE_MODE_REUSE = 1;
export const CACHE_MODE_REPLACE = 2;
export const CACHE_MODE_IGNORE_DEEP = 3;
export const CACHE_MODE_REPLACE_DEEP = 4;

export class ResourceCache extends RefCounted {
  constructor() {
    super();
    /** @type {Map<string, {resource: any, refs: number, last_access: number, type: string}>} */
    this.__entries = new Map();
    this.__weak = new Map(); // path -> WeakRef (modo débil)
    this.__mode = CACHE_MODE_REUSE;
    this.__hits = 0;
    this.__misses = 0;
  }

  set_mode(mode) { this.__mode = mode; }
  get_mode() { return this.__mode; }

  /** ¿Existe una entrada (fuerte o débil viva)? */
  has(path) {
    const key = normalize_path(path);
    if (this.__entries.has(key)) return true;
    const w = this.__weak.get(key);
    if (w && w.deref()) return true;
    return false;
  }

  /** Devuelve el recurso cacheado o null. */
  get(path) {
    const key = normalize_path(path);
    const entry = this.__entries.get(key);
    if (entry) {
      entry.last_access = now();
      this.__hits++;
      return entry.resource;
    }
    const w = this.__weak.get(key);
    const res = w ? w.deref() : null;
    if (res) { this.__hits++; return res; }
    this.__misses++;
    return null;
  }

  /** Alias de get (nombre de Godot para obtener una referencia cacheada). */
  get_ref(path, type_hint = '') { return this.get(path); }

  /**
   * Guarda un recurso. `weak=true` usa WeakRef para no retenerlo.
   * Devuelve el recurso guardado o null si el modo es IGNORE.
   */
  set(path, resource, weak = false) {
    if (this.__mode === CACHE_MODE_IGNORE || !resource) return resource;
    const key = normalize_path(path || resource.resource_path || '');
    if (!key) return resource;
    if (this.__mode === CACHE_MODE_REUSE && this.has(key)) {
      const existing = this.get(key);
      if (existing) return existing;
    }
    const type = resource.get_class ? resource.get_class() : 'Resource';
    if (weak) {
      this.__weak.set(key, new WeakRef(resource));
      this.__entries.delete(key);
    } else {
      this.__weak.delete(key);
      this.__entries.set(key, { resource, refs: 1, last_access: now(), type });
    }
    if (resource && typeof resource === 'object') resource.resource_path = key;
    return resource;
  }

  /** Incrementa el contador de referencias. */
  add_ref(path) {
    const key = normalize_path(path);
    const entry = this.__entries.get(key);
    if (entry) { entry.refs++; entry.last_access = now(); return entry.refs; }
    return 0;
  }

  /** Decrementa el contador; devuelve el número restante. */
  remove_ref(path) {
    const key = normalize_path(path);
    const entry = this.__entries.get(key);
    if (!entry) return 0;
    entry.refs = Math.max(0, entry.refs - 1);
    entry.last_access = now();
    return entry.refs;
  }

  get_reference_count(path) {
    const entry = this.__entries.get(normalize_path(path));
    return entry ? entry.refs : 0;
  }

  /** Elimina una entrada (fuerte y débil). */
  erase(path) {
    const key = normalize_path(path);
    this.__entries.delete(key);
    this.__weak.delete(key);
  }

  /** Elimina entradas con cero referencias. Devuelve cuántas se liberaron. */
  purge_unused() {
    let n = 0;
    for (const [key, entry] of this.__entries) {
      if (entry.refs <= 0) { this.__entries.delete(key); n++; }
    }
    for (const [key, w] of this.__weak) {
      if (!w.deref()) { this.__weak.delete(key); n++; }
    }
    return n;
  }

  clear() { this.__entries.clear(); this.__weak.clear(); }

  /** Número de recursos cacheados (fuertes + débiles vivos). */
  get_size() {
    let n = this.__entries.size;
    for (const w of this.__weak.values()) if (w.deref()) n++;
    return n;
  }

  get_paths() {
    const out = Array.from(this.__entries.keys());
    for (const [key, w] of this.__weak) if (w.deref()) out.push(key);
    return out;
  }

  get_types() {
    const out = {};
    for (const entry of this.__entries.values()) out[entry.type] = (out[entry.type] || 0) + 1;
    return out;
  }

  /** Carga a través de ResourceLoader y deja el recurso en caché. */
  load(path, type_hint = '') {
    const cached = this.get(path);
    if (cached) return cached;
    const loader = globalThis.__resource_loader;
    if (!loader) return null;
    const res = loader.load(path, type_hint);
    if (res) this.set(path, res);
    return res;
  }

  /** Carga y suma una referencia. */
  load_ref(path, type_hint = '') {
    const res = this.load(path, type_hint);
    if (res) this.add_ref(path);
    return res;
  }

  /** Estadísticas para el panel de depuración del editor. */
  get_stats() {
    return {
      entries: this.get_size(),
      strong: this.__entries.size,
      weak: this.__weak.size,
      hits: this.__hits,
      misses: this.__misses,
      types: this.get_types(),
    };
  }

  /** Serializa un resumen legible (para consola). */
  dump() {
    const lines = [`ResourceCache: ${this.get_size()} recursos (hits=${this.__hits}, misses=${this.__misses})`];
    for (const [key, entry] of this.__entries) lines.push(`  ${key} [${entry.type}] refs=${entry.refs}`);
    return lines.join('\n');
  }
}

function now() {
  return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
}

ClassDB.register_class(ResourceCache, {
  name: 'ResourceCache',
  base: 'RefCounted',
  category: 'Recursos',
  icon: 'cache',
  properties: [],
  brief: 'Caché de recursos con conteo de referencias.',
});

/** Caché global compartida por ResourceLoader. */
export const resource_cache = new ResourceCache();
