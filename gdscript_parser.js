/**
 * gdscript_parser.js — Analizador sintáctico (descenso recursivo) de GDScript 4.
 *
 * Consume los tokens del lexer y construye el AST de gdscript_ast.js. Respeta la
 * indentación (bloques INDENT/DEDENT) y la precedencia de operadores de Godot,
 * incluida la peculiaridad de que `**` liga más fuerte que el menos unario.
 */

import {
  Program, Annotation, Param, FuncDecl, VarDecl, SignalDecl, EnumDecl, EnumEntry,
  ClassDecl, TypeRef, IfBranch, IfStmt, WhileStmt, ForStmt, MatchBranch, MatchStmt,
  ReturnStmt, BreakStmt, ContinueStmt, PassStmt, BreakpointStmt, ExprStmt,
  AssignStmt, AssertStmt, Literal, Identifier, SelfExpr, SuperExpr, MemberExpr,
  SubscriptExpr, CallArg, CallExpr, BinaryExpr, UnaryExpr, TernaryExpr, ArrayExpr,
  DictExpr, LambdaExpr, AwaitExpr, CastExpr, NodePathExpr, StringNameExpr,
  PatternWildcard, PatternBinding, PatternExpr, PatternArray, PatternDict, PatternOr,
} from './gdscript_ast.js';
import { GDScriptLexer, TokenType } from './gdscript_lexer.js';

/**
 * Precedencia de operadores binarios (mayor = más fuerte). `is`, `as` e `in`
 * comparten el nivel de las comparaciones, como en GDScript 4.
 */
const BINARY_PREC = {
  'or': 1,
  'and': 2,
  'in': 3, '==': 3, '!=': 3, '<': 3, '>': 3, '<=': 3, '>=': 3, 'is': 3, 'as': 3,
  '|': 4,
  '^': 5,
  '&': 6,
  '<<': 7, '>>': 7,
  '+': 8, '-': 8,
  '*': 9, '/': 9, '%': 9,
  '**': 11,
};

const ASSIGN_OPS = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=', '**=']);

/** Error sintáctico con ubicación y la línea de código implicada. */
export class GDScriptParseError extends Error {
  constructor(message, line, column, source = '', path = '') {
    super(`${path ? path + ':' : ''}${line}:${column}: ${message}`);
    this.name = 'GDScriptParseError';
    this.line = line;
    this.column = column;
    this.source_line = String(source || '').split('\n')[line - 1] ?? '';
    this.path = path;
  }
}

export class GDScriptParser {
  constructor(tokens, source = '', path = '') {
    this.tokens = tokens;
    this.source = source;
    this.path = path;
    this.pos = 0;
    this.inline_depth = 0;
    this.suppress_end_statement = false;
  }

  // ── Acceso a tokens ───────────────────────────────────────
  get current() { return this.tokens[this.pos]; }

  peek(offset = 0) {
    const idx = Math.min(this.pos + offset, this.tokens.length - 1);
    return this.tokens[idx];
  }

  at(type, value) {
    const t = this.current;
    return t.type === type && (value === undefined || t.value === value);
  }

  at_op(value) { return this.at(TokenType.OP, value); }
  at_kw(value) { return this.at(TokenType.KEYWORD, value); }

  advance() {
    const t = this.current;
    if (t.type !== TokenType.EOF) this.pos++;
    return t;
  }

  match_op(value) { return this.at_op(value) ? this.advance() : null; }
  match_kw(value) { return this.at_kw(value) ? this.advance() : null; }
  match(type, value) { return this.at(type, value) ? this.advance() : null; }

  expect_op(value) {
    if (!this.at_op(value)) this.error(`se esperaba "${value}" y se encontró ${this.current.toString()}`);
    return this.advance();
  }

  expect_kw(value) {
    if (!this.at_kw(value)) this.error(`se esperaba "${value}" y se encontró ${this.current.toString()}`);
    return this.advance();
  }

  expect_ident() {
    if (!this.at(TokenType.IDENT)) this.error(`se esperaba un identificador y se encontró ${this.current.toString()}`);
    return this.advance();
  }

