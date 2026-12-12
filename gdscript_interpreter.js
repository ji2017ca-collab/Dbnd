/**
 * gdscript_interpreter.js — Intérprete de GDScript basado en generadores.
 *
 * Cada expresión y sentencia se evalúa dentro de un generador (`function*`), lo
 * que permite que `await` suspenda la ejecución y la reanude cuando la señal
 * esperada se emite, sin bloquear el bucle principal ni usar callbacks anidados.
 *
 * Flujo de una llamada:
 *   1. call_value() detecta el tipo de destinatario (Callable de script, método
 *      nativo, constructor, función global...).
 *   2. invoke_function() crea un generador para el cuerpo y lo ejecuta hasta el
 *      primer `await`. Si termina, devuelve el valor; si suspende, devuelve un
 *      GDScriptCoroutine y continúa en segundo plano al resolverse la espera.
 *   3. `await` sobre una corrutina se enlaza a su finalización.
 *
 * Los errores de ejecución se convierten en GDScriptError con línea/columna y se
 * reportan con push_error(); nunca escapan al bucle del motor.
 */

import { ClassDB, convert_value } from '../core/class_db.js';
import {
  Callable, Signal, NodePath, StringName, Vector2, Vector3, Vector2i, Vector3i,
  Vector4, Color, Rect2, Transform2D, Transform3D, Basis, Quaternion, AABB, Plane, Variant,
} from '../core/variant.js';
import { push_error } from '../core/object.js';
import * as Builtins from './gdscript_builtins.js';

const { num, to_str, truthy, deep_equal, compare_values, type_name_of, normalize_key } = Builtins;

// ═══════════════════════════════════════════════════════════
// ERRORES
// ═══════════════════════════════════════════════════════════

/** Error de ejecución con ubicación y pila de llamadas GDScript. */
export class GDScriptError extends Error {
  constructor(message, node = null, scriptPath = '') {
    super(message);
    this.name = 'GDScriptError';
    this.line = node?.loc?.line ?? node?.line ?? 0;
    this.column = node?.loc?.column ?? node?.column ?? 0;
    this.script_path = scriptPath;
    this.gd_stack = [];
  }
  formatted() {
    const head = `${this.script_path ? this.script_path + ':' : ''}${this.line}:${this.column}: ${this.message}`;
    return this.gd_stack.length ? `${head}\n${this.gd_stack.join('\n')}` : head;
  }
  to_string() { return this.formatted(); }
}

/** Excepción interna para implementar `return` dentro de generadores. */
class ReturnSignal {
  constructor(value) { this.value = value; }
}
/** Excepción interna para `break`. */
class BreakSignal {}
/** Excepción interna para `continue`. */
class ContinueSignal {}

// ═══════════════════════════════════════════════════════════
// CORRUTINAS
// ═══════════════════════════════════════════════════════════

/**
 * Estado de una función GDScript suspendida en un `await`. Es el equivalente al
 * GDScriptFunctionState de Godot 4.
 */
export class GDScriptCoroutine {
  constructor(name = '', node = null) {
    this.name = name;
    this.node = node;
    this.__done = false;
    this.value = null;
    this.error = null;
    this.__listeners = [];
  }
  __resolve(value) {
    if (this.__done) return;
    this.__done = true;
    this.value = value;
    const listeners = this.__listeners;
    this.__listeners = [];
    for (const cb of listeners) {
      try { cb(value); } catch (e) { console.error(e); }
    }
  }
  __reject(error) {
    if (this.__done) return;
    this.__done = true;
    this.error = error;
    const listeners = this.__listeners;
    this.__listeners = [];
    for (const cb of listeners) {
      try { cb(null); } catch (e) { console.error(e); }
    }
  }
  __listen(cb) {
    if (this.__done) { cb(this.value); return; }
    this.__listeners.push(cb);
  }
  is_done() { return this.__done; }
  get_state() { return this.__done ? 'completed' : 'suspended'; }
  to_string() { return `<GDScriptCoroutine ${this.name || 'lambda'}>`; }
}

// ═══════════════════════════════════════════════════════════
// SEÑALES DE SCRIPT
// ═══════════════════════════════════════════════════════════

/**
 * Señal declarada en un script GDScript. Mantiene sus propias conexiones y
 * reenvía la emisión al nodo anfitrión para que las conexiones hechas con
 * Object.connect() también se disparen.
 */
export class GDScriptSignal {
  constructor(instance, name) {
    this.__instance = instance;
    this.__name = name;
    this.__listeners = [];
  }
  connect(callable, flags = 0) {
    if (!(callable instanceof Callable)) {
      push_error(`connect(): se esperaba un Callable para la señal "${this.__name}"`);
      return 1;
    }
    if (this.__listeners.some(l => l.callable.object === callable.object && l.callable.method === callable.method)) return 25;
    this.__listeners.push({ callable, one_shot: (flags & 4) !== 0 });
    return 0;
  }
  disconnect(callable) {
    const idx = this.__listeners.findIndex(l => l.callable.object === callable?.object && l.callable.method === callable?.method);
    if (idx < 0) return 2;
    this.__listeners.splice(idx, 1);
    return 0;
  }
  is_connected(callable) {
    return this.__listeners.some(l => l.callable.object === callable?.object && l.callable.method === callable?.method);
  }
  get_connections() {
    return this.__listeners.map(l => ({ signal: this, callable: l.callable, flags: 0 }));
  }
  emit(...args) {
    this.__instance.emit_signal(this.__name, ...args);
    return null;
  }
  get_name() { return this.__name; }
  get_object() { return this.__instance; }
  /** Suscripción interna de una sola vez usada por `await`. */
  __subscribe(callback) {
    this.__listeners.push({
      callable: new Callable(null, (...args) => callback(args.length > 1 ? args : (args.length === 1 ? args[0] : null))),
      one_shot: true,
    });
  }
  /** Dispara los oyentes (los de una sola vez se eliminan). */
  __fire(args) {
    for (const listener of this.__listeners.slice()) {
      try {
        listener.callable.callv(args);
      } catch (e) {
        console.error(`[señal ${this.__name}]`, e);
      }
      if (listener.one_shot) {
        const idx = this.__listeners.indexOf(listener);
        if (idx >= 0) this.__listeners.splice(idx, 1);
      }
    }
  }
  to_string() { return `<Señal ${this.__name}>`; }
}

// ═══════════════════════════════════════════════════════════
// ÁMBITOS Y VALORES ESPECIALES
// ═══════════════════════════════════════════════════════════

/** Ámbito léxico de variables locales, con enlace al ámbito padre. */
export class GDScriptScope {
  constructor(parent = null, self = undefined, cls = undefined) {
    this.parent = parent;
    this.vars = new Map();
    this.self = self !== undefined ? self : (parent ? parent.self : null);
    this.cls = cls !== undefined ? cls : (parent ? parent.cls : null);
  }
  declare(name, value) { this.vars.set(name, value); return value; }
  has(name) { return this.vars.has(name) || (this.parent ? this.parent.has(name) : false); }
  get(name) {
    if (this.vars.has(name)) return this.vars.get(name);
    return this.parent ? this.parent.get(name) : undefined;
  }
  find_scope(name) {
    if (this.vars.has(name)) return this;
    return this.parent ? this.parent.find_scope(name) : null;
  }
  set(name, value) {
    const scope = this.find_scope(name);
    if (!scope) return false;
    scope.vars.set(name, value);
    return true;
  }
  child(self = undefined, cls = undefined) { return new GDScriptScope(this, self, cls); }
}

