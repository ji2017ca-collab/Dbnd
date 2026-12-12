/**
 * gdscript_builtins.js — Funciones globales y métodos nativos disponibles en
 * GDScript (equivalente a @GlobalScope y a los métodos de los tipos Variant).
 *
 * El intérprete consulta este módulo para resolver:
 *   - funciones globales: print(), range(), load(), randf()...
 *   - constructores de tipos Variant: Vector2(), Color(), NodePath()...
 *   - métodos de instancia de String, Array, Dictionary, Vector2/3, Color...
 *
 * Ninguna función toca el DOM. Los efectos externos (carga de recursos) se
 * delegan en `resource_provider`, que gdscript.js rellena al cargarse.
 */

import {
  Vector2, Vector2i, Vector3, Vector3i, Vector4, Color, Rect2, Rect2i,
  Transform2D, Transform3D, Basis, Quaternion, AABB, Plane, Projection,
  NodePath, StringName, Callable, Signal, Variant, TAU, PI, INF,
  is_equal_approx, is_zero_approx, deg_to_rad, rad_to_deg, lerp, clamp,
  snapped, sign, move_toward, posmod, wrap, nearest_po2, inverse_lerp,
  smoothstep, remap, randf, randf_range, randfn, randi, randi_range, randomize, seed,
} from '../core/variant.js';
import { print as engine_print, push_error as engine_push_error, push_warning as engine_push_warning } from '../core/object.js';
import { ClassDB } from '../core/class_db.js';

/**
 * Proveedor de recursos. gdscript.js lo conecta para que load()/preload()
 * puedan resolver scripts y escenas del proyecto.
 * @type {{load: ((path: string) => any) | null}}
 */
export const resource_provider = { load: null };

// ═══════════════════════════════════════════════════════════
// CONSTANTES GLOBALES
// ═══════════════════════════════════════════════════════════

/** Códigos de tipo de Godot (Variant::Type), usados por type_of(). */
export const TYPE_NIL = 0;
export const TYPE_BOOL = 1;
export const TYPE_INT = 2;
export const TYPE_FLOAT = 3;
export const TYPE_STRING = 4;
export const TYPE_VECTOR2 = 5;
export const TYPE_VECTOR2I = 6;
export const TYPE_RECT2 = 7;
export const TYPE_RECT2I = 8;
export const TYPE_VECTOR3 = 9;
export const TYPE_VECTOR3I = 10;
export const TYPE_TRANSFORM2D = 11;
export const TYPE_VECTOR4 = 12;
export const TYPE_VECTOR4I = 13;
export const TYPE_PLANE = 14;
export const TYPE_QUATERNION = 15;
export const TYPE_AABB = 16;
export const TYPE_BASIS = 17;
export const TYPE_TRANSFORM3D = 18;
export const TYPE_PROJECTION = 19;
export const TYPE_COLOR = 20;
export const TYPE_STRING_NAME = 21;
export const TYPE_NODE_PATH = 22;
export const TYPE_RID = 23;
export const TYPE_OBJECT = 24;
export const TYPE_CALLABLE = 25;
export const TYPE_SIGNAL = 26;
export const TYPE_DICTIONARY = 27;
export const TYPE_ARRAY = 28;
export const TYPE_PACKED_BYTE_ARRAY = 29;
export const TYPE_PACKED_INT32_ARRAY = 30;
export const TYPE_PACKED_FLOAT32_ARRAY = 31;
export const TYPE_PACKED_STRING_ARRAY = 32;
export const TYPE_PACKED_VECTOR2_ARRAY = 33;
export const TYPE_PACKED_VECTOR3_ARRAY = 34;

export const GLOBAL_CONSTANTS = {
  PI, TAU,
  INF: Infinity,
  NAN: NaN,
  TYPE_NIL, TYPE_BOOL, TYPE_INT, TYPE_FLOAT, TYPE_STRING, TYPE_VECTOR2, TYPE_VECTOR2I,
  TYPE_RECT2, TYPE_RECT2I, TYPE_VECTOR3, TYPE_VECTOR3I, TYPE_TRANSFORM2D, TYPE_VECTOR4,
  TYPE_VECTOR4I, TYPE_PLANE, TYPE_QUATERNION, TYPE_AABB, TYPE_BASIS, TYPE_TRANSFORM3D,
  TYPE_PROJECTION, TYPE_COLOR, TYPE_STRING_NAME, TYPE_NODE_PATH, TYPE_RID, TYPE_OBJECT,
  TYPE_CALLABLE, TYPE_SIGNAL, TYPE_DICTIONARY, TYPE_ARRAY,
  SIDE_LEFT: 0, SIDE_TOP: 1, SIDE_RIGHT: 2, SIDE_BOTTOM: 3,
  CORNER_TOP_LEFT: 0, CORNER_TOP_RIGHT: 1, CORNER_BOTTOM_RIGHT: 2, CORNER_BOTTOM_LEFT: 3,
  VERTICAL: 1, HORIZONTAL: 0,
  CLOCKWISE: 0, COUNTERCLOCKWISE: 1,
  OK: 0, FAILED: 1, ERR_BUG: 47, ERR_INVALID_PARAMETER: 31, ERR_DOES_NOT_EXIST: 30,
  ERR_UNAVAILABLE: 2, ERR_FILE_NOT_FOUND: 7,
  CONNECT_DEFERRED: 1, CONNECT_PERSIST: 2, CONNECT_ONE_SHOT: 4, CONNECT_REFERENCE_COUNTED: 8,
  KEY_ESCAPE: 4194305, KEY_ENTER: 4194309, KEY_SPACE: 32, KEY_LEFT: 4194319,
  KEY_RIGHT: 4194321, KEY_UP: 4194320, KEY_DOWN: 4194322,
  MOUSE_BUTTON_LEFT: 1, MOUSE_BUTTON_RIGHT: 2, MOUSE_BUTTON_MIDDLE: 3,
  PROPERTY_HINT_NONE: 0, PROPERTY_USAGE_DEFAULT: 6,
  EULER_ORDER_XYZ: 0, EULER_ORDER_XZY: 1, EULER_ORDER_YXZ: 2, EULER_ORDER_YZX: 3,
  EULER_ORDER_ZXY: 4, EULER_ORDER_ZYX: 5,
};

// ═══════════════════════════════════════════════════════════
// CONSTRUCTORES DE TIPOS VARIANT
// ═══════════════════════════════════════════════════════════

/** Referencia débil mínima compatible con weakref()/WeakRef.get_ref(). */
export class GDScriptWeakRef {
  constructor(target) { this.__target = target; }
  get_ref() { return this.__target && this.__target.__freed ? null : this.__target; }
  to_string() { return '<WeakRef>'; }
}

/**
 * Constructores de los tipos Variant. Cada entrada recibe los argumentos de la
 * llamada GDScript y devuelve el valor correspondiente.
 */
