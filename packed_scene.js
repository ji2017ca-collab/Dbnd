/**
 * packed_scene.js — PackedScene: empaqueta un árbol de nodos en un TSCNDocument y lo
 * reconstruye con `instantiate()`.
 *
 * El estado interno es un `TSCNDocument` (ver tscn.js): nodos con propiedades, recursos
 * externos (`[ext_resource]`), sub-recursos (`[sub_resource]`) y conexiones de señales.
 * `pack()` sólo guarda propiedades distintas del valor por defecto, igual que Godot.
 */
import { Resource, push_error, push_warning } from '../core/object.js';
import { ClassDB } from '../core/class_db.js';
import { Variant, NodePath, StringName, Callable } from '../core/variant.js';
import { Node } from '../core/node.js';
import {
  TSCNDocument, TSCNNode, TSCNConnection, ExtResourceRef, SubResourceRef, PackedArray,
  make_resource_id, parse_tscn, write_tscn, clone_variant, format_variant,
} from './tscn.js';

// Estados de edición de Godot 4
export const GEN_EDIT_STATE_DISABLED = 0;
export const GEN_EDIT_STATE_INSTANCE = 1;
export const GEN_EDIT_STATE_MAIN = 2;
export const GEN_EDIT_STATE_MAIN_INHERITED = 3;

// Caché de clases marcador para tipos aún no implementados por otros módulos
const __missing_classes = new Map();

/** Devuelve la clase registrada o crea un marcador compatible (Node2D/Node3D/Node). */
export function get_or_create_node_class(type) {
  const known = ClassDB.get_class(type);
  if (known) return known;
  if (__missing_classes.has(type)) return __missing_classes.get(type);
  let baseName = 'Node';
  if (/3D$/.test(type)) baseName = 'Node3D';
  else if (/2D$/.test(type)) baseName = 'Node2D';
  else if (/(Control|Container|Button|Label|Panel|Box|Slider|Tree|TextEdit|ItemList|Tab|Menu|Popup|Picker|ProgressBar|Range|ScrollBar|Separator|Split|Grid|Flow|Margin|Center|Aspect|TextureRect|RichText|Video|Spin|LineEdit|Check|Option|Link|Graph)/.test(type)) baseName = 'CanvasItem';
  const Base = ClassDB.get_class(baseName) || Node;
  const cls = class extends Base {};
  try {
    ClassDB.register_class(cls, {
      name: type, base: baseName, category: 'Sin implementar', icon: 'node',
      brief: `Marcador para "${type}": la clase real no está registrada todavía.`,
    });
  } catch (e) {
    console.warn('[PackedScene] no se pudo registrar el marcador', type, e);
  }
  push_warning(`[PackedScene] la clase "${type}" no existe; se usa un marcador basado en ${baseName}`);
  __missing_classes.set(type, cls);
  return cls;
}

/** Igual que get_or_create_node_class pero para recursos (base Resource). */
function get_or_create_resource_class(type) {
  const known = ClassDB.get_class(type);
  if (known) return known;
  if (__missing_classes.has('res:' + type)) return __missing_classes.get('res:' + type);
  const cls = class extends Resource {};
  try {
    ClassDB.register_class(cls, { name: type, base: 'Resource', category: 'Sin implementar', icon: 'resource', brief: `Marcador de recurso "${type}".` });
  } catch (e) { /* sin ClassDB disponible */ }
  __missing_classes.set('res:' + type, cls);
  return cls;
}

/** Nombre de propiedad de un recurso que debe omitirse al empaquetar. */
const SKIP_RESOURCE_PROPS = new Set(['resource_path', 'resource_local_to_scene', 'resource_scene_unique_id']);

export class PackedScene extends Resource {
  constructor() {
    super();
    /** @type {TSCNDocument|null} */
    this.__state = null;
    this.__load_placeholder = null;
  }

  can_instantiate() { return !!this.__state && this.__state.nodes.length > 0; }

  /** Estado interno de la escena (TSCNDocument). */
  get_state() { return this.__state; }
  set_state(doc) { this.__state = doc instanceof TSCNDocument ? doc : null; this.emit_changed(); }

