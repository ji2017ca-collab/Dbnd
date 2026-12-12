/**
 * inspector.js — Inspector de propiedades tipo Godot 4.
 * Widgets tipados (números arrastrables, vectores, colores, enums, recursos),
 * sección de script, historial de selección y pestaña de señales.
 */
import { ClassDB } from '../core/class_db.js';
import { icon, iconForClass } from './icons.js';
import { Vector2, Vector3, Color, Rect2, NodePath, Callable, Variant } from '../core/variant.js';

const fmtNum = (n, dec = 3) => {
  if (typeof n !== 'number' || Number.isNaN(n)) return '0';
  const s = Number(n.toFixed(dec));
  return String(s);
};

export class Inspector {
  constructor(editor) {
    this.editor = editor;
    this.body = document.getElementById('inspector-scroll');
    this.history = [];
    this.expandedSections = new Set(['Transform', 'Node']);
    this.dragging = null;
  }

  // ── Historial ────────────────────────────────────────────
  back() {
    if (this.history.length < 2) return;
    this.history.pop();
    const node = this.history[this.history.length - 1];
    if (node && node.get_parent?.() !== undefined) this.editor.setSelection(node);
  }

  refresh() {
    const ed = this.editor;
    const node = ed.selection;
    if (this.history[this.history.length - 1] !== node) {
      this.history.push(node);
      if (this.history.length > 32) this.history.shift();
    }
    const nameEl = document.getElementById('inspector-name');
    const iconEl = document.getElementById('inspector-icon');
    if (iconEl) iconEl.innerHTML = node ? icon(iconForClass(node.get_class())) : '◈';
    if (nameEl) nameEl.textContent = node ? node.name : (ed.selected.size > 1 ? `${ed.selected.size} nodos` : 'Sin selección');
    if (!this.body) return;
    this.body.innerHTML = '';
    if (!node) {
      this.body.innerHTML = '<div class="insp-empty"><span class="big">◇</span>Selecciona un nodo del árbol para inspeccionarlo</div>';
      this.__footer('');
      return;
    }
    const filter = (document.getElementById('inspector-filter')?.value || '').toLowerCase();
    const cls = node.get_class();
    this.__footer(cls);
    if (ed.selected.size > 1) {
      const multi = document.createElement('div');
      multi.className = 'insp-note';
      multi.innerHTML = `${ed.selected.size} nodos seleccionados · editando <b>${node.name}</b>`;
      this.body.appendChild(multi);
    }
    // Script
    this.__sectionScript(node);
    // Transform especializado
    if (node.position !== undefined && node.scale !== undefined && node.rotation !== undefined) {
      this.__sectionTransform(node, filter);
    }
    // Propiedades por clase propietaria
    const props = ClassDB.get_property_list(cls);
    const groups = new Map();
    for (const p of props) {
      if (filter && !p.name.toLowerCase().includes(filter)) continue;
      const g = p.owner_class;
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push(p);
    }
    for (const [g, list] of groups) {
      this.__section(g, list, node, filter);
    }
    // Metadatos de recursos/scripts
    this.__sectionMetadata(node);
  }

  __footer(text) {
    const f = document.getElementById('inspector-footer');
    if (f) f.textContent = text || '';
  }

