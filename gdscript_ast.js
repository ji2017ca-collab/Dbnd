/**
 * gdscript_ast.js — Nodos del árbol sintáctico abstracto de GDScript 4.
 *
 * Todas las clases heredan de GDScriptNode y llevan `type` (cadena usada por el
 * intérprete para el despacho) y `loc` ({line, column}) para los mensajes de
 * error. No contienen lógica de ejecución: son estructuras de datos puras que el
 * parser construye y el intérprete recorre.
 */

/** Ubicación mínima a partir de un token del lexer. */
export function loc_of(token) {
  return { line: token?.line ?? 0, column: token?.column ?? 0 };
}

export class GDScriptNode {
  constructor(type, loc = null) {
    this.type = type;
    this.loc = loc || { line: 0, column: 0 };
  }
  get line() { return this.loc.line; }
  get column() { return this.loc.column; }
}

// ═══════════════════════════════════════════════════════════
// ESTRUCTURA DEL PROGRAMA
// ═══════════════════════════════════════════════════════════

/** Script completo: cabecera (extends/class_name), anotaciones y miembros. */
export class Program extends GDScriptNode {
  constructor() {
    super('Program');
    this.class_name = null;         // string | null
    this.extends_name = null;       // nombre de clase nativa o GDScript
    this.extends_path = null;       // ruta res://... si se usa extends "res://base.gd"
    this.annotations = [];          // Annotation[]
    this.members = [];              // FuncDecl | VarDecl | SignalDecl | EnumDecl | ClassDecl | Stmt
    this.source = '';
    this.path = '';
  }
}

/** Anotación de script o de miembro: @export, @onready, @tool, @icon("..."). */
export class Annotation extends GDScriptNode {
  constructor(name, args = [], loc = null) {
    super('Annotation', loc);
    this.name = name;
    this.args = args; // Expr[] (argumentos posicionales)
  }
}

/** Parámetro formal de función, señal o lambda. */
export class Param extends GDScriptNode {
  constructor(name, typeRef = null, defaultValue = null, loc = null) {
    super('Param', loc);
    this.name = name;
    this.type_ref = typeRef;       // TypeRef | null
    this.default_value = defaultValue; // Expr | null
  }
}

/** Declaración de función o método (`static` opcional). */
export class FuncDecl extends GDScriptNode {
  constructor(name, params, body, loc = null) {
    super('FuncDecl', loc);
    this.name = name;
    this.params = params;
    this.body = body;              // Stmt[]
    this.return_type = null;       // TypeRef | null
    this.is_static = false;
    this.annotations = [];
  }
}

/** Declaración de variable o constante (de script, de clase o local). */
export class VarDecl extends GDScriptNode {
  constructor(name, typeRef = null, initializer = null, loc = null) {
    super('VarDecl', loc);
    this.name = name;
    this.type_ref = typeRef;
    this.initializer = initializer;
    this.is_const = false;
    this.is_static = false;
    this.annotations = [];
  }
  /** true si lleva @export o @export_range. */
  get is_exported() {
    return this.annotations.some(a => a.name.startsWith('export'));
  }
}

/** Declaración de señal: `signal nombre(a, b: int)`. */
export class SignalDecl extends GDScriptNode {
  constructor(name, params = [], loc = null) {
    super('SignalDecl', loc);
    this.name = name;
    this.params = params;
  }
}

/** Entrada de un enum: `A` o `A = 1`. */
export class EnumEntry extends GDScriptNode {
  constructor(name, value = null, loc = null) {
    super('EnumEntry', loc);
    this.name = name;
    this.value = value; // Expr | null (null = autoincremental)
  }
}

/** Declaración de enum: `enum {A, B}` o `enum Nombre {A = 1}`. */
export class EnumDecl extends GDScriptNode {
  constructor(name, entries, loc = null) {
    super('EnumDecl', loc);
    this.name = name; // puede ser null en enums anónimos
    this.entries = entries;
  }
}

