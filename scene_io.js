/**
 * scene_io.js — Carga y guarda escenas en formato texto .tscn de Godot 4.
 * Usa el módulo de recursos si está disponible; incluye un parser/escritor
 * propio para que el editor funcione aunque falte algún submódulo.
 */
import { ClassDB, eval_literal, split_top_level, convert_value } from '../core/class_db.js';
import { Node, Node2D, Node3D } from '../core/node.js';
import { Resource } from '../core/object.js';
import { Vector2, Vector3, Color, Rect2, NodePath, StringName, Variant } from '../core/variant.js';

const TYPE_ORDER = ['String', 'StringName', 'NodePath', 'bool', 'int', 'float', 'Vector2', 'Vector2i', 'Vector3', 'Color', 'Rect2', 'Transform2D', 'Transform3D', 'Array', 'Resource'];

function parse_header(line) {
  const m = line.match(/^\[(\w+)(.*)\]$/);
  if (!m) return null;
  const attrs = {};
  const re = /(\w+)="((?:[^"\\]|\\.)*)"/g;
  let a;
  while ((a = re.exec(m[2]))) attrs[a[1]] = a[2].replace(/\\"/g, '"');
  const re2 = /(\w+)=([^\s]+)/g;
  while ((a = re2.exec(m[2]))) if (!(a[1] in attrs)) attrs[a[1]] = a[2];
  return { kind: m[1], attrs };
}

function unquote(s) {
  s = s.trim();
  if (s.startsWith('"') && s.endsWith('"')) {
    try { return JSON.parse(s); } catch (e) { return s.slice(1, -1); }
  }
  return s;
}

export class SceneIO {
  constructor(editor) {
    this.editor = editor;
  }

  get fs() { return this.editor.fs; }

  // ═══════════ CARGA ═══════════
  load(path) {
    const text = this.fs.read_text(path);
    const doc = this.parse(text, path);
    return this.build(doc, path);
  }

