import { GDScriptLexer } from '../engine/script/gdscript_lexer.js';
import { GDScriptParser } from '../engine/script/gdscript_parser.js';

const lines = [
  'func _ready() -> void:',
  '\tvar g = func(n):',
  '\t\treturn n + 1',
  '\tvar r = 1',
  '',
];
const src = lines.join('\n');
const tokens = new GDScriptLexer(src).tokenize();
const parser = new GDScriptParser(tokens, src, 'x.gd');
try {
  const prog = parser.parse_program();
  console.log('OK', prog.members.length);
} catch (e) {
  console.log('ERROR', e.message);
  console.log('pos', parser.pos, 'prev', tokens[parser.pos - 1]?.type, 'cur', tokens[parser.pos]?.type);
  console.log(tokens.map((t, i) => i + ':' + t.type).join(' '));
}