/** Clase interna: `class Bar extends X:` con miembros. */
export class ClassDecl extends GDScriptNode {
  constructor(name, loc = null) {
    super('ClassDecl', loc);
    this.name = name;
    this.extends_name = null;
    this.extends_path = null;
    this.members = [];
    this.annotations = [];
  }
}

/** Referencia de tipo: `int`, `Array[int]`, `MiClase`, `void`. */
export class TypeRef extends GDScriptNode {
  constructor(name, args = [], loc = null) {
    super('TypeRef', loc);
    this.name = name;
    this.args = args;
  }
  toString() {
    return this.args.length ? `${this.name}[${this.args.map(a => a.toString()).join(', ')}]` : this.name;
  }
}

// ═══════════════════════════════════════════════════════════
// SENTENCIAS
// ═══════════════════════════════════════════════════════════

/** Rama de un if: condición + cuerpo. */
export class IfBranch extends GDScriptNode {
  constructor(condition, body, loc = null) {
    super('IfBranch', loc);
    this.condition = condition;
    this.body = body;
  }
}

export class IfStmt extends GDScriptNode {
  constructor(branches, elseBody = null, loc = null) {
    super('IfStmt', loc);
    this.branches = branches;
    this.else_body = elseBody;
  }
}

export class WhileStmt extends GDScriptNode {
  constructor(condition, body, loc = null) {
    super('WhileStmt', loc);
    this.condition = condition;
    this.body = body;
  }
}

export class ForStmt extends GDScriptNode {
  constructor(variable, iterable, body, loc = null) {
    super('ForStmt', loc);
    this.variable = variable;     // nombre de la variable de iteración
    this.var_type = null;         // TypeRef | null
    this.iterable = iterable;
    this.body = body;
  }
}

/** Rama de match: patrones separados por comas, guarda opcional y cuerpo. */
export class MatchBranch extends GDScriptNode {
  constructor(patterns, guard, body, loc = null) {
    super('MatchBranch', loc);
    this.patterns = patterns;     // Pattern[]
    this.guard = guard;           // Expr | null
    this.body = body;
  }
}

export class MatchStmt extends GDScriptNode {
  constructor(subject, branches, loc = null) {
    super('MatchStmt', loc);
    this.subject = subject;
    this.branches = branches;
  }
}

export class ReturnStmt extends GDScriptNode {
  constructor(value = null, loc = null) {
    super('ReturnStmt', loc);
    this.value = value;
  }
}

export class BreakStmt extends GDScriptNode { constructor(loc = null) { super('BreakStmt', loc); } }
export class ContinueStmt extends GDScriptNode { constructor(loc = null) { super('ContinueStmt', loc); } }
export class PassStmt extends GDScriptNode { constructor(loc = null) { super('PassStmt', loc); } }
export class BreakpointStmt extends GDScriptNode { constructor(loc = null) { super('BreakpointStmt', loc); } }

export class ExprStmt extends GDScriptNode {
  constructor(expression, loc = null) {
    super('ExprStmt', loc);
    this.expression = expression;
  }
}

/** Asignación simple o compuesta: `a = b`, `a.b += 1`, `a[0] *= 2`. */
export class AssignStmt extends GDScriptNode {
  constructor(target, op, value, loc = null) {
    super('AssignStmt', loc);
    this.target = target;
    this.op = op;                 // '=', '+=', '-=', ...
    this.value = value;
  }
}

/** `assert(cond, "mensaje")`. */
export class AssertStmt extends GDScriptNode {
  constructor(condition, message = null, loc = null) {
    super('AssertStmt', loc);
    this.condition = condition;
    this.message = message;
  }
}

// ═══════════════════════════════════════════════════════════
// EXPRESIONES
// ═══════════════════════════════════════════════════════════

export class Literal extends GDScriptNode {
  constructor(value, loc = null) {
    super('Literal', loc);
    this.value = value;
  }
}

export class Identifier extends GDScriptNode {
  constructor(name, loc = null) {
    super('Identifier', loc);
    this.name = name;
  }
}

