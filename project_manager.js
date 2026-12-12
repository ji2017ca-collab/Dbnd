/**
 * project_manager.js — Pantalla de proyectos de Godot 4 Web.
 * Tarjetas de proyectos, búsqueda, plantillas, importación/exportación de
 * proyectos en JSON y ajustes del editor.
 */
import { projectStore, makeEmptyProject } from '../platform/fs.js';
import { TEMPLATES } from '../platform/default_projects.js';
import { showMenu } from './scene_tree_dock.js';

const $ = id => document.getElementById(id);

const TEMPLATE_META = {
  empty: { icon: '◈', color: '#4a4a52', desc: 'Escena 3D vacía con la configuración mínima del proyecto.' },
  '3d': { icon: '⬢', color: '#478cbf', desc: 'Personaje 3D con física, cámara en tercera persona y luces.' },
  '2d': { icon: '◧', color: '#5aa469', desc: 'Plataformas 2D con CharacterBody2D, cámara suavizada y HUD.' },
  ui: { icon: '▤', color: '#b57edc', desc: 'Menú con controles, contenedores, botones y sliders.' },
  parkour: { icon: '◭', color: '#ff2f7d', desc: 'Parkour 2.5D con profundidad, saltos, obstáculos y récord.' },
};

export class ProjectManager {
  constructor(editor) {
    this.editor = editor;
    this.tab = 'projects';
    this.selected = null;
    this.__bind();
  }

  async init() {
    this.__bindOnce();
    this.render();
  }

  __bind() {
    // Enlaces estáticos (se ejecutan una vez)
    this.__bound = false;
  }

  __bindOnce() {
    if (this.__bound) return;
    this.__bound = true;
    document.querySelectorAll('.pm-nav[data-pm]').forEach(b => b.addEventListener('click', () => this.setTab(b.dataset.pm)));
    $('pm-search')?.addEventListener('input', () => this.render());
    $('pm-new')?.addEventListener('click', () => this.createDialog());
    $('pm-import')?.addEventListener('click', () => this.importProject());
    $('pm-scan')?.addEventListener('click', () => this.scanProjects());
  }

  setTab(tab) {
    this.tab = tab;
    document.querySelectorAll('.pm-nav[data-pm]').forEach(b => b.classList.toggle('active', b.dataset.pm === tab));
    $('pm-title').textContent = ({ projects: 'Proyectos', templates: 'Plantillas', assets: 'Recursos', settings: 'Ajustes', about: 'Acerca de' })[tab] || 'Proyectos';
    const grid = $('pm-grid'), tpl = $('pm-templates');
    const showGrid = tab === 'projects';
    grid?.classList.toggle('hidden', !showGrid);
    tpl?.classList.toggle('hidden', showGrid);
    $('pm-new')?.classList.toggle('hidden', tab !== 'projects');
    $('pm-import')?.classList.toggle('hidden', tab !== 'projects');
    $('pm-scan')?.classList.toggle('hidden', tab !== 'projects');
    this.render();
  }

  render() {
    if (!$('pm-grid')) return;
    this.__renderProjects();
    this.__renderTemplates();
    this.__renderMisc();
    const status = $('pm-status');
    if (status) status.textContent = `${projectStore.list().length} proyecto(s) · guardados en este navegador`;
  }