export const VARIANT_CONSTRUCTORS = {
  Vector2: (args) => new Vector2(num(args[0]), num(args[1])),
  Vector2i: (args) => new Vector2i(Math.round(num(args[0])), Math.round(num(args[1]))),
  Vector3: (args) => new Vector3(num(args[0]), num(args[1]), num(args[2])),
  Vector3i: (args) => new Vector3i(Math.round(num(args[0])), Math.round(num(args[1])), Math.round(num(args[2]))),
  Vector4: (args) => new Vector4(num(args[0]), num(args[1]), num(args[2]), num(args[3])),
  Color: (args) => {
    if (typeof args[0] === 'string') return new Color(args[0]);
    return new Color(num(args[0]), num(args[1]), num(args[2]), args.length > 3 ? num(args[3]) : 1);
  },
  Rect2: (args) => {
    if (args.length === 1) return new Rect2(args[0]);
    if (args.length === 2 && args[0] instanceof Vector2) return new Rect2(args[0], args[1]);
    return new Rect2(num(args[0]), num(args[1]), num(args[2]), num(args[3]));
  },
  Rect2i: (args) => new Rect2i(num(args[0]), num(args[1]), num(args[2]), num(args[3])),
  Transform2D: (args) => {
    if (args.length === 0) return new Transform2D();
    if (args.length === 2 && typeof args[0] === 'number') return new Transform2D(args[0], args[1]);
    if (args.length === 1) return new Transform2D(args[0]);
    return new Transform2D(args[0], args[1], args[2] || new Vector2());
  },
  Transform3D: (args) => {
    if (args.length === 0) return new Transform3D();
    if (args.length === 1) return new Transform3D(args[0]);
    return new Transform3D(args[0], args[1] || new Vector3());
  },
  Basis: (args) => {
    if (args.length === 0) return new Basis();
    if (args.length === 1) return new Basis(args[0]);
    return new Basis(args[0], args[1], args[2]);
  },
  Quaternion: (args) => {
    if (args.length === 0) return new Quaternion();
    if (args.length === 2) return Quaternion.from_axis_angle(args[0], num(args[1]));
    return new Quaternion(num(args[0]), num(args[1]), num(args[2]), num(args[3]));
  },
  AABB: (args) => new AABB(args[0] || new Vector3(), args[1] || new Vector3()),
  Plane: (args) => new Plane(args[0] || new Vector3(0, 1, 0), num(args[1])),
  Projection: (args) => new Projection(),
  NodePath: (args) => (args[0] instanceof NodePath ? args[0] : new NodePath(String(args[0] ?? ''))),
  StringName: (args) => new StringName(String(args[0] ?? '')),
  Callable: (args) => {
    if (args.length === 0) return new Callable(null, '');
    if (args.length === 1 && typeof args[0] === 'function') return new Callable(null, args[0]);
    return new Callable(args[0], String(args[1] ?? ''));
  },
  Signal: (args) => new Signal(args[0] || null, String(args[1] ?? '')),
  WeakRef: (args) => new GDScriptWeakRef(args[0]),
  String: (args) => to_str(args[0] ?? ''),
};

/** Métodos estáticos de las clases Variant: Color.html(), String.num()... */
export const VARIANT_STATIC_METHODS = {
  Color: {
    html: (args) => Color.from_string(to_str(args[0]), args[1] instanceof Color ? args[1] : new Color(1, 1, 1, 1)),
    from_hsv: (args) => Color.from_hsv(num(args[0]), num(args[1]), num(args[2]), args.length > 3 ? num(args[3]) : 1),
    from_rgba: (args) => Color.from_rgba(num(args[0]), num(args[1]), num(args[2]), args.length > 3 ? num(args[3]) : 255),
    from_string: (args) => Color.from_string(to_str(args[0]), args[1] instanceof Color ? args[1] : new Color(1, 1, 1, 1)),
  },
  String: {
    num: (args) => {
      const n = num(args[0]);
      const decimals = args.length > 1 ? Math.trunc(num(args[1])) : -1;
      return decimals >= 0 ? n.toFixed(decimals) : String(n);
    },
    chr: (args) => String.fromCodePoint(Math.trunc(num(args[0]))),
    humanize_size: (args) => humanize_size(num(args[0])),
  },
  Vector2: {
    from_angle: (args) => new Vector2(Math.cos(num(args[0])), Math.sin(num(args[0]))),
  },
  Transform2D: {
    from_rotation: (args) => Transform2D.from_rotation(num(args[0])),
    from_scale: (args) => Transform2D.from_scale(args[0] instanceof Vector2 ? args[0] : new Vector2(1, 1)),
  },
  Transform3D: {
    from_quaternion: (args) => new Transform3D(new Basis(args[0] instanceof Quaternion ? args[0] : new Quaternion())),
  },
  Basis: {
    from_euler: (args) => new Basis().from_euler(args[0] instanceof Vector3 ? args[0] : new Vector3()),
    from_scale: (args) => Basis.from_scale(args[0] instanceof Vector3 ? args[0] : new Vector3(1, 1, 1)),
    from_axis_angle: (args) => new Basis().from_axis_angle(args[0] instanceof Vector3 ? args[0] : new Vector3(0, 1, 0), num(args[1])),
  },
};

// ═══════════════════════════════════════════════════════════
// CONVERSIÓN Y COMPARACIÓN
// ═══════════════════════════════════════════════════════════

/** Número seguro (NaN -> 0 no; conserva el valor numérico). */
export function num(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === null || v === undefined) return 0;
  if (v instanceof Vector2 || v instanceof Vector3) return v.x;
  const n = Number(v);
  return Number.isNaN(n) ? 0 : n;
}

/** Convierte cualquier valor a texto como lo hace str() de Godot. */
export function to_str(v) {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return '<null>';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') {
    if (Number.isInteger(v)) return String(v);
    if (!Number.isFinite(v)) return v > 0 ? 'inf' : (v < 0 ? '-inf' : 'nan');
    return String(Math.round(v * 1e6) / 1e6);
  }
  if (Array.isArray(v)) return '[' + v.map(to_str).join(', ') + ']';
  if (v instanceof Map) return '{' + Array.from(v.entries()).map(([k, val]) => `${to_str(k)}: ${to_str(val)}`).join(', ') + '}';
  if (v instanceof StringName || v instanceof NodePath) return v.toString();
  if (v && typeof v.to_string === 'function') return v.to_string();
  if (v && typeof v.toString === 'function' && v.toString !== Object.prototype.toString) return v.toString();
  return String(v);
}

/** Verdad lógica de GDScript. */
export function truthy(v) {
  if (v === null || v === undefined) return false;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0 && !Number.isNaN(v);
  if (typeof v === 'string') return v.length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof Map) return v.size > 0;
  return true;
}

/** Igualdad profunda (arrays, diccionarios y tipos Variant). */
export function deep_equal(a, b) {
  if (a === b) return true;
  if (a === null || a === undefined) return b === null || b === undefined;
  if (b === null || b === undefined) return false;
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  if (a instanceof Vector2 && b instanceof Vector2) return a.x === b.x && a.y === b.y;
  if (a instanceof Vector3 && b instanceof Vector3) return a.x === b.x && a.y === b.y && a.z === b.z;
  if (a instanceof Color && b instanceof Color) return a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a;
  if (a instanceof StringName && b instanceof StringName) return a.name === b.name;
  if (a instanceof StringName) return a.name === to_str(b);
  if (b instanceof StringName) return b.name === to_str(a);
  if (a instanceof NodePath && b instanceof NodePath) return a.path === b.path;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deep_equal(a[i], b[i])) return false;
    return true;
  }
  if (a instanceof Map && b instanceof Map) {
    if (a.size !== b.size) return false;
    for (const [k, v] of a) {
      if (!b.has(k)) return false;
      if (!deep_equal(v, b.get(k))) return false;
    }
    return true;
  }
  if (a instanceof Map || b instanceof Map) return false;
  if (a instanceof Object && b instanceof Object) return a === b;
  return false;
}