/** Lambda: cuerpo + ámbito capturado (closure). */
export class GDScriptLambda {
  constructor(decl, closure, instance, cls) {
    this.decl = decl;
    this.closure = closure;
    this.instance = instance;
    this.cls = cls;
  }
  to_string() { return '<Lambda>'; }
}

/** Proxy de `super`: resuelve métodos en la clase base del contexto actual. */
export class GDScriptSuper {
  constructor(instance, cls) {
    this.instance = instance;
    this.cls = cls;
  }
  to_string() { return '<Super>'; }
}

/** Valor de una clase interna usada como espacio de nombres (Foo.BAR). */
export class GDScriptEnumValue {
  constructor(name, entries) {
    this.name = name;
    this.entries = entries; // Map<string, number>
  }
  to_string() { return `<Enum ${this.name || 'anónimo'}>`; }
}

// ═══════════════════════════════════════════════════════════
// CONVERSIÓN DE TIPOS
// ═══════════════════════════════════════════════════════════

/** Valor por defecto de un tipo declarado. */
export function default_value_for_type(typeRef) {
  if (!typeRef) return null;
  switch (typeRef.name) {
    case 'int': return 0;
    case 'float': return 0;
    case 'bool': return false;
    case 'String': return '';
    case 'StringName': return new StringName('');
    case 'NodePath': return new NodePath('');
    case 'Array': return [];
    case 'Dictionary': return new Map();
    case 'Vector2': return new Vector2();
    case 'Vector2i': return new Vector2i();
    case 'Vector3': return new Vector3();
    case 'Vector3i': return new Vector3i();
    case 'Color': return new Color();
    case 'Rect2': return new Rect2();
    case 'Transform2D': return new Transform2D();
    case 'Transform3D': return new Transform3D();
    case 'Basis': return new Basis();
    case 'Quaternion': return new Quaternion();
    case 'Callable': return new Callable(null, '');
    default: return null;
  }
}

/**
 * Conversión básica de un valor al tipo declarado (los tipos de objeto se dejan
 * pasar sin comprobación estricta, como hace el intérprete simplificado).
 */
export function convert_to_type(value, typeRef) {
  if (!typeRef || !typeRef.name) return value;
  if (value === null || value === undefined) return value;
  switch (typeRef.name) {
    case 'int': return Math.trunc(num(value));
    case 'float': return num(value);
    case 'bool': return truthy(value);
    case 'String': return to_str(value);
    case 'StringName': return value instanceof StringName ? value : new StringName(to_str(value));
    case 'NodePath': return value instanceof NodePath ? value : new NodePath(to_str(value));
    case 'void': return value;
    case 'Array':
      if (Array.isArray(value)) return value;
      if (typeRef.args && typeRef.args.length && Array.isArray(value)) return value;
      return value;
    case 'Dictionary': return value instanceof Map ? value : value;
    default:
      return convert_value(typeRef.name, value);
  }
}

/** ¿El valor satisface el tipo declarado? (para `is` y `as`). */
export function value_is_type(value, typeName) {
  if (!typeName) return true;
  const name = String(typeName);
  switch (name) {
    case 'Nil': return value === null || value === undefined;
    case 'bool': return typeof value === 'boolean';
    case 'int': return typeof value === 'number' && Number.isInteger(value);
    case 'float': return typeof value === 'number';
    case 'String': return typeof value === 'string' || value instanceof StringName;
    case 'StringName': return value instanceof StringName || typeof value === 'string';
    case 'NodePath': return value instanceof NodePath;
    case 'Array': return Array.isArray(value);
    case 'Dictionary': return value instanceof Map;
    case 'Callable': return value instanceof Callable;
    case 'Signal': return value instanceof Signal || value instanceof GDScriptSignal;
    case 'Vector2': return value instanceof Vector2;
    case 'Vector3': return value instanceof Vector3;
    case 'Color': return value instanceof Color;
    case 'Object': return value instanceof Object;
    default: break;
  }
  if (value && typeof value.is_class === 'function') return value.is_class(name);
  if (value && value.__is_gdscript_instance) return value.is_class(name);
  return false;
}
// ═══════════════════════════════════════════════════════════
// INTÉRPRETE
// ═══════════════════════════════════════════════════════════

export class GDScriptInterpreter {
  constructor() {
    this.call_stack = [];
    this.last_error = null;
    this.loop_limit = 100000000;
    this.strict_errors = false;
    this.debug = false;
  }

  // ── Pila de llamadas y errores ────────────────────────────
  push_frame(name, cls, node) {
    this.call_stack.push({
      name,
      path: cls?.path || '',
      line: node?.loc?.line ?? node?.line ?? 0,
    });
    if (this.call_stack.length > 512) this.call_stack.shift();
  }
  pop_frame() { this.call_stack.pop(); }
  current_path() {
    const top = this.call_stack[this.call_stack.length - 1];
    return top ? top.path : '';
  }
  get_stack_trace() {
    return this.call_stack.slice().reverse().map(f => `  en ${f.name}() (${f.path}:${f.line})`);
  }
  runtime_error(message, node) {
    const err = new GDScriptError(message, node, this.current_path());
    err.gd_stack = this.get_stack_trace();
    return err;
  }
  /** Registra un error y devuelve null (no interrumpe el motor). */
  report_error(error, node = null) {
    this.last_error = error;
    let text;
    if (error instanceof GDScriptError) text = error.formatted();
    else if (error instanceof RangeError && /call stack/i.test(error.message)) {
      text = `desbordamiento de pila de llamadas GDScript (${error.message})`;
    } else {
      text = `Error en GDScript: ${error?.message ?? error}`;
      if (error?.stack) text += `\n${error.stack}`;
    }
    if (this.strict_errors) throw error;
    push_error(text);
    if (globalThis.__editor_report_error) {
      try { globalThis.__editor_report_error(error, node); } catch (e) { /* ignorado */ }
    }
    return null;
  }

  // ── API de nivel superior ─────────────────────────────────
  /** Crea un ámbito para código de clase (constantes, estáticos). */
  make_scope(instance = null, cls = null) { return new GDScriptScope(null, instance, cls); }

  /**
   * Evalúa una expresión de forma síncrona (inicializadores, constantes...).
   * Un `await` en este contexto no puede esperar y se resuelve con null.
   */
  eval_sync(expr, instance = null, cls = null) {
    const scope = new GDScriptScope(null, instance, cls);
    const gen = this.eval_expr(expr, scope);
    let res = gen.next();
    while (!res.done) res = gen.next(null);
    return res.value;
  }

  /** Ejecuta un bloque de sentencias de forma síncrona. */
  exec_sync(stmts, instance = null, cls = null) {
    const scope = new GDScriptScope(null, instance, cls);
    const gen = this.exec_block(stmts, scope);
    let res = gen.next();
    while (!res.done) res = gen.next(null);
    return res.value;
  }