  expect(type) {
    if (!this.at(type)) this.error(`se esperaba ${type} y se encontró ${this.current.toString()}`);
    return this.advance();
  }

  error(message, token = this.current) {
    throw new GDScriptParseError(message, token.line, token.column, this.source, this.path);
  }

  skip_newlines() {
    while (this.at(TokenType.NEWLINE)) this.advance();
  }

  /** Cierra una sentencia: consume el NEWLINE o acepta cierres de bloque. */
  end_statement() {
    // Cuerpo de lambda en línea: el fin de sentencia pertenece a la sentencia
    // externa (`var f = func(x): return x * 2`).
    if (this.suppress_end_statement) return;
    if (this.at(TokenType.NEWLINE)) { this.advance(); return; }
    if (this.at(TokenType.DEDENT) || this.at(TokenType.EOF)) return;
    // Un bloque recién cerrado (DEDENT ya consumido por parse_block) termina la
    // sentencia que contenía el bloque, como en `var f = func(x): ...`.
    if (this.pos > 0 && this.tokens[this.pos - 1].type === TokenType.DEDENT) return;
    // Lambdas en línea dentro de una llamada: `func(x): return x * 2)`
    if (this.at_op(')') || this.at_op(',') || this.at_op(']') || this.at_op('}')) return;
    this.error(`se esperaba fin de sentencia y se encontró ${this.current.toString()}`);
  }

  // ── Programa ──────────────────────────────────────────────
  parse_program() {
    const program = new Program();
    program.source = this.source;
    program.path = this.path;
    this.skip_newlines();

    // Anotaciones de script: @tool, @icon("res://...")
    while (this.at(TokenType.ANNOTATION)) {
      program.annotations.push(this.parse_annotation());
      this.skip_newlines();
    }

    // Cabecera: extends / class_name en cualquier orden
    let guard = 0;
    while (this.at_kw('extends') || this.at_kw('class_name')) {
      if (guard++ > 8) this.error('cabecera del script repetida');
      if (this.match_kw('extends')) {
        this.parse_extends_into(program);
        this.end_statement();
      } else {
        this.advance();
        program.class_name = this.expect_ident().value;
        this.end_statement();
      }
      this.skip_newlines();
    }

    while (!this.at(TokenType.EOF)) {
      const member = this.parse_class_member(program, false);
      if (member) program.members.push(member);
      this.skip_newlines();
    }
    return program;
  }

  /** Lee el destino de `extends`: nombre de clase o ruta de script. */
  parse_extends_into(target) {
    if (this.at(TokenType.STRING)) {
      target.extends_path = this.advance().value;
      return;
    }
    const tok = this.expect_ident();
    let name = tok.value;
    while (this.at_op('.') && this.peek(1).type === TokenType.IDENT) {
      this.advance();
      name += '.' + this.advance().value;
    }
    target.extends_name = name;
  }

  parse_annotation() {
    const tok = this.expect(TokenType.ANNOTATION);
    const args = [];
    if (this.match_op('(')) {
      while (!this.at_op(')')) {
        args.push(this.parse_expression());
        if (!this.match_op(',')) break;
      }
      this.expect_op(')');
    }
    return new Annotation(tok.value, args, { line: tok.line, column: tok.column });
  }

  parse_annotations() {
    const list = [];
    while (this.at(TokenType.ANNOTATION)) {
      list.push(this.parse_annotation());
      this.skip_newlines();
    }
    return list;
  }

