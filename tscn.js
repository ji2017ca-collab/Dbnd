/**
 * tscn.js — Parser y escritor del formato de texto de escenas de Godot 4 (.tscn / .tres).
 *
 * Cubre:
 *   [gd_scene load_steps=N format=3 uid="uid://..."]
 *   [ext_resource type="..." path="..." id="..."]
 *   [sub_resource type="..." id="..."]
 *   [node name="..." type="..." parent="." index="0" instance=ExtResource("id") groups=["a"]]
 *   [connection signal="..." from="..." to="..." method="..." binds=[...]]
 *   [editable path="..."]
 *
 * Los valores Variant soportados incluyen Vector2/3, Color, Rect2, Transform2D/3D, Basis,
 * Quaternion, Plane, AABB, NodePath, StringName, arrays, diccionarios, ExtResource(),
 * SubResource() y los Packed*Array (como objeto opaco que se reescribe igual).
 *
 * El escritor es determinista: cabeceras con atributos en orden fijo, propiedades
 * ordenadas alfabéticamente y números normalizados, de modo que parse→write→parse
 * produce siempre la misma estructura.
 */
import {
  Vector2, Vector2i, Vector3, Vector3i, Vector4, Color, Rect2, Transform2D, Transform3D,
  Basis, Quaternion, Plane, AABB, NodePath, StringName, Variant,
} from '../core/variant.js';
import { Resource } from '../core/object.js';

// ═══════════════════════════════════════════════════════════
// ESTRUCTURAS
// ═══════════════════════════════════════════════════════════

/** Referencia a un recurso externo: `ExtResource("1_abc")`. */
export class ExtResourceRef {
  constructor(id, type = '', path = '', uid = '') {
    this.id = String(id);
    this.type = type;
    this.path = path;
    this.uid = uid;
  }
  toString() { return `ExtResource("${this.id}")`; }
}

/** Referencia a un sub-recurso: `SubResource("BoxMesh_1")`. */
export class SubResourceRef {
  constructor(id, type = '') {
    this.id = String(id);
    this.type = type;
  }
  toString() { return `SubResource("${this.id}")`; }
}

/** Packed*Array opaco: conserva el tipo y los valores para reescribirlos. */
export class PackedArray {
  constructor(type, values = []) {
    this.type = type;
    this.values = values;
  }
  toString() { return `${this.type}(${this.values.map(format_variant).join(', ')})`; }
}

/** Literal `Object(Class, "prop": value, ...)` (usado en project.godot para inputs). */
export class ObjectLiteral {
  constructor(class_name, properties = new Map()) {
    this.class_name = class_name;
    this.properties = properties instanceof Map ? properties : new Map(Object.entries(properties));
  }
  get(key) { return this.properties.get(key); }
  set(key, value) { this.properties.set(key, value); return this; }
}

/** Recurso externo declarado en la cabecera. */
export class ExtResource {
  constructor(type = '', path = '', id = '', uid = '') {
    this.type = type;
    this.path = path;
    this.id = id;
    this.uid = uid;
  }
  to_ref() { return new ExtResourceRef(this.id, this.type, this.path, this.uid); }
}

/** Sub-recurso declarado en el documento. */
export class SubResource {
  constructor(type = '', id = '', properties = []) {
    this.type = type;
    this.id = id;
    this.properties = properties; // [{name, value}]
  }
  get(name) {
    const p = this.properties.find(p => p.name === name);
    return p ? p.value : undefined;
  }
  set(name, value) {
    const p = this.properties.find(p => p.name === name);
    if (p) p.value = value; else this.properties.push({ name, value });
  }
}

/** Nodo serializado (sin instanciar). */
export class TSCNNode {
  constructor(name = '', type = '', parent = '') {
    this.name = name;
    this.type = type;
    this.parent = parent;
    this.index = -1;
    this.instance = null;         // ExtResourceRef | null
    this.instance_placeholder = null;
    this.groups = [];
    this.node_paths = [];
    this.owner = '';
    this.properties = [];         // [{name, value}]
  }
  get(name) {
    const p = this.properties.find(p => p.name === name);
    return p ? p.value : undefined;
  }
  set(name, value) {
    const p = this.properties.find(p => p.name === name);
    if (p) p.value = value; else this.properties.push({ name, value });
  }
  has(name) { return this.properties.some(p => p.name === name); }
}

/** Conexión de señal. */
export class TSCNConnection {
  constructor(signal = '', from = '', to = '', method = '', flags = 0, binds = []) {
    this.signal = signal;
    this.from = from;
    this.to = to;
    this.method = method;
    this.flags = flags;
    this.binds = binds;
  }
}

