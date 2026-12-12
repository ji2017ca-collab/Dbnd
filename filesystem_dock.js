/**
 * filesystem_dock.js — Explorador res:// del proyecto: crear, importar,
 * renombrar, eliminar, abrir escenas/scripts y previsualizar recursos.
 */
import { icon, iconForFile } from './icons.js';
import { showMenu } from './scene_tree_dock.js';

export class FileSystemDock {
  constructor(editor) {
    this.editor = editor;
    this.el = document.getElementById('file-tree');
    this.expanded = new Set();
    this.selected = null;
    this.__importInput = null;
  }

  refresh() {
    const ed = this.editor;
    if (!this.el) return;
    this.el.innerHTML = '';
    if (!ed.fs) {
      this.el.innerHTML = '<div class="insp-empty">Sin proyecto abierto</div>';
      return;
    }
    const filter = (document.getElementById('fs-filter')?.value || '').toLowerCase();
    const stats = document.getElementById('fs-stats');
    if (stats) stats.textContent = ed.fs.count_files() + ' archivos';
    const walk = (path, depth) => {
      for (const entry of ed.fs.list(path)) {
        const isOpen = this.expanded.has(entry.path);
        const row = document.createElement('div');
        row.className = 'file-row' + (this.selected === entry.path ? ' selected' : '');
        row.style.paddingLeft = (depth * 13 + 4) + 'px';
        row.dataset.path = entry.path;
        const ext = entry.name.split('.').pop()?.toUpperCase() || '';
        row.innerHTML = `
          <span class="twisty" style="${entry.dir ? '' : 'visibility:hidden'}">${isOpen ? '▼' : '▶'}</span>
          <span class="file-icon">${icon(entry.dir ? (isOpen ? 'folder_open' : 'folder') : iconForFile(entry.name))}</span>
          <span class="file-name"></span>
          ${entry.dir ? '' : `<span class="file-badge">${ext}</span>`}`;
        row.querySelector('.file-name').textContent = entry.name;
        if (filter && !entry.dir && !entry.name.toLowerCase().includes(filter)) continue;
        row.addEventListener('click', (e) => {
          if (e.target.closest('.twisty') && entry.dir) {
            if (isOpen) this.expanded.delete(entry.path); else this.expanded.add(entry.path);
            this.refresh();
            return;
          }
          this.selected = entry.path;
          this.refresh();
          const p = document.getElementById('fs-path');
          if (p) p.textContent = entry.path;
        });
        row.addEventListener('dblclick', () => this.open(entry.path, entry.dir));
        row.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          this.selected = entry.path;
          this.refresh();
          this.__contextMenu(e.clientX, e.clientY, entry);
        });
        this.el.appendChild(row);
        if (entry.dir && (isOpen || filter)) walk(entry.path, depth + 1);
      }
    };
    walk('', 0);
  }

  open(path, isDir = false) {
    const ed = this.editor;
    if (isDir) { this.expanded.add(path); this.refresh(); return; }
    const ext = path.split('.').pop().toLowerCase();
    if (ext === 'tscn' || ext === 'scn') ed.openScene(path);
    else if (ext === 'gd') ed.scriptEditor.open(path);
    else if (ext === 'godot') ed.dialogs.projectSettings();
    else if (['png', 'jpg', 'jpeg', 'svg', 'webp'].includes(ext)) this.previewTexture(path);
    else if (ext === 'tres' || ext === 'res') this.previewResource(path);
    else this.previewText(path);
  }

  previewText(path) {
    const text = this.editor.fs.read_text(path);
    const body = document.createElement('pre');
    body.style.cssText = 'font-family:var(--mono);font-size:11px;white-space:pre-wrap;color:#c8d6e2;max-height:60vh;overflow:auto';
    body.textContent = text;
    this.editor.dialogs.open({ title: path.split('/').pop(), body, size: 'wide', footer: [{ label: 'Cerrar', class: 'primary' }] });
  }

  previewTexture(path) {
    const data = this.editor.fs.read_text(path);
    const src = data.startsWith('data:') || data.startsWith('http') ? data : 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(data);
    const body = document.createElement('div');
    body.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:12px;background:repeating-conic-gradient(#2a2a2a 0% 25%, #222 0% 50%) 50%/16px 16px;padding:20px;border-radius:6px';
    const img = new Image();
    img.src = src;
    img.style.cssText = 'max-width:100%;max-height:420px;image-rendering:auto';
    const label = document.createElement('div');
    label.style.cssText = 'color:var(--dim);font-family:var(--mono);font-size:10.5px';
    img.onload = () => label.textContent = `${img.naturalWidth} × ${img.naturalHeight} px · ${path}`;
    body.appendChild(img);
    body.appendChild(label);
    this.editor.dialogs.open({ title: 'Vista previa: ' + path.split('/').pop(), body, footer: [{ label: 'Cerrar', class: 'primary' }] });
  }

  previewResource(path) {
    try {
      const root = this.editor.sceneIO.load(path);
      const text = this.editor.fs.read_text(path);
      this.previewText(path);
    } catch (e) {
      this.previewText(path);
    }
  }

  showCreateMenu() {
    const btn = document.getElementById('fs-add');
    const r = btn?.getBoundingClientRect() || { left: 20, bottom: 60 };
    showMenu(r.left, r.bottom + 4, [
      { label: 'Nueva escena…', action: () => this.createFile('scene') },
      { label: 'Nuevo script…', action: () => this.createFile('script') },
      { label: 'Nueva carpeta…', action: () => this.createFolder() },
      { label: 'Nuevo recurso…', action: () => this.createFile('resource') },
      { sep: true },
      { label: 'Importar archivos…', action: () => this.importFiles() },
    ]);
  }

  __targetDir() {
    const sel = this.selected;
    if (!sel) return '';
    const entry = this.editor.fs.list_recursive('').find(e => e.path === sel);
    if (entry?.dir) return sel.replace('res://', '');
    return sel.replace('res://', '').split('/').slice(0, -1).join('/');
  }

  async createFile(kind) {
    const ed = this.editor;
    const dir = this.__targetDir();
    const isScene = kind === 'scene';
    const name = await ed.dialogs.prompt(
      isScene ? 'Nueva escena' : kind === 'script' ? 'Nuevo script' : 'Nuevo recurso',
      'Nombre del archivo',
      isScene ? 'nueva_escena.tscn' : kind === 'script' ? 'nuevo_script.gd' : 'recurso.tres');
    if (!name) return;
    let file = name.includes('.') ? name : name + (isScene ? '.tscn' : kind === 'script' ? '.gd' : '.tres');
    const path = 'res://' + (dir ? dir + '/' : '') + file;
    if (ed.fs.exists(path)) { ed.toast('El archivo ya existe', 'err'); return; }
    if (isScene) {
      const type = await this.__chooseRootType();
      if (!type) return;
      const content = `[gd_scene format=3]\n\n[node name="${file.replace('.tscn', '')}" type="${type}"]\n`;
      ed.fs.write_file(path, content);
      this.refresh();
      ed.openScene(path);
      ed.toast('Escena creada', 'ok');
    } else if (kind === 'script') {
      const base = ed.selection ? ed.selection.get_class() : 'Node';
      const tpl = `extends ${base}\n## ${file.replace('.gd', '')}\n\nfunc _ready() -> void:\n\tprint("${file.replace('.gd', '')} listo")\n`;
      ed.fs.write_file(path, tpl);
      this.refresh();
      ed.scriptEditor.open(path);
      ed.toast('Script creado', 'ok');
    } else {
      ed.fs.write_file(path, '[gd_resource type="Resource" format=3]\n\n[resource]\n');
      this.refresh();
    }
  }

  __chooseRootType() {
    return new Promise(resolve => {
      const ed = this.editor;
      const body = document.createElement('div');
      body.innerHTML = `<p>Selecciona el tipo de nodo raíz de la escena:</p>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px">
          ${[['Node3D', 'Escena 3D'], ['Node2D', 'Escena 2D'], ['Control', 'Interfaz UI'], ['Node', 'Nodo genérico']].map(([t, d]) =>
            `<button class="btn" data-root="${t}" style="padding:14px;display:flex;flex-direction:column;gap:6px"><b>${t}</b><span style="color:var(--dim);font-size:10px">${d}</span></button>`).join('')}
        </div>`;
      const ref = ed.dialogs.open({ title: 'Tipo de escena', size: 'small', body, footer: [{ label: 'Cancelar', action: () => resolve(null) }], onClose: () => resolve(null) });
      body.querySelectorAll('[data-root]').forEach(b => b.addEventListener('click', () => { resolve(b.dataset.root); ed.dialogs.close(); }));
    });
  }

  async createFolder() {
    const ed = this.editor;
    const name = await ed.dialogs.prompt('Nueva carpeta', 'Nombre de la carpeta', 'nueva_carpeta');
    if (!name) return;
    const dir = this.__targetDir();
    ed.fs.mkdir('res://' + (dir ? dir + '/' : '') + name);
    this.refresh();
    ed.toast('Carpeta creada', 'ok');
  }

  importFiles() {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = '.png,.jpg,.jpeg,.svg,.webp,.wav,.mp3,.ogg,.glb,.gltf,.obj,.gd,.tscn,.tres,.json,.txt';
    input.addEventListener('change', async () => {
      const ed = this.editor;
      const dir = this.__targetDir();
      for (const file of input.files) {
        const path = 'res://' + (dir ? dir + '/' : '') + file.name;
        if (['png', 'jpg', 'jpeg', 'svg', 'webp', 'wav', 'mp3', 'ogg', 'glb', 'gltf', 'obj'].includes(file.name.split('.').pop().toLowerCase())) {
          const reader = new FileReader();
          const data = await new Promise(r => { reader.onload = () => r(reader.result); reader.readAsDataURL(file); });
          ed.fs.write_file(path, data);
        } else {
          ed.fs.write_file(path, await file.text());
        }
        ed.toast(`Importado: ${file.name}`, 'ok');
      }
      this.refresh();
    });
    input.click();
  }

  __contextMenu(x, y, entry) {
    const ed = this.editor;
    const items = [];
    if (entry.dir) {
      items.push({ label: 'Nueva escena aquí…', action: () => { this.selected = entry.path; this.createFile('scene'); } });
      items.push({ label: 'Nuevo script aquí…', action: () => { this.selected = entry.path; this.createFile('script'); } });
      items.push({ sep: true });
    } else {
      items.push({ label: 'Abrir', action: () => this.open(entry.path) });
      if (entry.path.endsWith('.tscn')) items.push({ label: 'Abrir como escena', action: () => ed.openScene(entry.path) });
      items.push({ sep: true });
    }
    items.push({ label: 'Renombrar…', action: () => this.__rename(entry) });
    items.push({ label: 'Duplicar', action: () => this.__duplicate(entry) });
    items.push({ label: 'Eliminar', danger: true, action: () => this.__delete(entry) });
    items.push({ sep: true });
    items.push({ label: 'Copiar ruta', action: () => { navigator.clipboard?.writeText(entry.path); ed.toast('Ruta copiada'); } });
    items.push({ label: 'Mostrar en el explorador', action: () => this.open(entry.path, entry.dir) });
    showMenu(x, y, items);
  }

  async __rename(entry) {
    const ed = this.editor;
    const name = await ed.dialogs.prompt('Renombrar', 'Nuevo nombre', entry.name);
    if (!name || name === entry.name) return;
    const dir = entry.path.replace(/\/?[^/]+$/, '');
    ed.fs.rename(entry.path, dir + '/' + name);
    this.refresh();
    ed.toast('Renombrado', 'ok');
  }

  __duplicate(entry) {
    const ed = this.editor;
    const dir = entry.path.replace(/\/?[^/]+$/, '');
    const dot = entry.name.lastIndexOf('.');
    const base = dot > 0 ? entry.name.slice(0, dot) : entry.name;
    const ext = dot > 0 ? entry.name.slice(dot) : '';
    let name = base + '_copia' + ext, i = 2;
    while (ed.fs.exists(dir + '/' + name)) name = base + '_copia' + (i++) + ext;
    ed.fs.duplicate(entry.path, dir + '/' + name);
    this.refresh();
  }

  async __delete(entry) {
    const ed = this.editor;
    const ok = await ed.dialogs.confirm('Eliminar', `¿Eliminar <b>${entry.name}</b>? Esta acción no se puede deshacer.`, 'Eliminar', true);
    if (!ok) return;
    ed.fs.remove(entry.path);
    this.refresh();
    ed.toast('Eliminado', 'ok');
  }

  openSceneDialog() {
    const ed = this.editor;
    const scenes = ed.fs.list_recursive('').filter(e => !e.dir && e.path.endsWith('.tscn'));
    const body = document.createElement('div');
    body.innerHTML = `<div class="form-row"><label>Escena</label><select id="open-scene-select">${scenes.map(s => `<option value="${s.path}">${s.path}</option>`).join('')}</select></div>`;
    if (!scenes.length) body.innerHTML = '<p>No hay escenas en el proyecto.</p>';
    ed.dialogs.open({
      title: 'Abrir escena',
      size: 'small',
      body,
      footer: [
        { label: 'Cancelar' },
        { label: 'Abrir', class: 'primary', action: () => { const v = body.querySelector('#open-scene-select')?.value; if (v) ed.openScene(v); } },
      ],
    });
  }

  instanceScene() {
    const ed = this.editor;
    const scenes = ed.fs.list_recursive('').filter(e => !e.dir && e.path.endsWith('.tscn') && e.path !== ed.currentScenePath);
    if (!scenes.length) { ed.toast('No hay otras escenas para instanciar', 'warn'); return; }
    const body = document.createElement('div');
    body.innerHTML = `<div class="form-row"><label>Escena</label><select id="inst-scene">${scenes.map(s => `<option value="${s.path}">${s.path}</option>`).join('')}</select></div>`;
    ed.dialogs.open({
      title: 'Instanciar escena',
      size: 'small',
      body,
      footer: [
        { label: 'Cancelar' },
        {
          label: 'Instanciar', class: 'primary', action: () => {
            const path = body.querySelector('#inst-scene')?.value;
            if (!path) return;
            try {
              const inst = ed.sceneIO.load(path);
              const parent = ed.selection || ed.sceneRoot;
              inst.name = ed.__uniqueName(parent, inst.name);
              parent.add_child(inst);
              inst.__owner = ed.sceneRoot;
              ed.snapshot();
              ed.setSelection(inst);
              ed.markDirty();
              ed.toast('Escena instanciada', 'ok');
            } catch (e) { ed.output.error('No se pudo instanciar: ' + e.message); }
          },
        },
      ],
    });
  }
}
