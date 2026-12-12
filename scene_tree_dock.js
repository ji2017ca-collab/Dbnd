/**
 * scene_tree_dock.js — Árbol de escena: expansión, selección múltiple,
 * renombrado en línea, visibilidad y arrastrar y soltar para reparentar.
 */
import { Node, Node3D, CanvasItem } from '../core/node.js';
import { icon, iconForClass } from './icons.js';

export class SceneTreeDock {
  constructor(editor) {
    this.editor = editor;
    this.el = document.getElementById('scene-tree');
    this.dragNode = null;
    this.renaming = null;
    this.el?.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  refresh() {
    if (!this.el) return;
    const root = this.editor.sceneRoot;
    this.el.innerHTML = '';
    if (!root) {
      this.el.innerHTML = '<div class="insp-empty"><span class="big">◈</span>No hay escena abierta</div>';
      return;
    }
    const filter = (document.getElementById('scene-filter')?.value || '').toLowerCase();
    const walk = (node, depth) => {
      const matches = !filter || node.name.toLowerCase().includes(filter) || (filter && this.__hasMatchingDescendant(node, filter));
      if (!matches) return;
      const row = this.__row(node, depth);
      this.el.appendChild(row);
      if (this.editor.expanded.has(node) || (filter && this.__hasMatchingDescendant(node, filter))) {
        for (const child of node.get_children()) walk(child, depth + 1);
      }
    };
    walk(root, 0);
  }

  __hasMatchingDescendant(node, filter) {
    for (const c of node.get_children()) {
      if (c.name.toLowerCase().includes(filter) || this.__hasMatchingDescendant(c, filter)) return true;
    }
    return false;
  }

  __row(node, depth) {
    const ed = this.editor;
    const row = document.createElement('div');
    const selected = ed.selected.has(node);
    row.className = 'tree-row' + (selected ? ' selected' : '') + (node.visible === false ? ' dim' : '');
    row.dataset.name = node.name;
    row.style.paddingLeft = (depth * 14 + 4) + 'px';
    const hasChildren = node.get_child_count() > 0;
    const expanded = ed.expanded.has(node);
    row.innerHTML = `
      <span class="twisty ${hasChildren ? '' : 'invisible'}">${expanded ? '▼' : '▶'}</span>
      <span class="row-icon">${icon(iconForClass(node.get_class()))}</span>
      <span class="row-name"></span>
      <span class="row-type">${node.get_class()}</span>
      ${node.__script ? '<span class="row-script" title="Tiene script">◈</span>' : ''}
      ${node.__unique_name_in_owner ? '<span class="row-lock" title="Nombre único">%</span>' : ''}
      <span class="row-eye ${node.visible === false ? 'off' : ''}" title="Visibilidad">${node.visible === false ? '◌' : '◉'}</span>`;
    row.querySelector('.row-name').textContent = node.name;

    row.addEventListener('click', (e) => {
      if (e.target.closest('.twisty')) {
        if (expanded) ed.expanded.delete(node); else ed.expanded.add(node);
        this.refresh();
        return;
      }
      if (e.target.closest('.row-eye')) {
        e.stopPropagation();
        node.visible = node.visible === false;
        this.refresh();
        ed.markDirty();
        ed.viewports.onNodeChanged(node);
        return;
      }
      ed.setSelection(node, e.ctrlKey || e.metaKey);
      this.editor.setStatusMessage(node.get_path().toString());
    });
    row.addEventListener('dblclick', (e) => {
      if (e.target.closest('.row-eye') || e.target.closest('.twisty')) return;
      if (node.scene_file_path && node.scene_file_path !== ed.currentScenePath) { ed.openScene(node.scene_file_path); return; }
      this.startRename(node);
    });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      ed.setSelection(node);
      this.__contextMenu(e.clientX, e.clientY, node);
    });
    // Arrastrar y soltar
    row.draggable = true;
    row.addEventListener('dragstart', (e) => {
      this.dragNode = node;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', node.name);
      row.style.opacity = '.5';
    });
    row.addEventListener('dragend', () => { row.style.opacity = ''; this.dragNode = null; document.querySelectorAll('.tree-drop-target').forEach(x => x.classList.remove('tree-drop-target')); });
    row.addEventListener('dragover', (e) => {
      if (!this.dragNode || this.dragNode === node) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      row.classList.add('tree-drop-target');
    });
    row.addEventListener('dragleave', () => row.classList.remove('tree-drop-target'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      row.classList.remove('tree-drop-target');
      if (this.dragNode && this.dragNode !== node) {
        ed.reparentNode(this.dragNode, node);
        ed.expanded.add(node);
        this.refresh();
      }
    });
    return row;
  }

  startRename(node) {
    if (!node || !this.el) return;
    const rows = this.el.querySelectorAll('.tree-row');
    let target = null;
    for (const r of rows) if (r.dataset.name === node.name) target = r;
    if (!target) return;
    const nameEl = target.querySelector('.row-name');
    const input = document.createElement('input');
    input.className = 'tree-rename-input';
    input.value = node.name;
    nameEl.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const commit = (ok) => {
      if (done) return;
      done = true;
      if (ok && input.value.trim() && input.value.trim() !== node.name) this.editor.renameNode(node, input.value.trim());
      else this.refresh();
    };
    input.addEventListener('blur', () => commit(true));
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') commit(true);
      else if (e.key === 'Escape') commit(false);
    });
  }

  __contextMenu(x, y, node) {
    const ed = this.editor;
    const items = [];
    items.push({ label: 'Añadir nodo hijo…', action: () => ed.addNodeDialog(node) });
    items.push({ label: 'Instanciar escena…', action: () => ed.filesDock.instanceScene() });
    items.push({ sep: true });
    if (node !== ed.sceneRoot) {
      items.push({ label: 'Renombrar (F2)', action: () => this.startRename(node) });
      items.push({ label: 'Duplicar (Ctrl+D)', action: () => ed.duplicateSelected() });
      items.push({ label: 'Eliminar (Supr)', action: () => ed.deleteSelected(), danger: true });
      items.push({ sep: true });
    }
    items.push({ label: 'Copiar nodo', action: () => { ed.clipboard = node; ed.toast('Nodo copiado'); } });
    if (ed.clipboard) items.push({ label: 'Pegar como hijo', action: () => this.__paste(ed.clipboard, node) });
    items.push({ sep: true });
    items.push({ label: 'Guardar como escena…', action: () => this.__saveBranch(node) });
    items.push({ label: 'Mover arriba', action: () => { ed.setSelection(node); ed.moveSelected(-1); } });
    items.push({ label: 'Mover abajo', action: () => { ed.setSelection(node); ed.moveSelected(1); } });
    items.push({ sep: true });
    items.push({ label: node.__unique_name_in_owner ? 'Quitar nombre único (%)' : 'Marcar nombre único (%)', action: () => { node.__unique_name_in_owner = !node.__unique_name_in_owner; ed.markDirty(); this.refresh(); } });
    items.push({ label: 'Expandir todo', action: () => { this.__expandAll(node); this.refresh(); } });
    showMenu(x, y, items);
  }

  __paste(src, parent) {
    const copy = src.__duplicate_node(src, true);
    copy.name = this.editor.__uniqueName(parent, src.name);
    parent.add_child(copy);
    copy.__owner = this.editor.sceneRoot;
    this.editor.snapshot();
    this.editor.setSelection(copy);
    this.editor.markDirty();
  }

  __saveBranch(node) {
    this.editor.dialogs.prompt('Guardar rama como escena', 'Ruta', `res://scenes/${node.name.toLowerCase()}.tscn`).then(path => {
      if (!path) return;
      if (!path.startsWith('res://')) path = 'res://' + path;
      if (!path.endsWith('.tscn')) path += '.tscn';
      try {
        this.editor.fs.write_file(path, this.editor.sceneIO.save(node, path));
        this.editor.filesDock.refresh();
        this.editor.toast('Rama guardada', 'ok');
      } catch (e) { this.editor.output.error(e.message); }
    });
  }

  __expandAll(node) {
    this.editor.expanded.add(node);
    for (const c of node.get_children()) this.__expandAll(c);
  }
}

export function showMenu(x, y, items) {
  const menu = document.getElementById('context-menu');
  if (!menu) return;
  menu.innerHTML = '';
  for (const it of items) {
    if (it.sep) { menu.appendChild(document.createElement('hr')); continue; }
    const b = document.createElement('button');
    b.textContent = it.label;
    if (it.danger) b.className = 'danger';
    b.addEventListener('click', () => { hideMenu(); it.action?.(); });
    menu.appendChild(b);
  }
  menu.classList.remove('hidden');
  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, window.innerWidth - rect.width - 8) + 'px';
  menu.style.top = Math.min(y, window.innerHeight - rect.height - 8) + 'px';
  setTimeout(() => {
    const close = (e) => { if (!menu.contains(e.target)) { hideMenu(); document.removeEventListener('mousedown', close); } };
    document.addEventListener('mousedown', close);
  }, 0);
}

export function hideMenu() {
  document.getElementById('context-menu')?.classList.add('hidden');
}