/** Documento completo .tscn/.tres. */
export class TSCNDocument {
  constructor() {
    this.header = 'gd_scene';
    this.format = 3;
    this.uid = '';
    this.load_steps = 0;
    this.resource_type = '';
    this.ext_resources = [];
    this.sub_resources = [];
    this.nodes = [];
    this.connections = [];
    this.editable = [];
    this.properties = []; // propiedades del recurso raíz en .tres
  }

  get_ext(id) { return this.ext_resources.find(e => e.id === id) || null; }
  get_sub(id) { return this.sub_resources.find(s => s.id === id) || null; }
  add_ext(type, path, id, uid = '') {
    const e = new ExtResource(type, path, id, uid);
    this.ext_resources.push(e);
    return e;
  }
  add_sub(type, id, properties = []) {
    const s = new SubResource(type, id, properties);
    this.sub_resources.push(s);
    return s;
  }
  find_node(name, parent = null) {
    return this.nodes.find(n => n.name === name && (parent === null || n.parent === parent)) || null;
  }

  /** Cuenta los recursos para `load_steps` (1 + externos + sub-recursos). */
  compute_load_steps() {
    this.load_steps = 1 + this.ext_resources.length + this.sub_resources.length;
    return this.load_steps;
  }

  /** Copia profunda del documento (para PackedScene.get_state). */
  clone() {
    const copy = new TSCNDocument();
    copy.header = this.header;
    copy.format = this.format;
    copy.uid = this.uid;
    copy.load_steps = this.load_steps;
    copy.resource_type = this.resource_type;
    copy.ext_resources = this.ext_resources.map(e => new ExtResource(e.type, e.path, e.id, e.uid));
    copy.sub_resources = this.sub_resources.map(s => new SubResource(s.type, s.id, s.properties.map(p => ({ name: p.name, value: clone_variant(p.value) }))));
    copy.nodes = this.nodes.map(n => {
      const c = new TSCNNode(n.name, n.type, n.parent);
      c.index = n.index;
      c.instance = n.instance ? new ExtResourceRef(n.instance.id, n.instance.type, n.instance.path, n.instance.uid) : null;
      c.instance_placeholder = n.instance_placeholder;
      c.groups = n.groups.slice();
      c.node_paths = n.node_paths.slice();
      c.owner = n.owner;
      c.properties = n.properties.map(p => ({ name: p.name, value: clone_variant(p.value) }));
      return c;
    });
    copy.connections = this.connections.map(c => new TSCNConnection(c.signal, c.from, c.to, c.method, c.flags, c.binds.map(clone_variant)));
    copy.editable = this.editable.slice();
    copy.properties = this.properties.map(p => ({ name: p.name, value: clone_variant(p.value) }));
    return copy;
  }
}

/** Copia un valor Variant (vectores, arrays, mapas, refs...). */
export function clone_variant(v) {
  if (v === null || v === undefined) return v;
  if (v instanceof Vector2 || v instanceof Vector3 || v instanceof Color || v instanceof Rect2 ||
    v instanceof Transform2D || v instanceof Transform3D || v instanceof Basis || v instanceof Quaternion ||
    v instanceof Plane || v instanceof AABB || v instanceof Vector4 || v instanceof NodePath || v instanceof StringName) {
    if (typeof v.clone === 'function') return v.clone();
    if (v instanceof NodePath) return new NodePath(v.path);
    if (v instanceof StringName) return new StringName(v.name);
    if (v instanceof Quaternion) return new Quaternion(v.x, v.y, v.z, v.w);
    if (v instanceof Plane) return new Plane(v.normal, v.d);
  }
  if (Array.isArray(v)) return v.map(clone_variant);
  if (v instanceof Map) { const m = new Map(); for (const [k, val] of v) m.set(clone_variant(k), clone_variant(val)); return m; }
  if (v instanceof ExtResourceRef) return new ExtResourceRef(v.id, v.type, v.path, v.uid);
  if (v instanceof SubResourceRef) return new SubResourceRef(v.id, v.type);
  if (v instanceof PackedArray) return new PackedArray(v.type, v.values.map(clone_variant));
  if (v instanceof ObjectLiteral) {
    const m = new Map();
    for (const [k, val] of v.properties) m.set(k, clone_variant(val));
    return new ObjectLiteral(v.class_name, m);
  }
  return v;
}

// ═══════════════════════════════════════════════════════════
// ESCAPADO Y FORMATEO
// ═══════════════════════════════════════════════════════════

/** Escapa una cadena con la sintaxis de Godot (comillas dobles). */
export function escape_string(s) {
  let out = '"';
  for (const ch of String(s)) {
    const code = ch.codePointAt(0);
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (code < 0x20) out += '\\u' + code.toString(16).padStart(4, '0');
    else out += ch;
  }
  return out + '"';
}

