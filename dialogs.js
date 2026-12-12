/**
 * dialogs.js — Diálogos modales del editor: crear nodo, ajustes, atajos, exportar.
 */
import { ClassDB } from '../core/class_db.js';
import { icon, iconForClass } from './icons.js';

export class Dialogs {
  constructor(editor) {
    this.editor = editor;
    this.layer = document.getElementById('dialog-layer');
    this.box = document.getElementById('dialog');
    this.titleEl = document.getElementById('dialog-title-text');
    this.bodyEl = document.getElementById('dialog-body');
    this.footerEl = document.getElementById('dialog-footer');
    this.closeBtn = document.getElementById('dialog-close');
    this.current = null;
    this.stack = [];
    this.closeBtn?.addEventListener('click', () => this.close());
    this.layer?.addEventListener('mousedown', (e) => { if (e.target === this.layer) this.close(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen()) { e.stopPropagation(); this.close(); }
    }, true);
  }

  isOpen() { return this.layer && !this.layer.classList.contains('hidden'); }

  open({ title = 'Diálogo', body = '', footer = null, size = '', onClose = null, dismissible = true }) {
    if (!this.layer) return null;
    this.layer.classList.remove('hidden');
    this.box.className = 'dialog ' + size;
    this.titleEl.textContent = title;
    this.bodyEl.innerHTML = '';
    if (typeof body === 'string') this.bodyEl.innerHTML = body;
    else if (body) this.bodyEl.appendChild(body);
    this.footerEl.innerHTML = '';
    this.footerEl.classList.toggle('hidden', !footer || footer.length === 0);
    const buttons = [];
    if (footer) {
      for (const b of footer) {
        const btn = document.createElement('button');
        btn.className = 'btn ' + (b.class || '');
        btn.textContent = b.label;
        btn.addEventListener('click', () => {
          if (b.action) b.action();
          if (b.close !== false) this.close();
        });
        this.footerEl.appendChild(btn);
        buttons.push(btn);
      }
    }
    this.current = { onClose, dismissible };
    this.closeBtn.style.display = dismissible ? '' : 'none';
    return { body: this.bodyEl, footer: this.footerEl, buttons };
  }

  close() {
    if (!this.layer || this.layer.classList.contains('hidden')) return;
    if (this.current && this.current.dismissible === false) return;
    this.layer.classList.add('hidden');
    const cb = this.current?.onClose;
    this.current = null;
    if (cb) { try { cb(); } catch (e) { console.error(e); } }
  }

  alert(title, text, iconName = 'info') {
    return new Promise(resolve => {
      this.open({
        title,
        size: 'small',
        body: `<div style="display:flex;gap:14px;align-items:flex-start"><div style="color:var(--accent2)">${icon(iconName, '', 26)}</div><div style="line-height:1.65">${text}</div></div>`,
        footer: [{ label: 'Aceptar', class: 'primary', action: resolve }],
        onClose: resolve,
      });
    });
  }

  confirm(title, text, okLabel = 'Aceptar', danger = false) {
    return new Promise(resolve => {
      this.open({
        title,
        size: 'small',
        body: `<div style="line-height:1.65">${text}</div>`,
        footer: [
          { label: 'Cancelar', action: () => resolve(false) },
          { label: okLabel, class: danger ? 'danger' : 'primary', action: () => resolve(true) },
        ],
        onClose: () => resolve(false),
      });
    });
  }

  prompt(title, label, value = '', placeholder = '') {
    return new Promise(resolve => {
      const body = document.createElement('div');
      body.innerHTML = `<div class="form-row"><label>${label}</label><input id="dlg-prompt-input" value="${escapeAttr(value)}" placeholder="${escapeAttr(placeholder)}"></div>`;
      const ref = this.open({
        title,
        size: 'small',
        body,
        footer: [
          { label: 'Cancelar', action: () => resolve(null) },
          { label: 'Aceptar', class: 'primary', action: () => resolve(body.querySelector('#dlg-prompt-input').value.trim() || null) },
        ],
        onClose: () => resolve(null),
      });
      setTimeout(() => { const i = body.querySelector('#dlg-prompt-input'); i?.focus(); i?.select(); }, 30);
      body.querySelector('#dlg-prompt-input')?.addEventListener('keydown', e => {
        if (e.key === 'Enter') { resolve(e.target.value.trim() || null); this.close(); }
      });
    });
  }

