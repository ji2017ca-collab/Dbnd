/**
 * gdscript_lexer.js — Analizador léxico (tokenizador) de GDScript 4.
 *
 * Convierte el texto fuente en una lista plana de tokens con marcas INDENT/DEDENT
 * al estilo Python, que el parser consume secuencialmente. Además de los tokens
 * habituales reconoce las formas propias de GDScript:
 *
 *   - `$Nodo/Ruta` y `$"Ruta con espacios"`  → token NODE_PATH
 *   - `^"Nodo/Ruta"`                          → token NODE_PATH (NodePath explícito)
 *   - `&"Nombre"`                             → token STRING_NAME
 *   - `@export`, `@onready`, `@tool`...       → token ANNOTATION
 *   - cadenas simples, dobles, triples y crudas (r"...")
 *
 * El lexer no interpreta la semántica: solo valida la estructura léxica y
 * conserva línea/columna de cada token para los mensajes de error.
 */

export const TokenType = {
  IDENT: 'IDENT',
  KEYWORD: 'KEYWORD',
  NUMBER: 'NUMBER',
  STRING: 'STRING',
  STRING_NAME: 'STRING_NAME',
  NODE_PATH: 'NODE_PATH',
  OP: 'OP',
  NEWLINE: 'NEWLINE',
  INDENT: 'INDENT',
  DEDENT: 'DEDENT',
  ANNOTATION: 'ANNOTATION',
  EOF: 'EOF',
};

/** Palabras reservadas del lenguaje. `true`, `false` y `null` son literales. */
export const KEYWORDS = new Set([
  'and', 'as', 'assert', 'await', 'break', 'breakpoint', 'class', 'class_name',
  'const', 'continue', 'elif', 'else', 'enum', 'extends', 'for', 'func', 'if',
  'in', 'is', 'match', 'not', 'or', 'pass', 'return', 'self', 'signal', 'static',
  'super', 'var', 'void', 'when', 'while', 'true', 'false', 'null',
]);

/**
 * Operadores ordenados de mayor a menor longitud: el escáner prueba primero los
 * más largos para que `**=` no se confunda con `**` seguido de `=`.
 */
const OPERATORS = [
  '**=', '<<=', '>>=',
  '==', '!=', '<=', '>=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=',
  '**', '<<', '>>', '->', ':=', '..',
  '+', '-', '*', '/', '%', '=', '<', '>', '&', '|', '^', '~', '!',
  '(', ')', '[', ']', '{', '}', ',', ':', '.', ';',
];

/** Operadores que abren y cierran agrupaciones (suprimen NEWLINE/indentación). */
const OPENERS = { '(': ')', '[': ']', '{': '}' };
const CLOSERS = { ')': '(', ']': '[', '}': '{' };

/** Caracteres válidos dentro de una ruta de nodo sin comillas. */
function is_path_char(c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
    c === '_' || c === '/' || c === '%';
}

function is_digit(c) { return c >= '0' && c <= '9'; }

function is_ident_start(c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' ||
    (c !== undefined && c.charCodeAt(0) > 127 && /[A-Za-z_\u00C0-\uFFFF]/.test(c));
}

function is_ident_char(c) {
  return is_ident_start(c) || is_digit(c);
}

/** Token: valor + ubicación + texto original (útil en mensajes y depuración). */
export class GDScriptToken {
  constructor(type, value, line, column, raw = '') {
    this.type = type;
    this.value = value;
    this.line = line;
    this.column = column;
    this.raw = raw;
  }
  is(type, value) {
    return this.type === type && (value === undefined || this.value === value);
  }
  toString() {
    if (this.type === 'NEWLINE') return 'fin de línea';
    if (this.type === 'INDENT') return 'indentación';
    if (this.type === 'DEDENT') return 'fin de bloque';
    if (this.type === 'EOF') return 'fin de archivo';
    return `${this.type} "${this.value}"`;
  }
}

