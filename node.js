/**
 * node.js — Nodos base: Node, CanvasItem, Node2D y Node3D.
 * Reproduce la API de Godot 4: jerarquía, rutas, grupos, ciclo de vida y transformadas.
 */
import { Object, NOTIFICATION_READY, NOTIFICATION_PROCESS, NOTIFICATION_PHYSICS_PROCESS, NOTIFICATION_ENTER_TREE, NOTIFICATION_EXIT_TREE, NOTIFICATION_DRAW, NOTIFICATION_VISIBILITY_CHANGED } from './object.js';
import { ClassDB } from './class_db.js';
import { Vector2, Vector3, Transform2D, Transform3D, Basis, Quaternion, Color, Variant, NodePath, TAU, deg_to_rad, rad_to_deg, clamp } from './variant.js';

export const PROCESS_MODE_INHERIT = 0;
export const PROCESS_MODE_PAUSABLE = 1;
export const PROCESS_MODE_WHEN_PAUSED = 2;
export const PROCESS_MODE_ALWAYS = 3;
export const PROCESS_MODE_DISABLED = 4;
export const INTERNAL_MODE_DISABLED = 0;
export const INTERNAL_MODE_FRONT = 1;
export const INTERNAL_MODE_BACK = 2;

export class Node extends Object {
  constructor(name = '') {
    super();
    this.name = name || this.get_class();
    this.__parent = null;
    this.__children = [];
    this.__internal_children = 0;
    this.__tree = null;
    this.__owner = null;
    this.__ready = false;
    this.__queued_free = false;
    this.__processing = false;
    this.__physics_processing = false;
    this.__process_input = false;
    this.__process_unhandled_input = false;
    this.__process_unhandled_key_input = false;
    this.__process_shortcut_input = false;
    this.__process_priority = 0;
    this.__process_physics_priority = 0;
    this.__process_mode = PROCESS_MODE_INHERIT;
    this.__groups = new Set();
    this.__scene_file_path = '';
    this.__editor_description = '';
    this.__unique_name_in_owner = false;
    this.__ready_requested = false;
    this.__entered = false;
    this.__pending_ready = false;
  }