  // ── Crear nodo ───────────────────────────────────────────
  createNode(defaultType = 'Node') {
    return new Promise(resolve => {
      const body = document.createElement('div');
      body.className = 'node-dialog';
      const classes = ClassDB.get_node_classes();
      const categories = Object.keys(classes).sort();
      const total = categories.reduce((a, c) => a + classes[c].length, 0);
      body.innerHTML = `
        <div class="node-dialog-search"><input id="nd-search" placeholder="Buscar nodo… (${total} clases disponibles)" autocomplete="off"></div>
        <div class="node-dialog-main">
          <div class="node-dialog-list" id="nd-list"></div>
          <div class="node-dialog-info" id="nd-info"></div>
        </div>`;
      const list = body.querySelector('#nd-list');
      const info = body.querySelector('#nd-info');
      const search = body.querySelector('#nd-search');
      let selected = defaultType || 'Node';

      const renderList = (filter = '') => {
        list.innerHTML = '';
        const f = filter.toLowerCase();
        for (const cat of categories) {
          const items = classes[cat].filter(c => !f || c.toLowerCase().includes(f));
          if (!items.length) continue;
          const h = document.createElement('div');
          h.className = 'node-cat';
          h.textContent = cat;
          list.appendChild(h);
          for (const cls of items) {
            const row = document.createElement('div');
            row.className = 'node-item' + (cls === selected ? ' selected' : '');
            row.dataset.cls = cls;
            row.innerHTML = `${icon(iconForClass(cls))}<span>${cls}</span>`;
            row.addEventListener('click', () => { selected = cls; renderList(search.value); renderInfo(cls); });
            row.addEventListener('dblclick', () => { resolve(cls); this.close(); });
            list.appendChild(row);
          }
        }
      };

      const renderInfo = (cls) => {
        const e = ClassDB.get_class_entry(cls);
        if (!e) { info.innerHTML = ''; return; }
        const props = ClassDB.get_property_list(cls).slice(0, 14);
        const chain = ClassDB.get_inheritance_chain(cls);
        info.innerHTML = `
          <h2>${icon(iconForClass(cls))} ${cls}</h2>
          <div class="nd-inherits">${chain.join(' → ')}</div>
          <div class="nd-brief">${escapeHtml(e.brief || 'Sin descripción disponible.')}</div>
          <div class="nd-props"><h4>Propiedades principales</h4>
            ${props.map(p => `<div class="nd-prop"><span>${p.name}</span><span>${p.type}</span></div>`).join('')}
          </div>`;
      };

      search.addEventListener('input', () => renderList(search.value));
      search.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { resolve(selected); this.close(); }
      });
      renderList();
      renderInfo(selected);
      this.open({
        title: 'Crear nuevo nodo',
        size: 'wide',
        body,
        footer: [
          { label: 'Cancelar', action: () => resolve(null) },
          { label: 'Crear', class: 'primary', action: () => resolve(selected) },
        ],
        onClose: () => resolve(null),
      });
      setTimeout(() => search.focus(), 50);
    });
  }

  // ── Ajustes del proyecto ─────────────────────────────────
  async projectSettings() {
    const ed = this.editor;
    const ps = ed.projectSettings || {};
    const body = document.createElement('div');
    const tabs = ['General', 'Ventana', 'Física', 'Render', 'Entrada'];
    body.innerHTML = `
      <div class="dock-tabs" style="margin:-14px -16px 14px;background:var(--panel2)">
        ${tabs.map((t, i) => `<button class="dock-tab ${i === 0 ? 'active' : ''}" data-ps-tab="${t}">${t}</button>`).join('')}
      </div>
      <div id="ps-content"></div>`;
    const content = body.querySelector('#ps-content');
    const fields = {
      General: [
        ['application/config/name', 'Nombre del proyecto', 'text'],
        ['application/run/main_scene', 'Escena principal', 'text'],
        ['application/config/version', 'Versión', 'text'],
      ],
      Ventana: [
        ['display/window/size/viewport_width', 'Ancho', 'number'],
        ['display/window/size/viewport_height', 'Alto', 'number'],
        ['display/window/stretch/mode', 'Modo de estiramiento', 'select:disabled,canvas_items,viewport'],
        ['display/window/size/resizable', 'Redimensionable', 'bool'],
      ],
      Física: [
        ['physics/common/physics_ticks_per_second', 'FPS de física', 'number'],
        ['physics/2d/default_gravity', 'Gravedad 2D', 'number'],
        ['physics/3d/default_gravity', 'Gravedad 3D', 'number'],
      ],
      Render: [
        ['rendering/renderer/rendering_method', 'Método de render', 'select:gl_compatibility,forward_plus,mobile'],
        ['rendering/textures/default_filters/use_nearest_mipmap_filter', 'Filtro nearest', 'bool'],
      ],
      Entrada: [],
    };
    const showTab = (name) => {
      body.querySelectorAll('[data-ps-tab]').forEach(b => b.classList.toggle('active', b.dataset.psTab === name));
      content.innerHTML = '';
      if (name === 'Entrada') {
        const actions = globalThis.Input?.input_map?.get_actions() || [];
        content.innerHTML = `<h3>Acciones de entrada</h3><p style="color:var(--dim)">${actions.length} acciones definidas en project.godot.</p>` +
          actions.map(a => `<div class="form-row"><label>${a}</label><input value="${(globalThis.Input.input_map.action_get_events(a) || []).map(e => e.as_text?.() || '').join(', ')}" readonly></div>`).join('');
        return;
      }
      for (const [key, label, type] of fields[name]) {
        const row = document.createElement('div');
        row.className = 'form-row';
        const val = getSetting(key);
        if (type === 'bool') row.innerHTML = `<label>${label}</label><input type="checkbox" data-key="${key}" ${val ? 'checked' : ''}>`;
        else if (type.startsWith('select:')) {
          const opts = type.slice(7).split(',');
          row.innerHTML = `<label>${label}</label><select data-key="${key}">${opts.map(o => `<option ${String(val) === o ? 'selected' : ''}>${o}</option>`).join('')}</select>`;
        } else row.innerHTML = `<label>${label}</label><input type="${type}" data-key="${key}" value="${escapeAttr(val)}">`;
        content.appendChild(row);
      }
      const hint = document.createElement('div');
      hint.className = 'form-hint';
      hint.textContent = 'Los cambios se aplican al recargar el proyecto.';
      content.appendChild(hint);
    };
    body.querySelectorAll('[data-ps-tab]').forEach(b => b.addEventListener('click', () => showTab(b.dataset.psTab)));
    showTab('General');
    this.open({
      title: 'Configuración del proyecto',
      size: 'wide',
      body,
      footer: [
        { label: 'Cancelar' },
        {
          label: 'Guardar', class: 'primary', action: () => {
            const updates = {};
            body.querySelectorAll('[data-key]').forEach(inp => {
              const key = inp.dataset.key;
              updates[key] = inp.type === 'checkbox' ? inp.checked : inp.value;
            });
            ed.saveProjectSettings(updates);
          },
        },
      ],
    });
  }

  shortcuts() {
    const rows = [
      ['F5', 'Ejecutar proyecto'], ['F6', 'Ejecutar escena actual'], ['F7', 'Pausar / reanudar'],
      ['F8', 'Detener'], ['F9', 'Punto de interrupción'], ['F11', 'Pantalla completa'],
      ['Ctrl+S', 'Guardar escena'], ['Ctrl+Shift+S', 'Guardar como'], ['Ctrl+O', 'Abrir escena'],
      ['Ctrl+N', 'Nueva escena'], ['Ctrl+D', 'Duplicar nodo'], ['Supr', 'Eliminar nodo'],
      ['Ctrl+Z', 'Deshacer'], ['Ctrl+Y', 'Rehacer'], ['W / E / R', 'Mover / Rotar / Escalar'],
      ['Q', 'Seleccionar'], ['F', 'Enfocar selección'], ['Ctrl+A', 'Añadir nodo'],
      ['Alt+arriba', 'Mover nodo arriba'], ['Ctrl+Tab', 'Cambiar escena'],
    ];
    this.open({
      title: 'Referencia de atajos de teclado',
      size: 'small',
      body: `<table style="width:100%;border-collapse:collapse">${rows.map(([k, d]) => `<tr><td style="padding:5px 0;border-bottom:1px solid var(--border)"><kbd style="margin:0">${k}</kbd></td><td style="color:var(--dim);padding:5px 0;border-bottom:1px solid var(--border)">${d}</td></tr>`).join('')}</table>`,
      footer: [{ label: 'Cerrar', class: 'primary' }],
    });
  }

  about() {
    const stats = this.editor.getStats?.() || {};
    this.open({
      title: 'Acerca de Godot 4 Web',
      size: 'small',
      body: `<div style="text-align:center;padding:10px 0 4px">
          <div style="font-size:34px;font-weight:700;letter-spacing:-.5px">Godot <span style="color:var(--accent)">4</span> Web</div>
          <div style="color:var(--dim);margin-top:4px">Reimplementación completa del motor en JavaScript</div>
        </div>
        <p style="margin-top:16px">Motor de videojuegos con editor integrado: escenas .tscn, GDScript interpretado, física 2D/3D, render WebGL y Canvas2D, animación, audio y navegación.</p>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px 16px;margin-top:12px;color:var(--dim);font-size:11px">
          <div>Versión del motor</div><div>4.4.stable.web</div>
          <div>Clases registradas</div><div>${ClassDB.get_class_list().length}</div>
          <div>Escenas abiertas</div><div>${stats.scenes ?? 1}</div>
          <div>Nodos en escena</div><div>${stats.nodes ?? 0}</div>
        </div>
        <p style="margin-top:14px;color:var(--dim2);font-size:10.5px">Proyecto independiente, no afiliado a Godot Engine. API compatible con Godot 4 para fines educativos y de prototipado.</p>`,
      footer: [{ label: 'Cerrar', class: 'primary' }],
    });
  }

  async exportProject() {
    const ed = this.editor;
    const name = ed.project?.name || 'proyecto';
    const choice = await new Promise(resolve => {
      this.open({
        title: 'Exportar proyecto',
        size: 'small',
        body: `<p>Elige el formato de exportación:</p>
          <ul><li><b>Proyecto (.json)</b>: todos los archivos y recursos en un solo archivo.</li>
          <li><b>Escena (.tscn)</b>: la escena actual en formato texto de Godot 4.</li></ul>`,
        footer: [
          { label: 'Cancelar', action: () => resolve(null) },
          { label: 'Escena .tscn', action: () => resolve('scene') },
          { label: 'Proyecto .json', class: 'primary', action: () => resolve('json') },
        ],
        onClose: () => resolve(null),
      });
    });
    if (!choice) return;
    if (choice === 'json') {
      const data = { name, version: '1.0', engine: 'godot4web', files: ed.fs.toJSON() };
      download(`${slug(name)}.project.json`, JSON.stringify(data, null, 2), 'application/json');
      ed.toast('Proyecto exportado', 'ok');
    } else {
      const text = ed.sceneIO.save(ed.sceneRoot, ed.currentScenePath);
      download(slug(name) + '.tscn', text, 'text/plain');
      ed.toast('Escena exportada', 'ok');
    }
  }
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function escapeAttr(s) { return escapeHtml(s); }
function slug(s) { return String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'proyecto'; }
function getSetting(key) {
  if (globalThis.ProjectSettings) {
    const v = globalThis.ProjectSettings.get_setting(key);
    if (v !== undefined && v !== null) return typeof v === 'object' ? JSON.stringify(v) : v;
  }
  return '';
}
function download(filename, content, type) {
  const blob = new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}