/** Formatea un número como lo haría Godot (sin ceros ni exponentes raros). */
export function format_float(v) {
  if (!Number.isFinite(v)) return '0';
  if (Number.isInteger(v)) return String(v);
  let s = v.toFixed(6);
  s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '-0' ? '0' : s;
}

/** Convierte un valor Variant en texto .tscn. */
export function format_variant(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : format_float(v);
  if (typeof v === 'string') return escape_string(v);
  if (v instanceof StringName) return `&${escape_string(v.name)}`;
  if (v instanceof NodePath) return `NodePath(${escape_string(v.path)})`;
  if (v instanceof Color) return `Color(${format_float(v.r)}, ${format_float(v.g)}, ${format_float(v.b)}, ${format_float(v.a)})`;
  if (v instanceof Vector2i) return `Vector2i(${Math.round(v.x)}, ${Math.round(v.y)})`;
  if (v instanceof Vector2) return `Vector2(${format_float(v.x)}, ${format_float(v.y)})`;
  if (v instanceof Vector3i) return `Vector3i(${Math.round(v.x)}, ${Math.round(v.y)}, ${Math.round(v.z)})`;
  if (v instanceof Vector3) return `Vector3(${format_float(v.x)}, ${format_float(v.y)}, ${format_float(v.z)})`;
  if (v instanceof Vector4) return `Vector4(${format_float(v.x)}, ${format_float(v.y)}, ${format_float(v.z)}, ${format_float(v.w)})`;
  if (v instanceof Rect2) {
    const pos = v.position, size = v.size;
    return `Rect2(${format_float(pos.x)}, ${format_float(pos.y)}, ${format_float(size.x)}, ${format_float(size.y)})`;
  }
  if (v instanceof Transform2D) {
    return `Transform2D(${format_float(v.x.x)}, ${format_float(v.x.y)}, ${format_float(v.y.x)}, ${format_float(v.y.y)}, ${format_float(v.origin.x)}, ${format_float(v.origin.y)})`;
  }
  if (v instanceof Transform3D) {
    const b = v.basis, o = v.origin;
    return `Transform3D(${format_float(b.x.x)}, ${format_float(b.x.y)}, ${format_float(b.x.z)}, ${format_float(b.y.x)}, ${format_float(b.y.y)}, ${format_float(b.y.z)}, ${format_float(b.z.x)}, ${format_float(b.z.y)}, ${format_float(b.z.z)}, ${format_float(o.x)}, ${format_float(o.y)}, ${format_float(o.z)})`;
  }
  if (v instanceof Basis) {
    return `Basis(${format_float(v.x.x)}, ${format_float(v.x.y)}, ${format_float(v.x.z)}, ${format_float(v.y.x)}, ${format_float(v.y.y)}, ${format_float(v.y.z)}, ${format_float(v.z.x)}, ${format_float(v.z.y)}, ${format_float(v.z.z)})`;
  }
  if (v instanceof Quaternion) return `Quaternion(${format_float(v.x)}, ${format_float(v.y)}, ${format_float(v.z)}, ${format_float(v.w)})`;
  if (v instanceof Plane) return `Plane(${format_float(v.normal.x)}, ${format_float(v.normal.y)}, ${format_float(v.normal.z)}, ${format_float(v.d)})`;
  if (v instanceof AABB) {
    return `AABB(${format_float(v.position.x)}, ${format_float(v.position.y)}, ${format_float(v.position.z)}, ${format_float(v.size.x)}, ${format_float(v.size.y)}, ${format_float(v.size.z)})`;
  }
  if (v instanceof ExtResourceRef) return `ExtResource(${escape_string(v.id)})`;
  if (v instanceof SubResourceRef) return `SubResource(${escape_string(v.id)})`;
  if (v instanceof PackedArray) {
    const inner = v.values.map(x => (v.type === 'PackedStringArray' ? escape_string(x) : format_variant(x)));
    return `${v.type}(${inner.join(', ')})`;
  }
  if (v instanceof ObjectLiteral) {
    const parts = [v.class_name];
    for (const [k, val] of v.properties) parts.push(`${escape_string(k)}: ${format_variant(val)}`);
    return `Object(${parts.join(', ')})`;
  }
  if (Array.isArray(v)) return `[${v.map(format_variant).join(', ')}]`;
  if (v instanceof Map) {
    const parts = [];
    for (const [k, val] of v) parts.push(`${format_variant(k)}: ${format_variant(val)}`);
    return `{${parts.join(', ')}}`;
  }
  if (v instanceof Resource) {
    // Los recursos deben convertirse antes en ExtResource/SubResource con contexto
    if (v.resource_path) return `ExtResource(${escape_string(uid_for_resource_id(v))})`;
    return 'null';
  }
  if (typeof v === 'object' && v.get_class) return `null`;
  return escape_string(String(v));
}

