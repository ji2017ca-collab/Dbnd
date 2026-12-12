/**
 * class_db.js — Registro de clases del motor, equivalente a ClassDB de Godot 4.
 * Cada clase registra su clase base, propiedades exportables, señales y metadatos.
 * El inspector, el serializador .tscn y el intérprete GDScript consultan este registro.
 */
import { Vector2, Vector3, Color, Rect2, Transform2D, Transform3D, Basis, NodePath, StringName, Variant } from './variant.js';

const registry = new Map();
const globalClasses = new Map();

export const ClassDB = {
  registry,
  globalClasses,

  /**
   * Registra una clase.
   * opts = { base, properties:[{name,type,default,hint,set,get}], signals:[], icon, category, abstract, instantiable, brief }
   */
  register_class(cls, opts = {}) {
    const name = opts.name || cls.__class || cls.name;
    if (!name) throw new Error('ClassDB: clase sin nombre');
    cls.__class = name;
    const entry = {
      name,
      cls,
      // Object es la raíz del árbol; nunca debe heredar de sí misma.
      base: name === 'Object' ? null : (opts.base || (cls.prototype instanceof Object ? 'Object' : null)),
      properties: opts.properties || [],
      signals: opts.signals || [],
      icon: opts.icon || 'node',
      category: opts.category || 'Nodos',
      abstract: !!opts.abstract,
      instantiable: opts.instantiable !== false,
      brief: opts.brief || '',
      tools: !!opts.tools,
      hidden: !!opts.hidden,
    };
    registry.set(name, entry);
    return cls;
  },

  register_global(name, cls) {
    globalClasses.set(name, cls);
  },

  get_class_entry(name) { return registry.get(name) || null; },
  get_class(name) { return registry.get(name)?.cls || null; },
  class_exists(name) { return registry.has(name); },
  is_parent_class(class_name, inherits) {
    let c = class_name;
    while (c) {
      if (c === inherits) return true;
      c = registry.get(c)?.base;
    }
    return false;
  },
  get_parent_class(name) { return registry.get(name)?.base || null; },
  get_class_list() { return Array.from(registry.keys()); },
  get_inheriters_from_class(name) { return Array.from(registry.values()).filter(e => e.base === name).map(e => e.name); },

  get_default_value(name) {
    const e = registry.get(name);
    if (!e) return null;
    const d = e.properties.find(p => p.name === 'default_value');
    return d ? d.default : null;
  },

  /** Lista de propiedades heredadas (de la raíz a la hoja), sin duplicados. */
  get_property_list(class_name, include_internal = false) {
    const chain = [];
    let c = class_name;
    while (c) { chain.unshift(c); c = registry.get(c)?.base; }
    const map = new Map();
    for (const cn of chain) {
      const e = registry.get(cn);
      if (!e) continue;
      for (const p of e.properties) {
        if (!include_internal && p.name.startsWith('_')) continue;
        map.set(p.name, { ...p, owner_class: cn });
      }
    }
    return Array.from(map.values());
  },

  get_property_info(class_name, prop) {
    return this.get_property_list(class_name, true).find(p => p.name === prop) || null;
  },

  get_signals(class_name) {
    const chain = [];
    let c = class_name;
    while (c) { chain.unshift(c); c = registry.get(c)?.base; }
    const set = new Set();
    for (const cn of chain) {
      const e = registry.get(cn);
      if (!e) continue;
      for (const s of e.signals) set.add(s);
    }
    return Array.from(set);
  },

  get_inheritance_chain(class_name) {
    const chain = [];
    let c = class_name;
    while (c) { chain.unshift(c); c = registry.get(c)?.base; }
    return chain;
  },

  instantiate(class_name) {
    const e = registry.get(class_name);
    if (!e) return null;
    if (e.abstract) throw new Error(`No se puede instanciar la clase abstracta ${class_name}`);
    return new e.cls();
  },

  get_icon(class_name) {
    return registry.get(class_name)?.icon || 'node';
  },

  get_category(class_name) {
    return registry.get(class_name)?.category || 'Otros';
  },

  /** Agrupación por categoría para el diálogo "Crear nuevo nodo". */
  get_node_classes() {
    const out = {};
    for (const e of registry.values()) {
      if (e.abstract || !e.instantiable) continue;
      const cat = e.category || 'Otros';
      (out[cat] = out[cat] || []).push(e.name);
    }
    for (const k in out) out[k].sort();
    return out;
  },
};