  /** Inicializa los miembros de una instancia recién creada. */
  init_instance(instance) {
    const chain = instance.cls.chain();
    for (const cls of chain) {
      for (const decl of cls.var_decls) {
        if (decl.is_static) continue;
        let value;
        try {
          value = decl.initializer
            ? this.eval_sync(decl.initializer, instance, cls)
            : default_value_for_type(decl.type_ref);
        } catch (e) {
          this.report_error(e, decl);
          value = default_value_for_type(decl.type_ref);
        }
        instance.members.set(decl.name, convert_to_type(value, decl.type_ref));
        if (decl.type_ref) instance.__member_types.set(decl.name, decl.type_ref.name);
      }
    }
  }

  /** Inicializa las variables estáticas de una clase (una sola vez). */
  init_statics(cls) {
    if (!cls || cls.__statics_initialized) return;
    cls.__statics_initialized = true;
    for (const decl of cls.var_decls) {
      if (!decl.is_static) continue;
      let value = null;
      try {
        value = decl.initializer ? this.eval_sync(decl.initializer, null, cls) : default_value_for_type(decl.type_ref);
      } catch (e) {
        this.report_error(e, decl);
      }
      cls.statics.set(decl.name, convert_to_type(value, decl.type_ref));
    }
  }

  /**
   * Llamada de nivel superior a un método (la usa el motor y la API pública).
   * Devuelve el valor, o undefined si la función quedó suspendida en un await.
   */
  call_method(instance, name, args = []) {
    const found = instance.cls.find_method(name);
    if (!found) {
      this.report_error(this.runtime_error(`el objeto no tiene el método "${name}()"`, null));
      return null;
    }
    return this.call_function_top(found.cls, found.fn, instance, args, null);
  }

  /** Ejecuta una función completa desde el exterior (nivel superior). */
  call_function_top(cls, fn, instance, args, node) {
    const gen = this.function_generator(fn, instance, cls, args, node, null);
    let res;
    try {
      res = gen.next();
    } catch (e) {
      return this.report_error(e, node || fn);
    }
    if (res.done) return res.value;
    // Suspendida: se reanuda en segundo plano al resolverse la espera.
    this.drive(gen, res.value, null);
    return undefined;
  }

  /** Invoca un Callable o lambda desde código nativo (map/filter/connect...). */
  call_value_sync(callee, args, node = null, scope = null) {
    const gen = this.call_value(callee, args, node, scope);
    let res = gen.next();
    while (!res.done) res = gen.next(null);
    return res.value;
  }

  // ── Motor de corrutinas ───────────────────────────────────
  /** Reanuda un generador tras resolverse una espera. */
  drive(gen, request, coroutine) {
    this.wait_for(request, (value) => {
      let res;
      try {
        res = gen.next(value);
      } catch (e) {
        this.fail_coroutine(coroutine, e, request?.node);
        return;
      }
      if (res.done) {
        if (coroutine) coroutine.__resolve(res.value);
        return;
      }
      this.drive(gen, res.value, coroutine);
    });
  }

  fail_coroutine(coroutine, error, node) {
    this.report_error(error, node);
    if (coroutine) coroutine.__reject(error);
  }

  /** Espera la resolución de una petición emitida por `yield` en un generador. */
  wait_for(request, on_value) {
    if (!request) { on_value(null); return; }
    switch (request.kind) {
      case 'signal': {
        const signal = request.signal;
        if (signal instanceof GDScriptSignal) { signal.__subscribe(on_value); return; }
        if (signal instanceof Signal) {
          signal.connect(new Callable(null, (...args) => on_value(args.length === 0 ? null : (args.length === 1 ? args[0] : args))), 4);
          return;
        }
        if (signal && typeof signal.connect === 'function') {
          signal.connect(new Callable(null, (...args) => on_value(args.length === 0 ? null : (args.length === 1 ? args[0] : args))), 4);
          return;
        }
        this.report_error(this.runtime_error('await: el valor no es una señal', request.node));
        on_value(null);
        return;
      }
      case 'coroutine': {
        const coroutine = request.coroutine;
        if (!coroutine) { on_value(null); return; }
        coroutine.__listen((value) => on_value(value));
        return;
      }
      case 'microtask': {
        queueMicrotask(() => on_value(null));
        return;
      }
      case 'timer': {
        const ms = Math.max(0, num(request.seconds) * 1000);
        setTimeout(() => on_value(null), ms);
        return;
      }
      default:
        on_value(null);
    }
  }

  // ── Evaluación de expresiones ─────────────────────────────
  *eval_expr(node, scope) {
    switch (node.type) {
      case 'Literal':
        return node.value;
      case 'StringNameExpr':
        return new StringName(node.value);
      case 'NodePathExpr': {
        const self = scope.self;
        const host = self?.host ?? self;
        if (!host || typeof host.get_node !== 'function') {
          throw this.runtime_error(`$${node.path}: el contexto no es un nodo`, node);
        }
        try {
          return host.get_node(node.path);
        } catch (e) {
          throw this.runtime_error(`$"${node.path}" no existe: ${e.message}`, node);
        }
      }
      case 'Identifier':
        return this.resolve_identifier(node.name, scope, node);
      case 'SelfExpr':
        if (scope.self === null || scope.self === undefined) {
          throw this.runtime_error('"self" no está disponible en este contexto (¿función estática?)', node);
        }
        return scope.self;
      case 'SuperExpr':
        return new GDScriptSuper(scope.self, scope.cls);
      case 'MemberExpr':
        return yield* this.eval_member(node, scope);
      case 'SubscriptExpr': {
        const object = yield* this.eval_expr(node.object, scope);
        const index = yield* this.eval_expr(node.index, scope);
        return this.get_subscript(object, index, node);
      }
      case 'CallExpr':
        return yield* this.eval_call(node, scope);
      case 'BinaryExpr':
        return yield* this.eval_binary(node, scope);
      case 'UnaryExpr': {
        const value = yield* this.eval_expr(node.operand, scope);
        return this.apply_unary(node.op, value, node);
      }
      case 'TernaryExpr': {
        const condition = yield* this.eval_expr(node.condition, scope);
        return truthy(condition)
          ? yield* this.eval_expr(node.when_true, scope)
          : yield* this.eval_expr(node.when_false, scope);
      }
      case 'ArrayExpr': {
        const out = [];
        for (const item of node.items) out.push(yield* this.eval_expr(item, scope));
        return out;
      }
      case 'DictExpr': {
        const out = new Map();
        for (const entry of node.entries) {
          const key = yield* this.eval_expr(entry.key, scope);
          const value = yield* this.eval_expr(entry.value, scope);
          out.set(normalize_key(key), value);
        }
        return out;
      }
      case 'LambdaExpr':
        return new GDScriptLambda(node, scope, scope.self, scope.cls);
      case 'AwaitExpr': {
        const value = yield* this.eval_expr(node.expr, scope);
        return yield* this.await_value(value, node);
      }
      case 'CastExpr': {
        const value = yield* this.eval_expr(node.expr, scope);
        const typeName = node.target_type?.name;
        if (!typeName) return value;
        return value_is_type(value, typeName) ? value : null;
      }
      default:
        throw this.runtime_error(`expresión desconocida: ${node.type}`, node);
    }
  }