  // ── Jerarquía ──────────────────────────────────────────────
  add_child(node, force_readable_name = false, internal = INTERNAL_MODE_DISABLED) {
    if (!(node instanceof Node)) throw new Error('add_child(): se esperaba un Node');
    if (node === this) throw new Error('add_child(): un nodo no puede ser hijo de sí mismo');
    if (node.__parent) node.__parent.remove_child(node);
    node.__parent = this;
    if (force_readable_name) node.name = this.__make_unique_name(node.name);
    if (internal === INTERNAL_MODE_FRONT) {
      this.__children.unshift(node);
      this.__internal_children++;
    } else if (internal === INTERNAL_MODE_BACK) {
      this.__children.push(node);
      this.__internal_children++;
    } else {
      this.__children.push(node);
    }
    node.__owner = null;
    if (this.__tree) node.__enter_tree(this.__tree);
    this.__child_order_changed();
    this.emit_signal('child_entered_tree', node);
    return node;
  }
  __make_unique_name(base) {
    let n = 1, name = base;
    while (this.__children.some(c => c.name === name)) {
      const m = base.match(/^(.*?)(\d+)$/);
      if (m) name = m[1] + (parseInt(m[2]) + 1);
      else name = `${base}${++n}`;
    }
    return name;
  }
  remove_child(node) {
    const idx = this.__children.indexOf(node);
    if (idx < 0) throw new Error(`remove_child(): "${node.name}" no es hijo de "${this.name}"`);
    if (node.__tree) node.__exit_tree();
    this.__children.splice(idx, 1);
    if (idx < this.__internal_children) this.__internal_children--;
    node.__parent = null;
    node.__owner = null;
    this.__child_order_changed();
    this.emit_signal('child_exiting_tree', node);
    return node;
  }
  reparent(new_parent, keep_global_transform = true) {
    const gt = this.get_global_transform?.();
    const gt2 = this.get_global_transform_2d?.();
    new_parent.add_child(this);
    if (keep_global_transform) {
      if (gt) this.set_global_transform?.(gt);
      if (gt2) this.set_global_transform_2d?.(gt2);
    }
  }
  move_child(child, to_index) {
    const idx = this.__children.indexOf(child);
    if (idx < 0) return;
    this.__children.splice(idx, 1);
    this.__children.splice(clamp(to_index, 0, this.__children.length), 0, child);
    this.__child_order_changed();
  }
  __child_order_changed() {
    this.emit_signal('child_order_changed');
    if (this.__tree) this.__tree.__queue_sort(this);
  }
  get_child(idx, include_internal = false) {
    const list = include_internal ? this.__children : this.__children.filter((c, i) => i >= this.__internal_children || true);
    const i = idx < 0 ? list.length + idx : idx;
    return list[i] || null;
  }
  get_child_count(include_internal = false) { return this.__children.length; }
  get_children(include_internal = false) { return this.__children.slice(); }
  get_parent() { return this.__parent; }
  get_parent_node_3d() {
    let p = this.__parent;
    while (p && !(p instanceof Node3D)) p = p.__parent;
    return p;
  }
  get_index(include_internal = false) { return this.__parent ? this.__parent.__children.indexOf(this) : 0; }
  get_node(path) {
    const n = this.get_node_or_null(path);
    if (!n) throw new Error(`get_node(): no se encontró "${path}" desde "${this.name}"`);
    return n;
  }
  get_node_or_null(path) {
    if (path === null || path === undefined) return null;
    if (path instanceof NodePath) path = path.path;
    path = String(path);
    if (path === '' || path === '.') return this;
    let base = this, rest = path;
    if (path.startsWith('/')) {
      const tree = this.__tree;
      if (!tree) return null;
      base = tree.root;
      rest = path.replace(/^\/+/, '');
      if (rest.startsWith('root/')) rest = rest.slice(5);
    }
    for (const part of rest.split('/')) {
      if (part === '' || part === '.') continue;
      if (part === '..') { base = base.__parent; if (!base) return null; continue; }
      if (part.startsWith('%')) {
        const found = base.__find_unique(part.slice(1));
        if (!found) return null;
        base = found;
        continue;
      }
      const child = base.__children.find(c => c.name === part);
      if (!child) return null;
      base = child;
    }
    return base;
  }
  __find_unique(name) {
    const scope = this.__owner || this.__tree?.current_scene || this;
    const search = (n) => {
      if (n.__unique_name_in_owner && n.name === name) return n;
      for (const c of n.__children) { const r = search(c); if (r) return r; }
      return null;
    };
    return search(scope) || search(this.__tree?.root || this);
  }
  has_node(path) { return !!this.get_node_or_null(path); }
  get_path() {
    if (!this.__parent) return new NodePath('/');
    if (this.__tree && this === this.__tree.root) return new NodePath('/root');
    const parts = [];
    let n = this;
    while (n && n.__parent) { parts.unshift(n.name); n = n.__parent; }
    if (!n || !n.__tree) return new NodePath(parts.join('/'));
    return new NodePath('/root/' + parts.join('/'));
  }
  get_path_to(node) {
    const a = [], b = [];
    let x = this;
    while (x) { a.unshift(x); x = x.__parent; }
    x = node;
    while (x) { b.unshift(x); x = x.__parent; }
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    const up = a.length - i, down = b.slice(i).map(n => n.name);
    return new NodePath('../'.repeat(up) + down.join('/'));
  }
  find_child(pattern, recursive = true, owned = true) {
    const re = new RegExp('^' + String(pattern).replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
    for (const c of this.__children) {
      if (re.test(c.name)) return c;
      if (recursive) { const r = c.find_child(pattern, true, owned); if (r) return r; }
    }
    return null;
  }
  find_children(pattern, type = '', recursive = true, owned = true) {
    const out = [];
    const re = new RegExp('^' + String(pattern || '*').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
    const walk = (n) => {
      for (const c of n.__children) {
        if (re.test(c.name) && (!type || c.is_class(type))) out.push(c);
        if (recursive) walk(c);
      }
    };
    walk(this);
    return out;
  }
  find_parent(pattern) {
    let p = this.__parent;
    const re = new RegExp('^' + String(pattern).replace(/\*/g, '.*') + '$');
    while (p) { if (re.test(p.name)) return p; p = p.__parent; }
    return null;
  }
  get_owner() { return this.__owner; }
  set_owner(owner) { this.__owner = owner; }
  get_owner_or_null() { return this.__owner; }
  is_ancestor_of(node) {
    let p = node?.__parent;
    while (p) { if (p === this) return true; p = p.__parent; }
    return false;
  }
  is_greater_than(node) {
    let p = node;
    while (p) { if (p === this) return true; p = p.__parent; }
    return false;
  }
  is_inside_tree() { return !!this.__tree; }
  get_tree() { return this.__tree; }
  queue_free() {
    if (this.__queued_free) return;
    this.__queued_free = true;
    if (this.__tree) this.__tree.__deletion_queue.push(this);
    else this.free();
  }
  is_queued_for_deletion() { return this.__queued_free; }
  request_ready() { this.__pending_ready = true; }
  is_node_ready() { return this.__ready; }

  // ── Ciclo de vida del árbol ───────────────────────────────
  __enter_tree(tree) {
    this.__tree = tree;
    this.__entered = true;
    tree.__register_node(this);
    this.notification(NOTIFICATION_ENTER_TREE);
    this.__call_script('_enter_tree', []);
    this.emit_signal('tree_entered');
    for (const c of this.__children.slice()) {
      if (!c.__tree) c.__enter_tree(tree);
    }
    if (this.__children.length === 0) this.__maybe_ready();
    else this.__pending_ready = true;
  }
  __maybe_ready() {
    if (!this.__entered || this.__ready) return;
    const allReady = this.__children.every(c => c.__ready || !c.__entered);
    if (!allReady) return;
    this.__ready = true;
    this.notification(NOTIFICATION_READY);
    this.__call_script('_ready', []);
    this.emit_signal('ready');
    if (this.__parent) this.__parent.__maybe_ready();
  }
  __exit_tree() {
    if (!this.__entered) return;
    for (const c of this.__children.slice()) c.__exit_tree();
    this.__call_script('_exit_tree', []);
    this.notification(NOTIFICATION_EXIT_TREE);
    this.emit_signal('tree_exiting');
    this.__tree?.__unregister_node(this);
    this.__tree = null;
    this.__entered = false;
    this.__ready = false;
    this.emit_signal('tree_exited');
  }

  // ── Procesamiento ─────────────────────────────────────────
  set_process(enable) { this.__processing = !!enable; }
  is_processing() { return this.__processing; }
  set_physics_process(enable) { this.__physics_processing = !!enable; }
  is_physics_processing() { return this.__physics_processing; }
  set_process_input(enable) { this.__process_input = !!enable; }
  is_processing_input() { return this.__process_input; }
  set_process_unhandled_input(enable) { this.__process_unhandled_input = !!enable; }
  is_processing_unhandled_input() { return this.__process_unhandled_input; }
  set_process_unhandled_key_input(enable) { this.__process_unhandled_key_input = !!enable; }
  set_process_shortcut_input(enable) { this.__process_shortcut_input = !!enable; }
  set_process_mode(mode) { this.__process_mode = mode; }
  get_process_mode() { return this.__process_mode; }
  can_process() {
    const paused = this.__tree?.paused ?? false;
    if (!paused) return this.__process_mode !== PROCESS_MODE_WHEN_PAUSED && this.__process_mode !== PROCESS_MODE_DISABLED;
    if (this.__process_mode === PROCESS_MODE_ALWAYS) return true;
    if (this.__process_mode === PROCESS_MODE_WHEN_PAUSED) return true;
    if (this.__process_mode === PROCESS_MODE_PAUSABLE) return false;
    // INHERIT
    let p = this.__parent;
    while (p) {
      if (p.__process_mode === PROCESS_MODE_ALWAYS) return true;
      if (p.__process_mode === PROCESS_MODE_WHEN_PAUSED) return true;
      if (p.__process_mode === PROCESS_MODE_PAUSABLE) return false;
      p = p.__parent;
    }
    return false;
  }
  set_process_priority(priority) { this.__process_priority = priority; }
  get_process_priority() { return this.__process_priority; }
  set_process_physics_priority(priority) { this.__process_physics_priority = priority; }
  get_process_delta_time() { return this.__tree?.get_process_delta_time?.() ?? 0; }
  get_physics_process_delta_time() { return this.__tree?.get_physics_process_delta_time?.() ?? 0; }

  __process(dt) {
    if (!this.can_process()) return;
    this.__call_script('_process', [dt]);
    this.notification(NOTIFICATION_PROCESS);
  }
  __physics_process(dt) {
    if (!this.can_process()) return;
    this.__call_script('_physics_process', [dt]);
    this.notification(NOTIFICATION_PHYSICS_PROCESS);
  }
  __call_script(method, args) {
    const inst = this.__script_instance;
    if (inst && inst.has_method?.(method)) {
      try { return inst.call_method(method, args); }
      catch (e) { console.error(`[${this.name}] ${method}():`, e); if (globalThis.__editor_report_error) globalThis.__editor_report_error(e, this); }
    }
    return undefined;
  }

  // ── Grupos ────────────────────────────────────────────────
  add_to_group(group) {
    group = String(group);
    if (this.__groups.has(group)) return;
    this.__groups.add(group);
    this.__tree?.__groups.get(group)?.add(this);
    if (this.__tree && !this.__tree.__groups.has(group)) this.__tree.__groups.set(group, new Set([this]));
    this.emit_signal('group_added', group);
  }
  remove_from_group(group) {
    group = String(group);
    this.__groups.delete(group);
    this.__tree?.__groups.get(group)?.delete(this);
    this.emit_signal('group_removed', group);
  }
  is_in_group(group) { return this.__groups.has(String(group)); }
  get_groups() { return Array.from(this.__groups).map(g => ({ name: g, persistent: false })); }

  // ── Duplicado / reemplazo ─────────────────────────────────
  __duplicate_node(original, deep, all_nodes = new Map()) {
    const copy = new original.constructor();
    for (const p of ClassDB.get_property_list(original.get_class())) {
      try { copy.set(p.name, original.get(p.name)); } catch (e) {}
    }
    copy.name = original.name;
    copy.__unique_name_in_owner = original.__unique_name_in_owner;
    if (original.__script) copy.set_script(original.__script);
    all_nodes.set(original, copy);
    if (deep) {
      for (const c of original.__children) {
        const cc = this.__duplicate_node(c, true, all_nodes);
        copy.add_child(cc);
        cc.__owner = copy;
      }
    }
    return copy;
  }
  duplicate(deep = false) { return this.__duplicate_node(this, deep); }
  replace_by(node, keep_groups = false) {
    const p = this.__parent;
    if (!p) return;
    const idx = p.__children.indexOf(this);
    p.remove_child(this);
    p.add_child(node);
    p.move_child(node, idx);
    if (keep_groups) this.__groups.forEach(g => node.add_to_group(g));
    this.free();
  }
  set_scene_instance_load_placeholder(v) { this.__load_placeholder = v; }
  get_scene_instance_load_placeholder() { return !!this.__load_placeholder; }

  print_tree() {
    const walk = (n, d) => {
      console.log('  '.repeat(d) + n.name + ' (' + n.get_class() + ')');
      n.__children.forEach(c => walk(c, d + 1));
    };
    walk(this, 0);
  }
  print_tree_pretty() { this.print_tree(); }
}

ClassDB.register_class(Node, {
  name: 'Node',
  base: 'Object',
  category: 'Nodos',
  icon: 'node',
  properties: [
    { name: 'name', type: 'String', default: '' },
    { name: 'process_mode', type: 'int', default: 0, hint: 'Procesamiento' },
    { name: 'process_priority', type: 'int', default: 0 },
    { name: 'process_physics_priority', type: 'int', default: 0 },
    { name: 'unique_name_in_owner', type: 'bool', default: false },
    { name: 'editor_description', type: 'String', default: '' },
  ],
  signals: ['ready', 'renamed', 'tree_entered', 'tree_exiting', 'tree_exited', 'child_entered_tree', 'child_exiting_tree', 'child_order_changed', 'replacing_by', 'group_added', 'group_removed'],
  brief: 'Nodo base de la escena. Todo objeto de la escena hereda de Node.',
});

// ═══════════════════════════════════════════════════════════
// CANVASITEM — base de todo lo dibujable en 2D y UI
// ═══════════════════════════════════════════════════════════
export class CanvasItem extends Node {
  constructor() {
    super();
    this.visible = true;
    this.modulate = new Color(1, 1, 1, 1);
    this.self_modulate = new Color(1, 1, 1, 1);
    this.show_behind_parent = false;
    this.top_level = false;
    this.clip_children = 0;
    this.light_mask = 1;
    this.texture_filter = 0;
    this.texture_repeat = 0;
    this.material = null;
    this.use_parent_material = false;
    this.z_index = 0;
    this.z_as_relative = true;
    this.y_sort_enabled = false;
    this.__draw_cmds = [];
    this.__redraw_queued = false;
    this.__canvas = null;
    this.__notify_transform = false;
  }
  queue_redraw() {
    this.__redraw_queued = true;
    this.__draw_cmds = [];
    if (this.__tree) this.__tree.__queue_redraw(this);
  }
  __redraw() {
    if (!this.__redraw_queued) return;
    this.__redraw_queued = false;
    this.__draw_cmds = [];
    this.notification(NOTIFICATION_DRAW);
    this.__call_script('_draw', []);
  }
  is_visible_in_tree() {
    let n = this;
    while (n) { if (!n.visible) return false; n = n.__parent; }
    return true;
  }
  hide() { this.visible = false; this.notification(NOTIFICATION_VISIBILITY_CHANGED); this.emit_signal('visibility_changed'); }
  show() { this.visible = true; this.notification(NOTIFICATION_VISIBILITY_CHANGED); this.emit_signal('visibility_changed'); }
  set_visible(v) { v ? this.show() : this.hide(); }
  is_visible() { return this.visible; }
  get_canvas_item() { return this; }
  get_canvas() { return this.__canvas; }
  get_canvas_layer_node() { return null; }
  get_viewport_rect() { return this.__tree?.get_viewport_rect?.() ?? { position: new Vector2(), size: new Vector2(1152, 648) }; }
  get_viewport() { return this.__tree?.root ?? null; }
  get_global_transform() { return this.get_global_transform_2d(); }
  get_global_transform_2d() {
    const t = this.get_transform_2d();
    if (this.top_level || !this.__parent || !(this.__parent instanceof CanvasItem)) return t;
    return this.__parent.get_global_transform_2d().mul(t);
  }
  get_transform_2d() { return new Transform2D(); }
  set_notify_transform(v) { this.__notify_transform = v; }
  is_transform_notification_enabled() { return this.__notify_transform; }
  force_update_transform() {}
  make_canvas_position_local(screen_point) { return this.get_global_transform_2d().affine_inverse().xform(screen_point); }
  get_local_mouse_position() { return this.get_global_transform_2d().affine_inverse().xform(this.get_global_mouse_position()); }
  get_global_mouse_position() { return this.__tree?.root?.get_mouse_position?.() ?? new Vector2(); }
  draw_line(from, to, color, width = -1, antialiased = false) { this.__draw_cmds.push({ t: 'line', from, to, color, width }); }
  draw_dashed_line(from, to, color, width = -1, dash = 2, aligned = true, antialiased = false) { this.__draw_cmds.push({ t: 'dashed_line', from, to, color, width, dash }); }
  draw_polyline(points, color, width = -1, antialiased = false) { this.__draw_cmds.push({ t: 'polyline', points, color, width }); }
  draw_polyline_colors(points, colors, width = -1, antialiased = false) { this.__draw_cmds.push({ t: 'polyline', points, color: colors[0] || new Color(1, 1, 1), width }); }
  draw_arc(center, radius, start_angle, end_angle, point_count, color, width = -1, antialiased = false) { this.__draw_cmds.push({ t: 'arc', center, radius, start_angle, end_angle, point_count, color, width }); }
  draw_multiline(points, color, width = -1) { this.__draw_cmds.push({ t: 'multiline', points, color, width }); }
  draw_multiline_colors(points, colors, width = -1) { this.__draw_cmds.push({ t: 'multiline', points, color: colors[0], width }); }
  draw_rect(rect, color, filled = true, width = -1, antialiased = false) { this.__draw_cmds.push({ t: 'rect', rect, color, filled, width }); }
  draw_circle(position, radius, color, filled = true, width = -1, antialiased = false) { this.__draw_cmds.push({ t: 'circle', position, radius, color, filled, width }); }
  draw_texture(texture, position, modulate = new Color(1, 1, 1, 1)) { this.__draw_cmds.push({ t: 'texture', texture, rect: null, position, modulate }); }
  draw_texture_rect(texture, rect, tile, modulate = new Color(1, 1, 1, 1), transpose = false) { this.__draw_cmds.push({ t: 'texture', texture, rect, tile, modulate }); }
  draw_texture_rect_region(texture, rect, src_rect, modulate = new Color(1, 1, 1, 1), transpose = false, clip_uv = true) { this.__draw_cmds.push({ t: 'texture_region', texture, rect, src_rect, modulate }); }
  draw_texture_rect_region_ex(texture, rect, src_rect, modulate = new Color(1, 1, 1, 1)) { this.draw_texture_rect_region(texture, rect, src_rect, modulate); }
  draw_style_box(style, rect) { this.__draw_cmds.push({ t: 'stylebox', style, rect }); }
  draw_primitive(points, colors, uvs, texture = null) { this.__draw_cmds.push({ t: 'primitive', points, colors, uvs, texture }); }
  draw_polygon(points, colors, uvs = [], texture = null) { this.__draw_cmds.push({ t: 'polygon', points, colors, uvs, texture }); }
  draw_colored_polygon(points, color, uvs = [], texture = null) { this.__draw_cmds.push({ t: 'polygon', points, colors: [color], uvs, texture }); }
  draw_string(font, pos, text, alignment = 0, width = -1, font_size = 16, modulate = new Color(1, 1, 1, 1), justification_flags = 3, direction = 0, orientation = 0) { this.__draw_cmds.push({ t: 'string', font, pos, text, font_size, modulate }); }
  draw_string_outline(font, pos, text, alignment = 0, width = -1, font_size = 16, size = 1, modulate = new Color(1, 1, 1, 1)) { this.__draw_cmds.push({ t: 'string', font, pos, text, font_size, modulate }); }
  draw_char(font, pos, char, font_size = 16, modulate = new Color(1, 1, 1, 1)) { this.__draw_cmds.push({ t: 'string', font, pos, text: char, font_size, modulate }); }
  draw_set_transform(position, rotation = 0, scale = new Vector2(1, 1)) { this.__draw_cmds.push({ t: 'transform', position, rotation, scale }); }
  draw_set_transform_matrix(xform) { this.__draw_cmds.push({ t: 'transform_matrix', xform }); }
  draw_animation_slice(animation_length, slice_begin, slice_end, offset = 0) {}
  draw_end_animation() {}
  draw_mesh(mesh, texture, transform = new Transform2D()) { this.__draw_cmds.push({ t: 'mesh', mesh, texture, transform }); }
  draw_multimesh(multimesh, texture) { this.__draw_cmds.push({ t: 'multimesh', multimesh, texture }); }
}

ClassDB.register_class(CanvasItem, {
  name: 'CanvasItem',
  base: 'Node',
  category: 'Nodos 2D',
  icon: 'canvas',
  abstract: true,
  properties: [
    { name: 'visible', type: 'bool', default: true },
    { name: 'modulate', type: 'Color', default: () => new Color(1, 1, 1, 1) },
    { name: 'self_modulate', type: 'Color', default: () => new Color(1, 1, 1, 1) },
    { name: 'show_behind_parent', type: 'bool', default: false },
    { name: 'top_level', type: 'bool', default: false },
    { name: 'clip_children', type: 'int', default: 0 },
    { name: 'light_mask', type: 'int', default: 1 },
    { name: 'texture_filter', type: 'int', default: 0 },
    { name: 'texture_repeat', type: 'int', default: 0 },
    { name: 'material', type: 'Resource', default: null },
    { name: 'use_parent_material', type: 'bool', default: false },
    { name: 'z_index', type: 'int', default: 0 },
    { name: 'z_as_relative', type: 'bool', default: true },
    { name: 'y_sort_enabled', type: 'bool', default: false },
  ],
  signals: ['draw', 'visibility_changed', 'hidden', 'item_rect_changed'],
  brief: 'Elemento dibujable en el canvas 2D.',
});

// ═══════════════════════════════════════════════════════════
// NODE2D
// ═══════════════════════════════════════════════════════════
export class Node2D extends CanvasItem {
  constructor() {
    super();
    this.position = new Vector2();
    this.rotation = 0;
    this.scale = new Vector2(1, 1);
    this.skew = 0;
    this.__transform_cache = null;
    this.__transform_dirty = true;
  }
  __mark_dirty() { this.__transform_dirty = true; this.__transform_cache = null; }
  set_position(v) { this.position = v.clone(); this.__mark_dirty(); }
  get_position() { return this.position.clone(); }
  set_rotation(r) { this.rotation = r; this.__mark_dirty(); }
  get_rotation() { return this.rotation; }
  set_rotation_degrees(d) { this.rotation = deg_to_rad(d); this.__mark_dirty(); }
  get_rotation_degrees() { return rad_to_deg(this.rotation); }
  set_scale(s) { this.scale = s.clone(); this.__mark_dirty(); }
  get_scale() { return this.scale.clone(); }
  set_skew(s) { this.skew = s; this.__mark_dirty(); }
  get_skew() { return this.skew; }
  set_transform(t) { this.__transform_cache = t.clone(); this.__transform_dirty = false; }
  get_transform() {
    if (this.__transform_dirty) {
      const s = Math.sin(this.rotation), c = Math.cos(this.rotation);
      const sk = Math.sin(this.skew);
      this.__transform_cache = new Transform2D(
        new Vector2(c * this.scale.x, s * this.scale.x),
        new Vector2(-s * this.scale.y + sk * c, c * this.scale.y + sk * s),
        this.position.clone());
      this.__transform_dirty = false;
    }
    return this.__transform_cache.clone();
  }
  get_transform_2d() { return this.get_transform(); }
  get_global_transform() {
    const t = this.get_transform();
    if (this.top_level || !this.__parent || !(this.__parent instanceof Node2D)) return t;
    return this.__parent.get_global_transform().mul(t);
  }
  get_global_transform_2d() { return this.get_global_transform(); }
  set_global_transform(t) {
    let local = t;
    if (!this.top_level && this.__parent instanceof Node2D) {
      local = this.__parent.get_global_transform().affine_inverse().mul(t);
    }
    this.position = local.origin.clone();
    this.rotation = local.get_rotation();
    this.scale = local.get_scale();
    this.__mark_dirty();
  }
  set_global_position(v) {
    if (this.top_level || !this.__parent || !(this.__parent instanceof Node2D)) { this.position = v.clone(); this.__mark_dirty(); return; }
    this.position = this.__parent.get_global_transform().affine_inverse().xform(v);
    this.__mark_dirty();
  }
  get_global_position() { return this.get_global_transform().origin; }
  set_global_rotation(r) {
    if (this.top_level || !this.__parent || !(this.__parent instanceof Node2D)) { this.rotation = r; this.__mark_dirty(); return; }
    this.rotation = r - this.__parent.get_global_transform().get_rotation();
    this.__mark_dirty();
  }
  get_global_rotation() { return this.get_global_transform().get_rotation(); }
  set_global_scale(s) {
    if (this.top_level || !this.__parent || !(this.__parent instanceof Node2D)) { this.scale = s.clone(); this.__mark_dirty(); return; }
    const ps = this.__parent.get_global_transform().get_scale();
    this.scale = new Vector2(ps.x !== 0 ? s.x / ps.x : s.x, ps.y !== 0 ? s.y / ps.y : s.y);
    this.__mark_dirty();
  }
  get_global_scale() { return this.get_global_transform().get_scale(); }
  rotate(angle) { this.rotation += angle; this.__mark_dirty(); }
  translate(offset) { this.position = this.position.add(this.get_transform().basis_xform(offset)); this.__mark_dirty(); }
  move_local_x(delta, scaled = false) { this.position = this.position.add(new Vector2(delta * (scaled ? this.scale.x : 1), 0)); this.__mark_dirty(); }
  move_local_y(delta, scaled = false) { this.position = this.position.add(new Vector2(0, delta * (scaled ? this.scale.y : 1))); this.__mark_dirty(); }
  apply_scale(ratio) { this.scale = this.scale.mul(ratio); this.__mark_dirty(); }
  look_at(point) { this.rotation = point.sub(this.position).angle(); this.__mark_dirty(); }
  get_angle_to(point) { return point.sub(this.get_global_position()).angle() - this.get_global_rotation(); }
  to_local(global_point) { return this.get_global_transform().affine_inverse().xform(global_point); }
  to_global(local_point) { return this.get_global_transform().xform(local_point); }
  is_transform_notification_enabled() { return true; }
}
ClassDB.register_class(Node2D, {
  name: 'Node2D',
  base: 'CanvasItem',
  category: 'Nodos 2D',
  icon: 'node2d',
  properties: [
    { name: 'position', type: 'Vector2', default: () => new Vector2() },
    { name: 'rotation', type: 'float', default: 0, hint: 'rad' },
    { name: 'rotation_degrees', type: 'float', default: 0 },
    { name: 'scale', type: 'Vector2', default: () => new Vector2(1, 1) },
    { name: 'skew', type: 'float', default: 0 },
  ],
  brief: 'Nodo 2D con transformada de posición, rotación y escala.',
});

// ═══════════════════════════════════════════════════════════
// NODE3D
// ═══════════════════════════════════════════════════════════
export class Node3D extends Node {
  constructor() {
    super();
    this.position = new Vector3();
    this.rotation = new Vector3();
    this.scale = new Vector3(1, 1, 1);
    this.visible = true;
    this.top_level = false;
    this.__transform_cache = null;
    this.__transform_dirty = true;
  }
  __mark_dirty() { this.__transform_dirty = true; this.__transform_cache = null; }
  set_position(v) { this.position = v.clone(); this.__mark_dirty(); }
  get_position() { return this.position.clone(); }
  set_rotation(v) { this.rotation = v.clone(); this.__mark_dirty(); }
  get_rotation() { return this.rotation.clone(); }
  set_rotation_degrees(v) { this.rotation = new Vector3(deg_to_rad(v.x), deg_to_rad(v.y), deg_to_rad(v.z)); this.__mark_dirty(); }
  get_rotation_degrees() { return new Vector3(rad_to_deg(this.rotation.x), rad_to_deg(this.rotation.y), rad_to_deg(this.rotation.z)); }
  set_scale(v) { this.scale = v.clone(); this.__mark_dirty(); }
  get_scale() { return this.scale.clone(); }
  set_quaternion(q) { this.rotation = q.get_euler(); this.__mark_dirty(); }
  get_quaternion() { return this.get_transform().basis.get_rotation_quaternion(); }
  set_basis(b) { this.rotation = b.get_euler(); this.scale = b.get_scale(); this.__mark_dirty(); }
  get_basis() { return this.get_transform().basis; }
  get_transform() {
    if (this.__transform_dirty) {
      const b = new Basis().from_euler(this.rotation);
      b.x = b.x.mul(this.scale.x); b.y = b.y.mul(this.scale.y); b.z = b.z.mul(this.scale.z);
      this.__transform_cache = new Transform3D(b, this.position.clone());
      this.__transform_dirty = false;
    }
    return this.__transform_cache.clone();
  }
  set_transform(t) {
    this.position = t.origin.clone();
    this.rotation = t.basis.get_euler();
    this.scale = t.basis.get_scale();
    this.__mark_dirty();
  }
  get_global_transform() {
    const t = this.get_transform();
    if (this.top_level || !this.__parent || !(this.__parent instanceof Node3D)) return t;
    return this.__parent.get_global_transform().mul(t);
  }
  set_global_transform(t) {
    let local = t;
    if (!this.top_level && this.__parent instanceof Node3D) {
      local = this.__parent.get_global_transform().affine_inverse().mul(t);
    }
    this.set_transform(local);
  }
  set_global_position(v) {
    if (this.top_level || !this.__parent || !(this.__parent instanceof Node3D)) { this.position = v.clone(); this.__mark_dirty(); return; }
    this.position = this.__parent.get_global_transform().affine_inverse().xform(v);
    this.__mark_dirty();
  }
  get_global_position() { return this.get_global_transform().origin; }
  set_global_rotation(v) {
    if (this.top_level || !this.__parent || !(this.__parent instanceof Node3D)) { this.rotation = v.clone(); this.__mark_dirty(); return; }
    const pb = this.__parent.get_global_transform().basis;
    const local = pb.inverse().mul(new Basis().from_euler(v));
    this.rotation = local.get_euler();
    this.__mark_dirty();
  }
  get_global_rotation() { return this.get_global_transform().basis.get_euler(); }
  set_global_rotation_degrees(v) { this.set_global_rotation(new Vector3(deg_to_rad(v.x), deg_to_rad(v.y), deg_to_rad(v.z))); }
  get_global_rotation_degrees() { const r = this.get_global_rotation(); return new Vector3(rad_to_deg(r.x), rad_to_deg(r.y), rad_to_deg(r.z)); }
  set_global_basis(b) { this.set_global_transform(new Transform3D(b, this.get_global_position())); }
  get_global_basis() { return this.get_global_transform().basis; }
  set_global_scale(s) { const t = this.get_global_transform(); t.basis = t.basis.scaled(s); this.set_global_transform(t); }
  get_global_scale() { return this.get_global_transform().get_scale(); }
  rotate(axis, angle) {
    this.rotation = (new Basis().from_euler(this.rotation).rotated(axis.normalized(), angle)).get_euler();
    this.__mark_dirty();
  }
  rotate_x(angle) { this.rotate(new Vector3(1, 0, 0), angle); }
  rotate_y(angle) { this.rotate(new Vector3(0, 1, 0), angle); }
  rotate_z(angle) { this.rotate(new Vector3(0, 0, 1), angle); }
  rotate_object_local(axis, angle) { this.rotate(axis, angle); }
  translate(offset) { this.position = this.position.add(this.get_transform().basis.xform(offset)); this.__mark_dirty(); }
  translate_object_local(offset) { this.translate(offset); }
  global_translate(offset) { this.set_global_position(this.get_global_position().add(offset)); }
  global_rotate(axis, angle) { const t = this.get_global_transform(); t.basis = t.basis.rotated(axis, angle); this.set_global_transform(t); }
  scale_object_local(ratio) { this.scale = this.scale.mul(ratio); this.__mark_dirty(); }
  apply_scale(ratio) { this.scale = this.scale.mul(ratio); this.__mark_dirty(); }
  look_at(target, up = new Vector3(0, 1, 0), use_model_front = false) {
    this.look_at_from_position(this.get_global_position(), target, up, use_model_front);
  }
  look_at_from_position(position, target, up = new Vector3(0, 1, 0), use_model_front = false) {
    const dir = target.sub(position);
    if (dir.length_squared() < 1e-12) return;
    const b = Basis.looking_at(dir, up, use_model_front);
    this.set_global_transform(new Transform3D(b, position));
  }
  to_local(global_point) { return this.get_global_transform().affine_inverse().xform(global_point); }
  to_global(local_point) { return this.get_global_transform().xform(local_point); }
  is_visible_in_tree() {
    let n = this;
    while (n) { if (n.visible === false) return false; n = n.__parent; }
    return true;
  }
  show() { this.visible = true; }
  hide() { this.visible = false; }
  set_visible(v) { this.visible = v; }
  is_visible() { return this.visible; }
  set_notify_transform(v) {}
  is_transform_notification_enabled() { return true; }
}
ClassDB.register_class(Node3D, {
  name: 'Node3D',
  base: 'Node',
  category: 'Nodos 3D',
  icon: 'node3d',
  properties: [
    { name: 'position', type: 'Vector3', default: () => new Vector3() },
    { name: 'rotation', type: 'Vector3', default: () => new Vector3(), hint: 'rad' },
    { name: 'rotation_degrees', type: 'Vector3', default: () => new Vector3() },
    { name: 'scale', type: 'Vector3', default: () => new Vector3(1, 1, 1) },
    { name: 'visible', type: 'bool', default: true },
    { name: 'top_level', type: 'bool', default: false },
  ],
  brief: 'Nodo 3D con transformada de posición, rotación y escala.',
});

// ── CanvasLayer (para HUD y capas de canvas) ────────────────
export class CanvasLayer extends Node {
  constructor() {
    super();
    this.layer = 1;
    this.visible = true;
    this.offset = new Vector2();
    this.rotation = 0;
    this.scale = new Vector2(1, 1);
    this.transform = new Transform2D();
    this.follow_viewport_enabled = false;
    this.__canvas_items = new Set();
  }
  get_final_transform() { return this.transform; }
  get_canvas() { return this; }
  set_visible(v) { this.visible = v; this.emit_signal('visibility_changed'); }
  show() { this.set_visible(true); }
  hide() { this.set_visible(false); }
  is_visible_in_tree() { return this.visible; }
}
ClassDB.register_class(CanvasLayer, {
  name: 'CanvasLayer',
  base: 'Node',
  category: 'Nodos 2D',
  icon: 'layers',
  properties: [
    { name: 'layer', type: 'int', default: 1 },
    { name: 'visible', type: 'bool', default: true },
    { name: 'offset', type: 'Vector2', default: () => new Vector2() },
    { name: 'rotation', type: 'float', default: 0 },
    { name: 'scale', type: 'Vector2', default: () => new Vector2(1, 1) },
    { name: 'follow_viewport_enabled', type: 'bool', default: false },
  ],
  signals: ['visibility_changed'],
  brief: 'Capa de canvas independiente de la cámara.',
});

// ── Viewport / Window / SubViewport ─────────────────────────
export class Viewport extends Node {
  constructor() {
    super('Viewport');
    this.size = new Vector2i(1152, 648);
    this.canvas_transform = new Transform2D();
    this.global_canvas_transform = new Transform2D();
    this.gui_disable_input = false;
    this.handle_input_locally = true;
    this.physics_object_picking = false;
    this.msaa_2d = 0;
    this.msaa_3d = 0;
    this.screen_space_aa = 0;
    this.use_taa = false;
    this.use_debanding = true;
    this.scaling_3d_mode = 0;
    this.scaling_3d_scale = 1;
    this.texture_filter = 0;
    this.audio_listener_enable_2d = false;
    this.audio_listener_enable_3d = false;
    this.__world_2d = null;
    this.__world_3d = null;
  }
  get_visible_rect() { return { position: new Vector2(), size: new Vector2(this.size.x, this.size.y) }; }
  get_camera_2d() { return this.__camera_2d || null; }
  get_camera_3d() { return this.__camera_3d || null; }
  get_mouse_position() { return this.__mouse_position || new Vector2(); }
  get_final_transform() { return this.global_canvas_transform; }
  set_input_as_handled() { this.__input_handled = true; }
  is_input_handled() { return !!this.__input_handled; }
  push_input(event) { this.__tree?.__dispatch_input(event, this); }
  set_physics_object_picking(v) { this.physics_object_picking = v; }
  get_texture() { return this.__texture || null; }
  get_world_3d() { return this.__world_3d; }
  get_world_2d() { return this.__world_2d; }
  find_world_3d() { return this.__world_3d; }
  find_world_2d() { return this.__world_2d; }
}
ClassDB.register_class(Viewport, {
  name: 'Viewport',
  base: 'Node',
  category: 'Ventanas',
  icon: 'viewport',
  properties: [
    { name: 'size', type: 'Vector2', default: () => new Vector2(1152, 648) },
    { name: 'gui_disable_input', type: 'bool', default: false },
    { name: 'physics_object_picking', type: 'bool', default: false },
    { name: 'msaa_2d', type: 'int', default: 0 },
    { name: 'msaa_3d', type: 'int', default: 0 },
    { name: 'screen_space_aa', type: 'int', default: 0 },
    { name: 'use_taa', type: 'bool', default: false },
    { name: 'use_debanding', type: 'bool', default: true },
    { name: 'scaling_3d_mode', type: 'int', default: 0 },
    { name: 'scaling_3d_scale', type: 'float', default: 1 },
    { name: 'audio_listener_enable_2d', type: 'bool', default: false },
    { name: 'audio_listener_enable_3d', type: 'bool', default: false },
  ],
  signals: ['size_changed'],
  brief: 'Área de renderizado.',
});

import { Vector2i } from './variant.js';

export class Window extends Viewport {
  constructor() {
    super();
    this.title = 'Proyecto';
    this.mode = 0;
    this.initial_position = 0;
    this.size = new Vector2i(1152, 648);
    this.min_size = new Vector2i(0, 0);
    this.max_size = new Vector2i(0, 0);
    this.unresizable = false;
    this.borderless = false;
    this.always_on_top = false;
    this.transparent = false;
    this.unfocusable = false;
    this.popup_window = false;
    this.exclusive = false;
    this.wrap_controls = false;
    this.current_screen = 0;
    this.visible = true;
    this.content_scale_mode = 0;
    this.content_scale_aspect = 0;
    this.content_scale_stretch = 0;
    this.content_scale_factor = 1;
    this.content_scale_size = new Vector2i(0, 0);
    this.__close_requested = false;
  }
  get_window_id() { return 0; }
  get_contents_minimum_size() { return new Vector2(0, 0); }
  set_flag(flag, enabled) {}
  get_flag(flag) { return false; }
  request_attention() {}
  move_to_center() {}
  move_to_foreground() {}
  close() { this.__close_requested = true; }
  get_visible_rect() { return { position: new Vector2(), size: new Vector2(this.size.x, this.size.y) }; }
  get_size() { return new Vector2(this.size.x, this.size.y); }
}
ClassDB.register_class(Window, {
  name: 'Window',
  base: 'Viewport',
  category: 'Ventanas',
  icon: 'window',
  properties: [
    { name: 'title', type: 'String', default: 'Proyecto' },
    { name: 'mode', type: 'int', default: 0 },
    { name: 'borderless', type: 'bool', default: false },
    { name: 'always_on_top', type: 'bool', default: false },
    { name: 'transparent', type: 'bool', default: false },
    { name: 'unresizable', type: 'bool', default: false },
    { name: 'content_scale_mode', type: 'int', default: 0 },
    { name: 'content_scale_aspect', type: 'int', default: 0 },
    { name: 'content_scale_factor', type: 'float', default: 1 },
    { name: 'content_scale_size', type: 'Vector2i', default: () => new Vector2i(0, 0) },
  ],
  signals: ['close_requested', 'focus_entered', 'focus_exited', 'size_changed', 'visibility_changed'],
  brief: 'Ventana raíz del árbol de escena.',
});