  parse(text, path = '') {
    const lines = text.split(/\r?\n/);
    const doc = { path, ext: new Map(), sub: new Map(), nodes: [], connections: [], editable: [] };
    let current = null;
    let props = [];
    const flush = () => {
      if (!current) return;
      current.props = props;
      doc.nodes.push(current);
      current = null;
      props = [];
    };
    for (let raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith(';')) continue;
      if (line.startsWith('[')) {
        const h = parse_header(line);
        if (!h) continue;
        if (h.kind === 'node') { flush(); current = { name: h.attrs.name || 'Node', type: h.attrs.type || '', parent: h.attrs.parent ?? null, instance: h.attrs.instance || null, groups: h.attrs.groups || '' }; }
        else {
          flush();
          if (h.kind === 'ext_resource') doc.ext.set(h.attrs.id, { type: h.attrs.type, path: h.attrs.path, uid: h.attrs.uid });
          else if (h.kind === 'sub_resource') doc.sub.set(h.attrs.id, { type: h.attrs.type, props: [] });
          else if (h.kind === 'connection') doc.connections.push({ signal: h.attrs.signal, from: h.attrs.from, to: h.attrs.to, method: h.attrs.method, flags: h.attrs.flags });
          else if (h.kind === 'editable') doc.editable.push(h.attrs.path);
        }
        continue;
      }
      const eq = line.indexOf('=');
      if (eq > 0) {
        const key = line.slice(0, eq).trim();
        const val = line.slice(eq + 1).trim();
        if (current) props.push({ key, val });
        else {
          const lastSub = Array.from(doc.sub.values()).pop();
          if (lastSub) lastSub.props.push({ key, val });
        }
      }
    }
    flush();
    return doc;
  }

  build(doc, path) {
    const created = new Map();
    let root = null;
    const resolve = (raw) => this.resolve_value(raw, doc);
    for (const n of doc.nodes) {
      let node;
      if (n.instance) {
        const inst = resolve(n.instance);
        node = inst?.instantiate ? inst.instantiate() : null;
        if (!node) node = this.make_node(n.type || 'Node');
      } else {
        node = this.make_node(n.type);
      }
      if (!node) throw new Error(`Tipo de nodo desconocido: ${n.type}`);
      node.name = n.name;
      // Propiedades
      for (const { key, val } of n.props) {
        if (key === 'script') {
          const script = resolve(val);
          if (script) node.set_script(script);
          continue;
        }
        if (key === 'groups') continue;
        if (key.startsWith('metadata/')) { node.set_meta(key.slice(9), resolve(val)); continue; }
        try {
          const info = ClassDB.get_property_info(node.get_class(), key);
          const value = info ? convert_value(info.type, resolve(val)) : resolve(val);
          node.set(key, value);
        } catch (e) {
          console.warn(`No se pudo asignar ${key} en ${n.name}:`, e.message);
        }
      }
      if (n.groups) {
        const groups = Array.from(n.groups.matchAll(/"([^"]+)"/g)).map(m => m[1]);
        for (const g of groups) node.add_to_group(g);
      }
      if (n.parent === null || n.parent === undefined || n.parent === '') {
        root = node;
        node.__owner = node;
      } else {
        const parent = created.get(n.parent);
        if (parent) {
          parent.add_child(node);
          node.__owner = root;
          if (node.__unique_name_in_owner) { /* conservado */ }
        } else {
          console.warn('Padre no encontrado:', n.parent);
        }
      }
      const nodePath = n.parent ? (n.parent === '.' ? n.name : n.parent + '/' + n.name) : '.';
      created.set(nodePath, node);
    }
    if (!root) throw new Error('La escena no tiene nodo raíz');
    root.scene_file_path = path;
    root.__owner = root;
    // Conexiones de señales
    for (const c of doc.connections) {
      const from = created.get(c.from === '.' ? '.' : c.from);
      const to = created.get(c.to === '.' ? '.' : c.to);
      if (from && to && c.method) {
        try {
          from.connect(c.signal, { object: to, method: c.method, call: (...args) => to.callv(c.method, args), callv: (args) => to.callv(c.method, args), is_valid: () => true });
        } catch (e) { console.warn('Conexión fallida', c, e); }
      }
    }
    return root;
  }

  make_node(type) {
    const cls = ClassDB.get_class(type);
    if (!cls) {
      console.warn('Clase no registrada:', type);
      return new Node(type);
    }
    try { return new cls(); } catch (e) { console.error('Error instanciando', type, e); return new Node(type); }
  }

  resolve_value(raw, doc) {
    if (raw === undefined) return null;
    raw = raw.trim();
    let m;
    if ((m = raw.match(/^ExtResource\("([^"]+)"\)$/))) {
      const ext = doc.ext.get(m[1]);
      if (!ext) return null;
      if (ext.type === 'Script') return this.load_script(ext.path);
      if (ext.type === 'Texture2D' || ext.type === 'CompressedTexture2D') return this.load_texture(ext.path);
      if (ext.type === 'AudioStream') return this.load_audio(ext.path);
      if (ext.type === 'PackedScene') return this.load_packed(ext.path);
      return this.load_resource(ext.path);
    }
    if ((m = raw.match(/^SubResource\("([^"]+)"\)$/))) {
      const sub = doc.sub.get(m[1]);
      if (!sub) return null;
      return this.build_sub_resource(sub);
    }
    if (raw.startsWith('NodePath(')) return new NodePath(unquote(raw.slice(9, -1)));
    if (raw.startsWith('&')) return new StringName(unquote(raw.slice(1)));
    if (raw.startsWith('^')) return new NodePath(unquote(raw.slice(1)));
    if (raw.startsWith('PackedStringArray(')) {
      return Array.from(raw.matchAll(/"((?:[^"\\]|\\.)*)"/g)).map(x => x[1].replace(/\\"/g, '"'));
    }
    if (raw.startsWith('PackedVector3Array(')) {
      return Array.from(raw.matchAll(/Vector3\(([^)]+)\)/g)).map(x => new Vector3(...x[1].split(',').map(Number)));
    }
    if (raw.startsWith('Object(')) return null;
    return eval_literal(raw);
  }

  build_sub_resource(sub) {
    const cls = ClassDB.get_class(sub.type);
    if (!cls) { console.warn('Subrecurso desconocido:', sub.type); return null; }
    let res;
    try { res = new cls(); } catch (e) { return null; }
    for (const { key, val } of sub.props) {
      try {
        const info = ClassDB.get_property_info(sub.type, key);
        res.set(key, info ? convert_value(info.type, eval_literal(val)) : eval_literal(val));
      } catch (e) { console.warn('Subrecurso', sub.type, key, e.message); }
    }
    res.__subresource = true;
    return res;
  }

  load_script(path) {
    if (globalThis.__load_script) return globalThis.__load_script(path);
    const GDScript = ClassDB.get_class('GDScript');
    if (!GDScript) return null;
    try {
      const s = new GDScript();
      s.path = path;
      s.resource_path = path;
      s.source = this.fs.read_text(path);
      if (typeof s.parse === 'function') s.parse();
      return s;
    } catch (e) { console.error('Error cargando script', path, e); return null; }
  }

  load_texture(path) {
    if (globalThis.__load_texture) return globalThis.__load_texture(path);
    const cls = ClassDB.get_class('ImageTexture') || ClassDB.get_class('Texture2D');
    if (!cls) return null;
    try {
      const t = new cls();
      t.resource_path = path;
      if (typeof t.load === 'function') t.load(path);
      return t;
    } catch (e) { return null; }
  }

  load_audio(path) {
    if (globalThis.__load_audio) return globalThis.__load_audio(path);
    return null;
  }

  load_packed(path) {
    if (globalThis.__load_packed_scene) return globalThis.__load_packed_scene(path);
    return null;
  }

  load_resource(path) {
    if (globalThis.__resource_loader) {
      try { return globalThis.__resource_loader.load(path); } catch (e) { return null; }
    }
    return null;
  }

  // ═══════════ GUARDADO ═══════════
  save(root, path) {
    const ctx = { ext: [], sub: [], extIndex: new Map(), subIndex: new Map(), lines: [], scripts: new Set() };
    this.collect_resources(root, ctx);
    // La raíz no lleva atributo parent; sus hijos directos usan parent=".".
    this.write_node(root, null, ctx, 0);
    const header = `[gd_scene load_steps=${ctx.ext.length + ctx.sub.length + 1} format=3]\n`;
    let text = header;
    for (const e of ctx.ext) text += `\n[ext_resource type="${e.type}" path="${e.path}" id="${e.id}"]\n`;
    for (const s of ctx.sub) text += `\n[sub_resource type="${s.type}" id="${s.id}"]\n` + s.lines.map(l => l + '\n').join('');
    text += ctx.lines.join('');
    return text;
  }

  collect_resources(node, ctx) {
    if (node.__script && node.__script.resource_path) this.add_ext(ctx, 'Script', node.__script.resource_path);
    for (const p of ClassDB.get_property_list(node.get_class())) {
      let v;
      try { v = node.get(p.name); } catch (e) { continue; }
      if (!v) continue;
      if (v instanceof Resource || v?.__resource) {
        if (v.resource_path && !v.__subresource) {
          const type = v.get_class() === 'GDScript' ? 'Script' : v.get_class();
          this.add_ext(ctx, type, v.resource_path);
        } else {
          this.add_sub(ctx, v);
        }
      }
    }
    for (const c of node.get_children()) this.collect_resources(c, ctx);
  }

  add_ext(ctx, type, path) {
    const key = type + '|' + path;
    if (ctx.extIndex.has(key)) return ctx.extIndex.get(key);
    const id = `${ctx.ext.length + 1}_${path.split('/').pop().replace(/\W/g, '').slice(0, 6)}`;
    ctx.extIndex.set(key, id);
    ctx.ext.push({ type, path, id });
    return id;
  }

  add_sub(ctx, res) {
    if (ctx.subIndex.has(res)) return ctx.subIndex.get(res);
    const type = res.get_class();
    const id = `${type}_${ctx.sub.length + 1}`;
    ctx.subIndex.set(res, id);
    const lines = [];
    for (const p of ClassDB.get_property_list(type)) {
      let v;
      try { v = res.get(p.name); } catch (e) { continue; }
      if (v === undefined || v === null) continue;
      if (v?.__resource) continue;
      const text = this.value_text(v, ctx);
      if (text !== null) lines.push(`${p.name} = ${text}`);
    }
    ctx.sub.push({ type, id, lines });
    return id;
  }

  value_text(v, ctx) {
    if (v === null || v === undefined) return 'null';
    if (v instanceof Resource || v?.__resource) {
      if (v.resource_path && !v.__subresource) return `ExtResource("${this.add_ext(ctx, v.get_class(), v.resource_path)}")`;
      return `SubResource("${this.add_sub(ctx, v)}")`;
    }
    if (typeof v === 'string') return JSON.stringify(v);
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 100000) / 100000);
    if (v instanceof StringName) return JSON.stringify(v.name);
    if (v instanceof NodePath) return `NodePath("${v.path}")`;
    if (v instanceof Vector2) return `Vector2(${fmt(v.x)}, ${fmt(v.y)})`;
    if (v instanceof Vector3) return `Vector3(${fmt(v.x)}, ${fmt(v.y)}, ${fmt(v.z)})`;
    if (v instanceof Color) return `Color(${fmt(v.r)}, ${fmt(v.g)}, ${fmt(v.b)}, ${fmt(v.a)})`;
    if (v instanceof Rect2) return `Rect2(${fmt(v.position.x)}, ${fmt(v.position.y)}, ${fmt(v.size.x)}, ${fmt(v.size.y)})`;
    if (Array.isArray(v)) return `[${v.map(x => this.value_text(x, ctx) ?? 'null').join(', ')}]`;
    if (v instanceof Map) return `{${Array.from(v.entries()).map(([k, val]) => `${this.value_text(k, ctx)}: ${this.value_text(val, ctx)}`).join(', ')}}`;
    if (v && typeof v.get_class === 'function') return null;
    return null;
  }

  write_node(node, path, ctx, depth) {
    const type = node.get_class();
    const attrs = [`name="${node.name}"`, `type="${type}"`];
    if (path !== null) attrs.push(`parent="${path}"`);
    const groups = node.__groups && node.__groups.size ? ` groups=[${Array.from(node.__groups).map(g => `"${g}"`).join(', ')}]` : '';
    let block = `\n[node ${attrs.join(' ')}${groups}]\n`;
    const defs = ClassDB.get_property_list(type);
    for (const p of defs) {
      if (p.name === 'name' || p.name === 'owner' || p.name === 'scene_file_path') continue;
      let v;
      try { v = node.get(p.name); } catch (e) { continue; }
      if (v === undefined) continue;
      const text = this.value_text(v, ctx);
      if (text !== null) block += `${p.name} = ${text}\n`;
    }
    if (node.__unique_name_in_owner) block += `unique_name_in_owner = true\n`;
    if (node.__script && node.__script.resource_path) {
      const id = this.add_ext(ctx, 'Script', node.__script.resource_path);
      block += `script = ExtResource("${id}")\n`;
    }
    ctx.lines.push(block);
    for (const child of node.get_children()) {
      const childPath = path === null ? '.' : (path === '.' ? node.name : path + '/' + node.name);
      this.write_node(child, childPath, ctx, depth + 1);
    }
  }
}

function fmt(n) {
  n = Number(n);
  if (!Number.isFinite(n)) return '0';
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100000) / 100000);
}

export { fmt };
