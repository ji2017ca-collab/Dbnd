/**
 * config_file.js — ConfigFile: archivo INI con valores Variant, usado por project.godot.
 *
 * Formato compatible con Godot 4:
 *
 *   ; comentario
 *   config_version=5
 *
 *   [application]
 *   config/name="Mi proyecto"
 *   run/main_scene="res://main.tscn"
 *   config/features=PackedStringArray("4.4", "GL Compatibility")
 *
 *   [display]
 *   window/size/viewport_width=1152
 *
 * Los valores se parsean con el mismo analizador Variant que las escenas, por lo que se
 * admiten vectores, colores, arrays, diccionarios y `Object(...)` (mapas de entrada).
 */
import { RefCounted, push_error } from '../core/object.js';
import { ClassDB } from '../core/class_db.js';
import { Variant } from '../core/variant.js';
import { read_text_sync, read_file_async, to_text, write_file_sync, write_file_async, file_exists } from './resource_utils.js';
import { parse_variant, format_variant } from './tscn.js';

export class ConfigFile extends RefCounted {
  constructor() {
    super();
    /** @type {Map<string, Map<string, any>>} */
    this.__sections = new Map();
    this.__header_comments = [];
    this.__path = '';
  }

  // ── Carga ─────────────────────────────────────────────────
  /** Carga desde disco (síncrono si el proveedor lo permite). Devuelve 0 o código de error. */
  load(path) {
    try {
      const text = read_text_sync(path);
      if (text === null) { push_error(`ConfigFile: no se pudo leer "${path}"`); return 19; }
      this.__path = path;
      return this.parse(text);
    } catch (e) {
      push_error(`ConfigFile.load("${path}"): ${e.message}`);
      return 31;
    }
  }

  /** Variante asíncrona de load (para proveedores basados en promesas). */
  async load_async(path) {
    const data = await read_file_async(path);
    if (data === null) { push_error(`ConfigFile: no se pudo leer "${path}"`); return 19; }
    this.__path = path;
    return this.parse(to_text(data));
  }

  exists(path) { return file_exists(path); }

  /** Parsea texto INI. Devuelve 0 o un código de error. */
  parse(text) {
    this.__sections = new Map();
    this.__header_comments = [];
    let current = null;
    const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
    for (let i = 0; i < lines.length; i++) {
      let line = lines[i];
      const trimmed = line.trim();
      if (trimmed === '') continue;
      if (trimmed.startsWith(';') || trimmed.startsWith('#')) {
        if (!current && this.__header_comments.length < 20) this.__header_comments.push(trimmed);
        continue;
      }
      if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        const name = trimmed.slice(1, -1).trim();
        current = this.__sections.get(name);
        if (!current) { current = new Map(); this.__sections.set(name, current); }
        continue;
      }
      const eq = find_equals(trimmed);
      if (eq < 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let valueText = trimmed.slice(eq + 1).trim();
      // Valores multilínea (arrays/diccionarios largos)
      while (!balanced(valueText) && i + 1 < lines.length) {
        i++;
        valueText += '\n' + lines[i];
      }
      let value;
      try { value = parse_variant(valueText); } catch (e) { value = valueText; }
      if (!current) { current = new Map(); this.__sections.set('', current); }
      current.set(key, value);
    }
    return 0;
  }

  /** Devuelve el texto INI del archivo. */
  encode() {
    const out = [];
    for (const c of this.__header_comments) out.push(c);
    if (this.__header_comments.length) out.push('');
    for (const [section, values] of this.__sections) {
      if (section !== '') out.push(`[${section}]`);
      const keys = Array.from(values.keys()).sort();
      for (const key of keys) out.push(`${key}=${format_variant(values.get(key))}`);
      out.push('');
    }
    // Elimina la última línea vacía duplicada pero conserva un salto final
    while (out.length > 1 && out[out.length - 1] === '' && out[out.length - 2] === '') out.pop();
    return out.join('\n').replace(/\n+$/, '\n');
  }

  /** Guarda el archivo (síncrono si el proveedor lo permite). */
  save(path = this.__path) {
    if (!path) { push_error('ConfigFile.save(): falta la ruta'); return 1; }
    try {
      write_file_sync(path, this.encode());
      this.__path = path;
      return 0;
    } catch (e) {
      push_error(`ConfigFile.save("${path}"): ${e.message}`);
      return 1;
    }
  }

  async save_async(path = this.__path) {
    if (!path) return 1;
    await write_file_async(path, this.encode());
    this.__path = path;
    return 0;
  }

  get_path() { return this.__path; }

  // ── Consulta ──────────────────────────────────────────────
  has_section(section) { return this.__sections.has(String(section)); }
  has_section_key(section, key) {
    const s = this.__sections.get(String(section));
    return !!s && s.has(String(key));
  }
  get_sections() { return Array.from(this.__sections.keys()); }
  get_section_keys(section) {
    const s = this.__sections.get(String(section));
    return s ? Array.from(s.keys()).sort() : [];
  }

  get_value(section, key, def = null) {
    const s = this.__sections.get(String(section));
    if (!s) return def;
    return s.has(String(key)) ? s.get(String(key)) : def;
  }

  set_value(section, key, value) {
    const sec = String(section);
    let s = this.__sections.get(sec);
    if (!s) { s = new Map(); this.__sections.set(sec, s); }
    s.set(String(key), value);
  }

  erase_section(section) { this.__sections.delete(String(section)); }
  erase_section_key(section, key) {
    const s = this.__sections.get(String(section));
    if (s) s.delete(String(key));
  }

  /** Lista de pares [sección, clave, valor] (equivalente a get_property_list). */
  get_property_list() {
    const out = [];
    for (const [section, values] of this.__sections) {
      for (const [key, value] of values) out.push({ section, key, value });
    }
    return out;
  }

  /** Diccionario plano `{ "sección/clave": valor }`. */
  to_dictionary() {
    const out = {};
    for (const [section, values] of this.__sections) {
      for (const [key, value] of values) out[section ? `${section}/${key}` : key] = Variant.to_plain(value);
    }
    return out;
  }

  clear() { this.__sections.clear(); }

  // ── Utilidades para project.godot ────────────────────────
  /** Lee una sección completa como objeto plano. */
  get_section_dictionary(section) {
    const s = this.__sections.get(String(section));
    const out = {};
    if (s) for (const [k, v] of s) out[k] = v;
    return out;
  }

  /** Garantiza la existencia de una sección y devuelve su mapa. */
  __ensure_section(section) {
    const key = String(section);
    let s = this.__sections.get(key);
    if (!s) { s = new Map(); this.__sections.set(key, s); }
    return s;
  }
}

function find_equals(text) {
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; continue; }
    if (c === '=') return i;
  }
  return -1;
}

function balanced(text) {
  let depth = 0, inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
  }
  return depth <= 0 && !inStr;
}

ClassDB.register_class(ConfigFile, {
  name: 'ConfigFile',
  base: 'RefCounted',
  category: 'Recursos',
  icon: 'config',
  properties: [],
  brief: 'Archivo de configuración INI con valores Variant (project.godot).',
});

/** Carga un project.godot y devuelve el ConfigFile (o null). */
export function load_project_config(path = 'res://project.godot') {
  const cfg = new ConfigFile();
  const err = cfg.load(path);
  return err === 0 ? cfg : null;
}
