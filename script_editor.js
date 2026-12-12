/**
 * script_editor.js — Editor de código GDScript.
 * Pestañas, resaltado sintáctico, numeración de líneas, autoguardado opcional,
 * búsqueda/remplazo, comprobación con el parser y errores en el margen.
 */
import { icon } from './icons.js';

const KEYWORDS = new Set(('if elif else for while match break continue pass return class class_name extends func var const ' +
  'static enum signal await yield breakpoint assert preload load self super true false null void in is as not and or ' +
  'tool @tool @export @export_range @export_enum @export_file @export_dir @export_node_path @export_group @export_subgroup ' +
  '@onready @rpc @icon @warning_ignore @static_unload remote master puppet sync').split(' '));

const BUILTIN_TYPES = new Set(('int float bool String StringName Vector2 Vector2i Vector3 Vector3i Vector4 Vector4i Color ' +
  'Rect2 Rect2i Transform2D Transform3D Basis Quaternion AABB Plane Projection NodePath Array Dictionary Callable Signal ' +
  'RID PackedByteArray PackedInt32Array PackedInt64Array PackedFloat32Array PackedFloat64Array PackedStringArray ' +
  'PackedVector2Array PackedVector3Array PackedColorArray Variant').split(' '));

const BUILTIN_FUNCS = new Set(('print printt prints print_debug printerr push_error push_warning str len typeof range ' +
  'preload load instantiate int float bool String abs sign min max clamp lerp lerp_angle inverse_lerp remap smoothstep ' +
  'deg_to_rad rad_to_deg pow sqrt floor ceil round roundi floori ceili fmod fposmod wrap snap randf randi randf_range ' +
  'randi_range seed randomize sin cos tan asin acos atan atan2 exp log is_equal_approx is_zero_approx is_nan is_inf ' +
  'weakref get_stack assert type_exists char chr ord hash').split(' '));