  __sectionScript(node) {
    const script = node.get_script?.();
    const sec = this.__sectionBox('Script', null, true);
    const row = document.createElement('div');
    row.className = 'prop-row';
    row.innerHTML = `<div class="prop-label">Script</div><div class="prop-value script-value">
      <span class="script-path">${script ? (script.path || script.resource_path || '(script incrustado)') : 'Ninguno'}</span>
      <button class="mini-btn" data-act="open" ${script ? '' : 'disabled'} title="Abrir">✎</button>
      <button class="mini-btn" data-act="clear" ${script ? '' : 'disabled'} title="Quitar">×</button>
      <button class="mini-btn" data-act="new" title="Nuevo script">＋</button>
    </div>`;
    row.querySelector('[data-act="open"]')?.addEventListener('click', () => {
      const p = script?.path;
      if (p) this.editor.scriptEditor.open(p);
      else if (script?.source) this.editor.scriptEditor.openEmbedded(node);
    });
    row.querySelector('[data-act="clear"]')?.addEventListener('click', () => { node.set_script(null); this.editor.snapshot(); this.editor.markDirty(); this.refresh(); });
    row.querySelector('[data-act="new"]')?.addEventListener('click', async () => {
      const name = await this.editor.dialogs.prompt('Nuevo script', 'Nombre del archivo', `${node.name.toLowerCase()}.gd`);
      if (!name) return;
      const path = 'res://scripts/' + (name.endsWith('.gd') ? name : name + '.gd');
      this.editor.fs.write_file(path, `extends ${node.get_class()}\n\nfunc _ready() -> void:\n\tpass\n`);
      try {
        const { GDScript } = await import('../script/gdscript.js');
        const s = new GDScript(); s.path = path; s.source = this.editor.fs.read_text(path);
        node.set_script(s);
      } catch (e) { this.editor.output.warn?.('GDScript no disponible: ' + e.message); }
      this.editor.snapshot();
      this.editor.markDirty();
      this.refresh();
      this.editor.filesDock.refresh();
    });
    sec.body.appendChild(row);
    this.body.appendChild(sec.root);
  }

  __sectionTransform(node, filter) {
    const sec = this.__sectionBox('Transform', null, true);
    const is2d = !(node instanceof Object && node.get_class?.() && ClassDB.is_parent_class(node.get_class(), 'Node3D'));
    const pos = node.position;
    if (pos instanceof Vector2 || (pos && 'x' in pos && 'y' in pos && !('z' in pos))) {
      sec.body.appendChild(this.__vectorRow('Posición', node, 'position', ['x', 'y'], 0));
    } else {
      sec.body.appendChild(this.__vectorRow('Posición', node, 'position', ['x', 'y', 'z'], 0));
    }
    // Rotación
    if (node.rotation !== undefined && typeof node.rotation === 'number') {
      sec.body.appendChild(this.__angleRow('Rotación', node, 'rotation'));
    } else if (node.rotation !== undefined && node.rotation?.x !== undefined) {
      sec.body.appendChild(this.__vectorRow('Rotación (rad)', node, 'rotation', ['x', 'y', 'z'], 3));
    }
    if (node.scale !== undefined) {
      const keys = node.scale instanceof Vector2 ? ['x', 'y'] : ['x', 'y', 'z'];
      sec.body.appendChild(this.__vectorRow('Escala', node, 'scale', keys, 3));
    }
    if (node.skew !== undefined) sec.body.appendChild(this.__numberRow('Inclinación', node, 'skew', 'float'));
    if (node.z_index !== undefined) sec.body.appendChild(this.__numberRow('Z Index', node, 'z_index', 'int'));
    if (node.transform !== undefined) {
      sec.body.appendChild(this.__transformRow(node));
    }
    this.body.appendChild(sec.root);
  }

  __transformRow(node) {
    const row = document.createElement('div');
    row.className = 'prop-row';
    row.innerHTML = `<div class="prop-label">Transform</div><div class="prop-value"><button class="mini-btn">${node.transform ? 'Matriz 3×4' : '—'}</button></div>`;
    row.querySelector('button').addEventListener('click', () => {
      const t = node.transform;
      const lines = t ? (t.basis ? ['basis:', ...t.basis.to_scale?.().toString?.() ? [] : [], 'origin: ' + t.origin] : []) : [];
      this.editor.dialogs.alert('Transform', `<pre style="font-family:var(--mono);font-size:11px">${t?.toString?.() || 'No disponible'}</pre>`);
    });
    return row;
  }

