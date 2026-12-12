/**
 * fs.js — Sistema de archivos virtual del editor (res:// y user://).
 * Persiste en localStorage. Expone la interfaz que consume ResourceLoader.
 */
import { DEFAULT_PROJECTS, TEMPLATES } from './default_projects.js';

const STORE_KEY = 'gd4web_projects_v2';
const ACTIVE_KEY = 'gd4web_active_project';

function normalize(path) {
  path = String(path || '').replace(/\\/g, '/');
  if (path.startsWith('res://')) path = path.slice(6);
  const parts = [];
  for (const p of path.split('/')) {
    if (!p || p === '.') continue;
    if (p === '..') parts.pop();
    else parts.push(p);
  }
  return parts.join('/');
}

function dirname(path) {
  const p = normalize(path).split('/');
  p.pop();
  return p.join('/');
}

function basename(path) {
  const p = normalize(path).split('/');
  return p[p.length - 1] || '';
}

export class VirtualFS {
  constructor(files = {}) {
    this.files = new Map();
    this.listeners = new Set();
    this.root = 'res://';
    for (const [k, v] of Object.entries(files)) this.files.set(normalize(k), v);
  }

  _emit(type, path) { for (const fn of this.listeners) { try { fn(type, path); } catch (e) {} } }
  on_change(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  exists(path) { return this.files.has(normalize(path)); }
  is_dir(path) {
    const p = normalize(path);
    if (!p) return true;
    for (const k of this.files.keys()) if (k.startsWith(p + '/')) return true;
    return false;
  }
  read_file(path) {
    const p = normalize(path);
    if (!this.files.has(p)) throw new Error(`Archivo no encontrado: res://${p}`);
    return this.files.get(p);
  }
  read_text(path) {
    const data = this.read_file(path);
    return typeof data === 'string' ? data : new TextDecoder().decode(data);
  }
  write_file(path, data) {
    const p = normalize(path);
    this.files.set(p, data);
    this._emit('write', p);
    return 0;
  }
  append_file(path, text) {
    const prev = this.exists(path) ? this.read_text(path) : '';
    this.write_file(path, prev + text);
  }
  mkdir(path) {
    const p = normalize(path);
    if (!this.exists(p + '/.keep')) this.files.set(p + '/.keep', '');
    this._emit('mkdir', p);
  }
  remove(path) {
    const p = normalize(path);
    if (this.files.delete(p)) { this._emit('remove', p); return true; }
    let found = false;
    for (const k of Array.from(this.files.keys())) {
      if (k.startsWith(p + '/')) { this.files.delete(k); found = true; }
    }
    if (found) this._emit('remove', p);
    return found;
  }
  rename(from, to) {
    const a = normalize(from), b = normalize(to);
    if (this.files.has(a)) {
      const data = this.files.get(a);
      this.files.delete(a);
      this.files.set(b, data);
      this._emit('rename', b);
      return true;
    }
    for (const k of Array.from(this.files.keys())) {
      if (k.startsWith(a + '/')) {
        const data = this.files.get(k);
        this.files.delete(k);
        this.files.set(b + k.slice(a.length), data);
      }
    }
    this._emit('rename', b);
    return true;
  }
  duplicate(from, to) {
    if (this.files.has(normalize(from))) {
      this.write_file(to, this.files.get(normalize(from)));
      return true;
    }
    for (const k of this.files.keys()) {
      if (k.startsWith(normalize(from) + '/')) this.write_file(normalize(to) + k.slice(normalize(from).length), this.files.get(k));
    }
    return true;
  }
  list(path = '') {
    const base = normalize(path);
    const seen = new Set();
    const out = [];
    for (const key of this.files.keys()) {
      if (key === '.keep') continue;
      const rel = base ? (key.startsWith(base + '/') ? key.slice(base.length + 1) : null) : key;
      if (rel === null) continue;
      const name = rel.split('/')[0];
      if (!name || name === '.keep') continue;
      const full = base ? base + '/' + name : name;
      const dir = rel.includes('/');
      if (seen.has(name)) continue;
      seen.add(name);
      out.push({ name, path: 'res://' + full, dir, size: dir ? 0 : String(this.files.get(full) ?? '').length });
    }
    out.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
    return out;
  }
  list_recursive(path = '') {
    const out = [];
    const walk = (p) => {
      for (const e of this.list(p)) {
        if (e.dir) { out.push(e); walk(normalize(e.path)); }
        else out.push(e);
      }
    };
    walk(path);
    return out;
  }
  count_files() { return Array.from(this.files.keys()).filter(k => !k.endsWith('.keep')).length; }
  toJSON() { return Object.fromEntries(this.files); }
  static fromJSON(obj) { return new VirtualFS(obj); }
}

// ── Almacén de proyectos ───────────────────────────────────
class ProjectStore {
  constructor() {
    this.projects = [];
    this.__loaded = false;
  }
  __load() {
    if (this.__loaded) return;
    this.__loaded = true;
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) this.projects = JSON.parse(raw);
    } catch (e) { this.projects = []; }
    if (!Array.isArray(this.projects) || this.projects.length === 0) {
      this.projects = DEFAULT_PROJECTS.map((p, i) => ({
        ...p,
        id: p.id || 'proj_' + i,
        created: Date.now() - i * 86400000,
        lastOpened: 0,
        files: { ...p.files },
      }));
      this.save();
    }
  }
  save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(this.projects)); } catch (e) { console.warn('No se pudo guardar', e); }
  }
  list() { this.__load(); return this.projects.slice(); }
  get(id) { this.__load(); return this.projects.find(p => p.id === id) || null; }
  findByName(name) { this.__load(); return this.projects.find(p => p.name === name) || null; }
  create(name, template = 'empty') {
    this.__load();
    const tpl = TEMPLATES[template] || TEMPLATES.empty;
    const id = 'proj_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const project = {
      id, name, template, created: Date.now(), lastOpened: Date.now(),
      icon: tpl.icon || 'icon.svg',
      files: JSON.parse(JSON.stringify(tpl.files)),
    };
    project.files['project.godot'] = (project.files['project.godot'] || '').replace(/config\/name="[^"]*"/, `config/name="${name}"`);
    this.projects.unshift(project);
    this.save();
    return project;
  }
  import_project(obj) {
    this.__load();
    const id = 'proj_' + Date.now().toString(36);
    const project = { ...obj, id, lastOpened: Date.now() };
    this.projects.unshift(project);
    this.save();
    return project;
  }
  delete(id) {
    this.__load();
    this.projects = this.projects.filter(p => p.id !== id);
    this.save();
  }
  rename(id, name) {
    const p = this.get(id);
    if (p) { p.name = name; this.save(); }
  }
  touch(id) {
    const p = this.get(id);
    if (p) { p.lastOpened = Date.now(); this.save(); }
  }
  save_files(id, files) {
    const p = this.get(id);
    if (p) { p.files = files; this.save(); }
  }
  set_active(id) { try { localStorage.setItem(ACTIVE_KEY, id); } catch (e) {} }
  get_active() { try { return localStorage.getItem(ACTIVE_KEY); } catch (e) { return null; } }
  clear_active() { try { localStorage.removeItem(ACTIVE_KEY); } catch (e) {} }
}

export const projectStore = new ProjectStore();

export function openProject(project) {
  const fs = new VirtualFS(project.files || {});
  globalThis.__fs = fs;
  globalThis.__project = project;
  fs.on_change(() => {
    project.files = fs.toJSON();
    projectStore.save_files(project.id, project.files);
  });
  return fs;
}

export function makeEmptyProject(name = 'Nuevo proyecto') {
  return {
    id: 'tmp', name,
    files: {
      'project.godot': `; Engine configuration file.\n\nconfig_version=5\n\n[application]\n\nconfig/name="${name}"\nrun/main_scene="res://main.tscn"\nconfig/features=PackedStringArray("4.4")\n\n[display]\n\nwindow/size/viewport_width=1152\nwindow/size/viewport_height=648\nwindow/stretch/mode="canvas_items"\n\n[rendering]\n\nrenderer/rendering_method="gl_compatibility"\n`,
      'main.tscn': `[gd_scene format=3]\n\n[node name="Main" type="Node"]\n`,
      'icon.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128" rx="24" fill="#478cbf"/><text x="64" y="86" font-size="64" text-anchor="middle" fill="#fff" font-family="sans-serif">4</text></svg>',
    },
  };
}