export class SelfExpr extends GDScriptNode { constructor(loc = null) { super('SelfExpr', loc); } }
export class SuperExpr extends GDScriptNode { constructor(loc = null) { super('SuperExpr', loc); } }

export class MemberExpr extends GDScriptNode {
  constructor(object, name, loc = null) {
    super('MemberExpr', loc);
    this.object = object;
    this.name = name;
  }
}

export class SubscriptExpr extends GDScriptNode {
  constructor(object, index, loc = null) {
    super('SubscriptExpr', loc);
    this.object = object;
    this.index = index;
  }
}

/** Argumento de llamada: posicional (name = null) o con nombre. */
export class CallArg extends GDScriptNode {
  constructor(name, value, loc = null) {
    super('CallArg', loc);
    this.name = name;
    this.value = value;
  }
}

export class CallExpr extends GDScriptNode {
  constructor(callee, args, loc = null) {
    super('CallExpr', loc);
    this.callee = callee;
    this.args = args; // CallArg[]
  }
}

export class BinaryExpr extends GDScriptNode {
  constructor(op, left, right, loc = null) {
    super('BinaryExpr', loc);
    this.op = op;
    this.left = left;
    this.right = right;
  }
}

export class UnaryExpr extends GDScriptNode {
  constructor(op, operand, loc = null) {
    super('UnaryExpr', loc);
    this.op = op;
    this.operand = operand;
  }
}

/** Ternario de GDScript: `valor if condicion else alternativo`. */
export class TernaryExpr extends GDScriptNode {
  constructor(condition, whenTrue, whenFalse, loc = null) {
    super('TernaryExpr', loc);
    this.condition = condition;
    this.when_true = whenTrue;
    this.when_false = whenFalse;
  }
}

export class ArrayExpr extends GDScriptNode {
  constructor(items, loc = null) {
    super('ArrayExpr', loc);
    this.items = items;
  }
}

export class DictExpr extends GDScriptNode {
  constructor(entries, loc = null) {
    super('DictExpr', loc);
    this.entries = entries; // {key: Expr, value: Expr}[]
  }
}

/** Lambda: `func(x): return x * 2`. */
export class LambdaExpr extends GDScriptNode {
  constructor(params, body, loc = null) {
    super('LambdaExpr', loc);
    this.params = params;
    this.body = body;             // Stmt[]
    this.return_type = null;
  }
}

export class AwaitExpr extends GDScriptNode {
  constructor(expr, loc = null) {
    super('AwaitExpr', loc);
    this.expr = expr;
  }
}

/** Conversión con `as`: `x as Node`. */
export class CastExpr extends GDScriptNode {
  constructor(expr, type, loc = null) {
    super('CastExpr', loc);
    this.expr = expr;
    this.target_type = type;
  }
}

/** Literal de ruta de nodo: `$A/B`, `%Unico` o `^"A/B"`. */
export class NodePathExpr extends GDScriptNode {
  constructor(path, loc = null) {
    super('NodePathExpr', loc);
    this.path = path;
  }
}

/** Literal de StringName: `&"nombre"`. */
export class StringNameExpr extends GDScriptNode {
  constructor(value, loc = null) {
    super('StringNameExpr', loc);
    this.value = value;
  }
}

// ═══════════════════════════════════════════════════════════
// PATRONES DE MATCH
// ═══════════════════════════════════════════════════════════

/** Patrón comodín `_`. */
export class PatternWildcard extends GDScriptNode {
  constructor(loc = null) { super('PatternWildcard', loc); }
}

/** Patrón de enlace: `var nombre`. */
export class PatternBinding extends GDScriptNode {
  constructor(name, loc = null) {
    super('PatternBinding', loc);
    this.name = name;
  }
}

/** Patrón de expresión constante (literal, constante o expresión evaluable). */
export class PatternExpr extends GDScriptNode {
  constructor(expr, loc = null) {
    super('PatternExpr', loc);
    this.expr = expr;
  }
}