/** Convierte un valor JS arbitrario al tipo declarado de una propiedad. */
export function convert_value(type, value) {
  if (value === null || value === undefined) return value;
  switch (type) {
    case 'bool': return typeof value === 'string' ? (value === 'true') : !!value;
    case 'int': return Math.trunc(Number(value)) || 0;
    case 'float': return Number(value) || 0;
    case 'String': return typeof value === 'string' ? value : Variant.to_str(value);
    case 'StringName': return value instanceof StringName ? value : new StringName(value);
    case 'NodePath': return value instanceof NodePath ? value : new NodePath(value);
    case 'Vector2': return value instanceof Vector2 ? value.clone() : new Vector2(value?.x ?? 0, value?.y ?? 0);
    case 'Vector2i': return value instanceof Vector2 ? new Vector2(Math.round(value.x), Math.round(value.y)) : new Vector2(value?.x ?? 0, value?.y ?? 0);
    case 'Vector3': return value instanceof Vector3 ? value.clone() : new Vector3(value?.x ?? 0, value?.y ?? 0, value?.z ?? 0);
    case 'Color': return value instanceof Color ? value.clone() : new Color(value?.r ?? 0, value?.g ?? 0, value?.b ?? 0, value?.a ?? 1);
    case 'Rect2': return value instanceof Rect2 ? value.clone() : new Rect2(value?.position ?? new Vector2(), value?.size ?? new Vector2());
    case 'Transform2D': return value instanceof Transform2D ? value.clone() : new Transform2D();
    case 'Transform3D': return value instanceof Transform3D ? value.clone() : new Transform3D();
    case 'Basis': return value instanceof Basis ? value.clone() : new Basis();
    case 'Array': return Array.isArray(value) ? value.slice() : [];
    default: return value;
  }
}

/** Convierte un literal textual de .tscn a valor JS. */
export function parse_literal(text, type) {
  if (text === undefined || text === null) return null;
  text = String(text).trim();
  if (type === 'String' || type === 'NodePath' || type === 'StringName') {
    if (text.startsWith('"') && text.endsWith('"')) {
      return JSON.parse(text.replace(/\\"/g, '\\"'));
    }
    return text;
  }
  if (type === 'bool') return text === 'true';
  if (type === 'int') return parseInt(text, 10) || 0;
  if (type === 'float') return parseFloat(text) || 0;
  try {
    const v = eval_literal(text);
    return convert_value(type, v);
  } catch (e) {
    return text;
  }
}

/** Evaluador seguro de literales Variant (sin acceso a scope global). */
export function eval_literal(text) {
  text = String(text).trim();
  let m;
  if ((m = text.match(/^Vector2\(\s*([^,]+),\s*([^)]+)\)$/))) return new Vector2(parseFloat(m[1]), parseFloat(m[2]));
  if ((m = text.match(/^Vector2i\(\s*([^,]+),\s*([^)]+)\)$/))) return new Vector2(parseInt(m[1]), parseInt(m[2]));
  if ((m = text.match(/^Vector3\(\s*([^,]+),\s*([^,]+),\s*([^)]+)\)$/))) return new Vector3(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]));
  if ((m = text.match(/^Vector3i\(\s*([^,]+),\s*([^,]+),\s*([^)]+)\)$/))) return new Vector3(parseInt(m[1]), parseInt(m[2]), parseInt(m[3]));
  if ((m = text.match(/^Color\(\s*([^,]+),\s*([^,]+),\s*([^,]+)(?:,\s*([^)]+))?\)$/))) return new Color(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]), m[4] !== undefined ? parseFloat(m[4]) : 1);
  if ((m = text.match(/^Rect2\(\s*([^,]+),\s*([^,]+),\s*([^,]+),\s*([^)]+)\)$/))) return new Rect2(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]), parseFloat(m[4]));
  if ((m = text.match(/^Vector2\(\s*([^)]+)\)$/))) { const p = m[1].split(',').map(parseFloat); return new Vector2(p[0], p[1]); }
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null' || text === 'nil') return null;
  if (/^-?\d+$/.test(text)) return parseInt(text, 10);
  if (/^-?\d*\.\d+([eE][-+]?\d+)?$/.test(text)) return parseFloat(text);
  if (text.startsWith('[') && text.endsWith(']')) {
    const inner = text.slice(1, -1).trim();
    if (!inner) return [];
    return split_top_level(inner).map(s => eval_literal(s));
  }
  if (text.startsWith('{') && text.endsWith('}')) {
    const inner = text.slice(1, -1).trim();
    const map = new Map();
    if (inner) {
      for (const pair of split_top_level(inner)) {
        const idx = pair.indexOf(':');
        if (idx < 0) continue;
        map.set(eval_literal(pair.slice(0, idx)), eval_literal(pair.slice(idx + 1)));
      }
    }
    return map;
  }
  if (text.startsWith('"') && text.endsWith('"')) return JSON.parse(text);
  return text;
}

export function split_top_level(text, sep = ',') {
  const out = [];
  let depth = 0, cur = '', inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      cur += c;
      if (c === '\\') { cur += text[++i] ?? ''; continue; }
      if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; cur += c; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    if (c === ')' || c === ']' || c === '}') depth--;
    if (c === sep && depth === 0) { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim() !== '') out.push(cur);
  return out;
}
