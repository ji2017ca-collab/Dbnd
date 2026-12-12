/**
 * editor.js — Controlador principal del editor Godot 4 Web.
 * Gestiona escenas, selección, ejecución, deshacer, docks y atajos.
 */
import { ClassDB } from '../core/class_db.js';
import { Node, Node2D, Node3D, CanvasItem } from '../core/node.js';
import { SceneTree } from '../core/scene_tree.js';
import { Input, InputEventKey, InputMap } from '../core/input.js';
import { ProjectSettings, Engine } from '../core/engine.js';
import { Vector2, Vector3, Color, Variant } from '../core/variant.js';
import { projectStore, openProject } from '../platform/fs.js';
import { SceneIO } from './scene_io.js';
import { OutputPanel } from './output.js';
import { Dialogs } from './dialogs.js';
import { icon, iconForClass } from './icons.js';
import { ProjectManager } from './project_manager.js';
import { SceneTreeDock } from './scene_tree_dock.js';
import { FileSystemDock } from './filesystem_dock.js';
import { Inspector } from './inspector.js';
import { ScriptEditor } from './script_editor.js';
import { ViewportManager } from './viewport_manager.js';

const $ = id => document.getElementById(id);

export class Editor {
  constructor(tree) {
    this.tree = tree;
    this.project = null;
    this.fs = null;
    this.projectSettings = {};
    this.sceneIO = new SceneIO(this);
    this.output = new OutputPanel(this);
    this.dialogs = new Dialogs(this);
    this.projectManager = new ProjectManager(this);
    this.sceneTreeDock = new SceneTreeDock(this);
    this.filesDock = new FileSystemDock(this);
    this.inspector = new Inspector(this);
    this.scriptEditor = new ScriptEditor(this);
    this.viewports = new ViewportManager(this);

    this.mode = '3d';
    this.sceneRoot = null;
    this.currentScenePath = '';
    this.scenes = new Map();
    this.selection = null;
    this.selected = new Set();
    this.expanded = new Set();
    this.undoStack = [];
    this.redoStack = [];
    this.clipboard = null;
    this.playing = false;
    this.paused = false;
    this.gameTree = null;
    this.gameRoot = null;
    this.gameMode = '3d';
    this.gameTime = 0;
    this.__lastSnapshot = null;
    this.__dirty = false;
    this.__booted = false;
    this.__toastTimer = null;
  }

  // ═══════════════════════════════════════════════════════
  // INICIALIZACIÓN
  // ═══════════════════════════════════════════════════════
  async init() {
    this.__bindMenus();
    this.__bindMainScreens();
    this.__bindDocks();
    this.__bindMobileLayout();
    this.__bindPlay();
    this.__bindResizers();
    this.__bindShortcuts();
    this.__bindToolbars();
    this.__bindStatus();
    this.viewports.init();
    await this.projectManager.init();
    this.__booted = true;

    const active = projectStore.get_active();
    const project = active ? projectStore.get(active) : null;
    if (project) {
      try { this.openProject(project, true); }
      catch (e) {
        this.output.error('No se pudo abrir el último proyecto: ' + e.message, e.stack);
        projectStore.clear_active();
      }
    }
    window.addEventListener('resize', () => this.viewports.resize());
    document.addEventListener('keydown', (e) => this.__globalKey(e), true);
    window.addEventListener('beforeunload', (e) => {
      if (this.__dirty) { e.preventDefault(); e.returnValue = ''; }
    });
  }

  hasProject() { return !!this.project; }

  showProjectManager() {
    $('project-manager')?.classList.remove('hidden');
    $('editor')?.classList.add('hidden');
    this.projectManager.render();
  }

  showEditor() {
    $('project-manager')?.classList.add('hidden');
    $('editor')?.classList.remove('hidden');
    this.viewports.resize();
    this.viewports.render(0);
    setTimeout(() => this.viewports.resize(), 60);
  }

  // ═══════════════════════════════════════════════════════
  // PROYECTO
  // ═══════════════════════════════════════════════════════
  openProject(project, fromBoot = false) {
    this.stop(true);
    this.project = project;
    projectStore.touch(project.id);
    projectStore.set_active(project.id);
    this.fs = openProject(project);
    globalThis.__fs = this.fs;
    this.projectSettings = this.__parseProjectSettings(this.fs.read_text('project.godot'));
    this.__applyProjectSettings();
    this.__loadInputMap(this.fs.read_text('project.godot'));

    document.title = `${project.name} — Godot 4 Web`;
    this.scenes.clear();
    this.undoStack = [];
    this.redoStack = [];
    this.selected.clear();
    this.selection = null;
    this.__dirty = false;

    const mainPath = this.projectSettings['application/run/main_scene'] || 'res://main.tscn';
    const fallback = this.fs.exists(mainPath) ? mainPath : (this.fs.exists('res://scenes/main.tscn') ? 'res://scenes/main.tscn' : (this.fs.exists('res://main.tscn') ? 'res://main.tscn' : null));
    if (fallback) {
      try { this.openScene(fallback, false); }
      catch (e) {
        this.output.error('Error cargando la escena principal: ' + e.message, e.stack);
        this.newScene('Node3D', false);
      }
    } else {
      this.newScene('Node3D', false);
    }
    this.mode = this.__sceneMode(this.sceneRoot);
    this.filesDock.refresh();
    this.sceneTreeDock.refresh();
    this.inspector.refresh();
    this.scriptEditor.refresh();
    this.updateStatus();
    this.output.sys(`Proyecto abierto: ${project.name}`);
    this.output.sys(`Motor: Godot 4.4 Web · ${ClassDB.get_class_list().length} clases registradas`);
    if (!fromBoot) this.showEditor();
    this.viewports.setMode(this.mode);
    this.setScreen(this.mode);
  }