function uid_for_resource_id(res) {
  return res.__tscn_id || '';
}

// ═══════════════════════════════════════════════════════════
// PARSER DE VARIANT
// ═══════════════════════════════════════════════════════════

const IDENT_RE = /[A-Za-z_][A-Za-z0-9_]*/y;
const NUMBER_RE = /-?(?:0x[0-9a-fA-F]+|\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?)/y;

/** Parser recursivo de valores Variant en texto. */
export class VariantParser {
  constructor(text) {
    this.text = String(text ?? '');
    this.pos = 0;
  }

  error(msg) { throw new Error(`tscn: ${msg} en la posición ${this.pos} ("${this.text.slice(Math.max(0, this.pos - 12), this.pos + 12)}")`); }

  skip_ws() {
    while (this.pos < this.text.length) {
      const c = this.text[this.pos];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { this.pos++; continue; }
      if (c === '#' || c === ';') { // comentario hasta fin de línea
        while (this.pos < this.text.length && this.text[this.pos] !== '\n') this.pos++;
        continue;
      }
      break;
    }
  }

  eof() { this.skip_ws(); return this.pos >= this.text.length; }

  peek() { this.skip_ws(); return this.text[this.pos]; }

  parse_all() {
    const v = this.parse_value();
    this.skip_ws();
    if (this.pos < this.text.length) this.error('texto sobrante tras el valor');
    return v;
  }

  parse_value() {
    this.skip_ws();
    const c = this.text[this.pos];
    if (c === undefined) return null;
    if (c === '"') return this.parse_string();
    if (c === '[') return this.parse_array();
    if (c === '{') return this.parse_dict();
    if (c === '&' && this.text[this.pos + 1] === '"') { this.pos++; return new StringName(this.parse_string()); }
    if (c === '^' && this.text[this.pos + 1] === '"') { this.pos++; return new NodePath(this.parse_string()); }
    if (c === '-' || c === '.' || (c >= '0' && c <= '9')) return this.parse_number();
    if (/[A-Za-z_]/.test(c)) return this.parse_identifier_value();
    this.error(`carácter inesperado "${c}"`);
    return null;
  }

  parse_string() {
    // Cadena entre comillas con escapes estilo JSON
    const start = this.pos;
    this.pos++; // comilla inicial
    let out = '';
    while (this.pos < this.text.length) {
      const c = this.text[this.pos++];
      if (c === '"') return out;
      if (c === '\\') {
        const e = this.text[this.pos++];
        switch (e) {
          case 'n': out += '\n'; break;
          case 't': out += '\t'; break;
          case 'r': out += '\r'; break;
          case '"': out += '"'; break;
          case '\\': out += '\\'; break;
          case 'u': {
            const hex = this.text.slice(this.pos, this.pos + 4);
            out += String.fromCharCode(parseInt(hex, 16) || 0);
            this.pos += 4;
            break;
          }
          default: out += e ?? '';
        }
      } else {
        out += c;
      }
    }
    this.pos = start;
    this.error('cadena sin cerrar');
    return out;
  }

  parse_number() {
    NUMBER_RE.lastIndex = this.pos;
    const m = NUMBER_RE.exec(this.text);
    if (!m) this.error('número inválido');
    this.pos = NUMBER_RE.lastIndex;
    const s = m[0];
    if (s.startsWith('0x')) return parseInt(s, 16);
    return s.includes('.') || /[eE]/.test(s) ? parseFloat(s) : parseInt(s, 10);
  }

  parse_array() {
    this.pos++; // [
    const out = [];
    for (;;) {
      this.skip_ws();
      if (this.text[this.pos] === ']') { this.pos++; break; }
      if (this.pos >= this.text.length) this.error('array sin cerrar');
      out.push(this.parse_value());
      this.skip_ws();
      if (this.text[this.pos] === ',') { this.pos++; continue; }
      if (this.text[this.pos] === ']') { this.pos++; break; }
      this.error('se esperaba "," o "]"');
    }
    return out;
  }

  parse_dict() {
    this.pos++; // {
    const map = new Map();
    for (;;) {
      this.skip_ws();
      if (this.text[this.pos] === '}') { this.pos++; break; }
      if (this.pos >= this.text.length) this.error('diccionario sin cerrar');
      const key = this.parse_value();
      this.skip_ws();
      if (this.text[this.pos] !== ':') this.error('se esperaba ":"');
      this.pos++;
      const value = this.parse_value();
      map.set(key, value);
      this.skip_ws();
      if (this.text[this.pos] === ',') { this.pos++; continue; }
      if (this.text[this.pos] === '}') { this.pos++; break; }
      this.error('se esperaba "," o "}"');
    }
    return map;
  }

