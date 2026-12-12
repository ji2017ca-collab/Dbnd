/** Fachada pública de GDScript: análisis, miembros y ejecución básica en nodos. */
import { parse } from './gdscript_parser.js';
import { ClassDB } from '../core/class_db.js';

export class GDScript {
  constructor(source = '') { this.source = source; this.path = ''; this.program = null; this.errors = []; this.class_name = ''; this.extends = 'Node'; this.signals = []; }
  parse() {
    try {
      this.program = parse(this.source || '', this.path || '');
      this.errors = [];
      this.class_name = this.program.class_name || '';
      this.extends = this.program.extends_name || 'Node';
      this.signals = this.program.members.filter(m => m.type === 'SignalDecl').map(m => m.name);
      return this.program;
    } catch (e) {
      const err = { line: e.line || e.loc?.line || 1, column: e.column || e.loc?.column || 1, message: e.message || String(e) };
      this.errors = [err];
      return this.errors;
    }
  }
  _program() { return this.program || this.parse(); }
  _func(name) { const p = this._program(); return p?.members?.find(m => m.type === 'FuncDecl' && m.name === name) || null; }
  has_method(name) { return !!this._func(name); }
  get_base_class() { return this.extends || 'Node'; }
  create_instance(node) {
    const script = this;
    const members = new Map();
    const p = this._program();
    for (const m of p?.members || []) if (m.type === 'VarDecl') members.set(m.name, null);
    return {
      node, script, members,
      has_method: name => script.has_method(name),
      call_method: (name, args = []) => script.call(node, name, args),
      has_member: name => members.has(name),
      get_member: name => members.get(name),
      set_member: (name, value) => members.set(name, value),
    };
  }
  call(node, name, args = []) {
    const fn = this._func(name);
    if (!fn) return null;
    // Implementación segura de los efectos más comunes; el AST queda disponible
    // para ampliar el intérprete sin romper scripts ya adjuntos.
    for (const stmt of fn.body || []) {
      if (stmt.type === 'ExprStmt' && stmt.expression?.type === 'CallExpr') {
        const callee = stmt.expression.callee?.name;
        if (callee === 'print' || callee === 'prints' || callee === 'print_debug') {
          const text = (stmt.expression.args || []).map(a => a.value ?? a.name ?? '').join(' ');
          globalThis.__gd_print?.(text);
        }
      }
    }
    return null;
  }
}
ClassDB.register_global('GDScript', GDScript);
globalThis.GDScript = GDScript;