  __renderProjects() {
    const grid = $('pm-grid');
    if (!grid) return;
    const filter = ($('pm-search')?.value || '').toLowerCase();
    const projects = projectStore.list().filter(p => !filter || p.name.toLowerCase().includes(filter) || (p.description || '').toLowerCase().includes(filter));
    grid.innerHTML = '';
    if (!projects.length) {
      grid.innerHTML = `<div class="pm-empty"><span class="big">◈</span><p>No hay proyectos. Crea uno nuevo o importa un proyecto existente.</p><button class="pm-btn primary" id="pm-empty-new">+ Crear proyecto</button></div>`;
      grid.querySelector('#pm-empty-new')?.addEventListener('click', () => this.createDialog());
      return;
    }
    for (const p of projects) {
      const card = document.createElement('div');
      card.className = 'pm-card' + (this.selected === p.id ? ' selected' : '');
      card.dataset.id = p.id;
      const meta = TEMPLATE_META[p.template] || TEMPLATE_META.empty;
      const files = p.files || {};
      const count = Object.keys(files).length;
      const iconSvg = files[p.icon || 'icon.svg'];
      const thumb = iconSvg && iconSvg.startsWith('<svg')
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(iconSvg)}`
        : null;
      const when = p.lastOpened ? new Date(p.lastOpened).toLocaleDateString('es', { day: '2-digit', month: 'short' }) : 'nunca';
      card.innerHTML = `
        <div class="pm-thumb" style="--pm-accent:${meta.color}">
          ${thumb ? `<img src="${thumb}" alt="">` : `<span class="pm-thumb-glyph">${meta.icon}</span>`}
          <span class="pm-thumb-tag">${p.template || 'empty'}</span>
        </div>
        <div class="pm-card-body">
          <div class="pm-card-name">${escapeHtml(p.name)}</div>
          <div class="pm-card-desc">${escapeHtml(p.description || meta.desc)}</div>
          <div class="pm-card-meta"><span>${count} archivos</span><span>${when}</span></div>
        </div>
        <div class="pm-card-actions">
          <button class="pm-btn small primary" data-open>Abrochar</button>
          ${p.id === 'demo_parkour' ? '<button class="pm-btn small play" data-play>▶ Jugar</button>' : ''}
          <button class="pm-btn small" data-more>⋯</button>
        </div>`;
      card.querySelector('[data-open]').textContent = 'Abrir';
      card.querySelector('[data-open]').addEventListener('click', (e) => { e.stopPropagation(); this.open(p.id); });
      card.querySelector('[data-play]')?.addEventListener('click', (e) => {
        e.stopPropagation();
        window.open('parkour/index.html', '_blank', 'noopener');
      });
      card.querySelector('[data-more]').addEventListener('click', (e) => {
        e.stopPropagation();
        this.__cardMenu(e.clientX, e.clientY, p);
      });
      card.addEventListener('click', () => { this.selected = p.id; this.__selectCard(p.id); });
      card.addEventListener('dblclick', () => this.open(p.id));
      card.addEventListener('contextmenu', (e) => { e.preventDefault(); this.selected = p.id; this.__selectCard(p.id); this.__cardMenu(e.clientX, e.clientY, p); });
      grid.appendChild(card);
    }
  }

  __selectCard(id) {
    document.querySelectorAll('.pm-card').forEach(c => c.classList.toggle('selected', c.dataset.id === id));
  }

  __cardMenu(x, y, p) {
    showMenu(x, y, [
      { label: 'Abrir', action: () => this.open(p.id) },
      { label: 'Renombrar…', action: () => this.rename(p) },
      { label: 'Duplicar', action: () => this.duplicate(p) },
      { sep: true },
      { label: 'Exportar proyecto (.json)', action: () => this.exportProject(p) },
      { label: 'Descargar archivos', action: () => this.downloadFiles(p) },
      { sep: true },
      { label: 'Eliminar', danger: true, action: () => this.delete(p) },
    ]);
  }

  open(id) {
    const p = projectStore.get(id);
    if (!p) return;
    try {
      this.editor.openProject(p);
      this.editor.showEditor();
    } catch (e) {
      this.editor.output.error('No se pudo abrir el proyecto: ' + e.message, e.stack);
    }
  }

  async createDialog() {
    const body = document.createElement('div');
    body.className = 'pm-create';
    body.innerHTML = `
      <div class="form-row"><label>Nombre del proyecto</label><input id="pm-new-name" value="Mi proyecto" autofocus></div>
      <div class="form-row"><label>Carpeta</label><input id="pm-new-path" value="res://mi_proyecto" disabled></div>
      <div class="pm-template-grid">
        ${Object.entries(TEMPLATE_META).map(([key, m], i) => `
          <button class="pm-template ${i === 0 ? 'selected' : ''}" data-template="${key}">
            <span class="pm-template-icon" style="color:${m.color}">${m.icon}</span>
            <span class="pm-template-name">${TEMPLATES[key]?.name || key}</span>
            <span class="pm-template-desc">${m.desc}</span>
          </button>`).join('')}
      </div>`;
    let template = 'empty';
    body.querySelectorAll('.pm-template').forEach(b => b.addEventListener('click', () => {
      body.querySelectorAll('.pm-template').forEach(x => x.classList.remove('selected'));
      b.classList.add('selected');
      template = b.dataset.template;
    }));
    const nameInput = body.querySelector('#pm-new-name');
    nameInput.addEventListener('input', () => {
      body.querySelector('#pm-new-path').value = 'res://' + nameInput.value.toLowerCase().replace(/\s+/g, '_').replace(/[^a-z0-9_]/g, '');
    });
    this.editor.dialogs.open({
      title: 'Crear nuevo proyecto',
      size: 'wide',
      body,
      footer: [
        { label: 'Cancelar' },
        {
          label: 'Crear y editar', class: 'primary', action: () => {
            const name = nameInput.value.trim() || 'Mi proyecto';
            const project = projectStore.create(name, template);
            this.render();
            this.open(project.id);
          },
        },
      ],
    });
  }

  async rename(p) {
    const name = await this.editor.dialogs.prompt('Renombrar proyecto', 'Nuevo nombre', p.name);
    if (!name) return;
    projectStore.rename(p.id, name);
    if (p.files?.['project.godot']) p.files['project.godot'] = p.files['project.godot'].replace(/config\/name="[^"]*"/, `config/name="${name}"`);
    projectStore.save();
    this.render();
  }

  duplicate(p) {
    const copy = projectStore.import_project({
      ...JSON.parse(JSON.stringify(p)),
      name: p.name + ' (copia)',
      created: Date.now(),
      lastOpened: 0,
    });
    this.render();
    this.editor.toast('Proyecto duplicado: ' + copy.name, 'ok');
  }

  async delete(p) {
    const ok = await this.editor.dialogs.confirm('Eliminar proyecto', `¿Eliminar <b>${escapeHtml(p.name)}</b> y todos sus archivos? Esta acción no se puede deshacer.`, 'Eliminar', true);
    if (!ok) return;
    projectStore.delete(p.id);
    this.render();
  }

  exportProject(p) {
    const data = JSON.stringify({ name: p.name, template: p.template, description: p.description, files: p.files }, null, 2);
    downloadBlob(data, p.name.replace(/\s+/g, '_') + '.gdproj.json', 'application/json');
  }

  downloadFiles(p) {
    // Descarga cada archivo de texto por separado (sin empaquetado zip).
    const entries = Object.entries(p.files || {}).filter(([, v]) => typeof v === 'string' && !v.startsWith('data:'));
    entries.forEach(([path, content], i) => {
      setTimeout(() => downloadBlob(content, path.split('/').pop()), i * 120);
    });
    this.editor.toast(`Descargando ${entries.length} archivo(s)`, 'ok');
  }

  importProject() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,.gdproj,.zip,.godot';
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) return;
      if (file.name.endsWith('.zip')) {
        this.editor.toast('Los .zip se importan desde la carpeta del proyecto en el navegador', 'warn');
        return;
      }
      try {
        const text = await file.text();
        if (file.name.endsWith('.godot')) {
          const name = (text.match(/config\/name="([^"]*)"/) || [])[1] || file.name.replace('.godot', '');
          const project = projectStore.create(name, 'empty');
          project.files['project.godot'] = text;
          projectStore.save();
          this.render();
          return;
        }
        const obj = JSON.parse(text);
        const files = obj.files || obj;
        const project = projectStore.import_project({
          name: obj.name || file.name.replace(/\.(gdproj\.)?json$/, ''),
          template: obj.template || 'empty',
          description: obj.description || 'Proyecto importado',
          files,
        });
        this.render();
        this.editor.toast('Proyecto importado: ' + project.name, 'ok');
      } catch (e) {
        this.editor.toast('Archivo de proyecto no válido', 'err');
      }
    });
    input.click();
  }

  scanProjects() {
    const list = projectStore.list();
    this.editor.toast(`Escaneados ${list.length} proyecto(s) en el almacenamiento local`, 'ok');
    this.render();
  }

  __renderTemplates() {
    const grid = $('pm-templates');
    if (!grid) return;
    grid.innerHTML = '';
    for (const [key, tpl] of Object.entries(TEMPLATES)) {
      const meta = TEMPLATE_META[key] || TEMPLATE_META.empty;
      const card = document.createElement('div');
      card.className = 'pm-card template';
      card.innerHTML = `
        <div class="pm-thumb" style="--pm-accent:${meta.color}"><span class="pm-thumb-glyph">${meta.icon}</span><span class="pm-thumb-tag">plantilla</span></div>
        <div class="pm-card-body">
          <div class="pm-card-name">${tpl.name}</div>
          <div class="pm-card-desc">${tpl.description || meta.desc}</div>
          <div class="pm-card-meta"><span>${Object.keys(tpl.files || {}).length} archivos</span><span>${key}</span></div>
        </div>
        <div class="pm-card-actions"><button class="pm-btn small primary">Usar plantilla</button></div>`;
      card.querySelector('button').addEventListener('click', () => {
        const project = projectStore.create(tpl.name + ' ' + (projectStore.list().length + 1), key);
        this.setTab('projects');
        this.open(project.id);
      });
      grid.appendChild(card);
    }
  }

  __renderMisc() {
    const tpl = $('pm-templates');
    if (!tpl) return;
    if (this.tab === 'assets') {
      tpl.classList.remove('hidden');
      tpl.innerHTML = `<div class="pm-misc">
        <h3>Recursos del motor</h3>
        <p>Los recursos se guardan dentro de cada proyecto en <code>res://</code> y se importan arrastrando archivos al dock de sistema de archivos.</p>
        <ul>
          <li><b>Imágenes:</b> PNG, JPG, SVG y WebP (se guardan como data URL).</li>
          <li><b>Audio:</b> WAV, OGG y MP3.</li>
          <li><b>Modelos:</b> GLB, GLTF y OBJ mediante Three.js.</li>
          <li><b>Escenas y scripts:</b> .tscn, .tres y .gd.</li>
        </ul></div>`;
    } else if (this.tab === 'settings') {
      tpl.classList.remove('hidden');
      tpl.innerHTML = `<div class="pm-misc">
        <h3>Ajustes del editor</h3>
        <label class="pm-setting"><span>Autoguardado de escenas</span><input type="checkbox" id="pm-autosave"></label>
        <label class="pm-setting"><span>Rejilla visible por defecto</span><input type="checkbox" checked id="pm-grid"></label>
        <label class="pm-setting"><span>Tema</span><select><option>Oscuro (Godot 4)</option></select></label>
        <p class="hint">La configuración se guarda en el almacenamiento local del navegador.</p></div>`;
    } else if (this.tab === 'about') {
      tpl.classList.remove('hidden');
      tpl.innerHTML = `<div class="pm-misc">
        <h3>Godot 4 Web</h3>
        <p>Un clon del motor Godot 4 y su editor que se ejecuta íntegramente en el navegador: motor de escenas, nodos 2D/3D, física, UI, recursos, animación, audio, navegación e intérprete de GDScript.</p>
        <p>Renderizado 3D con Three.js, 2D con Canvas 2D, sin compilación ni servidor: todo ES Modules.</p>
        <p class="mono">Versión 4.4.stable · Motor JavaScript · Formato de proyecto: project.godot / .tscn</p></div>`;
    }
  }

  tick(dt) {
    // Reservado para animaciones de la pantalla de proyectos.
  }
}

function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function downloadBlob(content, filename, type = 'text/plain') {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