  // ── Empaquetado ──────────────────────────────────────────
  /**
   * Serializa el árbol bajo `node` en el estado interno.
   * Devuelve 0 en éxito, 1 si el nodo no es válido.
   */
  pack(node) {
    if (!(node instanceof Node)) {
      push_error('PackedScene.pack(): se esperaba un Node');
      return 1;
    }
    const doc = new TSCNDocument();
    doc.header = 'gd_scene';
    doc.format = 3;
    doc.uid = this.resource_path ? `uid://${hash_to_base36(this.resource_path)}` : '';
    const extMap = new Map();   // path -> ExtResourceRef
    const subMap = new Map();   // objeto -> SubResourceRef
    const ctx = { doc, extMap, subMap, connections: [], root: node };

    // Nodo raíz
    const rootEntry = new TSCNNode(node.name, node.get_class(), '');
    this.__pack_node_properties(node, rootEntry, ctx);
    rootEntry.groups = node.get_groups().map(g => g.name);
    doc.nodes.push(rootEntry);

    // Hijos en orden, calculando rutas relativas a la raíz
    const walk = (parent, parentPath) => {
      let lastIndex = 0;
      for (const child of parent.get_children()) {
        const childPath = parentPath === '' ? child.name : `${parentPath}/${child.name}`;
        const entry = new TSCNNode(child.name, child.get_class(), parentPath === '' ? '.' : parentPath);
        const idx = parent.get_index ? parent.__children.indexOf(child) : lastIndex;
        if (idx !== lastIndex) entry.index = idx;
        this.__pack_node_properties(child, entry, ctx);
        entry.groups = child.get_groups().map(g => g.name);
        if (child.__unique_name_in_owner) entry.set('unique_name_in_owner', true);
        doc.nodes.push(entry);
        walk(child, childPath);
        lastIndex++;
      }
    };
    walk(node, '');
    doc.connections = ctx.connections;
    doc.compute_load_steps();
    this.__state = doc;
    this.emit_changed();
    return 0;
  }

  __pack_node_properties(node, entry, ctx) {
    const type = node.get_class();
    let props = [];
    try { props = ClassDB.get_property_list(type); } catch (e) { props = []; }
    for (const info of props) {
      const name = info.name;
      if (name === 'name' || name === 'script') continue;
      let value;
      try { value = node.get(name); } catch (e) { continue; }
      if (value === undefined) continue;
      let def;
      try { def = typeof info.default === 'function' ? info.default() : info.default; } catch (e) { def = undefined; }
      if (defaults_equal(value, def)) continue;
      const packed = this.__pack_value(value, ctx);
      if (packed === undefined) continue;
      entry.set(name, packed);
    }
    // Variables exportadas por el script adjunto
    if (node.__script_props) {
      for (const [name, value] of node.__script_props) {
        const packed = this.__pack_value(value, ctx);
        if (packed !== undefined) entry.set(name, packed);
      }
    }
    // Script adjunto
    const script = node.get_script ? node.get_script() : node.__script;
    if (script) {
      const ref = this.__pack_value(script, ctx);
      if (ref) entry.set('script', ref);
    }
    // Conexiones salientes cuyos extremos están dentro del mismo árbol
    const root = this.__pack_root || null;
    if (node.__signals) {
      for (const [signal, list] of node.__signals) {
        for (const conn of list) {
          const target = conn.callable?.object;
          if (!target || typeof target.get_path !== 'function') continue;
          const fromPath = relative_path(node, ctx.root || root);
          const toPath = relative_path(target, ctx.root || root);
          if (fromPath === null || toPath === null) continue;
          ctx.connections.push(new TSCNConnection(signal, fromPath, toPath, conn.callable.method, conn.flags || 0, conn.binds || []));
        }
      }
    }
  }