  parse_identifier_value() {
    IDENT_RE.lastIndex = this.pos;
    const m = IDENT_RE.exec(this.text);
    if (!m) this.error('identificador inválido');
    const ident = m[0];
    this.pos = IDENT_RE.lastIndex;
    if (ident === 'true') return true;
    if (ident === 'false') return false;
    if (ident === 'null' || ident === 'nil') return null;
    if (ident === 'inf') return Infinity;
    if (ident === 'nan') return NaN;
    this.skip_ws();
    if (this.text[this.pos] === '(') return this.parse_constructor(ident);
    // Identificador desnudo: se devuelve como cadena (p. ej. nombres de clase)
    return ident;
  }

  parse_constructor(name) {
    this.pos++; // (
    const args = [];
    for (;;) {
      this.skip_ws();
      if (this.text[this.pos] === ')') { this.pos++; break; }
      // Object(Class, "prop": value, ...) admite pares clave: valor
      const v = this.parse_value();
      this.skip_ws();
      if (this.text[this.pos] === ':') {
        this.pos++;
        const val = this.parse_value();
        args.push({ key: v, value: val });
      } else {
        args.push(v);
      }
      this.skip_ws();
      if (this.text[this.pos] === ',') { this.pos++; continue; }
      if (this.text[this.pos] === ')') { this.pos++; break; }
      this.error('se esperaba "," o ")"');
    }
    return build_constructor(name, args);
  }
}

function num(v) { return typeof v === 'number' ? v : Number(v) || 0; }

/** Construye el valor de un constructor Variant a partir de sus argumentos. */
function build_constructor(name, args) {
  const a = args;
  switch (name) {
    case 'Vector2': return new Vector2(num(a[0]), num(a[1]));
    case 'Vector2i': return new Vector2i(num(a[0]), num(a[1]));
    case 'Vector3': return new Vector3(num(a[0]), num(a[1]), num(a[2]));
    case 'Vector3i': return new Vector3i(num(a[0]), num(a[1]), num(a[2]));
    case 'Vector4': return new Vector4(num(a[0]), num(a[1]), num(a[2]), num(a[3]));
    case 'Color': return new Color(num(a[0]), num(a[1]), num(a[2]), a[3] === undefined ? 1 : num(a[3]));
    case 'Rect2':
      if (a[0] instanceof Vector2) return new Rect2(a[0], a[1]);
      return new Rect2(num(a[0]), num(a[1]), num(a[2]), num(a[3]));
    case 'Rect2i':
      if (a[0] instanceof Vector2) return new Rect2(a[0], a[1]);
      return new Rect2(num(a[0]), num(a[1]), num(a[2]), num(a[3]));
    case 'Transform2D':
      if (a[0] instanceof Vector2) return new Transform2D(a[0], a[1], a[2]);
      return new Transform2D(
        new Vector2(num(a[0]), num(a[1])), new Vector2(num(a[2]), num(a[3])), new Vector2(num(a[4]), num(a[5])));
    case 'Transform3D':
      if (a[0] instanceof Basis) return new Transform3D(a[0], a[1]);
      return new Transform3D(
        new Basis(new Vector3(num(a[0]), num(a[1]), num(a[2])), new Vector3(num(a[3]), num(a[4]), num(a[5])), new Vector3(num(a[6]), num(a[7]), num(a[8]))),
        new Vector3(num(a[9]), num(a[10]), num(a[11])));
    case 'Basis':
      return new Basis(new Vector3(num(a[0]), num(a[1]), num(a[2])), new Vector3(num(a[3]), num(a[4]), num(a[5])), new Vector3(num(a[6]), num(a[7]), num(a[8])));
    case 'Quaternion': return new Quaternion(num(a[0]), num(a[1]), num(a[2]), num(a[3]));
    case 'Plane': return new Plane(new Vector3(num(a[0]), num(a[1]), num(a[2])), num(a[3]));
    case 'AABB':
      if (a[0] instanceof Vector3) return new AABB(a[0], a[1]);
      return new AABB(new Vector3(num(a[0]), num(a[1]), num(a[2])), new Vector3(num(a[3]), num(a[4]), num(a[5])));
    case 'NodePath': return new NodePath(a[0] instanceof NodePath ? a[0].path : String(a[0] ?? ''));
    case 'StringName': return new StringName(a[0] instanceof StringName ? a[0].name : String(a[0] ?? ''));
    case 'ExtResource': return new ExtResourceRef(String(a[0] ?? ''));
    case 'SubResource': return new SubResourceRef(String(a[0] ?? ''));
    case 'Object': {
      const cls = String(a[0] ?? 'Object');
      const props = new Map();
      for (let i = 1; i < a.length; i++) {
        const item = a[i];
        if (item && typeof item === 'object' && 'key' in item) props.set(String(item.key), item.value);
      }
      return new ObjectLiteral(cls, props);
    }
    default:
      if (name.startsWith('Packed') && name.endsWith('Array')) return new PackedArray(name, a.slice());
      if (name === 'Projection') return new PackedArray('Projection', a.slice());
      return new PackedArray(name, a.slice());
  }
}