  /**
   * Miembro de script o de clase interna: func, var, const, signal, enum, class.
   * En el cuerpo de una función (no es el caso aquí) se aceptan sentencias.
   */
  parse_class_member(container, in_class) {
    const annotations = this.parse_annotations();
    const startTok = this.current;
    let isStatic = false;
    if (this.at_kw('static')) {
      this.advance();
      isStatic = true;
    }

    if (this.at_kw('func')) {
      const fn = this.parse_func_decl(annotations, isStatic);
      container.members.push(fn);
      return null;
    }
    if (this.at_kw('var') || this.at_kw('const')) {
      const decl = this.parse_var_decl(annotations, isStatic);
      container.members.push(decl);
      return null;
    }
    if (this.at_kw('signal')) {
      const sig = this.parse_signal_decl();
      container.members.push(sig);
      return null;
    }
    if (this.at_kw('enum')) {
      const en = this.parse_enum_decl();
      container.members.push(en);
      return null;
    }
    if (this.at_kw('class')) {
      const cls = this.parse_class_decl(annotations);
      container.members.push(cls);
      return null;
    }
    if (this.at_kw('pass')) {
      this.advance();
      this.end_statement();
      return null;
    }
    if (in_class) {
      this.error(`se esperaba una declaración de miembro y se encontró ${this.current.toString()}`);
    }
    // Sentencias sueltas en el nivel superior del script (inicialización estática)
    if (annotations.length) this.error('las anotaciones solo se aplican a declaraciones', startTok);
    return this.parse_statement();
  }

  // ── Declaraciones ─────────────────────────────────────────
  parse_func_decl(annotations, isStatic) {
    const startTok = this.expect_kw('func');
    const nameTok = this.expect_ident();
    this.expect_op('(');
    const params = this.parse_params();
    this.expect_op(')');
    const fn = new FuncDecl(nameTok.value, params, [], { line: startTok.line, column: startTok.column });
    fn.is_static = isStatic;
    fn.annotations = annotations;
    if (this.match_op('->')) fn.return_type = this.parse_type();
    this.expect_op(':');
    fn.body = this.parse_block();
    return fn;
  }

  parse_params() {
    const params = [];
    while (!this.at_op(')')) {
      const nameTok = this.expect_ident();
      const param = new Param(nameTok.value, null, null, { line: nameTok.line, column: nameTok.column });
      if (this.match_op(':')) param.type_ref = this.parse_type();
      if (this.match_op('=') || this.match_op(':=')) param.default_value = this.parse_expression();
      params.push(param);
      if (!this.match_op(',')) break;
    }
    return params;
  }

  parse_var_decl(annotations, isStatic) {
    const startTok = this.advance(); // var | const
    const isConst = startTok.value === 'const';
    const nameTok = this.expect_ident();
    const decl = new VarDecl(nameTok.value, null, null, { line: startTok.line, column: startTok.column });
    decl.is_const = isConst;
    decl.is_static = isStatic;
    decl.annotations = annotations;
    if (this.match_op(':')) decl.type_ref = this.parse_type();
    if (this.match_op('=') || this.match_op(':=')) decl.initializer = this.parse_expression();
    this.end_statement();
    return decl;
  }

  parse_signal_decl() {
    const startTok = this.expect_kw('signal');
    const nameTok = this.expect_ident();
    const params = [];
    if (this.match_op('(')) {
      while (!this.at_op(')')) {
        const pTok = this.expect_ident();
        const param = new Param(pTok.value, null, null, { line: pTok.line, column: pTok.column });
        if (this.match_op(':')) param.type_ref = this.parse_type();
        params.push(param);
        if (!this.match_op(',')) break;
      }
      this.expect_op(')');
    }
    this.end_statement();
    return new SignalDecl(nameTok.value, params, { line: startTok.line, column: startTok.column });
  }

  parse_enum_decl() {
    const startTok = this.expect_kw('enum');
    let name = null;
    if (this.at(TokenType.IDENT)) name = this.advance().value;
    this.expect_op('{');
    const entries = [];
    while (!this.at_op('}')) {
      const eTok = this.expect_ident();
      let value = null;
      if (this.match_op('=')) value = this.parse_expression();
      entries.push(new EnumEntry(eTok.value, value, { line: eTok.line, column: eTok.column }));
      if (!this.match_op(',')) break;
    }
    this.expect_op('}');
    this.end_statement();
    return new EnumDecl(name, entries, { line: startTok.line, column: startTok.column });
  }