/** Comparación ordenada (devuelve negativo, cero o positivo). */
export function compare_values(a, b) {
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : (a > b ? 1 : 0);
  if (a === b) return 0;
  const na = num(a), nb = num(b);
  return na < nb ? -1 : (na > nb ? 1 : 0);
}

/** type_of() de Godot: código numérico TYPE_*. */
export function type_code_of(v) {
  if (v === null || v === undefined) return TYPE_NIL;
  if (typeof v === 'boolean') return TYPE_BOOL;
  if (typeof v === 'number') return Number.isInteger(v) ? TYPE_INT : TYPE_FLOAT;
  if (typeof v === 'string') return TYPE_STRING;
  if (v instanceof StringName) return TYPE_STRING_NAME;
  if (v instanceof NodePath) return TYPE_NODE_PATH;
  if (v instanceof Vector2) return TYPE_VECTOR2;
  if (v instanceof Vector2i) return TYPE_VECTOR2I;
  if (v instanceof Vector3) return TYPE_VECTOR3;
  if (v instanceof Vector3i) return TYPE_VECTOR3I;
  if (v instanceof Vector4) return TYPE_VECTOR4;
  if (v instanceof Rect2i) return TYPE_RECT2I;
  if (v instanceof Rect2) return TYPE_RECT2;
  if (v instanceof Transform2D) return TYPE_TRANSFORM2D;
  if (v instanceof Transform3D) return TYPE_TRANSFORM3D;
  if (v instanceof Basis) return TYPE_BASIS;
  if (v instanceof Quaternion) return TYPE_QUATERNION;
  if (v instanceof AABB) return TYPE_AABB;
  if (v instanceof Plane) return TYPE_PLANE;
  if (v instanceof Projection) return TYPE_PROJECTION;
  if (v instanceof Color) return TYPE_COLOR;
  if (v instanceof Callable) return TYPE_CALLABLE;
  if (v instanceof Signal) return TYPE_SIGNAL;
  if (Array.isArray(v)) return TYPE_ARRAY;
  if (v instanceof Map) return TYPE_DICTIONARY;
  return TYPE_OBJECT;
}

/** type_string() de Godot: nombre legible del tipo. */
export function type_name_of(v) {
  const code = type_code_of(v);
  const names = {
    0: 'Nil', 1: 'bool', 2: 'int', 3: 'float', 4: 'String', 5: 'Vector2', 6: 'Vector2i',
    7: 'Rect2', 8: 'Rect2i', 9: 'Vector3', 10: 'Vector3i', 11: 'Transform2D', 12: 'Vector4',
    14: 'Plane', 15: 'Quaternion', 16: 'AABB', 17: 'Basis', 18: 'Transform3D',
    19: 'Projection', 20: 'Color', 21: 'StringName', 22: 'NodePath', 24: 'Object',
    25: 'Callable', 26: 'Signal', 27: 'Dictionary', 28: 'Array',
  };
  return names[code] || 'Object';
}

/** Formato de tamaño legible para String.humanize_size(). */
function humanize_size(size) {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let i = 0;
  let s = size;
  while (s >= 1024 && i < units.length - 1) { s /= 1024; i++; }
  return i === 0 ? `${Math.round(s)} ${units[0]}` : `${s.toFixed(1)} ${units[i]}`;
}
// ═══════════════════════════════════════════════════════════
// FUNCIONES GLOBALES
// ═══════════════════════════════════════════════════════════

const NOT_HANDLED = { handled: false, value: null };
const handled = (value) => ({ handled: true, value });

/**
 * Sustituye marcadores {0}, {1}, {nombre} y {{ }} en una cadena de formato.
 * @param {string} fmt Cadena con marcadores.
 * @param {any} values Array o valor único (diccionario para marcadores con nombre).
 */
export function format_string(fmt, values) {
  const list = Array.isArray(values) ? values : [values];
  let out = '';
  for (let i = 0; i < fmt.length; i++) {
    const c = fmt[i];
    if (c === '{') {
      if (fmt[i + 1] === '{') { out += '{'; i++; continue; }
      const end = fmt.indexOf('}', i + 1);
      if (end < 0) { out += c; continue; }
      const key = fmt.slice(i + 1, end).trim();
      i = end;
      if (/^-?\d+$/.test(key)) {
        const idx = parseInt(key, 10);
        out += idx >= 0 ? to_str(list[idx]) : to_str(list[list.length + idx]);
      } else if (values instanceof Map && values.has(key)) {
        out += to_str(values.get(key));
      } else if (values && typeof values === 'object' && key in values) {
        out += to_str(values[key]);
      } else {
        out += '{' + key + '}';
      }
      continue;
    }
    out += c;
  }
  return out;
}

/**
 * Operador `%` de cadenas de Godot: "%s" % valor, "%d" % 3, "%s y %s" % [a, b].
 */
export function percent_format(fmt, values) {
  const list = Array.isArray(values) ? values : [values];
  let idx = 0;
  return String(fmt).replace(/%(-?\d+)?(\.\d+)?([sdcfxXo%])/g, (match, width, precision, conv) => {
    if (conv === '%') return '%';
    const value = list[idx++];
    let text;
    switch (conv) {
      case 'd':
      case 'i': text = String(Math.trunc(num(value))); break;
      case 'c': text = String.fromCodePoint(Math.trunc(num(value))); break;
      case 'f': text = num(value).toFixed(precision ? parseInt(precision.slice(1), 10) : 6); break;
      case 'x': text = (Math.trunc(num(value)) >>> 0).toString(16); break;
      case 'X': text = (Math.trunc(num(value)) >>> 0).toString(16).toUpperCase(); break;
      case 'o': text = (Math.trunc(num(value)) >>> 0).toString(8); break;
      default: text = to_str(value);
    }
    if (width) {
      const w = parseInt(width, 10);
      text = w >= 0 ? text.padStart(w, ' ') : text.padEnd(-w, ' ');
    }
    return text;
  });
}

/** Implementación de range() con 1, 2 o 3 argumentos. */
function make_range(args) {
  let start = 0, stop = 0, step = 1;
  if (args.length === 1) stop = Math.trunc(num(args[0]));
  else if (args.length === 2) { start = Math.trunc(num(args[0])); stop = Math.trunc(num(args[1])); }
  else { start = Math.trunc(num(args[0])); stop = Math.trunc(num(args[1])); step = Math.trunc(num(args[2])); }
  if (step === 0) { engine_push_error('range(): el paso no puede ser 0'); return []; }
  const out = [];
  if (step > 0) for (let i = start; i < stop; i += step) out.push(i);
  else for (let i = start; i > stop; i += step) out.push(i);
  return out;
}

/** min/max con dos argumentos o con un array. */
function min_max(args, isMax) {
  let list;
  if (args.length === 1 && Array.isArray(args[0])) list = args[0];
  else if (args.length === 1) return args[0];
  else list = args;
  if (list.length === 0) return 0;
  let best = list[0];
  for (const v of list) {
    if (isMax ? num(v) > num(best) : num(v) < num(best)) best = v;
  }
  return best;
}

/**
 * Resuelve una función global de GDScript.
 * @param {string} name Nombre de la función.
 * @param {any[]} args Argumentos ya evaluados.
 * @param {object} ctx Contexto del intérprete ({ interpreter, instance, cls }).
 * @returns {{handled: boolean, value: any}}
 */