/** Parsea un valor Variant desde texto. */
export function parse_variant(text) {
  return new VariantParser(text).parse_all();
}

// ═══════════════════════════════════════════════════════════
// PARSER DE DOCUMENTO
// ═══════════════════════════════════════════════════════════

/** Cuenta si los paréntesis/corchetes/llaves están balanceados (ignorando cadenas). */
export function is_balanced(text) {
  let depth = 0, inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === '\\') { i++; continue; }
      if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
  }
  return depth <= 0 && !inStr;
}

/** Parsea una cabecera `[tag clave=valor ...]` y devuelve {tag, attrs}. */
export function parse_section_header(line) {
  const s = String(line).trim();
  if (!s.startsWith('[') || !s.endsWith(']')) throw new Error(`tscn: cabecera inválida: ${line}`);
  const inner = s.slice(1, -1);
  const tagMatch = inner.match(/^([A-Za-z_][A-Za-z0-9_]*)/);
  if (!tagMatch) throw new Error(`tscn: cabecera sin etiqueta: ${line}`);
  const tag = tagMatch[1];
  const attrs = {};
  const p = new VariantParser(inner.slice(tagMatch[0].length));
  for (;;) {
    p.skip_ws();
    if (p.pos >= p.text.length) break;
    IDENT_RE.lastIndex = p.pos;
    const km = IDENT_RE.exec(p.text);
    if (!km) p.error('se esperaba un atributo');
    const key = km[0];
    p.pos = IDENT_RE.lastIndex;
    p.skip_ws();
    if (p.text[p.pos] !== '=') p.error(`se esperaba "=" tras "${key}"`);
    p.pos++;
    attrs[key] = p.parse_value();
  }
  return { tag, attrs };
}

/**
 * Parsea un .tscn/.tres completo.
 * Lanza Error con información de línea si el texto es inválido.
 */
export function parse_tscn(text) {
  const src = String(text ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = src.split('\n');
  const doc = new TSCNDocument();
  let current = null;      // nodo o sub-recurso activo
  let currentKind = '';    // 'node' | 'sub' | 'ext' | 'connection' | 'editable' | 'header'
  let seenHeader = false;

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    const trimmed = line.trim();
    if (trimmed === '') continue;
    if (trimmed.startsWith(';')) continue; // comentario

    if (trimmed.startsWith('[')) {
      // Cabecera de sección (puede ocupar varias líneas si contiene arrays)
      let headerText = trimmed;
      while (!is_balanced(headerText) && i + 1 < lines.length) {
        i++;
        headerText += '\n' + lines[i];
      }
      const { tag, attrs } = parse_section_header(headerText);
      current = null;
      currentKind = tag;
      if (tag === 'gd_scene' || tag === 'gd_resource') {
        doc.header = tag;
        doc.format = attrs.format ?? 3;
        doc.uid = attrs.uid ?? '';
        doc.load_steps = attrs.load_steps ?? 0;
        if (attrs.type !== undefined) doc.resource_type = String(attrs.type);
        seenHeader = true;
      } else if (tag === 'ext_resource') {
        doc.ext_resources.push(new ExtResource(String(attrs.type ?? ''), String(attrs.path ?? ''), String(attrs.id ?? ''), String(attrs.uid ?? '')));
      } else if (tag === 'sub_resource') {
        current = doc.add_sub(String(attrs.type ?? ''), String(attrs.id ?? ''));
      } else if (tag === 'node') {
        const node = new TSCNNode(String(attrs.name ?? ''), String(attrs.type ?? ''), String(attrs.parent ?? ''));
        if (attrs.index !== undefined) node.index = Math.trunc(Number(attrs.index));
        if (attrs.instance instanceof ExtResourceRef) node.instance = attrs.instance;
        if (attrs.instance_placeholder instanceof ExtResourceRef) node.instance_placeholder = attrs.instance_placeholder;
        if (Array.isArray(attrs.groups)) node.groups = attrs.groups.map(String);
        if (attrs.node_paths instanceof PackedArray) node.node_paths = attrs.node_paths.values.map(String);
        else if (Array.isArray(attrs.node_paths)) node.node_paths = attrs.node_paths.map(String);
        if (attrs.owner !== undefined) node.owner = String(attrs.owner);
        doc.nodes.push(node);
        current = node;
      } else if (tag === 'connection') {
        const binds = attrs.binds instanceof PackedArray ? attrs.binds.values : (Array.isArray(attrs.binds) ? attrs.binds : []);
        doc.connections.push(new TSCNConnection(
          String(attrs.signal ?? ''), String(attrs.from ?? ''), String(attrs.to ?? ''),
          String(attrs.method ?? ''), Math.trunc(Number(attrs.flags ?? 0)), binds));
      } else if (tag === 'editable') {
        if (attrs.path !== undefined) doc.editable.push(String(attrs.path));
      } else {
        // Sección desconocida: se ignora pero se sigue parseando
        currentKind = 'unknown';
      }
      continue;
    }

    // Línea `clave = valor` (el valor puede continuar en líneas siguientes)
    const eq = find_top_level_equals(trimmed);
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let valueText = trimmed.slice(eq + 1).trim();
    while (!is_balanced(valueText) && i + 1 < lines.length) {
      i++;
      valueText += '\n' + lines[i];
    }
    const value = parse_variant(valueText);
    if (current instanceof TSCNNode || current instanceof SubResource) {
      current.properties.push({ name: key, value });
    } else if (currentKind === 'gd_resource' || currentKind === 'gd_scene') {
      doc.properties.push({ name: key, value });
    }
  }

  if (!seenHeader) {
    // Un .tres sin cabecera se trata como recurso genérico
    doc.header = 'gd_resource';
  }
  return doc;
}