  /** Convierte un valor JS en valor serializable (refs para recursos). */
  __pack_value(value, ctx) {
    if (value === null || value === undefined) return null;
    if (value instanceof Node) return undefined; // los nodos se referencian por NodePath
    if (value instanceof Resource) return this.__pack_resource(value, ctx);
    if (typeof value === 'function') return undefined;
    if (Array.isArray(value)) {
      const out = [];
      for (const v of value) {
        const p = this.__pack_value(v, ctx);
        out.push(p === undefined ? null : p);
      }
      return out;
    }
    if (value instanceof Map) {
      const m = new Map();
      for (const [k, v] of value) {
        const p = this.__pack_value(v, ctx);
        m.set(this.__pack_value(k, ctx) ?? k, p === undefined ? null : p);
      }
      return m;
    }
    return clone_variant(value);
  }

  /** Empaqueta un recurso: externo si tiene ruta, sub-recurso en caso contrario. */
  __pack_resource(res, ctx) {
    if (!res) return null;
    const path = res.resource_path || '';
    if (path) {
      if (ctx.extMap.has(path)) return ctx.extMap.get(path);
      const type = res.get_class ? res.get_class() : 'Resource';
      const id = make_resource_id(type, ctx.doc, ctx.doc.ext_resources.length + 1);
      ctx.doc.add_ext(type, path, id, res.__uid || '');
      const ref = new ExtResourceRef(id, type, path);
      ctx.extMap.set(path, ref);
      return ref;
    }
    if (ctx.subMap.has(res)) return ctx.subMap.get(res);
    const type = res.get_class ? res.get_class() : 'Resource';
    const id = make_resource_id(type, ctx.doc, ctx.doc.sub_resources.length + 1);
    const ref = new SubResourceRef(id, type);
    ctx.subMap.set(res, ref);
    const sub = ctx.doc.add_sub(type, id);
    let props = [];
    try { props = ClassDB.get_property_list(type); } catch (e) { props = []; }
    for (const info of props) {
      if (SKIP_RESOURCE_PROPS.has(info.name)) continue;
      let value;
      try { value = res.get(info.name); } catch (e) { continue; }
      let def;
      try { def = typeof info.default === 'function' ? info.default() : info.default; } catch (e) { def = undefined; }
      if (defaults_equal(value, def)) continue;
      const packed = this.__pack_value(value, ctx);
      if (packed !== undefined) sub.properties.push({ name: info.name, value: packed });
    }
    // Ganchos específicos (Gradient.colors, Curve.points, ...)
    if (typeof res.__tscn_props === 'function') {
      for (const [name, value] of res.__tscn_props()) {
        const packed = this.__pack_value(value, ctx);
        if (packed !== undefined) sub.set(name, packed);
      }
    }
    return ref;
  }