  closeProject() {
    this.stop(true);
    projectStore.clear_active();
    this.project = null;
    this.fs = null;
    this.sceneRoot = null;
    this.scenes.clear();
    document.title = 'Godot 4 Web — Editor';
    this.showProjectManager();
  }

  __parseProjectSettings(text) {
    const out = {};
    let section = '';
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith(';') || line.startsWith('#')) continue;
      if (line.startsWith('[') && line.endsWith(']')) { section = line.slice(1, -1); continue; }
      const eq = line.indexOf('=');
      if (eq < 0) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      out[section ? section + '/' + key : key] = this.__parseIniValue(val);
    }
    return out;
  }

  __parseIniValue(raw) {
    if (raw.startsWith('"') && raw.endsWith('"')) return raw.slice(1, -1).replace(/\\"/g, '"');
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    if (/^-?\d+$/.test(raw)) return parseInt(raw, 10);
    if (/^-?\d*\.\d+$/.test(raw)) return parseFloat(raw);
    let m;
    if ((m = raw.match(/^Color\(([^)]+)\)$/))) return new Color(...m[1].split(',').map(Number));
    if ((m = raw.match(/^Vector2\(([^)]+)\)$/))) return new Vector2(...m[1].split(',').map(Number));
    if ((m = raw.match(/^Vector3\(([^)]+)\)$/))) return new Vector3(...m[1].split(',').map(Number));
    if ((m = raw.match(/^PackedStringArray\((.*)\)$/))) return Array.from(m[1].matchAll(/"([^"]*)"/g)).map(x => x[1]);
    if (raw.startsWith('{')) {
      try {
        const events = Array.from(raw.matchAll(/"physical_keycode":(\d+)/g)).map(x => parseInt(x[1]));
        return { deadzone: 0.2, keys: events };
      } catch (e) { return {}; }
    }
    return raw;
  }

  __applyProjectSettings() {
    for (const [k, v] of Object.entries(this.projectSettings)) {
      try { ProjectSettings.settings.set(k, v); } catch (e) {}
    }
    const w = this.projectSettings['display/window/size/viewport_width'] || 1152;
    const h = this.projectSettings['display/window/size/viewport_height'] || 648;
    this.viewportSize = { width: w, height: h };
    Engine.set_physics_ticks_per_second(this.projectSettings['physics/common/physics_ticks_per_second'] || 60);
  }

  __loadInputMap(text) {
    const im = new InputMap();
    const section = text.split(/^\[input\]$/m)[1];
    if (section) {
      const body = section.split(/^\[/m)[0];
      const re = /^([a-zA-Z_][\w]*)=\{([\s\S]*?)^\}/gm;
      let m;
      while ((m = re.exec(body))) {
        const action = m[1];
        const keys = Array.from(m[2].matchAll(/"physical_keycode":(\d+)/g)).map(x => parseInt(x[1]));
        im.add_action(action);
        for (const code of keys) {
          const ev = new InputEventKey();
          ev.physical_keycode = code;
          ev.keycode = code;
          im.action_add_event(action, ev);
        }
      }
    }
    const defaults = {
      ui_accept: [4194309, 32], ui_cancel: [4194305], ui_left: [4194319, 65], ui_right: [4194321, 68],
      ui_up: [4194320, 87], ui_down: [4194322, 83],
      move_left: [65], move_right: [68], move_up: [87], move_down: [83], move_forward: [87], move_back: [83], jump: [32],
    };
    for (const [action, keys] of Object.entries(defaults)) {
      if (!im.has_action(action)) im.add_action(action);
      if (im.action_get_events(action).length === 0) {
        for (const code of keys) {
          const ev = new InputEventKey();
          ev.physical_keycode = code; ev.keycode = code;
          im.action_add_event(action, ev);
        }
      }
    }
    Input.input_map = im;
  }

  saveProjectSettings(updates) {
    if (!this.fs) return;
    const text = this.fs.read_text('project.godot');
    let lines = text.split(/\r?\n/);
    const sectionFor = key => key.split('/')[0];
    for (const [key, value] of Object.entries(updates)) {
      const sec = sectionFor(key);
      const short = key.slice(sec.length + 1);
      const val = typeof value === 'boolean' ? (value ? 'true' : 'false') : (typeof value === 'number' ? String(value) : `"${String(value).replace(/"/g, '\\"')}"`);
      const secIdx = lines.findIndex(l => l.trim() === `[${sec}]`);
      if (secIdx < 0) {
        lines.push('', `[${sec}]`, '', `${short}=${val}`);
        continue;
      }
      let end = lines.length;
      for (let i = secIdx + 1; i < lines.length; i++) if (lines[i].startsWith('[')) { end = i; break; }
      const idx = lines.findIndex((l, i) => i > secIdx && i < end && l.trim().startsWith(short + '='));
      if (idx >= 0) lines[idx] = `${short}=${val}`;
      else lines.splice(end, 0, '', `${short}=${val}`);
    }
    this.fs.write_file('project.godot', lines.join('\n'));
    this.projectSettings = this.__parseProjectSettings(this.fs.read_text('project.godot'));
    this.__applyProjectSettings();
    this.__loadInputMap(this.fs.read_text('project.godot'));
    this.toast('Configuración guardada', 'ok');
    this.output.sys('Configuración del proyecto actualizada.');
  }

  // ═══════════════════════════════════════════════════════
  // ESCENAS
  // ═══════════════════════════════════════════════════════
  __sceneMode(root) {
    if (!root) return '3d';
    if (root instanceof Node3D || root.find_child('*', true)?.constructor?.__class === 'Node3D') return '3d';
    if (root instanceof Node2D) return '2d';
    const has3d = this.__walk(root, n => n instanceof Node3D);
    if (has3d) return '3d';
    const has2d = this.__walk(root, n => n instanceof Node2D);
    if (has2d) return '2d';
    return '3d';
  }

  __walk(node, fn) {
    if (!node) return false;
    if (fn(node)) return true;
    for (const c of node.get_children()) if (this.__walk(c, fn)) return true;
    return false;
  }

  newScene(type = 'Node3D', ask = true) {
    const root = this.__makeNode(type);
    if (!root) return;
    root.name = type === 'Node3D' ? 'Main' : type === 'Node2D' ? 'Main' : 'Main';
    root.__owner = root;
    this.__setScene(root, '');
    this.__dirty = true;
    this.updateSceneTabs();
    this.viewports.setMode(this.__sceneMode(root));
    this.toast('Nueva escena creada');
    this.output.sys('Nueva escena: ' + type);
  }

  __makeNode(type) {
    const cls = ClassDB.get_class(type);
    if (!cls) { this.toast(`Clase no disponible: ${type}`, 'err'); return null; }
    try { return new cls(); } catch (e) { this.output.error(e.message, e.stack); return null; }
  }

  __setScene(root, path) {
    this.sceneRoot = root;
    this.currentScenePath = path || '';
    this.selected.clear();
    this.selection = null;
    this.expanded.clear();
    this.expanded.add(root);
    this.viewports.setRoot(root);
    this.sceneTreeDock.refresh();
    this.inspector.refresh();
    this.updateSceneTabs();
    this.updateStatus();
    const mode = this.__sceneMode(root);
    this.viewports.setMode(mode);
    // Al abrir una escena, muestra su vista (2D o 3D) y sincroniza la pestaña.
    if (!this.playing && this.mode !== 'game' && this.mode !== mode) this.setScreen(mode);
    // Encuadra la escena completa la primera vez que se abre.
    if (mode === '3d') {
      setTimeout(() => { try { this.viewports.renderer3d?.focus_on?.(null, 0.5, [0.12, 0.5, 1]); } catch (e) {} }, 60);
    }
    if (mode === '2d') {
      setTimeout(() => { try { this.viewports.resize(); this.viewports.renderer2d?.focus_on?.(root); } catch (e) {} }, 60);
    }
  }

  openScene(path, switchTab = true) {
    if (!path) return;
    if (this.scenes.has(path)) {
      const s = this.scenes.get(path);
      this.__setScene(s.root, path);
      this.viewports.setMode(this.__sceneMode(s.root));
      return;
    }
    this.viewports.showLoading(true);
    try {
      const root = this.sceneIO.load(path);
      this.scenes.set(path, { root, dirty: false });
      this.__setScene(root, path);
      this.output.sys(`Escena abierta: ${path}`);
      this.viewports.setMode(this.__sceneMode(root));
    } finally {
      this.viewports.showLoading(false);
    }
  }

  closeScene(path) {
    if (!this.scenes.has(path)) return;
    this.scenes.delete(path);
    if (path === this.currentScenePath) {
      const next = Array.from(this.scenes.keys()).pop();
      if (next) this.openScene(next);
      else this.newScene('Node3D', false);
    }
    this.updateSceneTabs();
  }

  updateSceneTabs() {
    const el = $('scene-tabs');
    if (!el) return;
    el.innerHTML = '';
    const entries = Array.from(this.scenes.entries());
    if (this.currentScenePath && !this.scenes.has(this.currentScenePath)) {
      entries.push([this.currentScenePath, { root: this.sceneRoot, dirty: true }]);
    }
    for (const [path, s] of entries) {
      const tab = document.createElement('div');
      tab.className = 'scene-tab' + (path === this.currentScenePath ? ' active' : '');
      const name = path.split('/').pop() || 'sin-título.tscn';
      tab.innerHTML = `${icon('scene', 'tab-icon')}<span>${name}</span>${s.dirty ? '<span class="tab-dot"></span>' : ''}<span class="tab-x">×</span>`;
      tab.addEventListener('click', (e) => {
        if (e.target.classList.contains('tab-x')) { this.closeScene(path); return; }
        this.openScene(path);
      });
      el.appendChild(tab);
    }
  }

  markDirty() {
    this.__dirty = true;
    if (this.currentScenePath && this.scenes.has(this.currentScenePath)) this.scenes.get(this.currentScenePath).dirty = true;
    this.updateSceneTabs();
  }

  saveScene(saveAs = false) {
    if (!this.sceneRoot) return;
    let path = this.currentScenePath;
    if (!path || saveAs) {
      const suggested = path || 'res://scenes/nueva_escena.tscn';
      this.dialogs.prompt('Guardar escena', 'Ruta del archivo', suggested, 'res://scenes/escena.tscn').then(p => {
        if (!p) return;
        if (!p.startsWith('res://')) p = 'res://' + p;
        if (!p.endsWith('.tscn')) p += '.tscn';
        this.__writeScene(p);
      });
      return;
    }
    this.__writeScene(path);
  }

  __writeScene(path) {
    try {
      const text = this.sceneIO.save(this.sceneRoot, path);
      this.fs.write_file(path, text);
      this.sceneRoot.scene_file_path = path;
      this.currentScenePath = path;
      if (!this.scenes.has(path)) this.scenes.set(path, { root: this.sceneRoot, dirty: false });
      else this.scenes.set(path, { root: this.sceneRoot, dirty: false });
      this.__dirty = false;
      this.updateSceneTabs();
      this.filesDock.refresh();
      this.toast('Escena guardada: ' + path.split('/').pop(), 'ok');
      this.output.sys('Guardado: ' + path);
    } catch (e) {
      this.output.error('Error guardando escena: ' + e.message, e.stack);
      this.toast('No se pudo guardar la escena', 'err');
    }
  }

  reloadScene() {
    if (!this.currentScenePath) return;
    try {
      const root = this.sceneIO.load(this.currentScenePath);
      this.scenes.set(this.currentScenePath, { root, dirty: false });
      this.__setScene(root, this.currentScenePath);
      this.toast('Escena recargada', 'ok');
    } catch (e) { this.output.error(e.message, e.stack); }
  }

  // ═══════════════════════════════════════════════════════
  // OPERACIONES DE NODOS
  // ═══════════════════════════════════════════════════════
  async addNodeDialog(parent = null) {
    const cls = await this.dialogs.createNode('Node3D');
    if (cls) this.addNode(cls, parent);
  }

  addNode(type, parent = null) {
    if (!this.sceneRoot) return null;
    const node = this.__makeNode(type);
    if (!node) return null;
    parent = parent || this.selection || this.sceneRoot;
    if (!(parent instanceof Node)) parent = this.sceneRoot;
    node.name = this.__uniqueName(parent, type.replace(/([a-z])([A-Z])/g, '$1 $2').split(' ').pop() || type);
    parent.add_child(node);
    node.__owner = this.sceneRoot;
    this.snapshot();
    this.setSelection(node);
    this.sceneTreeDock.refresh();
    this.markDirty();
    this.toast(`${type} añadido a ${parent.name}`, 'ok');
    return node;
  }

  __uniqueName(parent, base) {
    let name = base, i = 2;
    while (parent.get_children().some(c => c.name === name)) name = base + i++;
    return name;
  }

  deleteSelected() {
    if (!this.selected.size) return;
    const nodes = Array.from(this.selected).filter(n => n !== this.sceneRoot);
    if (!nodes.length) return;
    for (const n of nodes) if (n.get_parent()) n.get_parent().remove_child(n);
    this.selected.clear();
    this.selection = null;
    this.snapshot();
    this.sceneTreeDock.refresh();
    this.inspector.refresh();
    this.markDirty();
    this.viewports.detachGizmo();
    this.toast('Nodo(s) eliminado(s)');
  }

  duplicateSelected() {
    if (!this.selection || this.selection === this.sceneRoot) return;
    const copy = this.selection.__duplicate_node(this.selection, true);
    const parent = this.selection.get_parent();
    copy.name = this.__uniqueName(parent, this.selection.name);
    parent.add_child(copy);
    copy.__owner = this.sceneRoot;
    this.snapshot();
    this.setSelection(copy);
    this.markDirty();
    this.toast('Nodo duplicado', 'ok');
  }

  moveSelected(dir) {
    const n = this.selection;
    if (!n || !n.get_parent()) return;
    const p = n.get_parent();
    const idx = p.get_children().indexOf(n);
    p.move_child(n, idx + dir);
    this.snapshot();
    this.sceneTreeDock.refresh();
    this.markDirty();
  }

  reparentNode(node, newParent) {
    if (!node || !newParent || node === newParent || node.is_ancestor_of(newParent)) return;
    const gt = node instanceof Node3D ? node.get_global_transform() : null;
    const gt2 = node instanceof Node2D ? node.get_global_transform() : null;
    const oldParent = node.get_parent();
    if (oldParent) oldParent.remove_child(node);
    newParent.add_child(node);
    if (gt) node.set_global_transform(gt);
    if (gt2) node.set_global_transform(gt2);
    this.snapshot();
    this.sceneTreeDock.refresh();
    this.markDirty();
  }

  renameNode(node, name) {
    if (!node || !name) return;
    const parent = node.get_parent();
    if (parent && parent.get_children().some(c => c !== node && c.name === name)) { this.toast('Ya existe un nodo con ese nombre', 'warn'); return; }
    node.name = name;
    this.snapshot();
    this.sceneTreeDock.refresh();
    this.markDirty();
  }

  setSelection(node, additive = false) {
    if (!additive) this.selected.clear();
    if (node) {
      this.selected.add(node);
      this.selection = node;
      this.__expandTo(node);
    } else {
      this.selection = null;
    }
    this.sceneTreeDock.refresh();
    this.inspector.refresh();
    this.updateStatus();
    if (node) this.viewports.attachGizmo(node);
    else this.viewports.detachGizmo();
  }

  __expandTo(node) {
    let p = node.get_parent();
    while (p) { this.expanded.add(p); p = p.get_parent(); }
  }

  setProperty(node, name, value, snapshot = true) {
    if (!node) return;
    try {
      node.set(name, value);
      if (snapshot) this.snapshot();
      this.markDirty();
      this.inspector.refresh();
      this.viewports.onNodeChanged(node);
      this.sceneTreeDock.refresh();
    } catch (e) {
      this.output.error(`No se pudo asignar "${name}": ${e.message}`);
    }
  }

  // ═══════════════════════════════════════════════════════
  // DESHACER
  // ═══════════════════════════════════════════════════════
  snapshot() {
    if (!this.sceneRoot) return;
    try {
      const text = this.sceneIO.save(this.sceneRoot, this.currentScenePath || 'res://untitled.tscn');
      if (text === this.__lastSnapshot) return;
      this.__lastSnapshot = text;
      this.undoStack.push({ text, path: this.currentScenePath, selection: this.selection });
      if (this.undoStack.length > 60) this.undoStack.shift();
      this.redoStack = [];
      this.updateStatus();
    } catch (e) { /* escena aún no serializable */ }
  }

  undo() {
    if (this.undoStack.length < 2) { this.toast('No hay cambios que deshacer'); return; }
    const current = this.undoStack.pop();
    this.redoStack.push(current);
    const prev = this.undoStack[this.undoStack.length - 1];
    this.__restoreSnapshot(prev);
    this.toast('Deshecho');
  }

  redo() {
    if (!this.redoStack.length) return;
    const next = this.redoStack.pop();
    this.undoStack.push(next);
    this.__restoreSnapshot(next);
    this.toast('Rehecho');
  }

  __restoreSnapshot(snap) {
    try {
      const doc = this.sceneIO.parse(snap.text, snap.path);
      const root = this.sceneIO.build(doc, snap.path);
      this.scenes.set(snap.path, { root, dirty: true });
      this.__setScene(root, snap.path);
      this.__lastSnapshot = snap.text;
      this.markDirty();
    } catch (e) { this.output.error('Error restaurando estado: ' + e.message); }
  }

  // ═══════════════════════════════════════════════════════
  // EJECUCIÓN
  // ═══════════════════════════════════════════════════════
  play(sceneOnly = false) {
    if (!this.sceneRoot) return;
    this.stop(true);
    const path = this.currentScenePath;
    try {
      if (path) this.__writeScene(path);
      let root;
      if (path) root = this.sceneIO.load(path);
      else root = this.sceneRoot.__duplicate_node(this.sceneRoot, true);
      root.scene_file_path = path || '';
      this.gameTree = new SceneTree();
      this.gameRoot = root;
      this.gameMode = this.__sceneMode(root);
      globalThis.__tree = this.gameTree;
      this.gameTree.root.add_child(root);
      root.__owner = root;
      this.playing = true;
      this.paused = false;
      this.gameTime = 0;
      this.viewports.startGame(this.gameTree, root, this.gameMode);
      this.setScreen('game');
      $('btn-run-project')?.classList.add('running');
      $('btn-pause')?.classList.remove('hidden');
      $('btn-stop')?.classList.remove('hidden');
      $('btn-pause').textContent = '❚❚';
      this.output.sys(`▶ Ejecutando ${sceneOnly ? 'escena' : 'proyecto'}: ${path || 'escena sin guardar'}`);
      this.updateGameBadge();
    } catch (e) {
      this.output.error('No se pudo ejecutar: ' + e.message, e.stack);
      this.toast('Error al ejecutar la escena', 'err');
      this.playing = false;
      globalThis.__tree = this.tree;
    }
  }

  pause() {
    if (!this.playing) return;
    this.paused = !this.paused;
    $('btn-pause')?.classList.toggle('paused', this.paused);
    $('btn-pause').textContent = this.paused ? '▶' : '❚❚';
    this.updateGameBadge();
    this.output.sys(this.paused ? '⏸ Juego en pausa' : '▶ Juego reanudado');
  }

  stop(silent = false) {
    if (!this.playing && !this.gameTree) return;
    this.playing = false;
    this.paused = false;
    try { this.gameTree?.root?.free(); } catch (e) {}
    this.gameTree = null;
    this.gameRoot = null;
    globalThis.__tree = this.tree;
    this.viewports.stopGame();
    $('btn-run-project')?.classList.remove('running');
    $('btn-pause')?.classList.add('hidden');
    $('btn-stop')?.classList.add('hidden');
    if (!silent) {
      this.setScreen(this.mode === '2d' ? '2d' : '3d');
      this.output.sys('■ Ejecución detenida');
    }
    this.updateGameBadge();
  }

  updateGameBadge() {
    const b = $('game-badge');
    if (!b) return;
    b.textContent = this.playing ? (this.paused ? 'PAUSADO' : 'EJECUTANDO') : 'DETENIDO';
    b.className = 'game-badge' + (this.playing ? (this.paused ? ' paused' : ' running') : '');
  }

  // ═══════════════════════════════════════════════════════
  // BUCLE
  // ═══════════════════════════════════════════════════════
  update(dt) {
    if (!this.__booted) return;
    if (this.playing && this.gameTree && !this.paused) {
      this.gameTime += dt;
      this.gameTree.process(dt);
      this.viewports.updateGame(dt);
      if (this.gameTree.get_quit_requested()) this.stop();
    }
    if (this.playing) {
      const stats = $('game-stats');
      if (stats) stats.textContent = `${Math.round(1 / Math.max(dt, 0.0001))} FPS · ${this.gameTime.toFixed(1)} s · ${this.gameTree?.get_node_count() ?? 0} nodos`;
    }
    if (this.mode !== 'game') this.viewports.render(dt);
    this.projectManager.tick?.(dt);
  }

  // ═══════════════════════════════════════════════════════
  // PANTALLAS Y DOCKS
  // ═══════════════════════════════════════════════════════
  setScreen(mode) {
    this.mode = mode;
    document.querySelectorAll('.ms-btn').forEach(b => b.classList.toggle('active', b.dataset.screen === mode));
    this.viewports.setMode(mode);
    if (mode === 'script') this.scriptEditor.refresh();
  }

  setBottomTab(name) {
    document.querySelectorAll('.bottom-tab').forEach(b => b.classList.toggle('active', b.dataset.bottom === name));
    document.querySelectorAll('.bottom-page').forEach(p => p.classList.toggle('hidden', p.id !== 'bottom-' + name));
    if (name === 'profiler') this.viewports.drawProfiler();
    if (name === 'monitor') this.renderMonitor();
    if (name === 'audio') this.renderAudio();
  }

  setDock(side, name) {
    const dock = side === 'left' ? $('left-dock') : $('right-dock');
    dock.querySelectorAll('.dock-tab').forEach(b => b.classList.toggle('active', b.dataset.dock === name));
    dock.querySelectorAll('.dock-page').forEach(p => p.classList.toggle('hidden', p.id !== 'dock-' + name));
  }

  updateStatus() {
    const count = this.sceneRoot ? this.__countNodes(this.sceneRoot) : 0;
    $('status-nodes').textContent = count + ' nodos';
    $('status-scene').textContent = this.currentScenePath || '(escena sin guardar)';
    $('scene-count').textContent = count;
    const nameEl = $('scene-path');
    if (nameEl) nameEl.textContent = this.currentScenePath || 'res://';
  }

  __countNodes(n) { let c = 1; for (const ch of n.get_children()) c += this.__countNodes(ch); return c; }

  getStats() {
    return { nodes: this.sceneRoot ? this.__countNodes(this.sceneRoot) : 0, scenes: this.scenes.size };
  }

  toast(message, type = '') {
    const layer = $('toast-layer');
    if (!layer) return;
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.textContent = message;
    layer.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; setTimeout(() => el.remove(), 320); }, 2600);
  }

  setStatusMessage(msg) {
    const el = $('status-message');
    if (el) el.textContent = msg;
  }

  renderMonitor() {
    const body = $('monitor-body');
    if (!body) return;
    const stats = this.viewports.getStats();
    const tree = this.gameTree || this.tree;
    const cards = [
      ['FPS', Math.round(tree.get_fps())],
      ['Nodos', tree.get_node_count()],
      ['Objetos 3D', stats.objects ?? 0],
      ['Triángulos', (stats.triangles ?? 0).toLocaleString('es')],
      ['Draw calls', stats.drawCalls ?? 0],
      ['Escenas abiertas', this.scenes.size],
      ['Memoria JS', ((performance.memory?.usedJSHeapSize || 0) / 1048576).toFixed(1) + ' MB'],
      ['Tiempo de juego', this.gameTime.toFixed(1) + ' s'],
    ];
    body.innerHTML = cards.map(([l, v]) => `<div class="monitor-card"><div class="m-label">${l}</div><div class="m-value">${v}</div></div>`).join('');
  }

  renderAudio() {
    const body = $('audio-body');
    if (!body) return;
    const buses = globalThis.AudioServer?.get_bus_list?.() || [{ name: 'Master', volume_db: 0, mute: false }];
    body.innerHTML = buses.map((b, i) => `<div class="audio-bus"><span style="width:90px">${b.name || 'Bus ' + i}</span><input type="range" min="-60" max="6" value="${b.volume_db ?? 0}" data-bus="${i}"><span style="width:52px;text-align:right">${(b.volume_db ?? 0).toFixed(1)} dB</span></div>`).join('');
    body.querySelectorAll('input[data-bus]').forEach(inp => inp.addEventListener('input', () => {
      globalThis.AudioServer?.set_bus_volume_db?.(parseInt(inp.dataset.bus), parseFloat(inp.value));
    }));
  }

  // ═══════════════════════════════════════════════════════
  // ENLACES DE INTERFAZ
  // ═══════════════════════════════════════════════════════
  __bindMenus() {
    document.querySelectorAll('#menubar .menu').forEach(menu => {
      menu.addEventListener('click', (e) => {
        e.stopPropagation();
        const open = menu.classList.contains('open');
        document.querySelectorAll('#menubar .menu').forEach(m => m.classList.remove('open'));
        if (!open) menu.classList.add('open');
      });
    });
    document.addEventListener('click', () => document.querySelectorAll('#menubar .menu').forEach(m => m.classList.remove('open')));
    document.querySelectorAll('[data-act]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        document.querySelectorAll('#menubar .menu').forEach(m => m.classList.remove('open'));
        this.action(btn.dataset.act);
      });
    });
  }

  action(act) {
    switch (act) {
      case 'scene-new': this.newScene('Node3D'); break;
      case 'scene-open': this.filesDock.openSceneDialog(); break;
      case 'scene-save': this.saveScene(false); break;
      case 'scene-save-as': this.saveScene(true); break;
      case 'scene-reload': this.reloadScene(); break;
      case 'project-run': case 'debug-run': this.play(false); break;
      case 'scene-run': this.play(true); break;
      case 'debug-pause': this.pause(); break;
      case 'debug-stop': this.stop(); break;
      case 'project-settings': this.dialogs.projectSettings(); break;
      case 'project-export': this.dialogs.exportProject(); break;
      case 'project-add-scene': this.filesDock.createFile('scene'); break;
      case 'project-add-script': this.filesDock.createFile('script'); break;
      case 'project-add-folder': this.filesDock.createFolder(); break;
      case 'project-import': this.filesDock.importFiles(); break;
      case 'project-reload': this.reloadScene(); break;
      case 'debug-visible-collisions': this.viewports.toggleCollisions(); break;
      case 'debug-visible-navigation': this.viewports.toggleNavigation(); break;
      case 'debug-clear': this.output.clear(); break;
      case 'editor-shortcuts': case 'help-shortcuts': this.dialogs.shortcuts(); break;
      case 'editor-fullscreen': this.toggleFullscreen(); break;
      case 'editor-reset-layout': this.resetLayout(); break;
      case 'editor-settings': this.dialogs.projectSettings(); break;
      case 'help-about': this.dialogs.about(); break;
      case 'help-docs': this.toast('Documentación: pulsa F1 sobre una propiedad', 'warn'); break;
      case 'help-console': this.setBottomTab('output'); break;
      case 'quit-editor': this.closeProject(); break;
      default: this.toast('Acción no implementada: ' + act, 'warn');
    }
  }

  __bindMainScreens() {
    document.querySelectorAll('.ms-btn').forEach(btn => btn.addEventListener('click', () => {
      const s = btn.dataset.screen;
      if (s === 'game') this.play(true);
      else this.setScreen(s);
    }));
  }

  __bindDocks() {
    document.querySelectorAll('#left-dock .dock-tab').forEach(b => b.addEventListener('click', () => this.setDock('left', b.dataset.dock)));
    document.querySelectorAll('#right-dock .dock-tab').forEach(b => b.addEventListener('click', () => this.setDock('right', b.dataset.dock)));
    document.querySelectorAll('.bottom-tab').forEach(b => b.addEventListener('click', () => this.setBottomTab(b.dataset.bottom)));
    $('bottom-clear')?.addEventListener('click', () => this.output.clear());
    $('bottom-close')?.addEventListener('click', () => $('bottom-panel')?.classList.toggle('collapsed'));
    $('dock-collapse-left')?.addEventListener('click', () => $('left-dock')?.classList.toggle('collapsed'));
    $('dock-collapse-right')?.addEventListener('click', () => $('right-dock')?.classList.toggle('collapsed'));
    $('center-max')?.addEventListener('click', () => {
      $('left-dock')?.classList.toggle('collapsed');
      $('right-dock')?.classList.toggle('collapsed');
      setTimeout(() => this.viewports.resize(), 50);
    });
    $('scene-add')?.addEventListener('click', () => this.addNodeDialog());
    $('scene-remove')?.addEventListener('click', () => this.deleteSelected());
    $('scene-move-up')?.addEventListener('click', () => this.moveSelected(-1));
    $('scene-move-down')?.addEventListener('click', () => this.moveSelected(1));
    $('scene-instance')?.addEventListener('click', () => this.filesDock.instanceScene());
    $('scene-filter')?.addEventListener('input', () => this.sceneTreeDock.refresh());
    $('fs-add')?.addEventListener('click', () => this.filesDock.showCreateMenu());
    $('fs-refresh')?.addEventListener('click', () => this.filesDock.refresh());
    $('fs-filter')?.addEventListener('input', () => this.filesDock.refresh());
  }

  __bindMobileLayout() {
    if (document.getElementById('mobile-toolbar')) return;
    const bar = document.createElement('nav');
    bar.id = 'mobile-toolbar';
    bar.setAttribute('aria-label', 'Navegación móvil');
    bar.innerHTML = `
      <button data-mobile="scene" aria-label="Árbol de escena"><span>◇</span><small>Escena</small></button>
      <button data-mobile="files" aria-label="Sistema de archivos"><span>▱</span><small>Archivos</small></button>
      <button data-mobile="inspector" aria-label="Inspector"><span>☷</span><small>Inspector</small></button>
      <button data-mobile="2d" aria-label="Vista 2D"><span>▦</span><small>2D</small></button>
      <button data-mobile="3d" aria-label="Vista 3D"><span>◇</span><small>3D</small></button>
      <button data-mobile="script" aria-label="Editor de script"><span>⌘</span><small>Script</small></button>
      <button data-mobile="output" aria-label="Salida"><span>≡</span><small>Salida</small></button>
      <button data-mobile="play" aria-label="Ejecutar proyecto"><span>▶</span><small>Ejecutar</small></button>`;
    document.getElementById('editor')?.appendChild(bar);
    const closePanels = () => {
      document.getElementById('left-dock')?.classList.remove('mobile-open');
      document.getElementById('right-dock')?.classList.remove('mobile-open');
      document.getElementById('bottom-panel')?.classList.add('collapsed');
    };
    bar.querySelectorAll('[data-mobile]').forEach(btn => btn.addEventListener('click', () => {
      const action = btn.dataset.mobile;
      if (action === 'scene' || action === 'files') {
        closePanels();
        this.setDock('left', action);
        document.getElementById('left-dock')?.classList.add('mobile-open');
      } else if (action === 'inspector') {
        closePanels();
        this.setDock('right', 'inspector');
        document.getElementById('right-dock')?.classList.add('mobile-open');
      } else if (action === 'output') {
        closePanels();
        this.setBottomTab('output');
        document.getElementById('bottom-panel')?.classList.remove('collapsed');
      } else if (action === 'play') {
        closePanels();
        this.play(false);
      } else {
        closePanels();
        this.setScreen(action);
      }
    }));
  }

  __bindPlay() {
    $('btn-run-project')?.addEventListener('click', () => this.play(false));
    $('btn-run-scene')?.addEventListener('click', () => this.play(true));
    $('btn-pause')?.addEventListener('click', () => this.pause());
    $('btn-stop')?.addEventListener('click', () => this.stop());
  }

  __bindResizers() {
    const makeResizer = (sel, side) => {
      const el = document.querySelector(sel);
      if (!el) return;
      const dock = side === 'left' ? $('left-dock') : $('right-dock');
      const key = `godot4web.dock.${side}.width`;
      const stored = Number(localStorage.getItem(key));
      if (Number.isFinite(stored) && stored >= 150 && stored <= 520) dock.style.width = `${stored}px`;
      el.title = `Arrastra para cambiar el ancho del panel ${side === 'left' ? 'izquierdo' : 'derecho'} · doble clic para restablecer`;
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        const startX = e.clientX;
        const startW = dock.getBoundingClientRect().width;
        el.setPointerCapture?.(e.pointerId);
        const move = (ev) => {
          const dx = ev.clientX - startX;
          const w = side === 'left' ? startW + dx : startW - dx;
          const center = $('center');
          const available = $('main-area')?.getBoundingClientRect().width || innerWidth;
          const other = side === 'left' ? ($('right-dock')?.getBoundingClientRect().width || 0) : ($('left-dock')?.getBoundingClientRect().width || 0);
          const max = Math.min(520, Math.max(150, available - other - 280));
          const next = Math.max(150, Math.min(max, w));
          dock.style.width = `${next}px`;
          localStorage.setItem(key, String(Math.round(next)));
          this.viewports.resize();
        };
        const up = () => { el.releasePointerCapture?.(e.pointerId); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
      });
      el.addEventListener('dblclick', () => {
        localStorage.removeItem(key);
        dock.style.width = '';
        this.viewports.resize();
      });
    };
    makeResizer('[data-resize="left"]', 'left');
    makeResizer('[data-resize="right"]', 'right');
  }

  __bindToolbars() {
    document.querySelectorAll('.vt-btn[data-tool]').forEach(b => b.addEventListener('click', () => this.viewports.setTool(b.dataset.tool)));
    document.querySelectorAll('.vt-btn[data-tool2d]').forEach(b => b.addEventListener('click', () => this.viewports.setTool(b.dataset.tool2d)));
    $('btn-snap')?.addEventListener('click', () => this.viewports.toggleSnap());
    $('btn-snap-2d')?.addEventListener('click', () => this.viewports.toggleSnap());
    $('btn-local-space')?.addEventListener('click', () => this.viewports.toggleSpace());
    $('btn-grid-3d')?.addEventListener('click', () => this.viewports.toggleGrid());
    $('btn-grid-2d')?.addEventListener('click', () => this.viewports.toggleGrid());
    $('btn-center-2d')?.addEventListener('click', () => this.viewports.focusSelection());
    $('btn-camera-preview')?.addEventListener('click', () => this.viewports.toggleCameraPreview());
    $('btn-view-persp')?.addEventListener('click', () => this.viewports.setView('persp'));
    $('btn-view-top')?.addEventListener('click', () => this.viewports.setView('top'));
    $('btn-view-front')?.addEventListener('click', () => this.viewports.setView('front'));
    $('btn-view-side')?.addEventListener('click', () => this.viewports.setView('side'));
    $('center-split')?.addEventListener('click', () => this.toast('Vista dividida: usa 2D/3D en las pestañas', 'warn'));
    $('inspector-back')?.addEventListener('click', () => this.inspector.back());
    $('inspector-search-btn')?.addEventListener('click', () => $('inspector-search-bar')?.classList.toggle('hidden'));
    $('inspector-filter')?.addEventListener('input', () => this.inspector.refresh());
    $('signals-filter')?.addEventListener('input', () => this.inspector.refreshSignals());
    $('signals-refresh')?.addEventListener('click', () => this.inspector.refreshSignals());
  }

  __bindStatus() {
    $('status-errors')?.addEventListener('click', () => { this.setBottomTab('debugger'); $('bottom-panel')?.classList.remove('collapsed'); });
    $('status-warnings')?.addEventListener('click', () => { this.setBottomTab('output'); $('bottom-panel')?.classList.remove('collapsed'); });
  }

  __bindShortcuts() {
    document.addEventListener('keydown', (e) => {
      const tag = (e.target.tagName || '').toLowerCase();
      const typing = tag === 'input' || tag === 'textarea' || e.target.isContentEditable;
      if (e.key === 'F11') { e.preventDefault(); this.toggleFullscreen(); return; }
      if (e.key === 'F5') { e.preventDefault(); this.play(false); return; }
      if (e.key === 'F6') { e.preventDefault(); this.play(true); return; }
      if (e.key === 'F7') { e.preventDefault(); this.pause(); return; }
      if (e.key === 'F8') { e.preventDefault(); this.stop(); return; }
      if (typing) return;
      if (e.ctrlKey || e.metaKey) {
        if (e.key.toLowerCase() === 's') { e.preventDefault(); this.saveScene(e.shiftKey); }
        else if (e.key.toLowerCase() === 'o') { e.preventDefault(); this.filesDock.openSceneDialog(); }
        else if (e.key.toLowerCase() === 'n') { e.preventDefault(); this.newScene('Node3D'); }
        else if (e.key.toLowerCase() === 'd') { e.preventDefault(); this.duplicateSelected(); }
        else if (e.key.toLowerCase() === 'z') { e.preventDefault(); this.undo(); }
        else if (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z')) { e.preventDefault(); this.redo(); }
        else if (e.key.toLowerCase() === 'a') { e.preventDefault(); this.addNodeDialog(); }
        else if (e.key === 'Tab') { e.preventDefault(); this.__cycleScene(); }
        return;
      }
      if (this.playing && this.mode === 'game') return;
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); this.deleteSelected(); }
      else if (e.key.toLowerCase() === 'w') this.viewports.setTool('move');
      else if (e.key.toLowerCase() === 'e') this.viewports.setTool('rotate');
      else if (e.key.toLowerCase() === 'r') this.viewports.setTool('scale');
      else if (e.key.toLowerCase() === 'q') this.viewports.setTool('select');
      else if (e.key.toLowerCase() === 'f') this.viewports.focusSelection();
      else if (e.key === 'F2') this.sceneTreeDock.startRename(this.selection);
      else if (e.key === 'F3') this.toast('Debug: ' + (this.viewports.debug = !this.viewports.debug ? 'ON' : 'OFF'));
    });
  }

  __cycleScene() {
    const paths = Array.from(this.scenes.keys());
    if (paths.length < 2) return;
    const idx = paths.indexOf(this.currentScenePath);
    this.openScene(paths[(idx + 1) % paths.length]);
  }

  toggleFullscreen() {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.();
    else document.exitFullscreen?.();
  }

  resetLayout() {
    const left = $('left-dock'), right = $('right-dock'), bottom = $('bottom-panel');
    if (left) { left.style.width = ''; left.classList.remove('collapsed'); }
    if (right) { right.style.width = ''; right.classList.remove('collapsed'); }
    if (bottom) bottom.style.height = '';
    this.setDock('left', 'scene');
    this.setDock('right', 'inspector');
    setTimeout(() => this.viewports.resize(), 40);
  }

  __globalKey(e) {
    // Atajos globales que deben funcionar incluso con el foco en un campo
    if (e.key === 'Escape' && this.playing) this.stop();
  }
}