/** Error léxico con línea, columna y la línea de código implicada. */
export class GDScriptLexerError extends Error {
  constructor(message, line, column, source, path = '') {
    super(`${path ? path + ':' : ''}${line}:${column}: ${message}`);
    this.name = 'GDScriptLexerError';
    this.line = line;
    this.column = column;
    this.source_line = GDScriptLexerError.extract_line(source, line);
    this.path = path;
  }
  static extract_line(source, line) {
    const lines = String(source || '').split('\n');
    return lines[line - 1] ?? '';
  }
}

export class GDScriptLexer {
  /**
   * @param {string} source Código GDScript.
   * @param {string} path Ruta lógica (res://...) usada en los errores.
   */
  constructor(source, path = '') {
    this.source = String(source ?? '').replace(/\r\n?/g, '\n');
    this.path = path;
    this.length = this.source.length;
    this.i = 0;
    this.line = 1;
    this.column = 1;
    this.tokens = [];
    this.indents = [0];
    this.bracket_depth = 0;
    this.brackets = [];
    this.at_line_start = true;
  }

  // ── Utilidades de escaneo ─────────────────────────────────
  peek(offset = 0) { return this.source[this.i + offset]; }

  next() {
    const c = this.source[this.i++];
    if (c === '\n') { this.line++; this.column = 1; }
    else this.column++;
    return c;
  }

  add(type, value, line, column, raw = '') {
    const tok = new GDScriptToken(type, value, line, column, raw);
    this.tokens.push(tok);
    return tok;
  }

  error(message, line = this.line, column = this.column) {
    throw new GDScriptLexerError(message, line, column, this.source, this.path);
  }

  /** Ajusta la pila de indentación y emite INDENT/DEDENT. */
  apply_indent(col, line) {
    const top = this.indents[this.indents.length - 1];
    if (col > top) {
      this.indents.push(col);
      this.add(TokenType.INDENT, col, line, 1);
    } else if (col < top) {
      while (this.indents.length > 1 && col < this.indents[this.indents.length - 1]) {
        this.indents.pop();
        this.add(TokenType.DEDENT, col, line, 1);
      }
      if (this.indents[this.indents.length - 1] !== col) {
        this.error('indentación inconsistente con el bloque anterior', line, col + 1);
      }
    }
  }

