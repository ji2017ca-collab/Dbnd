import { tokenize } from '../engine/script/gdscript_lexer.js';

const lines = [
  'func _ready() -> void:',
  '\tvar f = func(a, b = 2): return a * b',
  '\tvar g = func(n):',
  '\t\treturn n + 1',
  '\tvar r = 1',
  '',
];
for (const t of tokenize(lines.join('\n'))) console.log(t.line, t.column, t.type, JSON.stringify(t.value));