export function call_global_function(name, args, ctx) {
  switch (name) {
    // ── Impresión ──────────────────────────────────────────
    case 'print': {
      const text = args.map(to_str).join('');
      engine_print(text);
      return handled(null);
    }
    case 'printt': {
      engine_print(args.map(to_str).join('\t'));
      return handled(null);
    }
    case 'prints': {
      engine_print(args.map(to_str).join(' '));
      return handled(null);
    }
    case 'printraw': {
      engine_print(args.map(to_str).join(''));
      return handled(null);
    }
    case 'printerr': {
      const text = args.map(to_str).join('');
      engine_print(text);
      if (globalThis.__gd_error) globalThis.__gd_error(text);
      return handled(null);
    }
    case 'print_debug': {
      engine_print(args.map(to_str).join(''));
      return handled(null);
    }
    case 'print_stack': {
      const stack = ctx?.interpreter?.get_stack_trace?.() ?? [];
      engine_print(stack.join('\n'));
      return handled(null);
    }
    case 'push_error':
    case 'PushError': {
      engine_push_error(args.map(to_str).join(''));
      return handled(null);
    }
    case 'push_warning': {
      engine_push_warning(args.map(to_str).join(''));
      return handled(null);
    }
    case 'breakpoint':
      return handled(null);

    // ── Conversión ─────────────────────────────────────────
    case 'str': return handled(args.map(to_str).join(''));
    case 'int': {
      const v = args[0];
      if (typeof v === 'boolean') return handled(v ? 1 : 0);
      if (typeof v === 'string') {
        const n = parseInt(v.trim(), 10);
        return handled(Number.isFinite(n) ? n : 0);
      }
      if (v instanceof Vector2 || v instanceof Vector3) return handled(Math.trunc(v.x));
      return handled(Math.trunc(num(v)));
    }
    case 'float': {
      const v = args[0];
      if (typeof v === 'string') {
        const n = parseFloat(v.trim());
        return handled(Number.isFinite(n) ? n : 0);
      }
      return handled(num(v));
    }
    case 'bool': return handled(truthy(args[0]));
    case 'String': return handled(to_str(args[0] ?? ''));
    case 'len': {
      const v = args[0];
      if (v === null || v === undefined) return handled(0);
      if (typeof v === 'string') return handled(v.length);
      if (Array.isArray(v)) return handled(v.length);
      if (v instanceof Map) return handled(v.size);
      if (typeof v.length === 'function') return handled(v.length());
      if (typeof v.length === 'number') return handled(v.length);
      return handled(0);
    }
    case 'range': return handled(make_range(args));
    case 'type_of': return handled(type_code_of(args[0]));
    case 'typeof': return handled(type_code_of(args[0]));
    case 'type_string': return handled(type_name_of(args[0]));
    case 'is_instance_valid': {
      const v = args[0];
      if (v === null || v === undefined) return handled(false);
      if (v.__freed) return handled(false);
      if (typeof v.is_queued_for_deletion === 'function' && v.is_queued_for_deletion()) return handled(false);
      return handled(true);
    }
    case 'is_instance_of': {
      const v = args[0], cls = args[1];
      if (!v || typeof v.is_class !== 'function') return handled(false);
      return handled(v.is_class(String(cls)));
    }
    case 'is_same': return handled(args[0] === args[1]);
    case 'hash': {
      const s = to_str(args[0]);
      let h = 0;
      for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
      return handled(h);
    }
    case 'weakref': return handled(new GDScriptWeakRef(args[0]));
    case 'var_to_str': return handled(to_str(args[0]));
    case 'str_to_var': {
      try { return handled(JSON.parse(String(args[0]))); } catch (e) { return handled(null); }
    }
    case 'var_to_bytes':
    case 'bytes_to_var':
      return handled(args[0] ?? null);

    // ── Matemáticas ────────────────────────────────────────
    case 'abs':
    case 'absf':
    case 'absi': return handled(Math.abs(num(args[0])));
    case 'min':
    case 'minf':
    case 'mini': return handled(min_max(args, false));
    case 'max':
    case 'maxf':
    case 'maxi': return handled(min_max(args, true));
    case 'clamp':
    case 'clampf':
    case 'clampi': return handled(clamp(num(args[0]), num(args[1]), num(args[2])));
    case 'lerp':
    case 'lerpf': {
      const a = args[0], b = args[1], t = num(args[2]);
      if (typeof a === 'number') return handled(lerp(a, b, t));
      if (a && typeof a.lerp === 'function') return handled(a.lerp(b, t));
      return handled(lerp(num(a), num(b), t));
    }
    case 'sign':
    case 'signf':
    case 'signi': return handled(sign(num(args[0])));
    case 'floor':
    case 'floorf':
    case 'floori': return handled(Math.floor(num(args[0])));
    case 'ceil':
    case 'ceilf':
    case 'ceili': return handled(Math.ceil(num(args[0])));
    case 'round':
    case 'roundf':
    case 'roundi': return handled(Math.round(num(args[0])));
    case 'sqrt': return handled(Math.sqrt(Math.max(0, num(args[0]))));
    case 'pow': return handled(Math.pow(num(args[0]), num(args[1])));
    case 'exp': return handled(Math.exp(num(args[0])));
    case 'log': return handled(Math.log(num(args[0])));
    case 'sin': return handled(Math.sin(num(args[0])));
    case 'cos': return handled(Math.cos(num(args[0])));
    case 'tan': return handled(Math.tan(num(args[0])));
    case 'asin': return handled(Math.asin(clamp(num(args[0]), -1, 1)));
    case 'acos': return handled(Math.acos(clamp(num(args[0]), -1, 1)));
    case 'atan': return handled(Math.atan(num(args[0])));
    case 'atan2': return handled(Math.atan2(num(args[0]), num(args[1])));
    case 'sinh': return handled(Math.sinh(num(args[0])));
    case 'cosh': return handled(Math.cosh(num(args[0])));
    case 'tanh': return handled(Math.tanh(num(args[0])));
    case 'deg_to_rad': return handled(deg_to_rad(num(args[0])));
    case 'rad_to_deg': return handled(rad_to_deg(num(args[0])));
    case 'snapped':
    case 'snappedf':
    case 'snappedi': {
      const v = args[0];
      if (v && typeof v.snapped === 'function') return handled(v.snapped(args[1]));
      return handled(snapped(num(v), num(args[1])));
    }
    case 'move_toward': {
      const from = args[0];
      if (from && typeof from.move_toward === 'function') return handled(from.move_toward(args[1], num(args[2])));
      return handled(move_toward(num(from), num(args[1]), num(args[2])));
    }
    case 'wrap':
    case 'wrapf':
    case 'wrapi': return handled(wrap(num(args[0]), num(args[1]), num(args[2])));
    case 'posmod':
    case 'fposmod': return handled(posmod(num(args[0]), num(args[1])));
    case 'nearest_po2': return handled(nearest_po2(Math.trunc(num(args[0]))));
    case 'inverse_lerp': return handled(inverse_lerp(num(args[0]), num(args[1]), num(args[2])));
    case 'smoothstep': return handled(smoothstep(num(args[0]), num(args[1]), num(args[2])));
    case 'remap': return handled(remap(num(args[0]), num(args[1]), num(args[2]), num(args[3]), num(args[4])));
    case 'pingpong': {
      const len = num(args[1]);
      const t = Math.abs(num(args[0])) % (len * 2);
      return handled(len === 0 ? 0 : (t <= len ? t : len * 2 - t));
    }
    case 'step_decimals': {
      const v = Math.abs(num(args[0]));
      let d = 0;
      while (d < 8 && Math.abs(Math.round(v * Math.pow(10, d)) - v * Math.pow(10, d)) > 1e-9) d++;
      return handled(d);
    }
    case 'is_equal_approx': return handled(is_equal_approx(num(args[0]), num(args[1])));
    case 'is_zero_approx': return handled(is_zero_approx(num(args[0])));
    case 'is_finite': return handled(Number.isFinite(num(args[0])));
    case 'fmod': return handled(num(args[0]) % num(args[1]));

    // ── Aleatoriedad ───────────────────────────────────────
    case 'randf': return handled(randf());
    case 'randf_range': return handled(randf_range(num(args[0]), num(args[1])));
    case 'randfn': return handled(randfn(num(args[0]), args.length > 1 ? num(args[1]) : 1));
    case 'randi': return handled(randi());
    case 'randi_range': return handled(randi_range(Math.trunc(num(args[0])), Math.trunc(num(args[1]))));
    case 'randomize': randomize(); return handled(null);
    case 'seed': seed(Math.trunc(num(args[0])) >>> 0); return handled(null);
    case 'rand_from_seed': {
      seed(Math.trunc(num(args[0])) >>> 0);
      return handled([randi(), randi()]);
    }

    // ── Recursos y clases ──────────────────────────────────
    case 'load':
    case 'preload': {
      const path = to_str(args[0]);
      const loader = resource_provider.load;
      if (!loader) {
        engine_push_error(`${name}("${path}"): no hay cargador de recursos disponible`);
        return handled(null);
      }
      try {
        return handled(loader(path, name === 'preload'));
      } catch (e) {
        engine_push_error(`${name}("${path}"): ${e.message}`);
        return handled(null);
      }
    }
    case 'Color8': {
      const r = Math.trunc(num(args[0])) & 255, g = Math.trunc(num(args[1])) & 255;
      const b = Math.trunc(num(args[2])) & 255, a = args.length > 3 ? Math.trunc(num(args[3])) & 255 : 255;
      return handled(new Color(r / 255, g / 255, b / 255, a / 255));
    }
    case 'Color':
      return handled(VARIANT_CONSTRUCTORS.Color(args));
    case 'assert': {
      // Normalmente se compila como AssertStmt; aquí solo validamos.
      if (!truthy(args[0])) engine_push_error(`Assertion failed: ${args.length > 1 ? to_str(args[1]) : ''}`);
      return handled(null);
    }
    case 'load_threaded_request':
    case 'load_threaded_get_status':
    case 'load_threaded_get':
      return handled(null);
    case 'instance_from_id': {
      const id = Math.trunc(num(args[0]));
      const tree = globalThis.__tree;
      if (tree && typeof tree.__nodes === 'object') {
        for (const n of tree.__nodes) if (n.__id === id) return handled(n);
      }
      return handled(null);
    }
    default:
      return NOT_HANDLED;
  }
}