  /** Convierte un valor en espera (`await`) y cede el control si procede. */
  *await_value(value, node) {
    if (value instanceof GDScriptCoroutine) {
      return yield { kind: 'coroutine', coroutine: value, node };
    }
    if (value instanceof GDScriptSignal || value instanceof Signal) {
      return yield { kind: 'signal', signal: value, node };
    }
    // `await` sobre un valor no señal lo devuelve tal cual (con aviso en Godot).
    return value;
  }
}
// ═══════════════════════════════════════════════════════════
// RESOLUCIÓN DE NOMBRES, MIEMBROS Y LLAMADAS
// ═══════════════════════════════════════════════════════════

Object.assign(GDScriptInterpreter.prototype, {
  /** Contexto que reciben las funciones nativas (print, load, map...). */
  make_context(scope, node) {
    return {
      interpreter: this,
      instance: scope ? scope.self : null,
      cls: scope ? scope.cls : null,
      node,
      call: (callable, args) => this.call_value_sync(callable, args, node, scope),
    };
  },

  /** Resuelve un identificador: locales → miembros → clase → globales. */
  resolve_identifier(name, scope, node) {
    const local = scope.find_scope(name);
    if (local) return local.get(name);

    const self = scope.self;
    if (self && typeof self.__lookup_member === 'function') {
      const found = self.__lookup_member(name);
      if (found.found) return found.value;
    }

    const cls = scope.cls;
    if (cls) {
      const constant = cls.find_constant(name);
      if (constant) return constant.value;
      const inner = cls.find_class(name);
      if (inner) return { __gd_kind: 'class', cls: inner };
      const method = cls.find_method(name);
      if (method) return new Callable(self ?? null, name);
      const static_var = cls.find_static(name);
      if (static_var) return static_var.value;
    }

    if (Object.prototype.hasOwnProperty.call(Builtins.GLOBAL_CONSTANTS, name)) {
      return Builtins.GLOBAL_CONSTANTS[name];
    }
    if (Builtins.get_variant_constructor(name)) return { __gd_kind: 'constructor', name };
    if (Builtins.VARIANT_STATIC_METHODS[name]) return { __gd_kind: 'variant_class', name };
    if (ClassDB.class_exists(name)) return { __gd_kind: 'native_class', cls: ClassDB.get_class(name), name };
    if (ClassDB.globalClasses.has(name)) return ClassDB.globalClasses.get(name);
    if (Builtins.has_global_function(name)) return { __gd_kind: 'global_function', name };

    throw this.runtime_error(`identificador no definido: "${name}"`, node);
  },

  /** MemberExpr: evalúa el objeto y resuelve la propiedad. */
  *eval_member(node, scope) {
    const object = yield* this.eval_expr(node.object, scope);
    return this.get_member_value(object, node.name, node);
  },

  /** Acceso a propiedad/método de cualquier valor. */
  get_member_value(object, name, node) {
    if (object === null || object === undefined) {
      throw this.runtime_error(`no se puede leer la propiedad "${name}" de un valor nulo`, node);
    }

    // Instancias de script: miembros, constantes, métodos, señales, clases
    if (object.__is_gdscript_instance) {
      const found = object.__lookup_member(name);
      if (found.found) return found.value;
      // Fallback a la clase nativa anfitriona (position, name, ...)
      const host = object.host;
      if (host && typeof host.get === 'function') {
        if (typeof host.has_method === 'function' && host.has_method(name)) {
          return { __gd_kind: 'native_method', object: host, name };
        }
        const value = host.get(name);
        if (value !== null && value !== undefined) return value;
        if (typeof host[name] === 'function') return { __gd_kind: 'native_method', object: host, name };
      }
      return null;
    }

    // `super.propiedad`
    if (object instanceof GDScriptSuper) {
      return this.get_super_member(object, name, node);
    }

    // Marcadores internos (constructores, clases nativas, clases GDScript)
    if (object.__gd_kind) return this.get_marker_member(object, name, node);

    // Clases internas / scripts usados como espacio de nombres
    if (object.__is_gdscript_class) return this.get_class_member(object, name, node);

    // Diccionarios (incluidos enums como Map)
    if (object instanceof Map) {
      const key = normalize_key(name);
      if (object.has(key)) return object.get(key);
      if (name in Builtins.DICTIONARY_METHODS) return { __gd_kind: 'builtin_method', self: object, name };
      return null;
    }

    // Nodos/objetos con script adjunto
    const scriptInstance = object.__script_instance;
    if (scriptInstance && scriptInstance.__is_gdscript_instance) {
      const found = scriptInstance.__lookup_member(name);
      if (found.found) return found.value;
    }

    // Tipos Variant nativos
    if (Builtins.is_builtin_value(object)) {
      const prop = Builtins.get_builtin_property(object, name);
      if (prop.handled) return prop.value;
      return { __gd_kind: 'builtin_method', self: object, name };
    }

    // Funciones (constructores JS, clases nativas registradas)
    if (typeof object === 'function') {
      if (name === 'new' && object.__class) return { __gd_kind: 'native_new', cls: object };
      return null;
    }

    // Objetos del motor (Node, Resource...)
    if (typeof object.has_method === 'function' && object.has_method(name) && typeof object[name] === 'function') {
      return { __gd_kind: 'native_method', object, name };
    }
    if (typeof object.get === 'function') {
      if (this.is_signal_name(object, name)) return new Signal(object, name);
      const value = object.get(name);
      if (value !== null && value !== undefined) return value;
      if (typeof object[name] === 'function') return { __gd_kind: 'native_method', object, name };
      return null;
    }

    if (name in object) return object[name];
    return null;
  },

  /** ¿El objeto expone una señal con ese nombre? */
  is_signal_name(object, name) {
    if (object.__signals && object.__signals.has(name)) return true;
    if (typeof object.get_signal_list === 'function') {
      try {
        return object.get_signal_list().some(s => s.name === name);
      } catch (e) {
        return false;
      }
    }
    return false;
  },

  /** Miembros de marcadores internos ({__gd_kind}). */
  get_marker_member(object, name, node) {
    switch (object.__gd_kind) {
      case 'constructor':
      case 'variant_class':
        return { __gd_kind: 'static_method', cls: object.name, method: name };
      case 'native_class': {
        if (name === 'new') return { __gd_kind: 'native_new', cls: object.cls };
        const cls = object.cls;
        if (cls && typeof cls[name] === 'function') return { __gd_kind: 'native_method', object: cls, name };
        return null;
      }
      case 'class':
        return this.get_class_member(object.cls, name, node);
      default:
        return null;
    }
  },

  /** Miembros de una clase GDScript (interna o principal) como espacio de nombres. */
  get_class_member(cls, name, node) {
    const constant = cls.find_constant(name);
    if (constant) return constant.value;
    const inner = cls.find_class(name);
    if (inner) return { __gd_kind: 'class', cls: inner };
    const method = cls.find_method(name);
    if (method && method.fn.is_static) return { __gd_kind: 'class_static_method', cls, fn: method.fn, owner: method.cls };
    if (name === 'new') return { __gd_kind: 'class_new', cls };
    if (name === 'class_name') return cls.class_name || cls.name || '';
    const stat = cls.find_static(name);
    if (stat) return stat.value;
    const signal = cls.find_signal(name);
    if (signal) return { __gd_kind: 'class_signal', cls, name };
    if (method) return { __gd_kind: 'class_method', cls, fn: method.fn, owner: method.cls };
    return null;
  },

  /** `super.propiedad` / `super.metodo()` busca en la clase base. */
  get_super_member(superProxy, name, node) {
    const base = superProxy.cls?.get_base_class_object?.() ?? null;
    if (!base) {
      throw this.runtime_error(`super.${name}: la clase no tiene clase base`, node);
    }
    const method = base.find_method(name);
    if (method) {
      return { __gd_kind: 'super_method', instance: superProxy.instance, fn: method.fn, cls: method.cls, base };
    }
    if (superProxy.instance) {
      const constant = base.find_constant(name);
      if (constant) return constant.value;
      const found = superProxy.instance.__lookup_member(name);
      if (found.found) return found.value;
    }
    return null;
  },

  /** CallExpr: evalúa destinatario y argumentos y realiza la llamada. */
  *eval_call(node, scope) {
    const callee = yield* this.eval_expr(node.callee, scope);
    const args = [];
    for (const arg of node.args) args.push(yield* this.eval_expr(arg.value, scope));
    return yield* this.call_value(callee, args, node, scope);
  },

  /** Invoca un valor ya evaluado (Callable, lambda, marcador o función JS). */
  *call_value(callee, args, node, scope) {
    if (callee === null || callee === undefined) {
      throw this.runtime_error('no se puede llamar a un valor nulo', node);
    }

    if (callee instanceof Callable) {
      if (callee.fn) {
        const result = callee.fn(...args);
        return result === undefined ? null : result;
      }
      const target = callee.object;
      if (target && target.__is_gdscript_instance) {
        const found = target.cls.find_method(callee.method);
        if (!found) throw this.runtime_error(`el objeto no tiene el método "${callee.method}()"`, node);
        return yield* this.invoke_function(found.fn, target, found.cls, args, node, null);
      }
      if (target && typeof target.callv === 'function') return target.callv(callee.method, args);
      throw this.runtime_error(`Callable inválido: ${callee.to_string()}`, node);
    }

    if (callee instanceof GDScriptLambda) {
      return yield* this.invoke_lambda(callee, args, node);
    }

    if (callee instanceof GDScriptSuper) {
      // super() → constructor de la clase base
      const base = callee.cls?.get_base_class_object?.() ?? null;
      const init = base?.find_method('_init');
      if (init) return yield* this.invoke_function(init.fn, callee.instance, init.cls, args, node, null);
      return null;
    }

    if (callee.__gd_kind) {
      return yield* this.call_marker(callee, args, node, scope);
    }

    if (callee.__is_gdscript_class) {
      // Llamar una clase directamente equivale a .new()
      return yield* this.call_marker({ __gd_kind: 'class_new', cls: callee }, args, node, scope);
    }

    if (typeof callee === 'function') {
      if (callee.__class) {
        // Clases nativas de Godot registradas en ClassDB (Node, Node2D...)
        if (args.length === 0) return new callee();
        return new callee(...args);
      }
      const result = callee(...args);
      return result === undefined ? null : result;
    }

    if (typeof callee.call === 'function') return callee.call(...args);
    throw this.runtime_error(`el valor no es invocable: ${type_name_of(callee)}`, node);
  },

  /** Ejecuta llamadas representadas por marcadores internos. */
  *call_marker(marker, args, node, scope) {
    const ctx = this.make_context(scope, node);
    switch (marker.__gd_kind) {
      case 'global_function': {
        const result = Builtins.call_global_function(marker.name, args, ctx);
        if (!result.handled) throw this.runtime_error(`función global desconocida: ${marker.name}()`, node);
        return result.value;
      }
      case 'constructor':
        return Builtins.get_variant_constructor(marker.name)(args);
      case 'static_method': {
        const result = Builtins.call_variant_static(marker.cls, marker.method, args);
        if (!result.handled) throw this.runtime_error(`${marker.cls}.${marker.method}() no existe`, node);
        return result.value;
      }
      case 'native_new':
        return new marker.cls();
      case 'native_method':
        return marker.object.callv(marker.name, args);
      case 'builtin_method': {
        const result = Builtins.call_builtin_method(marker.self, marker.name, args, ctx);
        if (!result.handled) throw this.runtime_error(`el tipo no tiene el método "${marker.name}()"`, node);
        return result.value;
      }
      case 'super_method':
        return yield* this.invoke_function(marker.fn, marker.instance, marker.cls, args, node, null);
      case 'class_static_method':
        return yield* this.invoke_function(marker.fn, null, marker.owner, args, node, null);
      case 'class_method': {
        // Método de instancia llamado sobre la clase: se usa self si existe.
        return yield* this.invoke_function(marker.fn, scope?.self ?? null, marker.owner, args, node, null);
      }
      case 'class_new':
        return marker.cls.__new_instance(args, this);
      case 'class_signal':
        throw this.runtime_error(`la señal "${marker.name}" solo se puede emitir desde una instancia`, node);
      default:
        throw this.runtime_error(`marcador de llamada desconocido: ${marker.__gd_kind}`, node);
    }
  },

  /** Lambda: nuevo ámbito hijo del ámbito capturado. */
  *invoke_lambda(lambda, args, node) {
    const decl = lambda.decl;
    const scope = new GDScriptScope(lambda.closure, lambda.instance, lambda.cls);
    yield* this.bind_params(decl.params, args, scope, node, false);
    try {
      for (const stmt of decl.body) yield* this.exec_stmt(stmt, scope);
    } catch (e) {
      if (e instanceof ReturnSignal) return convert_to_type(e.value, decl.return_type);
      throw e;
    }
    return null;
  },

  /** Enlaza parámetros formales con argumentos (aplica valores por defecto). */
  *bind_params(params, args, scope, node, allowExtra = true) {
    for (let i = 0; i < params.length; i++) {
      const param = params[i];
      let value;
      if (i < args.length) value = args[i];
      else if (param.default_value) value = yield* this.eval_expr(param.default_value, scope);
      else value = default_value_for_type(param.type_ref);
      scope.declare(param.name, convert_to_type(value, param.type_ref));
    }
    if (!allowExtra && args.length > params.length) {
      throw this.runtime_error(`demasiados argumentos: se esperaban ${params.length} y se recibieron ${args.length}`, node);
    }
  },

  // ── Índices y asignaciones ───────────────────────────────
  /** Lectura por índice: arrays, diccionarios, cadenas y objetos. */
  get_subscript(object, index, node) {
    if (object === null || object === undefined) {
      throw this.runtime_error('no se puede indexar un valor nulo', node);
    }
    if (Array.isArray(object)) {
      let i = Math.trunc(num(index));
      if (i < 0) i += object.length;
      if (i < 0 || i >= object.length) {
        throw this.runtime_error(`índice ${to_str(index)} fuera de rango (tamaño ${object.length})`, node);
      }
      return object[i];
    }
    if (object instanceof Map) {
      const key = normalize_key(index);
      return object.has(key) ? object.get(key) : null;
    }
    if (typeof object === 'string') {
      let i = Math.trunc(num(index));
      if (i < 0) i += object.length;
      return object[i] ?? '';
    }
    if (object instanceof Vector2) return Math.trunc(num(index)) === 0 ? object.x : object.y;
    if (object instanceof Vector3) return [object.x, object.y, object.z][Math.trunc(num(index))] ?? 0;
    if (object instanceof Color) return [object.r, object.g, object.b, object.a][Math.trunc(num(index))] ?? 0;
    if (object.__is_gdscript_instance) return object.get_member(String(index));
    if (typeof object.get === 'function') return object.get(String(index));
    throw this.runtime_error(`el valor no admite índices: ${type_name_of(object)}`, node);
  },

  /** Escritura por índice. */
  set_subscript(object, index, value, node) {
    if (object === null || object === undefined) {
      throw this.runtime_error('no se puede indexar un valor nulo', node);
    }
    if (Array.isArray(object)) {
      let i = Math.trunc(num(index));
      if (i < 0) i += object.length;
      if (i < 0 || i >= object.length) {
        throw this.runtime_error(`índice ${to_str(index)} fuera de rango (tamaño ${object.length})`, node);
      }
      object[i] = value;
      return value;
    }
    if (object instanceof Map) { object.set(normalize_key(index), value); return value; }
    if (object instanceof Vector2) {
      if (Math.trunc(num(index)) === 0) object.x = num(value); else object.y = num(value);
      return value;
    }
    if (object instanceof Vector3) {
      const i = Math.trunc(num(index));
      if (i === 0) object.x = num(value); else if (i === 1) object.y = num(value); else object.z = num(value);
      return value;
    }
    if (object.__is_gdscript_instance) { object.set_member(String(index), value); return value; }
    if (typeof object.set === 'function') { object.set(String(index), value); return value; }
    throw this.runtime_error(`el valor no admite índices: ${type_name_of(object)}`, node);
  },

  /** Asignación a un destino (identificador, propiedad o índice). */
  *assign_target(target, value, scope, node) {
    if (target.type === 'Identifier') {
      const name = target.name;
      if (scope.set(name, value)) return value;
      const self = scope.self;
      if (self && typeof self.set_member === 'function' && self.cls?.find_var(name)) {
        self.set_member(name, value);
        return value;
      }
      const host = self?.host ?? (self && typeof self.set === 'function' ? self : null);
      if (host && typeof host.set === 'function') {
        host.set(name, value);
        return value;
      }
      scope.declare(name, value);
      return value;
    }
    if (target.type === 'MemberExpr') {
      const object = yield* this.eval_expr(target.object, scope);
      return this.set_member_value(object, target.name, value, node);
    }
    if (target.type === 'SubscriptExpr') {
      const object = yield* this.eval_expr(target.object, scope);
      const index = yield* this.eval_expr(target.index, scope);
      return this.set_subscript(object, index, value, node);
    }
    throw this.runtime_error('destino de asignación no válido', node);
  },

  /** Escritura de propiedades sobre cualquier valor. */
  set_member_value(object, name, value, node) {
    if (object === null || object === undefined) {
      throw this.runtime_error(`no se puede asignar "${name}" en un valor nulo`, node);
    }
    if (object.__is_gdscript_instance) { object.set_member(name, value); return value; }
    if (object.__is_gdscript_class) {
      const decl = object.find_var(name);
      if (decl) { object.statics.set(name, convert_to_type(value, decl.type_ref)); return value; }
      return value;
    }
    if (object instanceof Map) { object.set(normalize_key(name), value); return value; }
    if (object instanceof GDScriptSuper) {
      throw this.runtime_error(`no se puede asignar a super.${name}`, node);
    }
    if (Builtins.is_builtin_value(object)) {
      if (Builtins.set_builtin_property(object, name, value)) return value;
      throw this.runtime_error(`el tipo ${type_name_of(object)} no permite asignar "${name}"`, node);
    }
    if (typeof object.set === 'function') { object.set(name, value); return value; }
    if (typeof object === 'object') { object[name] = value; return value; }
    throw this.runtime_error(`no se puede asignar "${name}" a ${type_name_of(object)}`, node);
  },
});
// ═══════════════════════════════════════════════════════════
// EJECUCIÓN DE SENTENCIAS
// ═══════════════════════════════════════════════════════════