  // ── Bucle principal ───────────────────────────────────────
  tokenize() {
    while (this.i < this.length) {
      if (this.at_line_start) {
        this.at_line_start = false;
        if (this.bracket_depth === 0) {
          const line = this.line;
          let col = 0;
          let j = this.i;
          while (j < this.length) {
            const ch = this.source[j];
            if (ch === ' ') { col++; j++; }
            else if (ch === '\t') { col += 4; j++; }
            else break;
          }
          const after = this.source[j];
          if (after === undefined || after === '\n' || after === '#') {
            // Línea en blanco o solo comentario: se descarta sin tocar la pila.
            this.i = j;
            this.column = col + 1;
            while (this.i < this.length && this.source[this.i] !== '\n') this.next();
            if (this.i < this.length) this.next();
            this.at_line_start = true;
            continue;
          }
          this.i = j;
          this.column = col + 1;
          this.apply_indent(col, line);
        }
        if (this.i >= this.length) break;
      }

      const ch = this.source[this.i];
      const line = this.line;
      const column = this.column;

      // Espacios
      if (ch === ' ' || ch === '\t') { this.next(); continue; }

      // Comentarios
      if (ch === '#') {
        while (this.i < this.length && this.source[this.i] !== '\n') this.next();
        continue;
      }

      // Fin de línea
      if (ch === '\n') {
        this.next();
        if (this.bracket_depth === 0) {
          this.add(TokenType.NEWLINE, '\n', line, column, '\n');
          this.at_line_start = true;
        }
        continue;
      }

      // Continuación de línea con barra invertida
      if (ch === '\\' && this.peek(1) === '\n') {
        this.next();
        this.next();
        continue;
      }

      // Números
      if (is_digit(ch) || (ch === '.' && is_digit(this.peek(1)))) {
        this.scan_number(line, column);
        continue;
      }

      // Cadenas crudas r"..." / r'...'
      if (ch === 'r' && (this.peek(1) === '"' || this.peek(1) === "'")) {
        this.next();
        const quote = this.peek();
        this.scan_string(quote, line, column, true);
        continue;
      }

      // Identificadores y palabras reservadas
      if (is_ident_start(ch)) {
        const start = this.i;
        while (this.i < this.length && is_ident_char(this.source[this.i])) this.next();
        const word = this.source.slice(start, this.i);
        if (KEYWORDS.has(word)) this.add(TokenType.KEYWORD, word, line, column, word);
        else this.add(TokenType.IDENT, word, line, column, word);
        continue;
      }

      // Anotaciones: @export, @onready, @export_range(...)
      if (ch === '@') {
        this.next();
        const start = this.i;
        while (this.i < this.length && is_ident_char(this.source[this.i])) this.next();
        const name = this.source.slice(start, this.i);
        if (!name) this.error('se esperaba un nombre de anotación tras "@"', line, column);
        this.add(TokenType.ANNOTATION, name, line, column, '@' + name);
        continue;
      }

      // Rutas de nodo: $Nodo/Sub, $../Hermano, $%Unico, $"Ruta con espacios"
      if (ch === '$') {
        this.next();
        this.scan_node_path(line, column);
        continue;
      }

      // Nombre único: %Unico equivale a $%Unico
      if (ch === '%' && is_ident_start(this.peek(1))) {
        this.next();
        const start = this.i;
        while (this.i < this.length && is_path_char(this.source[this.i])) this.next();
        const value = '%' + this.source.slice(start, this.i);
        this.tokens.push(new GDScriptToken(TokenType.NODE_PATH, value, line, column, value));
        continue;
      }

      // StringName &"x" y NodePath ^"x"
      if (ch === '&' && (this.peek(1) === '"' || this.peek(1) === "'")) {
        this.next();
        const value = this.scan_string(this.peek(), line, column, false);
        this.tokens.push(new GDScriptToken(TokenType.STRING_NAME, value, line, column, '&"' + value + '"'));
        continue;
      }
      if (ch === '^' && (this.peek(1) === '"' || this.peek(1) === "'")) {
        this.next();
        const value = this.scan_string(this.peek(), line, column, false);
        this.tokens.push(new GDScriptToken(TokenType.NODE_PATH, value, line, column, '^"' + value + '"'));
        continue;
      }

      // Cadenas
      if (ch === '"' || ch === "'") {
        const value = this.scan_string(ch, line, column, false);
        this.tokens.push(new GDScriptToken(TokenType.STRING, value, line, column, ch + value + ch));
        continue;
      }

      // Punto y coma: separador de sentencias (equivale a un salto de línea)
      if (ch === ';') {
        this.next();
        this.add(TokenType.NEWLINE, '\n', line, column, ';');
        continue;
      }

      // Operadores
      if (this.scan_operator(line, column)) continue;

      this.error(`carácter inesperado "${ch}"`, line, column);
    }

    // Cierre del archivo: NEWLINE final, DEDENTs pendientes y EOF.
    const last = this.tokens[this.tokens.length - 1];
    if (last && last.type !== TokenType.NEWLINE) {
      this.add(TokenType.NEWLINE, '\n', this.line, this.column);
    }
    while (this.indents.length > 1) {
      this.indents.pop();
      this.add(TokenType.DEDENT, 0, this.line, this.column);
    }
    this.add(TokenType.EOF, '', this.line, this.column);
    return this.tokens;
  }