/**
 * ¿Existe una función global con este nombre?
 * @param {string} name Nombre a consultar.
 */
export function has_global_function(name) {
  return call_global_function(name, [], null).handled;
}
// ═══════════════════════════════════════════════════════════
// MÉTODOS DE STRING
// ═══════════════════════════════════════════════════════════

/** Invierte el significado de una expresión regular simple (glob → regex). */
function glob_to_regex(pattern) {
  let out = '^';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*') out += '.*';
    else if (c === '?') out += '.';
    else if ('\\^$.|+()[]{}'.includes(c)) out += '\\' + c;
    else out += c;
  }
  return out + '$';
}

export const STRING_METHODS = {
  length: (s) => s.length,
  is_empty: (s) => s.length === 0,
  to_upper: (s) => s.toUpperCase(),
  to_lower: (s) => s.toLowerCase(),
  capitalize: (s) => (s.length ? s[0].toUpperCase() + s.slice(1).toLowerCase() : s),
  to_camel_case: (s) => s.toLowerCase().replace(/[_\s]+(.)/g, (m, c) => c.toUpperCase()),
  to_pascal_case: (s) => {
    const camel = s.toLowerCase().replace(/[_\s]+(.)/g, (m, c) => c.toUpperCase());
    return camel.length ? camel[0].toUpperCase() + camel.slice(1) : camel;
  },
  to_snake_case: (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[\s-]+/g, '_').toLowerCase(),
  strip_edges: (s, left = true, right = true) => {
    let out = s;
    if (truthy(left)) out = out.replace(/^\s+/, '');
    if (truthy(right)) out = out.replace(/\s+$/, '');
    return out;
  },
  lstrip: (s) => s.replace(/^\s+/, ''),
  rstrip: (s) => s.replace(/\s+$/, ''),
  begins_with: (s, what) => s.startsWith(to_str(what)),
  ends_with: (s, what) => s.endsWith(to_str(what)),
  contains: (s, what) => s.includes(to_str(what)),
  replace: (s, what, with_) => s.split(to_str(what)).join(to_str(with_)),
  replace_char: (s, what, with_) => s.split(to_str(what)).join(to_str(with_)),
  insert: (s, position, what) => {
    const p = clamp(Math.trunc(num(position)), 0, s.length);
    return s.slice(0, p) + to_str(what) + s.slice(p);
  },
  erase: (s, position, chars) => {
    const p = clamp(Math.trunc(num(position)), 0, s.length);
    return s.slice(0, p) + s.slice(p + Math.max(0, Math.trunc(num(chars))));
  },
  format: (s, values) => format_string(s, values),
  pad_zeros: (s, digits) => {
    const n = Math.trunc(num(digits));
    return s.padStart(n, '0');
  },
  is_valid_int: (s) => /^\s*[+-]?\d+\s*$/.test(s),
  is_valid_float: (s) => /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(s),
  is_valid_hex_number: (s) => /^\s*[+-]?(0x)?[0-9a-fA-F]+\s*$/.test(s),
  is_valid_identifier: (s) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(s),
  is_valid_ip_address: (s) => /^(\d{1,3}\.){3}\d{1,3}$/.test(s),
  is_absolute_path: (s) => s.startsWith('/') || /^[A-Za-z]:[\\/]/.test(s) || s.startsWith('res://') || s.startsWith('user://'),
  to_int: (s) => {
    const n = parseInt(s.trim(), 10);
    return Number.isFinite(n) ? n : 0;
  },
  to_float: (s) => {
    const n = parseFloat(s.trim());
    return Number.isFinite(n) ? n : 0;
  },
  hex_to_int: (s) => {
    const n = parseInt(s.trim().replace(/^0x/i, ''), 16);
    return Number.isFinite(n) ? n : 0;
  },
  bin_to_int: (s) => {
    const n = parseInt(s.trim().replace(/^0b/i, ''), 2);
    return Number.isFinite(n) ? n : 0;
  },
  substr: (s, from, len = -1) => {
    let start = Math.trunc(num(from));
    if (start < 0) start = Math.max(0, s.length + start);
    start = clamp(start, 0, s.length);
    const count = Math.trunc(num(len));
    if (count < 0) return s.slice(start);
    return s.slice(start, start + count);
  },
  left: (s, len) => s.slice(0, Math.max(0, Math.trunc(num(len)))),
  right: (s, len) => {
    const n = Math.max(0, Math.trunc(num(len)));
    return n === 0 ? '' : s.slice(-n);
  },
  find: (s, what, from = 0) => {
    const start = clamp(Math.trunc(num(from)), 0, s.length);
    return s.indexOf(to_str(what), start);
  },
  rfind: (s, what, from = -1) => {
    const needle = to_str(what);
    if (needle === '') return -1;
    const start = Math.trunc(num(from));
    if (start < 0) return s.lastIndexOf(needle);
    return s.lastIndexOf(needle, start);
  },
  count: (s, what, from = 0, to = 0) => {
    const needle = to_str(what);
    if (!needle) return 0;
    const start = clamp(Math.trunc(num(from)), 0, s.length);
    const end = Math.trunc(num(to)) <= 0 ? s.length : clamp(Math.trunc(num(to)), 0, s.length);
    const part = s.slice(start, end);
    let count = 0;
    let idx = part.indexOf(needle);
    while (idx >= 0) { count++; idx = part.indexOf(needle, idx + needle.length); }
    return count;
  },
  lpad: (s, minLength, character = ' ') => s.padStart(Math.max(0, Math.trunc(num(minLength))), to_str(character) || ' '),
  rpad: (s, minLength, character = ' ') => s.padEnd(Math.max(0, Math.trunc(num(minLength))), to_str(character) || ' '),
  repeat: (s, count) => s.repeat(Math.max(0, Math.trunc(num(count)))),
  split: (s, delimiter = '', allowEmpty = true) => {
    const d = to_str(delimiter);
    const keep = truthy(allowEmpty);
    let parts;
    if (d === '') parts = s.split('');
    else parts = s.split(d);
    return keep ? parts : parts.filter(p => p !== '');
  },
  split_lines: (s) => s.split(/\r?\n/),
  join: (s, parts) => (Array.isArray(parts) ? parts.map(to_str).join(s) : to_str(parts)),
  get_slice: (s, delimiter, slice) => {
    const parts = s.split(to_str(delimiter));
    const idx = Math.trunc(num(slice));
    return parts[idx < 0 ? parts.length + idx : idx] ?? '';
  },
  get_slice_count: (s, delimiter) => s.split(to_str(delimiter)).length,
  trim_prefix: (s, prefix) => (s.startsWith(to_str(prefix)) ? s.slice(to_str(prefix).length) : s),
  trim_suffix: (s, suffix) => (s.endsWith(to_str(suffix)) ? s.slice(0, s.length - to_str(suffix).length) : s),
  path_join: (s, file) => (s.endsWith('/') ? s + to_str(file) : s + '/' + to_str(file)),
  get_base_dir: (s) => {
    const idx = s.lastIndexOf('/');
    if (idx < 0) return '';
    if (idx === 0) return '/';
    return s.slice(0, idx);
  },
  get_file: (s) => {
    const idx = s.lastIndexOf('/');
    return idx < 0 ? s : s.slice(idx + 1);
  },
  get_extension: (s) => {
    const file = STRING_METHODS.get_file(s);
    const idx = file.lastIndexOf('.');
    return idx <= 0 ? '' : file.slice(idx + 1);
  },
  get_basename: (s) => {
    const idx = s.lastIndexOf('.');
    return idx <= 0 ? s : s.slice(0, idx);
  },
  match: (s, pattern) => new RegExp(glob_to_regex(to_str(pattern))).test(s),
  matchn: (s, pattern) => new RegExp(glob_to_regex(to_str(pattern)), 'i').test(s),
  to_utf8_buffer: (s) => Array.from(new TextEncoder().encode(s)),
  hex_encode: (s) => Array.from(s).map(c => c.charCodeAt(0).toString(16).padStart(2, '0')).join(''),
  uri_encode: (s) => encodeURIComponent(s),
  uri_decode: (s) => decodeURIComponent(s),
  json_escape: (s) => JSON.stringify(s).slice(1, -1),
  reverse: (s) => Array.from(s).reverse().join(''),
  dedent: (s) => {
    const lines = s.split('\n');
    let min = Infinity;
    for (const line of lines) {
      if (!line.trim()) continue;
      min = Math.min(min, line.length - line.trimStart().length);
    }
    if (!Number.isFinite(min)) return s;
    return lines.map(l => l.slice(min)).join('\n');
  },
  hash: (s) => {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return h;
  },
  unicode_at: (s, index) => s.codePointAt(Math.trunc(num(index))) ?? 0,
  char_at: (s, index) => s[Math.trunc(num(index))] ?? '',
  begins_with_suffix: () => false,
  to_string: (s) => s,
};