/** Patrón de array: `[1, var x, ..]`. */
export class PatternArray extends GDScriptNode {
  constructor(elements, rest = false, restBinding = null, loc = null) {
    super('PatternArray', loc);
    this.elements = elements;
    this.rest = rest;               // true si termina en `..`
    this.rest_binding = restBinding; // nombre opcional tras `..` (no estándar)
  }
}

/** Patrón de diccionario: `{"clave": patron, ..}`. */
export class PatternDict extends GDScriptNode {
  constructor(entries, rest = false, loc = null) {
    super('PatternDict', loc);
    this.entries = entries; // {key: Expr, pattern: Pattern}[]
    this.rest = rest;
  }
}

/** Alternativa de patrones: `1, 2, 3`. */
export class PatternOr extends GDScriptNode {
  constructor(alternatives, loc = null) {
    super('PatternOr', loc);
    this.alternatives = alternatives;
  }
}

// ═══════════════════════════════════════════════════════════
// UTILIDADES DE INSPECCIÓN
// ═══════════════════════════════════════════════════════════

const SKIP_KEYS = new Set(['loc', 'type', 'line', 'column']);

/**
 * Volcado legible del AST (para depuración y pruebas del parser).
 * @param {GDScriptNode} node Nodo raíz.
 * @param {number} depth Profundidad inicial.
 */
export function dump(node, depth = 0) {
  if (node === null || node === undefined) return 'null';
  if (Array.isArray(node)) {
    if (node.length === 0) return '[]';
    const pad = '  '.repeat(depth + 1);
    return '[\n' + node.map(n => pad + dump(n, depth + 1)).join('\n') + '\n' + '  '.repeat(depth) + ']';
  }
  if (!(node instanceof GDScriptNode)) return JSON.stringify(node);
  const parts = [];
  for (const key of Object.keys(node)) {
    if (SKIP_KEYS.has(key)) continue;
    const value = node[key];
    if (value === null || value === undefined) continue;
    if (value instanceof GDScriptNode || (Array.isArray(value) && value.length)) {
      parts.push(`${key}: ${dump(value, depth + 1)}`);
    } else if (typeof value !== 'object') {
      parts.push(`${key}: ${JSON.stringify(value)}`);
    }
  }
  const head = `${node.type}@${node.line}:${node.column}`;
  if (!parts.length) return head;
  const pad = '  '.repeat(depth + 1);
  return `${head} {\n${parts.map(p => pad + p).join('\n')}\n${'  '.repeat(depth)}}`;
}

/** Recorre el AST en preorden llamando a `visit(node)`. */
export function walk(node, visit) {
  if (node === null || node === undefined) return;
  if (Array.isArray(node)) { for (const n of node) walk(n, visit); return; }
  if (!(node instanceof GDScriptNode)) return;
  visit(node);
  for (const key of Object.keys(node)) {
    if (SKIP_KEYS.has(key)) continue;
    const value = node[key];
    if (value instanceof GDScriptNode) walk(value, visit);
    else if (Array.isArray(value)) {
      for (const item of value) {
        if (item instanceof GDScriptNode) walk(item, visit);
        else if (item && typeof item === 'object') {
          for (const k of Object.keys(item)) if (item[k] instanceof GDScriptNode) walk(item[k], visit);
        }
      }
    }
  }
}

/** Lista de nombres de métodos declarados en un Program (incluye clases internas). */
export function collect_method_names(program) {
  const out = new Set();
  const visitMembers = (members) => {
    for (const m of members) {
      if (m instanceof FuncDecl) out.add(m.name);
      else if (m instanceof ClassDecl) visitMembers(m.members);
    }
  };
  visitMembers(program.members);
  return Array.from(out);
}

/** Lista de señales declaradas en un Program (incluye clases internas). */
export function collect_signal_names(program) {
  const out = [];
  const visitMembers = (members) => {
    for (const m of members) {
      if (m instanceof SignalDecl) out.push(m.name);
      else if (m instanceof ClassDecl) visitMembers(m.members);
    }
  };
  visitMembers(program.members);
  return out;
}