  // ── Números ───────────────────────────────────────────────
  scan_number(line, column) {
    const start = this.i;
    let isFloat = false;
    if (this.source[this.i] === '0' && (this.peek(1) === 'x' || this.peek(1) === 'X')) {
      this.next(); this.next();
      while (this.i < this.length && /[0-9a-fA-F_]/.test(this.source[this.i])) this.next();
      const raw = this.source.slice(start, this.i);
      const digits = raw.slice(2).replace(/_/g, '');
      if (!digits) this.error('número hexadecimal inválido', line, column);
      this.tokens.push(new GDScriptToken(TokenType.NUMBER, parseInt(digits, 16), line, column, raw));
      return;
    }
    if (this.source[this.i] === '0' && (this.peek(1) === 'b' || this.peek(1) === 'B')) {
      this.next(); this.next();
      while (this.i < this.length && /[01_]/.test(this.source[this.i])) this.next();
      const raw = this.source.slice(start, this.i);
      const digits = raw.slice(2).replace(/_/g, '');
      if (!digits) this.error('número binario inválido', line, column);
      this.tokens.push(new GDScriptToken(TokenType.NUMBER, parseInt(digits, 2), line, column, raw));
      return;
    }
    while (this.i < this.length && /[0-9_]/.test(this.source[this.i])) this.next();
    if (this.source[this.i] === '.' && this.source[this.i + 1] !== '.') {
      isFloat = true;
      this.next();
      while (this.i < this.length && /[0-9_]/.test(this.source[this.i])) this.next();
    }
    if (this.source[this.i] === 'e' || this.source[this.i] === 'E') {
      const save = this.i;
      this.next();
      if (this.source[this.i] === '+' || this.source[this.i] === '-') this.next();
      if (!is_digit(this.source[this.i])) {
        this.i = save; // no era un exponente
      } else {
        isFloat = true;
        while (this.i < this.length && /[0-9_]/.test(this.source[this.i])) this.next();
      }
    }
    const raw = this.source.slice(start, this.i);
    const clean = raw.replace(/_/g, '');
    const value = isFloat ? parseFloat(clean) : parseInt(clean, 10);
    if (!Number.isFinite(value)) this.error(`número inválido "${raw}"`, line, column);
    this.tokens.push(new GDScriptToken(TokenType.NUMBER, value, line, column, raw));
  }

  // ── Cadenas ───────────────────────────────────────────────
  /**
   * Escanea una cadena a partir de la comilla actual. Devuelve el valor
   * decodificado (sin comillas) y deja el cursor tras la comilla de cierre.
   * Soporta cadenas simples, dobles, triples y crudas.
   */
  scan_string(quote, line, column, raw) {
    const triple = this.peek(1) === quote && this.peek(2) === quote;
    const startLine = this.line;
    const startColumn = this.column;
    // Consumir la comilla de apertura (una o tres).
    this.next();
    if (triple) { this.next(); this.next(); }
    let out = '';
    for (;;) {
      if (this.i >= this.length) {
        this.error('cadena sin cerrar', startLine, startColumn);
      }
      const c = this.source[this.i];
      if (c === '\n' && !triple) {
        this.error('salto de línea dentro de una cadena de una sola línea', startLine, startColumn);
      }
      if (c === quote) {
        if (triple) {
          if (this.peek(1) === quote && this.peek(2) === quote) {
            this.next(); this.next(); this.next();
            return out;
          }
          out += this.next();
          continue;
        }
        this.next();
        return out;
      }
      if (c === '\\' && !raw) {
        this.next();
        out += this.read_escape(startLine, startColumn);
        continue;
      }
      if (c === '\\' && raw) {
        // En cadenas crudas la barra solo escapa la comilla y otra barra.
        const n = this.peek(1);
        if (n === quote || n === '\\') {
          this.next();
          out += this.next();
          continue;
        }
        out += this.next();
        continue;
      }
      out += this.next();
    }
  }