Object.assign(GDScriptInterpreter.prototype, {
  *exec_block(stmts, scope) {
    for (const stmt of stmts) yield* this.exec_stmt(stmt, scope);
  },

  *exec_stmt(stmt, scope) {
    switch (stmt.type) {
      case 'VarDecl': {
        let value;
        if (stmt.initializer) value = yield* this.eval_expr(stmt.initializer, scope);
        else value = default_value_for_type(stmt.type_ref);
        scope.declare(stmt.name, convert_to_type(value, stmt.type_ref));
        return null;
      }
      case 'ExprStmt':
        return yield* this.eval_expr(stmt.expression, scope);
      case 'AssignStmt': {
        const value = yield* this.eval_expr(stmt.value, scope);
        if (stmt.op === '=') return yield* this.assign_target(stmt.target, value, scope, stmt);
        const current = yield* this.eval_expr(stmt.target, scope);
        const op = stmt.op.slice(0, -1);
        const result = this.apply_binary(op, current, value, stmt);
        return yield* this.assign_target(stmt.target, result, scope, stmt);
      }
      case 'IfStmt': {
        for (const branch of stmt.branches) {
          const condition = yield* this.eval_expr(branch.condition, scope);
          if (truthy(condition)) {
            yield* this.exec_block(branch.body, new GDScriptScope(scope));
            return null;
          }
        }
        if (stmt.else_body) yield* this.exec_block(stmt.else_body, new GDScriptScope(scope));
        return null;
      }
      case 'WhileStmt': {
        let iterations = 0;
        for (;;) {
          const condition = yield* this.eval_expr(stmt.condition, scope);
          if (!truthy(condition)) break;
          if (++iterations > this.loop_limit) {
            throw this.runtime_error('bucle while interrumpido: superó el límite de iteraciones', stmt);
          }
          try {
            yield* this.exec_block(stmt.body, new GDScriptScope(scope));
          } catch (e) {
            if (e instanceof BreakSignal) break;
            if (e instanceof ContinueSignal) continue;
            throw e;
          }
        }
        return null;
      }
      case 'ForStmt': {
        const iterable = yield* this.eval_expr(stmt.iterable, scope);
        const values = this.iterate(iterable, stmt);
        for (const item of values) {
          const loopScope = new GDScriptScope(scope);
          loopScope.declare(stmt.variable, convert_to_type(item, stmt.var_type));
          try {
            yield* this.exec_block(stmt.body, loopScope);
          } catch (e) {
            if (e instanceof BreakSignal) break;
            if (e instanceof ContinueSignal) continue;
            throw e;
          }
        }
        return null;
      }
      case 'MatchStmt': {
        const subject = yield* this.eval_expr(stmt.subject, scope);
        for (const branch of stmt.branches) {
          const bindings = new Map();
          const matched = yield* this.match_patterns(branch.patterns, subject, bindings, scope);
          if (!matched) continue;
          const branchScope = new GDScriptScope(scope);
          for (const [key, value] of bindings) branchScope.declare(key, value);
          if (branch.guard) {
            const guard = yield* this.eval_expr(branch.guard, branchScope);
            if (!truthy(guard)) continue;
          }
          yield* this.exec_block(branch.body, branchScope);
          return null;
        }
        return null;
      }
      case 'ReturnStmt': {
        const value = stmt.value ? yield* this.eval_expr(stmt.value, scope) : null;
        throw new ReturnSignal(value);
      }
      case 'BreakStmt':
        throw new BreakSignal();
      case 'ContinueStmt':
        throw new ContinueSignal();
      case 'PassStmt':
        return null;
      case 'BreakpointStmt':
        return null;
      case 'AssertStmt': {
        const condition = yield* this.eval_expr(stmt.condition, scope);
        if (!truthy(condition)) {
          let message = 'Assertion failed';
          if (stmt.message) {
            const extra = yield* this.eval_expr(stmt.message, scope);
            message += ': ' + to_str(extra);
          }
          throw this.runtime_error(message, stmt);
        }
        return null;
      }
      case 'FuncDecl':
      case 'ClassDecl':
      case 'SignalDecl':
      case 'EnumDecl':
        // Declaraciones anidadas: se registran al compilar el script.
        return null;
      default:
        throw this.runtime_error(`sentencia desconocida: ${stmt.type}`, stmt);
    }
  },

  /** Valores iterables de un `for`. */
  iterate(value, node) {
    if (Array.isArray(value)) return value.slice();
    if (value instanceof Map) return Array.from(value.keys());
    if (typeof value === 'string') return Array.from(value);
    if (value && typeof value.get_child_count === 'function' && typeof value.get_child === 'function') {
      const out = [];
      const count = value.get_child_count();
      for (let i = 0; i < count; i++) out.push(value.get_child(i));
      return out;
    }
    if (value instanceof Vector2) return [value.x, value.y];
    if (value instanceof Vector3) return [value.x, value.y, value.z];
    throw this.runtime_error(`el valor no es iterable: ${type_name_of(value)}`, node);
  },

  // ── Patrones de match ────────────────────────────────────
  *match_patterns(patterns, value, bindings, scope) {
    if (patterns.type === 'PatternOr') {
      for (const alternative of patterns.alternatives) {
        const temp = new Map();
        if (yield* this.match_pattern(alternative, value, temp, scope)) {
          for (const [key, val] of temp) bindings.set(key, val);
          return true;
        }
      }
      return false;
    }
    return yield* this.match_pattern(patterns, value, bindings, scope);
  },

  *match_pattern(pattern, value, bindings, scope) {
    switch (pattern.type) {
      case 'PatternWildcard':
        return true;
      case 'PatternBinding':
        bindings.set(pattern.name, value);
        return true;
      case 'PatternOr': {
        for (const alternative of pattern.alternatives) {
          const temp = new Map();
          if (yield* this.match_pattern(alternative, value, temp, scope)) {
            for (const [key, val] of temp) bindings.set(key, val);
            return true;
          }
        }
        return false;
      }
      case 'PatternExpr': {
        const expected = yield* this.eval_expr(pattern.expr, scope);
        if (expected instanceof GDScriptEnumValue) return false;
        return deep_equal(expected, value);
      }
      case 'PatternArray': {
        if (!Array.isArray(value)) return false;
        if (value.length < pattern.elements.length) return false;
        if (!pattern.rest && value.length !== pattern.elements.length) return false;
        for (let i = 0; i < pattern.elements.length; i++) {
          if (!(yield* this.match_pattern(pattern.elements[i], value[i], bindings, scope))) return false;
        }
        return true;
      }
      case 'PatternDict': {
        if (!(value instanceof Map)) return false;
        for (const entry of pattern.entries) {
          const key = normalize_key(yield* this.eval_expr(entry.key, scope));
          if (!value.has(key)) return false;
          if (!(yield* this.match_pattern(entry.pattern, value.get(key), bindings, scope))) return false;
        }
        return true;
      }
      default:
        throw this.runtime_error(`patrón desconocido: ${pattern.type}`, pattern);
    }
  },
});