  __section(title, list, node, filter) {
    const sec = this.__sectionBox(title, list.length, this.expandedSections.has(title) || !!filter);
    sec.header.addEventListener('click', () => {
      if (this.expandedSections.has(title)) this.expandedSections.delete(title);
      else this.expandedSections.add(title);
      this.refresh();
    });
    if (!this.expandedSections.has(title) && !filter) { this.body.appendChild(sec.root); return; }
    for (const p of list) {
      if (p.name === 'name') continue;
      const row = this.__propertyRow(node, p);
      if (row) sec.body.appendChild(row);
    }
    this.body.appendChild(sec.root);
  }

  __sectionMetadata(node) {
    const sec = this.__sectionBox('Metadatos', null, this.expandedSections.has('Metadatos'));
    sec.header.addEventListener('click', () => {
      if (this.expandedSections.has('Metadatos')) this.expandedSections.delete('Metadatos');
      else this.expandedSections.add('Metadatos');
      this.refresh();
    });
    if (!this.expandedSections.has('Metadatos')) { this.body.appendChild(sec.root); return; }
    const rows = [
      ['Ruta', node.get_path?.().toString?.() || ''],
      ['Escena de origen', node.scene_file_path || '(escena actual)'],
      ['Grupos', (node.get_groups?.() || []).join(', ') || '—'],
    ];
    for (const [k, v] of rows) {
      const r = document.createElement('div');
      r.className = 'prop-row read-only';
      r.innerHTML = `<div class="prop-label">${k}</div><div class="prop-value"><span class="mono">${String(v)}</span></div>`;
      sec.body.appendChild(r);
    }
    const groupsRow = document.createElement('div');
    groupsRow.className = 'prop-row';
    groupsRow.innerHTML = `<div class="prop-label">Grupos</div><div class="prop-value"><input class="prop-input" value="${(node.get_groups?.() || []).join(', ')}" placeholder="grupo1, grupo2"></div>`;
    groupsRow.querySelector('input').addEventListener('change', (e) => {
      for (const g of node.get_groups?.() || []) node.remove_from_group?.(g);
      for (const g of e.target.value.split(',').map(s => s.trim()).filter(Boolean)) node.add_to_group?.(g);
      this.editor.markDirty();
    });
    sec.body.appendChild(groupsRow);
    this.body.appendChild(sec.root);
  }

  __sectionBox(title, count = null, open = true) {
    const root = document.createElement('div');
    root.className = 'insp-section';
    const header = document.createElement('div');
    header.className = 'insp-section-head';
    header.innerHTML = `<span class="insp-arrow">${open ? '▼' : '▶'}</span><span class="insp-section-title">${title}</span>${count !== null ? `<span class="insp-section-count">${count}</span>` : ''}`;
    const body = document.createElement('div');
    body.className = 'insp-section-body' + (open ? '' : ' hidden');
    root.appendChild(header);
    root.appendChild(body);
    return { root, header, body };
  }

  // ── Filas de propiedades ────────────────────────────────
  __propertyRow(node, p) {
    let value;
    try { value = node.get(p.name); } catch (e) { return null; }
    if (value === undefined) return null;
    const type = p.type || typeof value;
    switch (type) {
      case 'float': case 'int': return this.__numberRow(p.name, node, p.name, type, p);
      case 'bool': return this.__boolRow(p.name, node, p.name, p);
      case 'String': case 'StringName': return this.__textRow(p.name, node, p.name, p);
      case 'Vector2': return this.__vectorRow(p.name, node, p.name, ['x', 'y'], type === 'float' ? 3 : 0, p);
      case 'Vector2i': return this.__vectorRow(p.name, node, p.name, ['x', 'y'], 0, p);
      case 'Vector3': return this.__vectorRow(p.name, node, p.name, ['x', 'y', 'z'], 3, p);
      case 'Vector3i': return this.__vectorRow(p.name, node, p.name, ['x', 'y', 'z'], 0, p);
      case 'Color': return this.__colorRow(p.name, node, p.name, p);
      case 'Rect2': return this.__vectorRow(p.name, node, p.name, ['x', 'y'], 1, p, value, 'Rect2');
      case 'NodePath': return this.__nodePathRow(p.name, node, p.name, p);
      case 'Object': case 'Resource': case 'Texture2D': case 'Material': case 'Mesh':
        return this.__objectRow(p.name, node, p.name, p);
      case 'enum': return this.__enumRow(p.name, node, p.name, p);
      default:
        if (Array.isArray(p.hint)) return this.__enumRow(p.name, node, p.name, p);
        if (typeof value === 'number') return this.__numberRow(p.name, node, p.name, 'float', p);
        if (typeof value === 'boolean') return this.__boolRow(p.name, node, p.name, p);
        return this.__textRow(p.name, node, p.name, p);
    }
  }