  /** Decodifica una secuencia de escape (el cursor está tras la barra). */
  read_escape(line, column) {
    const c = this.next();
    switch (c) {
      case 'n': return '\n';
      case 't': return '\t';
      case 'r': return '\r';
      case 'a': return '\x07';
      case 'b': return '\b';
      case 'f': return '\f';
      case 'v': return '\v';
      case '0': return '\0';
      case '\\': return '\\';
      case '"': return '"';
      case "'": return "'";
      case '\n': return ''; // continuación dentro de la cadena
      case 'u': {
        const hex = this.source.slice(this.i, this.i + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.error('escape \\u inválido', line, column);
        for (let k = 0; k < 4; k++) this.next();
        return String.fromCharCode(parseInt(hex, 16));
      }
      case 'U': {
        const hex = this.source.slice(this.i, this.i + 8);
        if (!/^[0-9a-fA-F]{8}$/.test(hex)) this.error('escape \\U inválido', line, column);
        for (let k = 0; k < 8; k++) this.next();
        return String.fromCodePoint(parseInt(hex, 16));
      }
      default:
        // GDScript conserva la barra en escapes desconocidos.
        return '\\' + c;
    }
  }

  // ── Rutas de nodo ─────────────────────────────────────────
  scan_node_path(line, column) {
    if (this.peek() === '"' || this.peek() === "'") {
      const value = this.scan_string(this.peek(), line, column, false);
      this.tokens.push(new GDScriptToken(TokenType.NODE_PATH, value, line, column, '$"' + value + '"'));
      return;
    }
    const start = this.i;
    while (this.i < this.length) {
      const c = this.source[this.i];
      if (is_path_char(c)) { this.next(); continue; }
      // El punto solo forma parte de la ruta como ".." o "./"
      if (c === '.') {
        const n = this.peek(1);
        if (n === '.' || n === '/' || n === undefined) { this.next(); continue; }
      }
      break;
    }
    const value = this.source.slice(start, this.i);
    if (!value) this.error('se esperaba una ruta de nodo tras "$"', line, column);
    this.tokens.push(new GDScriptToken(TokenType.NODE_PATH, value, line, column, '$' + value));
  }

  // ── Operadores ────────────────────────────────────────────
  scan_operator(line, column) {
    const two = this.source.slice(this.i, this.i + 2);
    if (two === '&&') {
      this.next(); this.next();
      this.tokens.push(new GDScriptToken(TokenType.KEYWORD, 'and', line, column, '&&'));
      return true;
    }
    if (two === '||') {
      this.next(); this.next();
      this.tokens.push(new GDScriptToken(TokenType.KEYWORD, 'or', line, column, '||'));
      return true;
    }
    for (const op of OPERATORS) {
      if (this.source.startsWith(op, this.i)) {
        for (let k = 0; k < op.length; k++) this.next();
        this.update_brackets(op, line, column);
        this.tokens.push(new GDScriptToken(TokenType.OP, op, line, column, op));
        return true;
      }
    }
    return false;
  }

  /** Mantiene la profundidad de corchetes para suprimir NEWLINE/indentación. */
  update_brackets(op, line, column) {
    if (OPENERS[op]) {
      this.bracket_depth++;
      this.brackets.push({ opener: op, line, column });
    } else if (CLOSERS[op]) {
      if (this.bracket_depth === 0) {
        this.error(`"${op}" sin apertura correspondiente`, line, column);
      }
      const top = this.brackets.pop();
      if (!top || OPENERS[top.opener] !== op) {
        this.error(`se esperaba "${top ? OPENERS[top.opener] : ''}" y se encontró "${op}"`, line, column);
      }
      this.bracket_depth--;
    }
  }
}

/**
 * Punto de entrada cómodo: tokeniza un texto GDScript.
 * @param {string} source Código fuente.
 * @param {string} path Ruta lógica para los mensajes de error.
 * @returns {GDScriptToken[]}
 */
export function tokenize(source, path = '') {
  return new GDScriptLexer(source, path).tokenize();
}