// ═══════════════════════════════════════════════════════════
// OPERADORES
// ═══════════════════════════════════════════════════════════

Object.assign(GDScriptInterpreter.prototype, {
  *eval_binary(node, scope) {
    const op = node.op;

    // `is` compara contra un tipo, no evalúa el lado derecho como valor.
    if (op === 'is') {
      const value = yield* this.eval_expr(node.left, scope);
      const typeName = this.type_name_from_node(node.right);
      return value_is_type(value, typeName);
    }

    // Cortocircuito lógico
    if (op === 'and') {
      const left = yield* this.eval_expr(node.left, scope);
      if (!truthy(left)) return false;
      const right = yield* this.eval_expr(node.right, scope);
      return truthy(right);
    }
    if (op === 'or') {
      const left = yield* this.eval_expr(node.left, scope);
      if (truthy(left)) return true;
      const right = yield* this.eval_expr(node.right, scope);
      return truthy(right);
    }

    const left = yield* this.eval_expr(node.left, scope);
    const right = yield* this.eval_expr(node.right, scope);
    return this.apply_binary(op, left, right, node);
  },

  /** Nombre de tipo a partir del AST (`Node`, `MiClase.Hija`). */
  type_name_from_node(node) {
    if (!node) return '';
    if (node.type === 'Identifier') return node.name;
    if (node.type === 'MemberExpr') {
      const base = this.type_name_from_node(node.object);
      return base ? `${base}.${node.name}` : node.name;
    }
    if (node.type === 'Literal') return to_str(node.value);
    return '';
  },

  /** Aplica un operador binario a dos valores ya evaluados. */
  apply_binary(op, a, b, node) {
    switch (op) {
      case '+': return this.op_add(a, b, node);
      case '-': return this.op_sub(a, b, node);
      case '*': return this.op_mul(a, b, node);
      case '/': return this.op_div(a, b, node);
      case '%': return this.op_mod(a, b, node);
      case '**': return Math.pow(num(a), num(b));
      case '==': return deep_equal(a, b);
      case '!=': return !deep_equal(a, b);
      case '<': return compare_values(a, b) < 0;
      case '>': return compare_values(a, b) > 0;
      case '<=': return compare_values(a, b) <= 0;
      case '>=': return compare_values(a, b) >= 0;
      case 'in': return this.op_in(a, b);
      case '&': return Math.trunc(num(a)) & Math.trunc(num(b));
      case '|': return Math.trunc(num(a)) | Math.trunc(num(b));
      case '^': return Math.trunc(num(a)) ^ Math.trunc(num(b));
      case '<<': return Math.trunc(num(a)) << Math.trunc(num(b));
      case '>>': return Math.trunc(num(a)) >> Math.trunc(num(b));
      case 'is': return value_is_type(a, this.type_name_from_node({ type: 'Literal', value: b }));
      default:
        throw this.runtime_error(`operador desconocido: ${op}`, node);
    }
  },

  op_add(a, b, node) {
    if (typeof a === 'string' || typeof b === 'string' || a instanceof StringName || b instanceof StringName) {
      return to_str(a) + to_str(b);
    }
    if (Array.isArray(a) && Array.isArray(b)) return a.concat(b);
    if (a instanceof Vector2 && b instanceof Vector2) return a.add(b);
    if (a instanceof Vector3 && b instanceof Vector3) return a.add(b);
    if (a instanceof Color && b instanceof Color) return new Color(a.r + b.r, a.g + b.g, a.b + b.b, a.a + b.a);
    if (a instanceof Quaternion && b instanceof Quaternion) return new Quaternion(a.x + b.x, a.y + b.y, a.z + b.z, a.w + b.w);
    if (typeof a === 'number' && typeof b === 'number') return a + b;
    if (a === null || b === null) throw this.runtime_error('operación "+" con un valor nulo', node);
    throw this.runtime_error(`no se pueden sumar ${type_name_of(a)} y ${type_name_of(b)}`, node);
  },

  op_sub(a, b, node) {
    if (a instanceof Vector2 && b instanceof Vector2) return a.sub(b);
    if (a instanceof Vector3 && b instanceof Vector3) return a.sub(b);
    if (a instanceof Color && b instanceof Color) return new Color(a.r - b.r, a.g - b.g, a.b - b.b, a.a - b.a);
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    if (a === null || b === null) throw this.runtime_error('operación "-" con un valor nulo', node);
    throw this.runtime_error(`no se pueden restar ${type_name_of(a)} y ${type_name_of(b)}`, node);
  },

  op_mul(a, b, node) {
    if (typeof a === 'string' && typeof b === 'number') return a.repeat(Math.max(0, Math.trunc(b)));
    if (typeof b === 'string' && typeof a === 'number') return b.repeat(Math.max(0, Math.trunc(a)));
    if (Array.isArray(a) && typeof b === 'number') {
      const out = [];
      for (let i = 0; i < Math.trunc(b); i++) out.push(...a);
      return out;
    }
    if (a instanceof Vector2 && typeof b === 'number') return a.mul(b);
    if (typeof a === 'number' && b instanceof Vector2) return b.mul(a);
    if (a instanceof Vector2 && b instanceof Vector2) return new Vector2(a.x * b.x, a.y * b.y);
    if (a instanceof Vector3 && typeof b === 'number') return a.mul(b);
    if (typeof a === 'number' && b instanceof Vector3) return b.mul(a);
    if (a instanceof Vector3 && b instanceof Vector3) return new Vector3(a.x * b.x, a.y * b.y, a.z * b.z);
    if (a instanceof Color && typeof b === 'number') return new Color(a.r * b, a.g * b, a.b * b, a.a * b);
    if (typeof a === 'number' && b instanceof Color) return new Color(b.r * a, b.g * a, b.b * a, b.a * a);
    if (a instanceof Basis && b instanceof Vector3) return a.xform(b);
    if (a instanceof Transform2D && b instanceof Transform2D) return a.mul(b);
    if (a instanceof Transform3D && b instanceof Transform3D) return a.mul(b);
    if (typeof a === 'number' && typeof b === 'number') return a * b;
    if (a === null || b === null) throw this.runtime_error('operación "*" con un valor nulo', node);
    throw this.runtime_error(`no se pueden multiplicar ${type_name_of(a)} y ${type_name_of(b)}`, node);
  },

  op_div(a, b, node) {
    if (typeof a === 'number' && typeof b === 'number') {
      if (b === 0) throw this.runtime_error('división entre cero', node);
      return Number.isInteger(a) && Number.isInteger(b) ? Math.trunc(a / b) : a / b;
    }
    if (a instanceof Vector2 && typeof b === 'number') return a.div(b);
    if (a instanceof Vector2 && b instanceof Vector2) return new Vector2(a.x / b.x, a.y / b.y);
    if (a instanceof Vector3 && typeof b === 'number') return a.div(b);
    if (a instanceof Vector3 && b instanceof Vector3) return new Vector3(a.x / b.x, a.y / b.y, a.z / b.z);
    if (a instanceof Color && typeof b === 'number') return new Color(a.r / b, a.g / b, a.b / b, a.a / b);
    if (a instanceof Transform2D && b instanceof Transform2D) return a.mul(b.affine_inverse());
    throw this.runtime_error(`no se pueden dividir ${type_name_of(a)} y ${type_name_of(b)}`, node);
  },

  op_mod(a, b, node) {
    if (typeof a === 'string') return Builtins.percent_format(a, b);
    if (typeof a === 'number' && typeof b === 'number') {
      if (b === 0) throw this.runtime_error('módulo entre cero', node);
      return Number.isInteger(a) && Number.isInteger(b) ? a % b : a % b;
    }
    if (a instanceof Vector2 && typeof b === 'number') return a.posmod(b);
    if (a instanceof Vector3 && typeof b === 'number') return a.posmod(b);
    throw this.runtime_error(`operador "%" no aplicable a ${type_name_of(a)}`, node);
  },

  op_in(a, b) {
    if (Array.isArray(b)) return b.some(item => deep_equal(item, a));
    if (b instanceof Map) return b.has(normalize_key(a));
    if (typeof b === 'string') return b.includes(to_str(a));
    if (b instanceof StringName) return b.name.includes(to_str(a));
    if (b && typeof b.has_method === 'function' && typeof a === 'string') {
      // `"grupo" in nodo` no existe en Godot; se acepta is_in_group por comodidad.
      if (typeof b.is_in_group === 'function') return b.is_in_group(a);
    }
    return false;
  },

  apply_unary(op, value, node) {
    switch (op) {
      case '-':
        if (typeof value === 'number') return -value;
        if (value instanceof Vector2) return new Vector2(-value.x, -value.y);
        if (value instanceof Vector3) return new Vector3(-value.x, -value.y, -value.z);
        if (value instanceof Color) return new Color(-value.r, -value.g, -value.b, value.a);
        throw this.runtime_error(`no se puede negar ${type_name_of(value)}`, node);
      case '+':
        if (typeof value === 'number') return +value;
        return value;
      case '~': return ~Math.trunc(num(value));
      case 'not': return !truthy(value);
      default:
        throw this.runtime_error(`operador unario desconocido: ${op}`, node);
    }
  },
});
// ═══════════════════════════════════════════════════════════
// INVOCACIÓN DE FUNCIONES DE SCRIPT
// ═══════════════════════════════════════════════════════════