const escapeHtml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export class ScriptEditor {
  constructor(editor) {
    this.editor = editor;
    this.root = document.getElementById('script-editor-root');
    this.tabs = new Map();
    this.active = null;
    this.embeddedNode = null;
    this.__built = false;
    this.__checkTimer = null;
    this.__findOpen = false;
    this.__build();
  }

  __build() {
    if (!this.root) return;
    this.root.innerHTML = `
      <div class="code-toolbar">
        <div class="code-tabs" id="code-tabs"></div>
        <div class="code-actions">
          <button class="mini-btn" id="code-check" title="Comprobar sintaxis">✓ Comprobar</button>
          <button class="mini-btn" id="code-run" title="Ejecutar script">▶ Ejecutar</button>
          <button class="mini-btn" id="code-save" title="Guardar (Ctrl+S)">💾 Guardar</button>
        </div>
      </div>
      <div class="code-body">
        <div class="code-gutter"><div class="code-gutter-inner" id="code-gutter"></div></div>
        <div class="code-scroll" id="code-scroll">
          <pre class="code-highlight" id="code-highlight"></pre>
          <textarea class="code-input" id="code-input" spellcheck="false" autocomplete="off" wrap="off"></textarea>
        </div>
      </div>
      <div class="code-find hidden" id="code-find">
        <input id="code-find-input" placeholder="Buscar…">
        <input id="code-replace-input" placeholder="Reemplazar por…">
        <button class="mini-btn" id="code-find-prev" title="Anterior">↑</button>
        <button class="mini-btn" id="code-find-next" title="Siguiente">↓</button>
        <button class="mini-btn" id="code-replace-one">Reemplazar</button>
        <button class="mini-btn" id="code-replace-all">Todo</button>
        <button class="mini-btn" id="code-find-close">✕</button>
      </div>
      <div class="code-status" id="code-status"><span id="code-cursor">Ln 1, Col 1</span><span id="code-errors"></span><span id="code-lang">GDScript</span></div>`;

    this.input = this.root.querySelector('#code-input');
    this.highlight = this.root.querySelector('#code-highlight');
    this.gutter = this.root.querySelector('#code-gutter');
    this.scroll = this.root.querySelector('#code-scroll');
    this.statusCursor = this.root.querySelector('#code-cursor');
    this.statusErrors = this.root.querySelector('#code-errors');

    this.input.addEventListener('input', () => this.__onInput());
    this.input.addEventListener('scroll', () => this.__syncScroll());
    this.input.addEventListener('keydown', (e) => this.__onKey(e));
    this.input.addEventListener('click', () => this.__updateCursor());
    this.input.addEventListener('keyup', () => this.__updateCursor());
    this.input.addEventListener('blur', () => this.__saveActiveState());

    this.root.querySelector('#code-save').addEventListener('click', () => this.save());
    this.root.querySelector('#code-check').addEventListener('click', () => this.check());
    this.root.querySelector('#code-run').addEventListener('click', () => this.run());

    const find = this.root.querySelector('#code-find');
    this.root.querySelector('#code-find-close').addEventListener('click', () => { find.classList.add('hidden'); this.__findOpen = false; this.input.focus(); });
    this.root.querySelector('#code-find-next').addEventListener('click', () => this.__findNext(1));
    this.root.querySelector('#code-find-prev').addEventListener('click', () => this.__findNext(-1));
    this.root.querySelector('#code-replace-one').addEventListener('click', () => this.__replaceOne());
    this.root.querySelector('#code-replace-all').addEventListener('click', () => this.__replaceAll());
    this.root.querySelector('#code-find-input').addEventListener('input', () => this.__highlightMatches());

    this.__built = true;
  }

  // ── Pestañas ────────────────────────────────────────────
  refresh() {
    if (!this.__built) return;
    this.__renderTabs();
    if (this.active && this.tabs.has(this.active)) {
      const t = this.tabs.get(this.active);
      if (this.input.value !== t.source) this.input.value = t.source;
      this.__renderHighlight();
      this.__renderGutter();
    } else if (this.tabs.size) {
      this.open(Array.from(this.tabs.keys())[0]);
    } else {
      this.input.value = '';
      this.highlight.innerHTML = '';
      this.gutter.innerHTML = '';
      this.statusErrors.textContent = '';
    }
  }

  __renderTabs() {
    const el = this.root.querySelector('#code-tabs');
    el.innerHTML = '';
    for (const [path, tab] of this.tabs) {
      const b = document.createElement('div');
      b.className = 'code-tab' + (path === this.active ? ' active' : '');
      const name = path.startsWith('embedded:') ? path.slice(9) : path.split('/').pop();
      b.innerHTML = `${icon('script', 'tab-icon')}<span>${name}</span>${tab.modified ? '<span class="tab-dot"></span>' : ''}<span class="code-tab-x">×</span>`;
      b.addEventListener('click', (e) => {
        if (e.target.classList.contains('code-tab-x')) { this.close(path); return; }
        this.open(path);
      });
      el.appendChild(b);
    }
    const add = document.createElement('button');
    add.className = 'mini-btn code-tab-add';
    add.textContent = '+';
    add.title = 'Nuevo script';
    add.addEventListener('click', () => this.editor.filesDock.createFile('script'));
    el.appendChild(add);
  }

  open(path) {
    if (!this.__built) return;
    this.__saveActiveState();
    if (!this.tabs.has(path)) {
      const text = this.editor.fs?.read_text(path);
      if (text === null || text === undefined) { this.editor.toast('Archivo no encontrado: ' + path, 'err'); return; }
      this.tabs.set(path, { source: text, modified: false, saved: text, scroll: 0, selStart: 0, selEnd: 0, errors: [] });
    }
    this.active = path;
    this.embeddedNode = null;
    const tab = this.tabs.get(path);
    this.input.value = tab.source;
    this.input.scrollTop = tab.scroll || 0;
    this.input.selectionStart = tab.selStart || 0;
    this.input.selectionEnd = tab.selEnd || 0;
    this.editor.setScreen('script');
    this.refresh();
    setTimeout(() => { this.input.focus(); this.__updateCursor(); }, 10);
    this.check(true);
  }

  openEmbedded(node) {
    if (!this.__built) return;
    const script = node.get_script?.();
    if (!script?.source) { this.editor.toast('El nodo no tiene script incrustado', 'warn'); return; }
    const key = 'embedded:' + node.name;
    this.tabs.set(key, { source: script.source, modified: false, saved: script.source, scroll: 0, selStart: 0, selEnd: 0, errors: [] });
    this.open(key);
    this.embeddedNode = node;
  }

  close(path) {
    this.__saveActiveState();
    this.tabs.delete(path);
    if (this.active === path) {
      this.active = Array.from(this.tabs.keys()).pop() || null;
      if (!this.active) { this.input.value = ''; this.highlight.innerHTML = ''; this.gutter.innerHTML = ''; }
    }
    this.refresh();
  }

  __saveActiveState() {
    if (!this.active || !this.tabs.has(this.active)) return;
    const t = this.tabs.get(this.active);
    t.source = this.input.value;
    t.scroll = this.input.scrollTop;
    t.selStart = this.input.selectionStart;
    t.selEnd = this.input.selectionEnd;
  }

  // ── Edición ─────────────────────────────────────────────
  __onInput() {
    if (!this.active) return;
    const t = this.tabs.get(this.active);
    t.source = this.input.value;
    t.modified = t.source !== t.saved;
    this.__renderHighlight();
    this.__renderGutter();
    this.__renderTabs();
    this.__updateCursor();
    clearTimeout(this.__checkTimer);
    this.__checkTimer = setTimeout(() => this.check(true), 800);
  }

  __onKey(e) {
    const input = this.input;
    if (e.ctrlKey || e.metaKey) {
      if (e.key.toLowerCase() === 's') { e.preventDefault(); this.save(); }
      else if (e.key.toLowerCase() === 'f') { e.preventDefault(); this.__openFind(); }
      else if (e.key.toLowerCase() === 'r') { e.preventDefault(); this.__openFind(true); }
      else if (e.key.toLowerCase() === 'h') { e.preventDefault(); this.__openFind(true); }
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      this.__insertAtCursor('\t');
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const before = input.value.slice(0, input.selectionStart);
      const line = before.split('\n').pop();
      const indent = (line.match(/^[\t ]*/) || [''])[0];
      const extra = /[:]$/.test(line.trim()) ? '\t' : '';
      this.__insertAtCursor('\n' + indent + extra);
    } else if (e.key === 'Backspace') {
      const before = input.value.slice(0, input.selectionStart);
      if (input.selectionStart === input.selectionEnd && before.endsWith('\t')) {
        const lineStart = before.lastIndexOf('\n') + 1;
        if (/^[\t ]+$/.test(before.slice(lineStart))) {
          e.preventDefault();
          const pos = input.selectionStart;
          input.value = input.value.slice(0, pos - 1) + input.value.slice(pos);
          input.selectionStart = input.selectionEnd = pos - 1;
          this.__onInput();
        }
      }
    } else if (e.key === 'Escape') {
      if (this.__findOpen) { this.root.querySelector('#code-find').classList.add('hidden'); this.__findOpen = false; }
    }
  }

  __insertAtCursor(text) {
    const input = this.input;
    const start = input.selectionStart, end = input.selectionEnd;
    input.value = input.value.slice(0, start) + text + input.value.slice(end);
    input.selectionStart = input.selectionEnd = start + text.length;
    this.__onInput();
  }

  __renderHighlight() {
    const src = this.input.value;
    const html = this.__highlight(src);
    this.highlight.innerHTML = html + '\n';
  }

  __highlight(src) {
    // Tokenizador ligero de GDScript, respetando cadenas y comentarios.
    let out = '';
    let i = 0;
    const n = src.length;
    const emit = (cls, text) => { out += cls ? `<span class="tok-${cls}">${escapeHtml(text)}</span>` : escapeHtml(text); };
    while (i < n) {
      const ch = src[i];
      if (ch === '#') {
        let j = src.indexOf('\n', i);
        if (j < 0) j = n;
        emit('comment', src.slice(i, j));
        i = j;
        continue;
      }
      if (ch === '"' || ch === "'") {
        const quote = ch;
        let j = i + 1;
        while (j < n) {
          if (src[j] === '\\') { j += 2; continue; }
          if (src[j] === quote) { j++; break; }
          if (src[j] === '\n') break;
          j++;
        }
        emit('string', src.slice(i, j));
        i = j;
        continue;
      }
      if (ch === '@' && /[A-Za-z_]/.test(src[i + 1] || '')) {
        let j = i + 1;
        while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++;
        emit('annotation', src.slice(i, j));
        i = j;
        continue;
      }
      if (ch === '$' || ch === '%' || ch === '&' || ch === '^') {
        if (/[A-Za-z_"\[]/.test(src[i + 1] || '')) {
          let j = i + 1;
          if (src[j] === '"') {
            j++;
            while (j < n && src[j] !== '"') j++;
            j++;
          } else {
            while (j < n && /[A-Za-z0-9_\/.]/.test(src[j])) j++;
          }
          emit('nodepath', src.slice(i, j));
          i = j;
          continue;
        }
      }
      if (/[0-9]/.test(ch) && !/[A-Za-z_]/.test(src[i - 1] || '')) {
        let j = i;
        while (j < n && /[0-9a-fA-FxX._]/.test(src[j])) j++;
        emit('number', src.slice(i, j));
        i = j;
        continue;
      }
      if (/[A-Za-z_]/.test(ch)) {
        let j = i;
        while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++;
        const word = src.slice(i, j);
        let k = j;
        while (k < n && (src[k] === ' ' || src[k] === '\t')) k++;
        let cls = null;
        if (KEYWORDS.has(word)) cls = 'keyword';
        else if (BUILTIN_TYPES.has(word)) cls = 'type';
        else if (BUILTIN_FUNCS.has(word)) cls = 'builtin';
        else if (src[k] === '(') cls = 'func';
        else if (word === word.toUpperCase() && word.length > 1) cls = 'constant';
        else if (word[0] === word[0].toUpperCase()) cls = 'class';
        emit(cls, word);
        i = j;
        continue;
      }
      if ('+-*/%=<>!&|^~?:'.includes(ch)) { emit('op', ch); i++; continue; }
      if ('()[]{}'.includes(ch)) { emit('paren', ch); i++; continue; }
      emit(null, ch);
      i++;
    }
    return out;
  }

  __renderGutter() {
    const lines = this.input.value.split('\n').length;
    const t = this.active ? this.tabs.get(this.active) : null;
    const errors = new Map((t?.errors || []).map(e => [e.line, e.message]));
    let html = '';
    for (let i = 1; i <= Math.max(lines, 1); i++) {
      const err = errors.get(i);
      html += `<div class="gutter-line ${err ? 'has-error' : ''}" title="${err ? escapeHtml(err) : ''}">${i}</div>`;
    }
    this.gutter.innerHTML = html;
  }

  __syncScroll() {
    this.highlight.style.transform = `translate(${-this.input.scrollLeft}px, ${-this.input.scrollTop}px)`;
    this.gutter.style.transform = `translateY(${-this.input.scrollTop}px)`;
  }

  __updateCursor() {
    const pos = this.input.selectionStart;
    const before = this.input.value.slice(0, pos);
    const line = before.split('\n').length;
    const col = pos - before.lastIndexOf('\n');
    this.statusCursor.textContent = `Ln ${line}, Col ${col}`;
    // Marcar línea activa
    this.gutter.querySelectorAll('.gutter-line').forEach((el, i) => el.classList.toggle('active', i + 1 === line));
  }

  // ── Guardar / comprobar / ejecutar ──────────────────────
  save() {
    if (!this.active) return;
    this.__saveActiveState();
    const t = this.tabs.get(this.active);
    if (this.embeddedNode) {
      const script = this.embeddedNode.get_script?.();
      if (script) script.source = t.source;
      t.saved = t.source; t.modified = false;
      this.editor.markDirty();
    } else {
      this.editor.fs.write_file(this.active, t.source);
      t.saved = t.source; t.modified = false;
      // Refrescar el script del nodo si ya estaba adjunto
      const node = this.editor.selection;
      if (node?.get_script?.()?.path === this.active) {
        try { node.get_script().source = t.source; node.get_script().parse?.(); } catch (e) {}
      }
      this.editor.output.sys(`Script guardado: ${this.active}`);
      this.editor.toast('Script guardado', 'ok');
    }
    this.__renderTabs();
    this.check(true);
  }

  async check(silent = false) {
    if (!this.active) return;
    const t = this.tabs.get(this.active);
    t.source = this.input.value;
    try {
      const { GDScript } = await import('../script/gdscript.js');
      const script = new GDScript();
      script.source = t.source;
      script.path = this.active;
      // parse() devuelve el AST cuando el script es válido y un array de errores si falla.
      const parsed = script.parse ? script.parse() : null;
      const list = Array.isArray(parsed) ? parsed : (Array.isArray(script.errors) ? script.errors : []);
      t.errors = list.map(e => ({ line: e.line || e.token?.line || 1, message: e.message || String(e) }));
    } catch (e) {
      // El módulo GDScript puede no estar cargado aún: comprobación heurística
      console.warn('Comprobación GDScript con heurística:', e);
      t.errors = this.__lint(t.source);
    }
    this.__renderGutter();
    const ok = !t.errors.length;
    this.statusErrors.innerHTML = ok
      ? '<span class="ok">✓ Sin errores</span>'
      : `<span class="err">✖ ${t.errors.length} error(es): ${escapeHtml(t.errors[0].message)}</span>`;
    if (!silent) this.editor.toast(ok ? 'Sintaxis correcta' : `Error en la línea ${t.errors[0].line}: ${t.errors[0].message}`, ok ? 'ok' : 'err');
  }

  __lint(src) {
    const errs = [];
    const lines = src.split('\n');
    let indentExpected = 0;
    lines.forEach((line, i) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      const m = line.match(/^[\t ]*/)[0];
      const indent = m.replace(/    /g, '\t').length;
      if (/^(func|if|elif|else|for|while|match|class|static func)\b/.test(trimmed) && !trimmed.endsWith(':')) {
        errs.push({ line: i + 1, message: 'Se esperaba ":" al final de la línea' });
      }
      if (trimmed.startsWith('func ') && !trimmed.includes('(')) {
        errs.push({ line: i + 1, message: 'Declaración de función sin paréntesis' });
      }
    });
    return errs;
  }

  async run() {
    if (!this.active) return;
    this.__saveActiveState();
    this.save();
    try {
      const { GDScript } = await import('../script/gdscript.js');
      const script = new GDScript();
      script.source = this.tabs.get(this.active).source;
      script.path = this.active;
      if (script.parse && script.parse()?.length) { this.check(); return; }
      // Ejecutar el método _ready sobre el nodo seleccionado en el árbol de juego
      const node = this.editor.selection || this.editor.sceneRoot;
      if (!node) { this.editor.toast('No hay nodo para ejecutar el script', 'warn'); return; }
      node.set_script(script);
      this.editor.toast(`Script asociado a ${node.name}; pulsa F5 para ejecutar`, 'ok');
      this.editor.output.sys(`Script listo: ${this.active} → ${node.name}`);
    } catch (e) {
      this.editor.output.error('No se pudo compilar el script: ' + e.message, e.stack);
    }
  }

  // ── Buscar / reemplazar ────────────────────────────────
  __openFind(replace = false) {
    const f = this.root.querySelector('#code-find');
    f.classList.remove('hidden');
    this.__findOpen = true;
    const sel = this.input.value.slice(this.input.selectionStart, this.input.selectionEnd);
    const fi = this.root.querySelector('#code-find-input');
    if (sel && !sel.includes('\n')) fi.value = sel;
    fi.focus();
    fi.select();
    if (replace) this.root.querySelector('#code-replace-input').focus();
  }

  __findNext(dir = 1) {
    const q = this.root.querySelector('#code-find-input').value;
    if (!q) return;
    const src = this.input.value;
    const from = dir > 0 ? this.input.selectionEnd : this.input.selectionStart;
    let idx = dir > 0 ? src.indexOf(q, from) : src.lastIndexOf(q, from - 1);
    if (idx < 0) idx = dir > 0 ? src.indexOf(q) : src.lastIndexOf(q);
    if (idx < 0) { this.editor.toast('No se encontró: ' + q, 'warn'); return; }
    this.input.focus();
    this.input.selectionStart = idx;
    this.input.selectionEnd = idx + q.length;
    this.__scrollToSelection();
    this.__updateCursor();
  }

  __replaceOne() {
    const q = this.root.querySelector('#code-find-input').value;
    const r = this.root.querySelector('#code-replace-input').value;
    if (!q) return;
    const s = this.input.selectionStart, e = this.input.selectionEnd;
    if (this.input.value.slice(s, e) === q) {
      this.__insertAtCursor(r);
      this.__findNext(1);
    } else this.__findNext(1);
  }

  __replaceAll() {
    const q = this.root.querySelector('#code-find-input').value;
    const r = this.root.querySelector('#code-replace-input').value;
    if (!q) return;
    const count = this.input.value.split(q).length - 1;
    this.input.value = this.input.value.split(q).join(r);
    this.__onInput();
    this.editor.toast(`${count} reemplazo(s)`, 'ok');
  }

  __highlightMatches() { /* reservado para resaltado de coincidencias en el overlay */ }

  __scrollToSelection() {
    const before = this.input.value.slice(0, this.input.selectionStart);
    const line = before.split('\n').length;
    const lh = 18;
    const target = (line - 4) * lh;
    this.input.scrollTop = Math.max(0, target);
    this.__syncScroll();
  }
}