  parse_class_decl(annotations) {
    const startTok = this.expect_kw('class');
    const nameTok = this.expect_ident();
    const cls = new ClassDecl(nameTok.value, { line: startTok.line, column: startTok.column });
    cls.annotations = annotations;
    if (this.match_kw('extends')) this.parse_extends_into(cls);
    this.expect_op(':');
    this.skip_newlines();
    this.expect(TokenType.INDENT);
    while (!this.at(TokenType.DEDENT) && !this.at(TokenType.EOF)) {
      this.parse_class_member(cls, true);
      this.skip_newlines();
    }
    if (this.at(TokenType.DEDENT)) this.advance();
    return cls;
  }

  /** Bloque tras ':' — indentado o en línea (`if x: return 1`). */
  parse_block() {
    if (this.at(TokenType.NEWLINE)) {
      this.advance();
      if (!this.at(TokenType.INDENT)) this.error('se esperaba un bloque indentado');
      this.advance();
      const stmts = [];
      while (!this.at(TokenType.DEDENT) && !this.at(TokenType.EOF)) {
        const stmt = this.parse_statement();
        if (stmt) stmts.push(stmt);
        this.skip_newlines();
      }
      if (this.at(TokenType.DEDENT)) this.advance();
      return stmts;
    }
    const stmt = this.parse_statement();
    return stmt ? [stmt] : [];
  }

  parse_type() {
    if (this.at_kw('void')) {
      const t = this.advance();
      return new TypeRef('void', [], { line: t.line, column: t.column });
    }
    const tok = this.expect_ident();
    let name = tok.value;
    while (this.at_op('.') && this.peek(1).type === TokenType.IDENT) {
      this.advance();
      name += '.' + this.advance().value;
    }
    const args = [];
    if (this.match_op('[')) {
      while (!this.at_op(']')) {
        args.push(this.parse_type());
        if (!this.match_op(',')) break;
      }
      this.expect_op(']');
    }
    return new TypeRef(name, args, { line: tok.line, column: tok.column });
  }
}
// ═══════════════════════════════════════════════════════════
// SENTENCIAS (continuación de la clase GDScriptParser)
// ═══════════════════════════════════════════════════════════