Object.assign(GDScriptInterpreter.prototype, {
  /**
   * Invoca una función desde otro punto de evaluación. Si la función termina,
   * devuelve su valor; si suspende en un `await`, devuelve un GDScriptCoroutine
   * que continúa en segundo plano.
   */
  *invoke_function(fn, instance, cls, args, node, parentScope) {
    const gen = this.function_generator(fn, instance, cls, args, node, parentScope);
    let res;
    try {
      res = gen.next();
    } catch (e) {
      throw e;
    }
    if (res.done) return res.value;
    const coroutine = new GDScriptCoroutine(fn.name, node);
    this.drive(gen, res.value, coroutine);
    return coroutine;
  },

  /** Generador del cuerpo de una función con sus parámetros enlazados. */
  *function_generator(fn, instance, cls, args, callNode, parentScope) {
    const scope = new GDScriptScope(parentScope, instance, cls);
    yield* this.bind_params(fn.params, args, scope, callNode, true);
    this.push_frame(fn.name, cls, callNode || fn);
    try {
      for (const stmt of fn.body) yield* this.exec_stmt(stmt, scope);
    } catch (e) {
      if (e instanceof ReturnSignal) return convert_to_type(e.value, fn.return_type);
      throw e;
    } finally {
      this.pop_frame();
    }
    return default_value_for_type(fn.return_type);
  },

  /**
   * Ejecuta el cuerpo de una corrutina desde cero y devuelve su resultado o
   * undefined si quedó pendiente (usado por la API pública de la instancia).
   */
  call_generator(gen) {
    let res;
    try {
      res = gen.next();
    } catch (e) {
      return this.report_error(e);
    }
    if (res.done) return res.value;
    this.drive(gen, res.value, null);
    return undefined;
  },
});