// ═══════════════════════════════════════════════════════════
// MÉTODOS DE ARRAY
// ═══════════════════════════════════════════════════════════

/** Invoca un Callable o función nativa con los argumentos dados. */
function invoke_callable(ctx, callable, args) {
  if (callable === null || callable === undefined) {
    engine_push_error('se esperaba un Callable y se recibió null');
    return null;
  }
  if (callable instanceof Callable) return callable.call(...args);
  if (typeof callable === 'function') return callable(...args);
  if (ctx && typeof ctx.call === 'function') return ctx.call(callable, args);
  if (typeof callable.call === 'function') return callable.call(...args);
  engine_push_error(`valor no invocable: ${to_str(callable)}`);
  return null;
}

/** Ordena con un Callable de comparación al estilo Godot (a < b → negativo). */
function sort_with_callable(arr, ctx, callable) {
  const decorated = arr.map((value, index) => ({ value, index }));
  decorated.sort((a, b) => {
    const r = num(invoke_callable(ctx, callable, [a.value, b.value]));
    return r !== 0 ? r : a.index - b.index;
  });
  for (let i = 0; i < arr.length; i++) arr[i] = decorated[i].value;
}

export const ARRAY_METHODS = {
  size: (a) => a.length,
  is_empty: (a) => a.length === 0,
  clear: (a) => { a.length = 0; },
  append: (a, v) => { a.push(v); },
  push_back: (a, v) => { a.push(v); },
  push_front: (a, v) => { a.unshift(v); },
  pop_back: (a) => (a.length ? a.pop() : null),
  pop_front: (a) => (a.length ? a.shift() : null),
  front: (a) => a[0] ?? null,
  back: (a) => (a.length ? a[a.length - 1] : null),
  insert: (a, position, v) => { a.splice(clamp(Math.trunc(num(position)), 0, a.length), 0, v); },
  erase: (a, v) => {
    const idx = a.findIndex(x => deep_equal(x, v));
    if (idx >= 0) a.splice(idx, 1);
  },
  remove_at: (a, position) => { a.splice(Math.trunc(num(position)), 1); },
  has: (a, v) => a.some(x => deep_equal(x, v)),
  find: (a, v, from = 0) => {
    for (let i = Math.max(0, Math.trunc(num(from))); i < a.length; i++) if (deep_equal(a[i], v)) return i;
    return -1;
  },
  rfind: (a, v, from = -1) => {
    const start = Math.trunc(num(from)) < 0 ? a.length - 1 : Math.trunc(num(from));
    for (let i = Math.min(start, a.length - 1); i >= 0; i--) if (deep_equal(a[i], v)) return i;
    return -1;
  },
  count: (a, v) => a.filter(x => deep_equal(x, v)).length,
  duplicate: (a, deep = false) => {
    if (!truthy(deep)) return a.slice();
    const clone = (v) => {
      if (Array.isArray(v)) return v.map(clone);
      if (v instanceof Map) { const m = new Map(); for (const [k, val] of v) m.set(k, clone(val)); return m; }
      return v;
    };
    return a.map(clone);
  },
  sort: (a) => { a.sort(compare_values); },
  sort_custom: (a, callable, ctx) => { sort_with_callable(a, ctx, callable); },
  bsearch: (a, v, before = true) => {
    let lo = 0, hi = a.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (compare_values(a[mid], v) < 0 || (!truthy(before) && compare_values(a[mid], v) === 0)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  },
  bsearch_custom: (a, v, callable, before = true, ctx = null) => {
    let lo = 0, hi = a.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const r = num(invoke_callable(ctx, callable, [a[mid], v]));
      if (r < 0 || (!truthy(before) && r === 0)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  },
  reverse: (a) => { a.reverse(); },
  slice: (a, begin, end = 0, step = 1, deep = false) => {
    const len = a.length;
    let b = Math.trunc(num(begin));
    let e = Math.trunc(num(end));
    const st = Math.trunc(num(step));
    if (b < 0) b += len;
    if (e <= 0) e += len;
    b = clamp(b, 0, len);
    e = clamp(e, 0, len);
    const out = [];
    if (st > 0) for (let i = b; i < e; i += st) out.push(a[i]);
    else if (st < 0) for (let i = e - 1; i >= b; i += st) out.push(a[i]);
    return out;
  },
  map: (a, callable, ctx) => a.map(v => invoke_callable(ctx, callable, [v])),
  filter: (a, callable, ctx) => a.filter(v => truthy(invoke_callable(ctx, callable, [v]))),
  reduce: (a, callable, initial = null, ctx = null) => {
    let acc = initial;
    let start = 0;
    if (initial === null) {
      if (a.length === 0) return null;
      acc = a[0];
      start = 1;
    }
    for (let i = start; i < a.length; i++) acc = invoke_callable(ctx, callable, [acc, a[i]]);
    return acc;
  },
  any: (a, callable, ctx) => a.some(v => truthy(invoke_callable(ctx, callable, [v]))),
  all: (a, callable, ctx) => a.every(v => truthy(invoke_callable(ctx, callable, [v]))),
  max: (a) => (a.length ? a.reduce((m, v) => (num(v) > num(m) ? v : m), a[0]) : null),
  min: (a) => (a.length ? a.reduce((m, v) => (num(v) < num(m) ? v : m), a[0]) : null),
  shuffle: (a) => {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(randf() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
  },
  pick_random: (a) => (a.length ? a[Math.floor(randf() * a.length)] : null),
  fill: (a, v) => { a.fill(v); },
  resize: (a, size) => {
    const n = Math.max(0, Math.trunc(num(size)));
    while (a.length > n) a.pop();
    while (a.length < n) a.push(null);
  },
  append_array: (a, other) => { if (Array.isArray(other)) a.push(...other); },
  assign: (a, other) => { a.length = 0; if (Array.isArray(other)) a.push(...other); },
  get: (a, idx) => a[Math.trunc(num(idx))] ?? null,
  is_read_only: () => false,
  make_read_only: () => {},
  to_string: (a) => '[' + a.map(to_str).join(', ') + ']',
  hash: (a) => {
    let h = 0;
    for (const v of a) h = (h * 31 + num(type_code_of(v))) | 0;
    return h;
  },
};

// ═══════════════════════════════════════════════════════════
// MÉTODOS DE DICTIONARY
// ═══════════════════════════════════════════════════════════

export const DICTIONARY_METHODS = {
  size: (d) => d.size,
  is_empty: (d) => d.size === 0,
  clear: (d) => { d.clear(); },
  has: (d, key) => d.has(normalize_key(key)),
  has_all: (d, keys) => (Array.isArray(keys) ? keys.every(k => d.has(normalize_key(k))) : false),
  has_key: (d, key) => d.has(normalize_key(key)),
  get: (d, key, def = null) => {
    const k = normalize_key(key);
    return d.has(k) ? d.get(k) : def;
  },
  set: (d, key, value) => { d.set(normalize_key(key), value); },
  erase: (d, key) => d.delete(normalize_key(key)),
  remove: (d, key) => d.delete(normalize_key(key)),
  keys: (d) => Array.from(d.keys()),
  values: (d) => Array.from(d.values()),
  find_key: (d, value) => {
    for (const [k, v] of d) if (deep_equal(v, value)) return k;
    return null;
  },
  find_value: (d, value) => {
    for (const [k, v] of d) if (deep_equal(v, value)) return k;
    return null;
  },
  duplicate: (d, deep = false) => {
    if (!truthy(deep)) return new Map(d);
    const clone = (v) => {
      if (Array.isArray(v)) return v.map(clone);
      if (v instanceof Map) { const m = new Map(); for (const [k, val] of v) m.set(k, clone(val)); return m; }
      return v;
    };
    const out = new Map();
    for (const [k, v] of d) out.set(k, clone(v));
    return out;
  },
  merge: (d, other, overwrite = false) => {
    if (!(other instanceof Map)) return;
    for (const [k, v] of other) {
      if (!d.has(k) || truthy(overwrite)) d.set(k, v);
    }
  },
  get_or_add: (d, key, def = null) => {
    const k = normalize_key(key);
    if (!d.has(k)) d.set(k, def);
    return d.get(k);
  },
  is_read_only: () => false,
  make_read_only: () => {},
  to_string: (d) => '{' + Array.from(d.entries()).map(([k, v]) => `${to_str(k)}: ${to_str(v)}`).join(', ') + '}',
  hash: (d) => d.size * 31,
};

/**
 * Normaliza claves de diccionario: GDScript distingue String de StringName
 * para el sistema de tipos, pero en la práctica comparten tabla.
 */
export function normalize_key(key) {
  if (key instanceof StringName) return key.name;
  return key;
}
// ═══════════════════════════════════════════════════════════
// MÉTODOS DE VECTORES, COLORES Y TRANSFORMADAS
// ═══════════════════════════════════════════════════════════

/** Componentes mínimas y máximas entre dos vectores del mismo tipo. */
function vector_min_max(self, other, isMax) {
  if (other === null || other === undefined) return self.clone ? self.clone() : self;
  if (self instanceof Vector2) {
    return new Vector2(
      isMax ? Math.max(self.x, other.x) : Math.min(self.x, other.x),
      isMax ? Math.max(self.y, other.y) : Math.min(self.y, other.y));
  }
  if (self instanceof Vector3) {
    return new Vector3(
      isMax ? Math.max(self.x, other.x) : Math.min(self.x, other.x),
      isMax ? Math.max(self.y, other.y) : Math.min(self.y, other.y),
      isMax ? Math.max(self.z, other.z) : Math.min(self.z, other.z));
  }
  return self;
}

/** Métodos añadidos sobre los que ya exponen Vector2/Vector3 de variant.js. */
const VECTOR_EXTRA_METHODS = {
  min: (self, other) => vector_min_max(self, other, false),
  max: (self, other) => vector_min_max(self, other, true),
  to_vector2: (self) => new Vector2(self.x, self.y),
  to_vector2i: (self) => new Vector2i(Math.round(self.x), Math.round(self.y)),
  to_vector3: (self) => new Vector3(self.x, self.y, self.z ?? 0),
  to_vector3i: (self) => new Vector3i(Math.round(self.x), Math.round(self.y), Math.round(self.z ?? 0)),
  absf: (self) => Math.abs(self.x),
  clampf: (self, min, max) => clamp(self.x, num(min), num(max)),
};

/** Métodos de Color que no existen con ese nombre en variant.js. */
const COLOR_EXTRA_METHODS = {
  to_html_string: (self) => self.to_html(true),
  to_rgba_string: (self) => self.to_css(),
  clamp_color: (self) => new Color(clamp(self.r, 0, 1), clamp(self.g, 0, 1), clamp(self.b, 0, 1), clamp(self.a, 0, 1)),
  to_abgr32: (self) => self.to_abgr32(),
  from_hsv: (self, h, s, v) => Color.from_hsv(num(h), num(s), num(v), self.a),
};

/** Métodos que no deben resolverse como propiedades llamables genéricas. */
const FORBIDDEN_METHODS = new Set([
  'constructor', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf',
  'propertyIsEnumerable', 'toLocaleString', '__proto__',
]);

/**
 * Nombre del tipo Variant nativo de un valor, o null si no es un tipo nativo.
 * @param {any} obj Valor a inspeccionar.
 */
export function builtin_type_name(obj) {
  if (typeof obj === 'string') return 'String';
  if (Array.isArray(obj)) return 'Array';
  if (obj instanceof Map) return 'Dictionary';
  if (obj instanceof Vector2) return 'Vector2';
  if (obj instanceof Vector2i) return 'Vector2i';
  if (obj instanceof Vector3) return 'Vector3';
  if (obj instanceof Vector3i) return 'Vector3i';
  if (obj instanceof Vector4) return 'Vector4';
  if (obj instanceof Color) return 'Color';
  if (obj instanceof Rect2i) return 'Rect2i';
  if (obj instanceof Rect2) return 'Rect2';
  if (obj instanceof Transform2D) return 'Transform2D';
  if (obj instanceof Transform3D) return 'Transform3D';
  if (obj instanceof Basis) return 'Basis';
  if (obj instanceof Quaternion) return 'Quaternion';
  if (obj instanceof AABB) return 'AABB';
  if (obj instanceof Plane) return 'Plane';
  if (obj instanceof NodePath) return 'NodePath';
  if (obj instanceof StringName) return 'StringName';
  if (obj instanceof Callable) return 'Callable';
  if (obj instanceof Signal) return 'Signal';
  if (obj instanceof GDScriptWeakRef) return 'WeakRef';
  return null;
}

/** ¿Es un tipo Variant nativo (no un Object del motor ni un valor JS)? */
export function is_builtin_value(obj) {
  return builtin_type_name(obj) !== null;
}

/**
 * Resuelve una llamada a método nativo sobre un valor Variant.
 * @returns {{handled: boolean, value: any}}
 */
export function call_builtin_method(obj, name, args, ctx) {
  const type = builtin_type_name(obj);
  if (!type) return NOT_HANDLED;

  switch (type) {
    case 'String':
      if (name in STRING_METHODS) return handled(STRING_METHODS[name](obj, ...args));
      break;
    case 'Array':
      if (name in ARRAY_METHODS) return handled(ARRAY_METHODS[name](obj, ...args, ctx));
      break;
    case 'Dictionary':
      if (name in DICTIONARY_METHODS) return handled(DICTIONARY_METHODS[name](obj, ...args));
      break;
    case 'Vector2':
    case 'Vector3': {
      if (name in VECTOR_EXTRA_METHODS) return handled(VECTOR_EXTRA_METHODS[name](obj, ...args));
      if (typeof obj[name] === 'function' && !FORBIDDEN_METHODS.has(name)) return handled(obj[name](...args));
      break;
    }
    case 'Color': {
      if (name in COLOR_EXTRA_METHODS) return handled(COLOR_EXTRA_METHODS[name](obj, ...args));
      if (typeof obj[name] === 'function' && !FORBIDDEN_METHODS.has(name)) return handled(obj[name](...args));
      break;
    }
    case 'Vector2i':
    case 'Vector3i':
      if (name === 'to_string') return handled(obj.to_string());
      if (name === 'length') return handled(obj instanceof Vector2i ? Math.hypot(obj.x, obj.y) : Math.hypot(obj.x, obj.y, obj.z));
      if (typeof obj[name] === 'function' && !FORBIDDEN_METHODS.has(name)) return handled(obj[name](...args));
      break;
    default:
      // Transform2D/3D, Basis, Quaternion, Rect2, AABB, Plane, NodePath, Callable...
      if (typeof obj[name] === 'function' && !FORBIDDEN_METHODS.has(name)) {
        return handled(obj[name](...args));
      }
      break;
  }
  return NOT_HANDLED;
}

/**
 * Lectura de propiedades nativas (x, y, z, r, g, b, a, width, height...).
 * @returns {{handled: boolean, value: any}}
 */
export function get_builtin_property(obj, name) {
  const type = builtin_type_name(obj);
  if (!type) return NOT_HANDLED;
  if (type === 'Dictionary') {
    const key = normalize_key(name);
    if (obj.has(key)) return handled(obj.get(key));
    // Métodos del diccionario como valores (por ejemplo dict.keys)
    if (name in DICTIONARY_METHODS) return handled({ __builtin_method: DICTIONARY_METHODS[name], __self: obj });
    return NOT_HANDLED;
  }
  if (type === 'String') {
    if (name === 'length') return handled(obj.length);
    if (name in STRING_METHODS) return handled({ __builtin_method: STRING_METHODS[name], __self: obj });
    return NOT_HANDLED;
  }
  if (type === 'Array') {
    if (name === 'size' || name === 'length') return handled(obj.length);
    if (name in ARRAY_METHODS) return handled({ __builtin_method: ARRAY_METHODS[name], __self: obj });
    return NOT_HANDLED;
  }
  if (obj !== null && typeof obj === 'object' && name in obj) {
    const v = obj[name];
    if (typeof v !== 'function') return handled(v);
  }
  return NOT_HANDLED;
}

/**
 * Asignación de propiedades nativas sobre valores mutables (diccionarios y
 * vectores/colores, que en esta implementación son objetos).
 * @returns {boolean} true si se asignó.
 */
export function set_builtin_property(obj, name, value) {
  const type = builtin_type_name(obj);
  if (!type) return false;
  if (type === 'Dictionary') { obj.set(normalize_key(name), value); return true; }
  if (obj !== null && typeof obj === 'object' && !Array.isArray(obj)) {
    obj[name] = value;
    return true;
  }
  return false;
}

/**
 * Busca un constructor de tipo Variant por nombre.
 * @param {string} name Nombre del tipo.
 * @returns {Function|null}
 */
export function get_variant_constructor(name) {
  return VARIANT_CONSTRUCTORS[name] || null;
}

/**
 * Método estático de una clase Variant: Color.html(), String.num()...
 * @returns {{handled: boolean, value: any}}
 */
export function call_variant_static(name, method, args) {
  const table = VARIANT_STATIC_METHODS[name];
  if (table && method in table) return handled(table[method](args));
  if (name === 'ClassDB') {
    switch (method) {
      case 'class_exists': return handled(ClassDB.class_exists(to_str(args[0])));
      case 'get_class_list': return handled(ClassDB.get_class_list());
      case 'is_parent_class': return handled(ClassDB.is_parent_class(to_str(args[0]), to_str(args[1])));
      case 'get_parent_class': return handled(ClassDB.get_parent_class(to_str(args[0])));
      case 'instantiate': return handled(ClassDB.instantiate(to_str(args[0])));
      case 'can_instantiate': return handled(!!ClassDB.get_class(to_str(args[0])));
      default: return NOT_HANDLED;
    }
  }
  return NOT_HANDLED;
}