  // ── Instanciación ────────────────────────────────────────
  /**
   * Reconstruye el árbol de nodos.
   * `edit_state` se conserva por compatibilidad con Godot; el motor siempre construye
   * nodos reales.
   */
  instantiate(edit_state = GEN_EDIT_STATE_DISABLED) {
    const doc = this.__state;
    if (!doc || doc.nodes.length === 0) {
      push_error('PackedScene.instantiate(): la escena está vacía o no se ha cargado');
      return null;
    }
    const ctx = {
      doc,
      edit_state,
      subCache: new Map(),
      nodesByPath: new Map(),
      root: null,
    };

    // 1) Crear todos los nodos en orden de documento
    for (let i = 0; i < doc.nodes.length; i++) {
      const entry = doc.nodes[i];
      let node = null;
      try {
        node = this.__create_node(entry, ctx);
      } catch (e) {
        push_error(`PackedScene: no se pudo crear el nodo "${entry.name}" (${entry.type || 'instancia'}): ${e.message}`);
        continue;
      }
      if (!node) continue;
      if (entry.name) node.name = entry.name;
      const isRoot = (entry.parent === '' || entry.parent === undefined || entry.parent === null);
      if (isRoot) {
        ctx.root = node;
        ctx.nodesByPath.set('.', node);
        ctx.nodesByPath.set('', node);
      } else {
        const parent = this.__resolve_parent(entry.parent, ctx);
        if (!parent) {
          push_warning(`PackedScene: no se encontró el padre "${entry.parent}" de "${entry.name}"`);
          continue;
        }
        parent.add_child(node);
        if (entry.index >= 0) {
          const current = parent.__children.indexOf(node);
          if (current !== entry.index) parent.move_child(node, entry.index);
        }
        ctx.nodesByPath.set(relative_path_str(entry), node);
      }
      // Grupo y nombres únicos antes de aplicar propiedades
      for (const g of entry.groups) node.add_to_group(g);
      if (node.__unique_name_in_owner) node.__unique_name_in_owner = true;
    }

    if (!ctx.root) return null;

    // 2) Aplicar propiedades (incluye script) en orden de documento
    for (const entry of doc.nodes) {
      const node = ctx.nodesByPath.get(relative_path_str(entry));
      if (!node) continue;
      for (const prop of entry.properties) {
        this.__apply_property(node, prop.name, prop.value, ctx);
      }
    }

    // 3) Asignar owner a todos los descendientes y preparar nombres únicos
    const assignOwner = (n, owner) => {
      for (const c of n.get_children()) {
        c.__owner = owner;
        assignOwner(c, owner);
      }
    };
    ctx.root.__owner = null;
    assignOwner(ctx.root, ctx.root);
    ctx.root.__set_owner_recursive = function (owner) { this.__owner = owner; assignOwner(this, owner); };

    // 4) Conectar señales
    for (const c of doc.connections) {
      const from = this.__resolve_scene_node(c.from, ctx);
      const to = this.__resolve_scene_node(c.to, ctx);
      if (!from || !to) {
        push_warning(`PackedScene: conexión ${c.signal} ${c.from}->${c.to} no resuelta`);
        continue;
      }
      try {
        const callable = new Callable(to, c.method).bind(...(c.binds || []));
        from.connect(c.signal, callable, c.flags || 0);
      } catch (e) {
        push_error(`PackedScene: no se pudo conectar "${c.signal}": ${e.message}`);
      }
    }

    // 5) Metadatos de la escena
    ctx.root.scene_file_path = this.resource_path || '';
    if (edit_state === GEN_EDIT_STATE_MAIN || edit_state === GEN_EDIT_STATE_MAIN_INHERITED) {
      ctx.root.__editor_root = true;
    }
    return ctx.root;
  }

  __create_node(entry, ctx) {
    if (entry.instance) {
      const res = this.__resolve_ref(entry.instance, ctx);
      if (res && typeof res.instantiate === 'function') {
        const inst = res.instantiate(ctx.edit_state);
        if (inst) return inst;
      }
      push_warning(`PackedScene: la instancia "${entry.name}" no se pudo cargar; se crea un Node`);
      return new Node(entry.name);
    }
    const type = entry.type || 'Node';
    const cls = get_or_create_node_class(type);
    if (!cls) return new Node(entry.name);
    try { return new cls(); } catch (e) {
      push_error(`PackedScene: constructor de ${type} falló: ${e.message}`);
      return new Node(entry.name);
    }
  }

  __resolve_parent(parentPath, ctx) {
    if (parentPath === '.' || parentPath === '' || parentPath === undefined) return ctx.root;
    if (ctx.nodesByPath.has(parentPath)) return ctx.nodesByPath.get(parentPath);
    return ctx.root ? ctx.root.get_node_or_null(parentPath) : null;
  }

  __resolve_scene_node(path, ctx) {
    if (path === '.' || path === '' || path === undefined) return ctx.root;
    if (ctx.nodesByPath.has(path)) return ctx.nodesByPath.get(path);
    return ctx.root ? ctx.root.get_node_or_null(path) : null;
  }

  /** Resuelve una referencia ExtResource/SubResource a un objeto real. */
  __resolve_ref(ref, ctx) {
    if (ref instanceof ExtResourceRef) {
      const ext = ctx.doc.get_ext(ref.id);
      if (!ext) return null;
      const loader = globalThis.__resource_loader;
      if (!loader) return null;
      try { return loader.load(ext.path, ext.type); } catch (e) { console.warn('[PackedScene] carga externa fallida', ext.path, e); return null; }
    }
    if (ref instanceof SubResourceRef) {
      if (ctx.subCache.has(ref.id)) return ctx.subCache.get(ref.id);
      const sub = ctx.doc.get_sub(ref.id);
      if (!sub) return null;
      const cls = get_or_create_resource_class(sub.type);
      let res;
      try { res = new cls(); } catch (e) { res = new Resource(); }
      ctx.subCache.set(ref.id, res);
      for (const p of sub.properties) this.__apply_property(res, p.name, p.value, ctx);
      if (typeof res.__after_tscn === 'function') res.__after_tscn();
      return res;
    }
    return ref;
  }