Object.assign(GDScriptParser.prototype, {
  parse_statement() {
    const tok = this.current;
    if (tok.type === TokenType.ANNOTATION) {
      // Anotaciones locales (@warning_ignore): se consumen y se ignoran.
      this.parse_annotations();
      return this.parse_statement();
    }
    if (tok.type === TokenType.KEYWORD) {
      switch (tok.value) {
        case 'if': return this.parse_if_statement();
        case 'while': return this.parse_while_statement();
        case 'for': return this.parse_for_statement();
        case 'match': return this.parse_match_statement();
        case 'return': return this.parse_return_statement();
        case 'break': this.advance(); this.end_statement(); return new BreakStmt({ line: tok.line, column: tok.column });
        case 'continue': this.advance(); this.end_statement(); return new ContinueStmt({ line: tok.line, column: tok.column });
        case 'pass': this.advance(); this.end_statement(); return new PassStmt({ line: tok.line, column: tok.column });
        case 'breakpoint': this.advance(); this.end_statement(); return new BreakpointStmt({ line: tok.line, column: tok.column });
        case 'assert': return this.parse_assert_statement();
        case 'var':
        case 'const': return this.parse_var_decl([], false);
        case 'func': {
          const fn = this.parse_func_decl([], false);
          return new ExprStmt(new LambdaExpr(fn.params, fn.body, fn.loc), fn.loc);
        }
        default: break;
      }
    }
    return this.parse_simple_statement();
  },

  parse_if_statement() {
    const startTok = this.expect_kw('if');
    const branches = [];
    let condition = this.parse_expression();
    this.expect_op(':');
    let body = this.parse_block();
    branches.push(new IfBranch(condition, body, { line: startTok.line, column: startTok.column }));
    let elseBody = null;
    for (;;) {
      this.skip_newlines();
      if (this.at_kw('elif')) {
        const eTok = this.advance();
        condition = this.parse_expression();
        this.expect_op(':');
        body = this.parse_block();
        branches.push(new IfBranch(condition, body, { line: eTok.line, column: eTok.column }));
        continue;
      }
      if (this.at_kw('else')) {
        this.advance();
        this.expect_op(':');
        elseBody = this.parse_block();
      }
      break;
    }
    return new IfStmt(branches, elseBody, { line: startTok.line, column: startTok.column });
  },

  parse_while_statement() {
    const startTok = this.expect_kw('while');
    const condition = this.parse_expression();
    this.expect_op(':');
    const body = this.parse_block();
    return new WhileStmt(condition, body, { line: startTok.line, column: startTok.column });
  },

  parse_for_statement() {
    const startTok = this.expect_kw('for');
    const varTok = this.expect_ident();
    const stmt = new ForStmt(varTok.value, null, [], { line: startTok.line, column: startTok.column });
    if (this.match_op(':')) stmt.var_type = this.parse_type();
    this.expect_kw('in');
    stmt.iterable = this.parse_expression();
    this.expect_op(':');
    stmt.body = this.parse_block();
    return stmt;
  },

  parse_match_statement() {
    const startTok = this.expect_kw('match');
    const subject = this.parse_expression();
    this.expect_op(':');
    this.skip_newlines();
    if (!this.at(TokenType.INDENT)) this.error('se esperaba un bloque de ramas de match');
    this.advance();
    const branches = [];
    while (!this.at(TokenType.DEDENT) && !this.at(TokenType.EOF)) {
      const branchTok = this.current;
      const patterns = this.parse_match_patterns();
      let guard = null;
      if (this.match_kw('when')) guard = this.parse_expression();
      this.expect_op(':');
      const body = this.parse_block();
      branches.push(new MatchBranch(patterns, guard, body, { line: branchTok.line, column: branchTok.column }));
      this.skip_newlines();
    }
    if (this.at(TokenType.DEDENT)) this.advance();
    return new MatchStmt(subject, branches, { line: startTok.line, column: startTok.column });
  },

  parse_return_statement() {
    const startTok = this.expect_kw('return');
    let value = null;
    if (!this.at(TokenType.NEWLINE) && !this.at(TokenType.DEDENT) && !this.at(TokenType.EOF) &&
      !this.at_op(';') && !this.at_op(')') && !this.at_op(',')) {
      value = this.parse_expression();
    }
    this.end_statement();
    return new ReturnStmt(value, { line: startTok.line, column: startTok.column });
  },

  parse_assert_statement() {
    const startTok = this.expect_kw('assert');
    this.expect_op('(');
    const condition = this.parse_expression();
    let message = null;
    if (this.match_op(',')) message = this.parse_expression();
    this.expect_op(')');
    this.end_statement();
    return new AssertStmt(condition, message, { line: startTok.line, column: startTok.column });
  },

  /** Sentencia de expresión o asignación (simple o compuesta). */
  parse_simple_statement() {
    const tok = this.current;
    const expr = this.parse_expression();
    const op = this.current;
    if (op.type === TokenType.OP && ASSIGN_OPS.has(op.value)) {
      this.advance();
      const value = this.parse_expression();
      this.end_statement();
      return new AssignStmt(expr, op.value, value, { line: tok.line, column: tok.column });
    }
    this.end_statement();
    return new ExprStmt(expr, { line: tok.line, column: tok.column });
  },

  // ── Patrones de match ─────────────────────────────────────
  parse_match_patterns() {
    const alternatives = [this.parse_single_pattern()];
    while (this.match_op(',')) {
      if (this.at_op(':') || this.at_kw('when')) break;
      alternatives.push(this.parse_single_pattern());
    }
    if (alternatives.length === 1) return alternatives[0];
    return new PatternOr(alternatives, alternatives[0].loc);
  },

  parse_single_pattern() {
    const tok = this.current;
    if (this.match_kw('var')) {
      const nameTok = this.expect_ident();
      return new PatternBinding(nameTok.value, { line: tok.line, column: tok.column });
    }
    if (this.at(TokenType.IDENT) && tok.value === '_' && !this.at_op('.')) {
      this.advance();
      return new PatternWildcard({ line: tok.line, column: tok.column });
    }
    if (this.at_op('[')) return this.parse_array_pattern();
    if (this.at_op('{')) return this.parse_dict_pattern();
    const expr = this.parse_expression(4); // sin comas ni operadores lógicos
    return new PatternExpr(expr, { line: tok.line, column: tok.column });
  },

  parse_array_pattern() {
    const startTok = this.expect_op('[');
    const elements = [];
    let rest = false;
    while (!this.at_op(']')) {
      if (this.match_op('..')) { rest = true; break; }
      elements.push(this.parse_single_pattern());
      if (!this.match_op(',')) break;
    }
    this.expect_op(']');
    return new PatternArray(elements, rest, null, { line: startTok.line, column: startTok.column });
  },

  parse_dict_pattern() {
    const startTok = this.expect_op('{');
    const entries = [];
    let rest = false;
    while (!this.at_op('}')) {
      if (this.match_op('..')) { rest = true; break; }
      const key = this.parse_expression(4);
      this.expect_op(':');
      const pattern = this.parse_single_pattern();
      entries.push({ key, pattern });
      if (!this.match_op(',')) break;
    }
    this.expect_op('}');
    return new PatternDict(entries, rest, { line: startTok.line, column: startTok.column });
  },
});