/** Busca el primer "=" fuera de cadenas y paréntesis. */
function find_top_level_equals(text) {
  let depth = 0, inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; continue; }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === '=' && depth === 0) return i;
  }
  return -1;
}

// ═══════════════════════════════════════════════════════════
// ESCRITOR
// ═══════════════════════════════════════════════════════════

/** Ordena propiedades por nombre (estable y determinista). */
function sorted_props(props) {
  return props.slice().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Escribe el documento completo como texto .tscn. */
export function write_tscn(doc) {
  const out = [];
  const headerName = doc.header || 'gd_scene';
  const steps = doc.load_steps && doc.load_steps > 0 ? doc.load_steps : (1 + doc.ext_resources.length + doc.sub_resources.length);
  let header = `[${headerName} load_steps=${steps} format=${doc.format || 3}`;
  if (headerName === 'gd_resource' && doc.resource_type) header += ` type=${escape_string(doc.resource_type)}`;
  if (doc.uid) header += ` uid=${escape_string(doc.uid)}`;
  header += ']';
  out.push(header);

  for (const e of doc.ext_resources) {
    let line = `[ext_resource type=${escape_string(e.type)} path=${escape_string(e.path)} id=${escape_string(e.id)}`;
    if (e.uid) line += ` uid=${escape_string(e.uid)}`;
    line += ']';
    out.push(line);
  }

  for (const s of doc.sub_resources) {
    out.push(`[sub_resource type=${escape_string(s.type)} id=${escape_string(s.id)}]`);
    for (const p of sorted_props(s.properties)) out.push(`${p.name} = ${format_variant(p.value)}`);
  }

  for (const p of sorted_props(doc.properties || [])) out.push(`${p.name} = ${format_variant(p.value)}`);

  for (const n of doc.nodes) {
    let line = `[node name=${escape_string(n.name)}`;
    if (n.type) line += ` type=${escape_string(n.type)}`;
    line += ` parent=${escape_string(n.parent ?? '')}`;
    if (n.index >= 0) line += ` index="${n.index}"`;
    if (n.instance) line += ` instance=ExtResource(${escape_string(n.instance.id)})`;
    if (n.instance_placeholder) line += ` instance_placeholder=ExtResource(${escape_string(n.instance_placeholder.id)})`;
    if (n.owner) line += ` owner=${escape_string(n.owner)}`;
    if (n.groups && n.groups.length) line += ` groups=[${n.groups.map(escape_string).join(', ')}]`;
    if (n.node_paths && n.node_paths.length) line += ` node_paths=PackedStringArray(${n.node_paths.map(escape_string).join(', ')})`;
    line += ']';
    out.push(line);
    for (const p of sorted_props(n.properties)) out.push(`${p.name} = ${format_variant(p.value)}`);
  }

  for (const c of doc.connections) {
    let line = `[connection signal=${escape_string(c.signal)} from=${escape_string(c.from)} to=${escape_string(c.to)} method=${escape_string(c.method)}`;
    if (c.flags) line += ` flags=${Math.trunc(c.flags)}`;
    if (c.binds && c.binds.length) line += ` binds=[${c.binds.map(format_variant).join(', ')}]`;
    line += ']';
    out.push(line);
  }

  for (const path of doc.editable) out.push(`[editable path=${escape_string(path)}]`);

  return out.join('\n') + '\n';
}

/** Compara dos documentos de forma estructural (para pruebas de roundtrip). */
export function documents_equal(a, b) {
  return deep_equal(doc_to_plain(a), doc_to_plain(b));
}

function doc_to_plain(doc) {
  return {
    header: doc.header,
    format: doc.format,
    uid: doc.uid,
    resource_type: doc.resource_type,
    ext: doc.ext_resources.map(e => [e.type, e.path, e.id, e.uid]),
    sub: doc.sub_resources.map(s => [s.type, s.id, s.properties.map(p => [p.name, plain_value(p.value)])]),
    props: (doc.properties || []).map(p => [p.name, plain_value(p.value)]),
    nodes: doc.nodes.map(n => [n.name, n.type, n.parent, n.index, n.instance ? n.instance.id : null, n.groups.slice(), n.properties.map(p => [p.name, plain_value(p.value)])]),
    connections: doc.connections.map(c => [c.signal, c.from, c.to, c.method, c.flags, c.binds.map(plain_value)]),
    editable: doc.editable.slice(),
  };
}

/** Convierte un Variant a una estructura comparable (resuelve refs y mapas). */
export function plain_value(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof ExtResourceRef) return { ext: v.id };
  if (v instanceof SubResourceRef) return { sub: v.id };
  if (v instanceof PackedArray) return { packed: v.type, values: v.values.map(plain_value) };
  if (v instanceof ObjectLiteral) {
    const o = { object: v.class_name };
    for (const [k, val] of v.properties) o[String(k)] = plain_value(val);
    return o;
  }
  if (v instanceof Map) {
    const o = {};
    for (const [k, val] of v) o[String(k)] = plain_value(val);
    return o;
  }
  if (Array.isArray(v)) return v.map(plain_value);
  if (v instanceof Vector2) return `V2(${round(v.x)},${round(v.y)})`;
  if (v instanceof Vector3) return `V3(${round(v.x)},${round(v.y)},${round(v.z)})`;
  if (v instanceof Color) return `C(${round(v.r)},${round(v.g)},${round(v.b)},${round(v.a)})`;
  if (v instanceof Rect2) return `R(${round(v.position.x)},${round(v.position.y)},${round(v.size.x)},${round(v.size.y)})`;
  if (v instanceof Transform2D) return `T2(${round(v.x.x)},${round(v.x.y)},${round(v.y.x)},${round(v.y.y)},${round(v.origin.x)},${round(v.origin.y)})`;
  if (v instanceof Transform3D) return `T3(${v.basis.to_string()}|${v.origin.to_string()})`;
  if (v instanceof Basis) return `B(${v.to_string()})`;
  if (v instanceof NodePath) return `NP(${v.path})`;
  if (v instanceof StringName) return `SN(${v.name})`;
  if (typeof v === 'number') return round(v);
  return v;
}