  __label(p) {
    const label = document.createElement('div');
    label.className = 'prop-label';
    label.textContent = p?.name || p;
    label.title = (p?.hint && typeof p.hint === 'string' ? p.hint + ' · ' : '') + (p?.name || '');
    label.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.__propertyMenu(e.clientX, e.clientY, p, label);
    });
    return label;
  }

  __revertBtn(node, prop, def) {
    const b = document.createElement('button');
    b.className = 'revert-btn';
    b.textContent = '⟲';
    b.title = 'Revertir al valor por defecto';
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const v = typeof def === 'function' ? def() : def;
      this.editor.setProperty(node, prop, v === undefined ? null : v);
    });
    return b;
  }

  __numberRow(labelText, node, prop, type, meta = null) {
    const row = document.createElement('div');
    row.className = 'prop-row';
    row.appendChild(this.__label({ ...meta, name: labelText }));
    const val = node.get(prop) ?? 0;
    const wrap = document.createElement('div');
    wrap.className = 'prop-value num-value';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'prop-input num-input';
    input.value = fmtNum(val, type === 'int' ? 0 : 3);
    input.dataset.prop = prop;
    const commit = () => {
      let v = parseFloat(input.value.replace(',', '.'));
      if (Number.isNaN(v)) v = 0;
      if (type === 'int') v = Math.round(v);
      this.editor.setProperty(node, prop, v);
    };
    input.addEventListener('change', commit);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { commit(); input.blur(); } });
    input.addEventListener('focus', () => input.select());
    // Arrastre horizontal para ajustar
    let startX = 0, startVal = 0, moved = false;
    wrap.addEventListener('pointerdown', (e) => {
      if (e.target !== input) return;
      startX = e.clientX; startVal = parseFloat(input.value) || 0; moved = false;
      const move = (ev) => {
        const dx = ev.clientX - startX;
        if (Math.abs(dx) > 2) moved = true;
        if (!moved) return;
        const step = ev.shiftKey ? 0.001 : ev.altKey ? 10 : 0.05;
        let v = startVal + dx * step * (type === 'int' ? 20 : 1);
        if (type === 'int') v = Math.round(v);
        input.value = fmtNum(v, type === 'int' ? 0 : 3);
        this.__liveSet(node, prop, type === 'int' ? Math.round(v) : v);
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        if (moved) { this.editor.snapshot(); this.editor.markDirty(); }
        else input.focus();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
    wrap.appendChild(input);
    if (meta?.default !== undefined) wrap.appendChild(this.__revertBtn(node, prop, meta.default));
    row.appendChild(wrap);
    return row;
  }

  __angleRow(labelText, node, prop) {
    const row = document.createElement('div');
    row.className = 'prop-row';
    row.appendChild(this.__label({ name: labelText, hint: 'Grados' }));
    const wrap = document.createElement('div');
    wrap.className = 'prop-value num-value';
    const input = document.createElement('input');
    input.className = 'prop-input num-input';
    input.value = fmtNum((node.get(prop) || 0) * 180 / Math.PI, 2);
    input.addEventListener('change', () => {
      const deg = parseFloat(input.value.replace(',', '.')) || 0;
      this.editor.setProperty(node, prop, deg * Math.PI / 180);
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
    wrap.appendChild(input);
    row.appendChild(wrap);
    return row;
  }

  __vectorRow(labelText, node, prop, keys, decimals = 3, meta = null, explicit = null, overrideType = null) {
    const row = document.createElement('div');
    row.className = 'prop-row';
    row.appendChild(this.__label({ ...meta, name: labelText }));
    const val = explicit || node.get(prop) || {};
    const wrap = document.createElement('div');
    wrap.className = 'prop-value vec-value';
    const inputs = [];
    for (const k of keys) {
      const cell = document.createElement('div');
      cell.className = 'vec-cell';
      cell.innerHTML = `<span class="vec-axis axis-${k}">${k.toUpperCase()}</span>`;
      const inp = document.createElement('input');
      inp.className = 'prop-input vec-input';
      inp.value = fmtNum(Number(val?.[k] ?? 0), decimals);
      inp.addEventListener('change', () => {
        this.__setVectorComponent(node, prop, keys, inputs, k, inp, decimals);
      });
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
      inputs.push({ k, inp });
      cell.appendChild(inp);
      wrap.appendChild(cell);
    }
    row.appendChild(wrap);
    return row;
  }

  __setVectorComponent(node, prop, keys, inputs, key, input, decimals) {
    const cur = node.get(prop);
    const make = () => {
      if (cur instanceof Vector2) return new Vector2(cur.x, cur.y);
      if (cur instanceof Vector3) return new Vector3(cur.x, cur.y, cur.z);
      if (cur && typeof cur === 'object') return { ...cur };
      return {};
    };
    const v = make();
    v[key] = parseFloat(input.value.replace(',', '.')) || 0;
    if (decimals === 0) for (const k of keys) v[k] = Math.round(Number(v[k]) || 0);
    this.editor.setProperty(node, prop, v);
  }

  __colorRow(labelText, node, prop, meta = null) {
    const row = document.createElement('div');
    row.className = 'prop-row';
    row.appendChild(this.__label({ ...meta, name: labelText }));
    const wrap = document.createElement('div');
    wrap.className = 'prop-value color-value';
    const c = node.get(prop) || new Color(1, 1, 1, 1);
    const sw = document.createElement('input');
    sw.type = 'color';
    sw.className = 'color-swatch';
    sw.value = '#' + [c.r, c.g, c.b].map(x => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0')).join('');
    const hex = document.createElement('input');
    hex.className = 'prop-input color-hex';
    hex.value = `Color(${fmtNum(c.r, 3)}, ${fmtNum(c.g, 3)}, ${fmtNum(c.b, 3)}, ${fmtNum(c.a ?? 1, 3)})`;
    const apply = (color) => this.editor.setProperty(node, prop, color);
    sw.addEventListener('input', () => {
      const v = sw.value;
      apply(new Color(parseInt(v.slice(1, 3), 16) / 255, parseInt(v.slice(3, 5), 16) / 255, parseInt(v.slice(5, 7), 16) / 255, c.a ?? 1));
    });
    hex.addEventListener('change', () => {
      const m = hex.value.match(/Color\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)/);
      if (m) apply(new Color(parseFloat(m[1]), parseFloat(m[2]), parseFloat(m[3]), m[4] !== undefined ? parseFloat(m[4]) : 1));
      else {
        const h = hex.value.trim().replace('#', '');
        if (/^[0-9a-f]{6}$/i.test(h)) apply(new Color(parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255, c.a ?? 1));
      }
    });
    wrap.appendChild(sw);
    wrap.appendChild(hex);
    row.appendChild(wrap);
    return row;
  }

  __boolRow(labelText, node, prop, meta = null) {
    const row = document.createElement('div');
    row.className = 'prop-row';
    row.appendChild(this.__label({ ...meta, name: labelText }));
    const wrap = document.createElement('div');
    wrap.className = 'prop-value bool-value';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!node.get(prop);
    cb.addEventListener('change', () => this.editor.setProperty(node, prop, cb.checked));
    wrap.appendChild(cb);
    row.appendChild(wrap);
    return row;
  }

  __textRow(labelText, node, prop, meta = null) {
    const row = document.createElement('div');
    row.className = 'prop-row';
    row.appendChild(this.__label({ ...meta, name: labelText }));
    const wrap = document.createElement('div');
    wrap.className = 'prop-value';
    const input = document.createElement('input');
    input.className = 'prop-input';
    input.value = node.get(prop) ?? '';
    input.addEventListener('change', () => this.editor.setProperty(node, prop, input.value));
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.blur(); });
    wrap.appendChild(input);
    row.appendChild(wrap);
    return row;
  }

  __enumRow(labelText, node, prop, meta = null) {
    const row = document.createElement('div');
    row.className = 'prop-row';
    row.appendChild(this.__label({ ...meta, name: labelText }));
    const wrap = document.createElement('div');
    wrap.className = 'prop-value';
    const sel = document.createElement('select');
    sel.className = 'prop-select';
    const options = Array.isArray(meta?.hint) ? meta.hint : (meta?.hint_options || []);
    const cur = node.get(prop);
    options.forEach((o, i) => {
      const opt = document.createElement('option');
      opt.value = typeof o === 'number' ? i : String(o);
      opt.textContent = typeof o === 'string' ? o : `${o} (${i})`;
      if (String(opt.value) === String(cur)) opt.selected = true;
      sel.appendChild(opt);
    });
    sel.addEventListener('change', () => this.editor.setProperty(node, prop, isNaN(Number(sel.value)) ? sel.value : Number(sel.value)));
    wrap.appendChild(sel);
    row.appendChild(wrap);
    return row;
  }

  __nodePathRow(labelText, node, prop, meta = null) {
    const row = document.createElement('div');
    row.className = 'prop-row';
    row.appendChild(this.__label({ ...meta, name: labelText }));
    const wrap = document.createElement('div');
    wrap.className = 'prop-value nodepath-value';
    const val = node.get(prop);
    const input = document.createElement('input');
    input.className = 'prop-input';
    input.value = val?.toString?.() || val || '';
    input.addEventListener('change', () => this.editor.setProperty(node, prop, new NodePath(input.value)));
    const pick = document.createElement('button');
    pick.className = 'mini-btn';
    pick.textContent = '◎';
    pick.title = 'Asignar nodo seleccionado';
    pick.addEventListener('click', () => {
      if (!this.editor.selection) return;
      const path = this.editor.selection.get_path();
      input.value = path.toString();
      this.editor.setProperty(node, prop, path);
    });
    wrap.appendChild(input);
    wrap.appendChild(pick);
    row.appendChild(wrap);
    return row;
  }

  __objectRow(labelText, node, prop, meta = null) {
    const row = document.createElement('div');
    row.className = 'prop-row';
    row.appendChild(this.__label({ ...meta, name: labelText }));
    const wrap = document.createElement('div');
    wrap.className = 'prop-value object-value';
    const val = node.get(prop);
    const label = document.createElement('span');
    label.className = 'mono obj-label';
    label.textContent = val ? (val.resource_path || val.path || val.constructor?.__class || val.name || '(recurso)') : '(vacío)';
    const clear = document.createElement('button');
    clear.className = 'mini-btn';
    clear.textContent = '×';
    clear.addEventListener('click', () => this.editor.setProperty(node, prop, null));
    wrap.appendChild(label);
    wrap.appendChild(clear);
    row.appendChild(wrap);
    return row;
  }

  __liveSet(node, prop, value) {
    try {
      node.set(prop, value);
      this.editor.viewports.onNodeChanged(node);
      this.editor.sceneTreeDock.refresh();
    } catch (e) {}
  }

  __propertyMenu(x, y, meta, labelEl) {
    import('./scene_tree_dock.js').then(({ showMenu }) => {
      showMenu(x, y, [
        { label: 'Ver documentación', action: () => this.editor.toast(`${meta.name}: ${meta.hint || 'Propiedad de ' + meta.owner_class}`, 'warn') },
        { label: 'Copiar nombre', action: () => navigator.clipboard?.writeText(meta.name) },
      ]);
    });
  }

  // ── Señales ─────────────────────────────────────────────
  refreshSignals() {
    const list = document.getElementById('signals-list');
    if (!list) return;
    const node = this.editor.selection;
    list.innerHTML = '';
    if (!node) {
      list.innerHTML = '<div class="insp-empty">Selecciona un nodo para ver sus señales</div>';
      return;
    }
    const filter = (document.getElementById('signals-filter')?.value || '').toLowerCase();
    const sigs = ClassDB.get_signals(node.get_class());
    const script = node.get_script?.();
    const scriptSigs = script?.signals || [];
    const all = Array.from(new Set([...sigs, ...scriptSigs])).filter(s => !filter || s.toLowerCase().includes(filter));
    for (const sig of all) {
      const row = document.createElement('div');
      row.className = 'signal-row';
      const connected = (node.__signal_connections || []).filter(c => c.signal === sig);
      row.innerHTML = `<span class="sig-icon">⇶</span><span class="sig-name">${sig}</span><span class="sig-count">${connected.length || ''}</span><button class="mini-btn" title="Conectar señal">＋</button>`;
      row.querySelector('button').addEventListener('click', () => this.__connectDialog(node, sig));
      if (connected.length) {
        row.addEventListener('click', (e) => {
          if (e.target.closest('button')) return;
          this.editor.dialogs.alert('Conexiones', connected.map(c => `<div><b>${c.signal}</b> → ${c.target_path}.${c.method}()</div>`).join(''));
        });
      }
      list.appendChild(row);
    }
    const emitter = document.createElement('div');
    emitter.className = 'signals-emit';
    emitter.innerHTML = `<select id="emit-signal-select">${all.map(s => `<option>${s}</option>`).join('')}</select><button class="btn small" id="emit-signal-btn">Emitir</button>`;
    emitter.querySelector('#emit-signal-btn').addEventListener('click', () => {
      const s = emitter.querySelector('select').value;
      node.emit_signal(s);
      this.editor.toast(`Señal emitida: ${s}`, 'ok');
    });
    list.appendChild(emitter);
  }

  __connectDialog(node, sig) {
    const ed = this.editor;
    const nodes = [];
    const collect = (n) => { nodes.push(n); n.get_children().forEach(collect); };
    collect(ed.sceneRoot);
    const body = document.createElement('div');
    body.innerHTML = `<div class="form-row"><label>Objeto destino</label><select id="sig-target">${nodes.map(n => `<option value="${n.get_path()}">${n.get_path()} (${n.get_class()})</option>`).join('')}</select></div>
      <div class="form-row"><label>Método</label><input id="sig-method" value="on_${sig}_pressed" placeholder="nombre_del_metodo"></div>
      <p class="hint">La conexión se guardará en la escena y el método se creará si no existe.</p>`;
    ed.dialogs.open({
      title: `Conectar "${sig}"`, size: 'small', body,
      footer: [
        { label: 'Cancelar' },
        {
          label: 'Conectar', class: 'primary', action: () => {
            const targetPath = body.querySelector('#sig-target').value;
            const method = body.querySelector('#sig-method').value.trim();
            if (!method) return;
            node.__signal_connections = node.__signal_connections || [];
            node.__signal_connections.push({ signal: sig, target_path: targetPath, method });
            try {
              const target = ed.sceneRoot.get_node(targetPath) || node;
              node.connect?.(sig, new Callable(target, method));
            } catch (err) { /* la conexión se guardará en la escena aunque el objeto no esté enlazado */ }
            ed.markDirty();
            this.refreshSignals();
            ed.toast(`Señal ${sig} conectada a ${method}()`, 'ok');
          },
        },
      ],
    });
  }
}