// ═══════════════════════════════════════════════════════════
// EXPRESIONES
// ═══════════════════════════════════════════════════════════

Object.assign(GDScriptParser.prototype, {
  /**
   * Expresión con precedencia creciente. `minPrec` permite que los operandos de
   * operadores unarios y del ternario separen correctamente.
   */
  parse_expression(minPrec = 0) {
    let left = this.parse_unary();
    for (;;) {
      const t = this.current;
      // Ternario de GDScript: valor if condicion else alternativa
      if (t.type === TokenType.KEYWORD && t.value === 'if' && minPrec === 0) {
        this.advance();
        const condition = this.parse_expression(0);
        this.expect_kw('else');
        const whenFalse = this.parse_expression(0);
        left = new TernaryExpr(condition, left, whenFalse, left.loc);
        continue;
      }
      let op = null;
      if (t.type === TokenType.OP && BINARY_PREC[t.value] !== undefined) op = t.value;
      else if (t.type === TokenType.KEYWORD && BINARY_PREC[t.value] !== undefined) op = t.value;
      if (op === null) break;
      const prec = BINARY_PREC[op];
      if (prec < minPrec) break;
      this.advance();
      if (op === 'as') {
        const type = this.parse_type();
        left = new CastExpr(left, type, left.loc);
        continue;
      }
      const right = this.parse_expression(op === '**' ? prec : prec + 1);
      left = new BinaryExpr(op, left, right, left.loc);
    }
    return left;
  },

  parse_unary() {
    const t = this.current;
    if (t.type === TokenType.OP && (t.value === '-' || t.value === '+' || t.value === '~' || t.value === '!')) {
      this.advance();
      const op = t.value === '!' ? 'not' : t.value;
      return new UnaryExpr(op, this.parse_expression(10), { line: t.line, column: t.column });
    }
    if (t.type === TokenType.KEYWORD && t.value === 'not') {
      this.advance();
      return new UnaryExpr('not', this.parse_expression(3), { line: t.line, column: t.column });
    }
    if (t.type === TokenType.KEYWORD && t.value === 'await') {
      this.advance();
      return new AwaitExpr(this.parse_expression(3), { line: t.line, column: t.column });
    }
    return this.parse_postfix(this.parse_primary());
  },

  parse_postfix(expr) {
    for (;;) {
      if (this.match_op('.')) {
        const nameTok = this.expect_ident();
        expr = new MemberExpr(expr, nameTok.value, expr.loc);
        continue;
      }
      if (this.match_op('(')) {
        const args = this.parse_call_args();
        expr = new CallExpr(expr, args, expr.loc);
        continue;
      }
      if (this.match_op('[')) {
        const index = this.parse_expression();
        this.expect_op(']');
        expr = new SubscriptExpr(expr, index, expr.loc);
        continue;
      }
      break;
    }
    return expr;
  },

  parse_call_args() {
    const args = [];
    while (!this.at_op(')')) {
      const t = this.current;
      if (t.type === TokenType.IDENT && this.peek(1).type === TokenType.OP && this.peek(1).value === '=') {
        this.advance();
        this.advance();
        args.push(new CallArg(t.value, this.parse_expression(), { line: t.line, column: t.column }));
      } else {
        const value = this.parse_expression();
        args.push(new CallArg(null, value, value.loc));
      }
      if (!this.match_op(',')) break;
    }
    this.expect_op(')');
    return args;
  },

  parse_primary() {
    const t = this.current;
    switch (t.type) {
      case TokenType.NUMBER:
        this.advance();
        return new Literal(t.value, { line: t.line, column: t.column });
      case TokenType.STRING:
        this.advance();
        return new Literal(t.value, { line: t.line, column: t.column });
      case TokenType.STRING_NAME:
        this.advance();
        return new StringNameExpr(t.value, { line: t.line, column: t.column });
      case TokenType.NODE_PATH:
        this.advance();
        return new NodePathExpr(t.value, { line: t.line, column: t.column });
      case TokenType.IDENT:
        this.advance();
        return new Identifier(t.value, { line: t.line, column: t.column });
      case TokenType.KEYWORD:
        return this.parse_keyword_primary(t);
      case TokenType.OP:
        return this.parse_operator_primary(t);
      default:
        this.error(`se esperaba una expresión y se encontró ${t.toString()}`);
    }
  },

  parse_keyword_primary(t) {
    switch (t.value) {
      case 'true': this.advance(); return new Literal(true, { line: t.line, column: t.column });
      case 'false': this.advance(); return new Literal(false, { line: t.line, column: t.column });
      case 'null': this.advance(); return new Literal(null, { line: t.line, column: t.column });
      case 'self': this.advance(); return new SelfExpr({ line: t.line, column: t.column });
      case 'super': this.advance(); return new SuperExpr({ line: t.line, column: t.column });
      case 'func': return this.parse_lambda();
      default:
        this.error(`se esperaba una expresión y se encontró "${t.value}"`);
    }
  },

  parse_operator_primary(t) {
    if (t.value === '(') {
      this.advance();
      const expr = this.parse_expression();
      this.expect_op(')');
      return expr;
    }
    if (t.value === '[') return this.parse_array_literal();
    if (t.value === '{') return this.parse_dict_literal();
    this.error(`se esperaba una expresión y se encontró "${t.value}"`);
  },

  parse_lambda() {
    const startTok = this.expect_kw('func');
    this.expect_op('(');
    const params = this.parse_params();
    this.expect_op(')');
    const lambda = new LambdaExpr(params, [], { line: startTok.line, column: startTok.column });
    if (this.match_op('->')) lambda.return_type = this.parse_type();
    this.expect_op(':');
    if (this.at(TokenType.NEWLINE)) {
      lambda.body = this.parse_block();
    } else {
      // Cuerpo en línea: `func(x): return x * 2`
      const saved = this.suppress_end_statement;
      this.suppress_end_statement = true;
      let stmt;
      try {
        stmt = this.parse_statement();
      } finally {
        this.suppress_end_statement = saved;
      }
      lambda.body = stmt ? [stmt] : [];
    }
    return lambda;
  },

  parse_array_literal() {
    const startTok = this.expect_op('[');
    const items = [];
    while (!this.at_op(']')) {
      items.push(this.parse_expression());
      if (!this.match_op(',')) break;
    }
    this.expect_op(']');
    return new ArrayExpr(items, { line: startTok.line, column: startTok.column });
  },

  parse_dict_literal() {
    const startTok = this.expect_op('{');
    const entries = [];
    while (!this.at_op('}')) {
      const key = this.parse_expression();
      this.expect_op(':');
      const value = this.parse_expression();
      entries.push({ key, value });
      if (!this.match_op(',')) break;
    }
    this.expect_op('}');
    return new DictExpr(entries, { line: startTok.line, column: startTok.column });
  },
});

/**
 * Punto de entrada: tokeniza y analiza un script completo.
 * @param {string} source Código GDScript.
 * @param {string} path Ruta lógica para errores.
 * @returns {Program}
 */
export function parse(source, path = '') {
  const tokens = new GDScriptLexer(source, path).tokenize();
  const parser = new GDScriptParser(tokens, source, path);
  return parser.parse_program();
}