  /** Resuelve recursivamente valores que contengan referencias. */
  __resolve_value(value, ctx) {
    if (value instanceof ExtResourceRef || value instanceof SubResourceRef) return this.__resolve_ref(value, ctx);
    if (Array.isArray(value)) return value.map(v => this.__resolve_value(v, ctx));
    if (value instanceof Map) {
      const m = new Map();
      for (const [k, v] of value) m.set(k, this.__resolve_value(v, ctx));
      return m;
    }
    if (value instanceof PackedArray) {
      const vals = value.values.map(v => this.__resolve_value(v, ctx));
      if (value.type === 'PackedFloat32Array' || value.type === 'PackedFloat64Array') return Float32Array.from(vals);
      if (value.type === 'PackedInt32Array' || value.type === 'PackedInt64Array') return Int32Array.from(vals);
      if (value.type === 'PackedByteArray') return Uint8Array.from(vals);
      return vals;
    }
    return clone_variant(value);
  }

  /** Aplica una propiedad a un nodo o recurso, resolviendo referencias. */
  __apply_property(target, name, rawValue, ctx) {
    const value = this.__resolve_value(rawValue, ctx);
    try {
      if (name === 'script') {
        if (value && typeof target.set_script === 'function') target.set_script(value);
        return;
      }
      if (name === 'unique_name_in_owner') {
        target.__unique_name_in_owner = !!value;
        return;
      }
      if (name.startsWith('metadata/')) {
        target.set_meta(name.slice('metadata/'.length), value);
        return;
      }
      if (name === 'resource_path' || name === 'resource_name' || name === 'resource_local_to_scene') {
        target[name] = value;
        return;
      }
      target.set(name, value);
    } catch (e) {
      // Propiedades desconocidas (de clases marcador) no deben romper la instancia
      try { target[name] = value; } catch (e2) { /* ignorado */ }
    }
  }

  /** Serializa el estado a texto .tscn. */
  to_tscn() {
    return this.__state ? write_tscn(this.__state) : '';
  }

  /** Carga el estado desde texto .tscn (sin pasar por ResourceLoader). */
  from_tscn(text) {
    this.__state = parse_tscn(text);
    this.emit_changed();
    return this.__state;
  }
}

/** Compara un valor con el default declarado de una propiedad. */
function defaults_equal(value, def) {
  if (value === def) return true;
  if (value === null || def === null || def === undefined) return value === def || (value === null && def === undefined);
  if (typeof value === 'number' && typeof def === 'number') return Math.abs(value - def) < 1e-9;
  if (value instanceof StringName && (typeof def === 'string' || def instanceof StringName)) return String(value) === String(def);
  if (value instanceof NodePath && def instanceof NodePath) return value.path === def.path;
  if (value && def && typeof value === 'object' && typeof def === 'object') return Variant.deep_equal(value, def);
  return false;
}

/** Ruta relativa de un nodo respecto a la raíz ("." para la raíz). */
function relative_path(node, root) {
  if (!root) return null;
  if (node === root) return '.';
  const parts = [];
  let n = node;
  while (n && n !== root) { parts.unshift(n.name); n = n.get_parent(); }
  if (n !== root) return null;
  return parts.join('/');
}

function relative_path_str(entry) {
  if (entry.parent === '' || entry.parent === undefined || entry.parent === null) return '.';
  if (entry.parent === '.') return entry.name;
  return `${entry.parent}/${entry.name}`;
}

function hash_to_base36(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h.toString(36).padStart(7, '0');
}

ClassDB.register_class(PackedScene, {
  name: 'PackedScene',
  base: 'Resource',
  category: 'Recursos',
  icon: 'scene',
  properties: [],
  brief: 'Escena empaquetada serializable e instanciable.',
});