function round(n) { return Math.round(n * 1e6) / 1e6; }

function deep_equal(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deep_equal(x, b[i]));
  if (typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every(k => deep_equal(a[k], b[k]));
  }
  return false;
}

/** Convierte un documento a diccionario JSON-friendly (depuración). */
export function tscn_to_dict(doc) { return doc_to_plain(doc); }

/** Crea un id de recurso único dentro del documento. */
export function make_resource_id(prefix, doc, index = 1) {
  let id = `${prefix}_${index}`;
  let n = index;
  while (doc && (doc.ext_resources.some(e => e.id === id) || doc.sub_resources.some(s => s.id === id))) {
    n++;
    id = `${prefix}_${n}`;
  }
  return id;
}

/** Resuelve las referencias ExtResource/SubResource a objetos del documento. */
export function resolve_document_refs(doc, resolver) {
  const visit = (v) => {
    if (v instanceof ExtResourceRef) return resolver.ext(v);
    if (v instanceof SubResourceRef) return resolver.sub(v);
    if (Array.isArray(v)) return v.map(visit);
    if (v instanceof Map) { const m = new Map(); for (const [k, val] of v) m.set(k, visit(val)); return m; }
    return v;
  };
  for (const s of doc.sub_resources) for (const p of s.properties) p.value = visit(p.value);
  for (const n of doc.nodes) for (const p of n.properties) p.value = visit(p.value);
  for (const c of doc.connections) c.binds = c.binds.map(visit);
  for (const p of doc.properties) p.value = visit(p.value);
  return doc;
}

export { Variant };
