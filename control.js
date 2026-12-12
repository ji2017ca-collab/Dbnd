/**
 * control.js — Control: la base de toda la interfaz de Godot 4 en la web.
 *
 * Cada Control vive en el árbol de escena como cualquier Node, pero se dibuja
 * como un `div` dentro del overlay DOM (`#ui-layer`) que gestiona UIManager.
 * El rectángulo del control se calcula con el sistema de anchors/offsets de
 * Godot y se traduce a `left/top/width/height` en coordenadas del overlay;
 * rotación, escala y pivote se aplican con transformaciones CSS.
 *
 * Este archivo NO toca el DOM al importarse: todo el acceso a `document` ocurre
 * dentro de métodos, para que el motor pueda cargarse en headless.
 */
import {
  CanvasItem, Window, Viewport,
} from '../core/node.js';
import { ClassDB } from '../core/class_db.js';
import {
  Vector2, Color, Rect2, Transform2D, NodePath, clamp,
} from '../core/variant.js';
import {
  NOTIFICATION_DRAW, NOTIFICATION_VISIBILITY_CHANGED,
} from '../core/object.js';
import {
  ThemeDB, StyleBox, StyleBoxEmpty, px, css_color, measure_text, line_height,
  get_font_family, SIDE_LEFT, SIDE_TOP, SIDE_RIGHT, SIDE_BOTTOM,
} from './theme.js';
import { MOUSE_BUTTON_LEFT } from '../core/input.js';

// ── Constantes públicas (mismos valores que Godot 4) ───────
export const MOUSE_FILTER_STOP = 0;
export const MOUSE_FILTER_PASS = 1;
export const MOUSE_FILTER_IGNORE = 2;

export const FOCUS_NONE = 0;
export const FOCUS_CLICK = 1;
export const FOCUS_ALL = 2;

export const LAYOUT_MODE_POSITION = 0;
export const LAYOUT_MODE_ANCHORS = 1;
export const LAYOUT_MODE_CONTAINER = 2;
export const LAYOUT_MODE_UNCONTROLLED = 3;

export const SIZE_SHRINK_BEGIN = 0;
export const SIZE_FILL = 1;
export const SIZE_EXPAND = 2;
export const SIZE_EXPAND_FILL = 3;
export const SIZE_SHRINK_CENTER = 4;
export const SIZE_SHRINK_END = 8;

// Presets de anchors (PRESET_*)
export const PRESET_TOP_LEFT = 0;
export const PRESET_TOP_RIGHT = 1;
export const PRESET_BOTTOM_LEFT = 2;
export const PRESET_BOTTOM_RIGHT = 3;
export const PRESET_CENTER_LEFT = 4;
export const PRESET_CENTER_TOP = 5;
export const PRESET_CENTER_RIGHT = 6;
export const PRESET_CENTER_BOTTOM = 7;
export const PRESET_CENTER = 8;
export const PRESET_LEFT_WIDE = 9;
export const PRESET_TOP_WIDE = 10;
export const PRESET_RIGHT_WIDE = 11;
export const PRESET_BOTTOM_WIDE = 12;
export const PRESET_VCENTER_WIDE = 13;
export const PRESET_HCENTER_WIDE = 14;
export const PRESET_FULL_RECT = 15;

// Modos de redimensionado para set_offsets_preset
export const PRESET_MODE_MINSIZE = 0;
export const PRESET_MODE_KEEP_WIDTH = 1;
export const PRESET_MODE_KEEP_HEIGHT = 2;
export const PRESET_MODE_KEEP_SIZE = 3;

export const CURSOR_ARROW = 0;
export const CURSOR_IBEAM = 1;
export const CURSOR_POINTING_HAND = 2;
export const CURSOR_CROSS = 3;
export const CURSOR_DRAG = 4;
export const CURSOR_HSIZE = 5;
export const CURSOR_VSIZE = 6;

export const GROW_DIRECTION_BEGIN = 0;
export const GROW_DIRECTION_END = 1;
export const GROW_DIRECTION_BOTH = 2;

export const LAYOUT_DIRECTION_INHERITED = 0;
export const LAYOUT_DIRECTION_LOCALE = 1;
export const LAYOUT_DIRECTION_LTR = 2;
export const LAYOUT_DIRECTION_RTL = 3;

// Notificación interna de contenedores (mismo valor que Godot).
export const NOTIFICATION_SORT_CHILDREN = 50;
export const NOTIFICATION_RESIZED = 40;
export const NOTIFICATION_MOUSE_ENTER = 41;
export const NOTIFICATION_MOUSE_EXIT = 42;
// 60+ para no colisionar con NOTIFICATION_VISIBILITY_CHANGED (43) de CanvasItem.
export const NOTIFICATION_FOCUS_ENTER = 60;
export const NOTIFICATION_FOCUS_EXIT = 61;
export const NOTIFICATION_THEME_CHANGED = 62;

// Anchos de anchor por preset: [left, top, right, bottom]
const PRESET_ANCHORS = {
  [PRESET_TOP_LEFT]: [0, 0, 0, 0],
  [PRESET_TOP_RIGHT]: [1, 0, 1, 0],
  [PRESET_BOTTOM_LEFT]: [0, 1, 0, 1],
  [PRESET_BOTTOM_RIGHT]: [1, 1, 1, 1],
  [PRESET_CENTER_LEFT]: [0, 0.5, 0, 0.5],
  [PRESET_CENTER_TOP]: [0.5, 0, 0.5, 0],
  [PRESET_CENTER_RIGHT]: [1, 0.5, 1, 0.5],
  [PRESET_CENTER_BOTTOM]: [0.5, 1, 0.5, 1],
  [PRESET_CENTER]: [0.5, 0.5, 0.5, 0.5],
  [PRESET_LEFT_WIDE]: [0, 0, 0, 1],
  [PRESET_TOP_WIDE]: [0, 0, 1, 0],
  [PRESET_RIGHT_WIDE]: [1, 0, 1, 1],
  [PRESET_BOTTOM_WIDE]: [0, 1, 1, 1],
  [PRESET_VCENTER_WIDE]: [0, 0.5, 1, 0.5],
  [PRESET_HCENTER_WIDE]: [0.5, 0, 0.5, 1],
  [PRESET_FULL_RECT]: [0, 0, 1, 1],
};

const PRESET_NAMES = [
  'top_left', 'top_right', 'bottom_left', 'bottom_right', 'center_left', 'center_top',
  'center_right', 'center_bottom', 'center', 'left_wide', 'top_wide', 'right_wide',
  'bottom_wide', 'vcenter_wide', 'hcenter_wide', 'full_rect',
];

const CURSOR_CSS = {
  [CURSOR_ARROW]: 'default',
  [CURSOR_IBEAM]: 'text',
  [CURSOR_POINTING_HAND]: 'pointer',
  [CURSOR_CROSS]: 'crosshair',
  [CURSOR_DRAG]: 'grab',
  [CURSOR_HSIZE]: 'ew-resize',
  [CURSOR_VSIZE]: 'ns-resize',
};

// ═══════════════════════════════════════════════════════════
// CONTROL
// ═══════════════════════════════════════════════════════════
export class Control extends CanvasItem {
  constructor() {
    super();
    // Geometría: anchors (0..1) + offsets (px relativos al punto de ancla).
    this.anchor_left = 0;
    this.anchor_top = 0;
    this.anchor_right = 0;
    this.anchor_bottom = 0;
    this.__offset_left = 0;
    this.__offset_top = 0;
    this.__offset_right = 0;
    this.__offset_bottom = 0;
    this.pivot_offset = new Vector2();
    this.rotation = 0;             // radianes (igual que Godot 4)
    this.scale = new Vector2(1, 1);
    this.layout_mode = LAYOUT_MODE_POSITION;
    this.layout_direction = LAYOUT_DIRECTION_INHERITED;
    this.size_flags_horizontal = SIZE_FILL;
    this.size_flags_vertical = SIZE_FILL;
    this.size_flags_stretch_ratio = 1;
    this.__custom_minimum_size = new Vector2();
    this.mouse_filter = MOUSE_FILTER_STOP;
    this.mouse_default_cursor_shape = CURSOR_ARROW;
    this.focus_mode = FOCUS_NONE;
    this.focus_neighbor_left = new NodePath();
    this.focus_neighbor_top = new NodePath();
    this.focus_neighbor_right = new NodePath();
    this.focus_neighbor_bottom = new NodePath();
    this.focus_next = new NodePath();
    this.focus_previous = new NodePath();
    this.tooltip_text = '';
    this.theme_type_variation = '';
    this.theme = null;
    this.clip_contents = false;
    this.h_grow_direction = GROW_DIRECTION_END;
    this.v_grow_direction = GROW_DIRECTION_END;
    this.shortcut_context = 0;

    // Estado interno de layout / DOM.
    this.__dom = null;
    this.__content = null;
    this.__canvas = null;
    this.__dom_parent_override = null;
    this.__hovered = false;
    this.__mouse_pressed = false;
    this.__has_focus = false;
    this.__focus_visible = false;
    this.__event_accepted = false;
    this.__min_dirty = true;
    this.__min_size_cache = new Vector2();
    this.__last_reported_min = new Vector2(-1, -1);
    this.__sort_dirty = true;
    this.__style_cache = Object.create(null);
    this.__content_key = '';
    this.__rect_dirty = true;
    this.__has_canvas = false;
    this.__canvas_dirty = false;
    this.__popup_layer = false;
    this.__debug_highlight = false;
    this.__theme_overrides = {
      colors: new Map(),
      constants: new Map(),
      font_sizes: new Map(),
      styleboxes: new Map(),
      icons: new Map(),
      fonts: new Map(),
    };
    this.__extra_classes = [];
    this.__last_global_rect = new Rect2();
  }

  // ── Propiedades derivadas: position / size ────────────────
  get position() { return this.get_position(); }
  set position(v) { this.set_position(v); }
  get size() { return this.get_size(); }
  set size(v) { this.set_size(v); }
  get custom_minimum_size() { return this.__custom_minimum_size.clone(); }
  set custom_minimum_size(v) { this.set_custom_minimum_size(v); }
  get rotation_degrees() { return this.rotation * 180 / Math.PI; }
  set rotation_degrees(v) { this.rotation = v * Math.PI / 180; this.__mark_rect_dirty(); }

  // ── Ciclo de vida del árbol ───────────────────────────────
  __enter_tree(tree) {
    super.__enter_tree(tree);
    const ui = this.__ui();
    if (ui) ui.register_control(this);
  }
  __exit_tree() {
    const ui = this.__ui();
    if (ui) ui.unregister_control(this);
    this.__remove_dom();
    super.__exit_tree();
  }
  __remove_dom() {
    const el = this.__dom;
    if (el && el.parentNode) {
      try { el.parentNode.removeChild(el); } catch (e) { /* ya estaba fuera */ }
    }
  }

  // ── Rectángulo y geometría ────────────────────────────────
  /** Tamaño del contenedor de referencia (padre Control o viewport). */
  __parent_size() {
    if (this.top_level || this.__popup_layer) return this.get_viewport_rect().size;
    const p = this.get_parent();
    if (p instanceof Control) return p.get_size();
    return this.get_viewport_rect().size;
  }

  /** Rect local (relativo al origen del padre) calculado desde anchors/offsets. */
  get_rect() {
    const pr = this.__parent_size();
    const l = pr.x * this.anchor_left + this.__offset_left;
    const t = pr.y * this.anchor_top + this.__offset_top;
    const r = pr.x * this.anchor_right + this.__offset_right;
    const b = pr.y * this.anchor_bottom + this.__offset_bottom;
    let w = Math.max(0, r - l);
    let h = Math.max(0, b - t);
    const min = this.get_combined_minimum_size();
    if (w < min.x) w = min.x;
    if (h < min.y) h = min.y;
    return new Rect2(l, t, w, h);
  }

  get_position() { const r = this.get_rect(); return new Vector2(r.position.x, r.position.y); }
  set_position(pos) {
    if (!pos) return;
    const p = pos instanceof Vector2 ? pos : new Vector2(pos.x || 0, pos.y || 0);
    const pr = this.__parent_size();
    const oldSize = this.get_size();
    this.__offset_left = p.x - pr.x * this.anchor_left;
    this.__offset_top = p.y - pr.y * this.anchor_top;
    this.__offset_right = this.__offset_left + oldSize.x - pr.x * (this.anchor_right - this.anchor_left);
    this.__offset_bottom = this.__offset_top + oldSize.y - pr.y * (this.anchor_bottom - this.anchor_top);
    this.__mark_rect_dirty();
  }
  get_size() { const r = this.get_rect(); return new Vector2(r.size.x, r.size.y); }
  set_size(size) {
    if (!size) return;
    const s = size instanceof Vector2 ? size : new Vector2(size.x || 0, size.y || 0);
    const min = this.get_combined_minimum_size();
    const w = Math.max(s.x, min.x);
    const h = Math.max(s.y, min.y);
    const pr = this.__parent_size();
    const l = pr.x * this.anchor_left + this.__offset_left;
    const t = pr.y * this.anchor_top + this.__offset_top;
    this.__offset_right = l + w - pr.x * this.anchor_right;
    this.__offset_bottom = t + h - pr.y * this.anchor_bottom;
    this.__mark_rect_dirty();
  }

  set_global_position(pos) {
    if (this.top_level || !(this.get_parent() instanceof Control)) { this.set_position(pos); return; }
    const parentT = this.get_parent().get_global_transform_2d();
    this.set_position(parentT.affine_inverse().xform(pos));
  }
  get_global_position() { return this.get_global_transform_2d().origin; }

  /** Transformada local: posición + rotación + escala alrededor de pivot_offset. */
  get_transform_2d() {
    const r = this.get_rect();
    const sx = this.scale.x, sy = this.scale.y;
    const c = Math.cos(this.rotation), s = Math.sin(this.rotation);
    const bx = new Vector2(c * sx, s * sx);
    const by = new Vector2(-s * sy, c * sy);
    const piv = this.pivot_offset;
    const ox = r.position.x + piv.x - (bx.x * piv.x + by.x * piv.y);
    const oy = r.position.y + piv.y - (bx.y * piv.x + by.y * piv.y);
    return new Transform2D(bx, by, new Vector2(ox, oy));
  }
  get_transform() { return this.get_transform_2d(); }
  get_global_transform_2d() {
    const t = this.get_transform_2d();
    const p = this.get_parent();
    if (this.top_level || !(p instanceof Control)) return t;
    return p.get_global_transform_2d().mul(t);
  }
  get_global_transform() { return this.get_global_transform_2d(); }

  /** Rect en coordenadas de pantalla (viewport), con rotación/escala aplicadas. */
  get_global_rect() {
    const t = this.get_global_transform_2d();
    const s = this.get_size();
    const p0 = t.xform(new Vector2(0, 0));
    const p1 = t.xform(new Vector2(s.x, 0));
    const p2 = t.xform(new Vector2(s.x, s.y));
    const p3 = t.xform(new Vector2(0, s.y));
    const minx = Math.min(p0.x, p1.x, p2.x, p3.x);
    const miny = Math.min(p0.y, p1.y, p2.y, p3.y);
    const maxx = Math.max(p0.x, p1.x, p2.x, p3.x);
    const maxy = Math.max(p0.y, p1.y, p2.y, p3.y);
    const rect = new Rect2(minx, miny, maxx - minx, maxy - miny);
    this.__last_global_rect = rect;
    return rect;
  }

  /** ¿El punto (en coordenadas de viewport) cae dentro de este control? */
  has_point_global(point) {
    const local = this.get_global_transform_2d().affine_inverse().xform(point);
    const s = this.get_size();
    return local.x >= 0 && local.y >= 0 && local.x <= s.x && local.y <= s.y;
  }

  get_viewport_rect() {
    if (this.__tree?.get_viewport_rect) {
      try { return this.__tree.get_viewport_rect(); } catch (e) { /* sigue */ }
    }
    const ui = this.__ui();
    if (ui) return ui.get_viewport_rect();
    return new Rect2(0, 0, 1152, 648);
  }
  get_global_mouse_position() {
    const ui = this.__ui();
    if (ui) return ui.get_mouse_position();
    return this.__tree?.root?.get_mouse_position?.() ?? new Vector2();
  }
  get_local_mouse_position() {
    return this.get_global_transform_2d().affine_inverse().xform(this.get_global_mouse_position());
  }
  get_viewport() { return this.__tree?.root ?? null; }
  get_window() { return this.__tree?.root ?? null; }

  // ── Anchors y offsets ────────────────────────────────────
  set_anchor(side, anchor, keep_offset = false) {
    const names = ['anchor_left', 'anchor_top', 'anchor_right', 'anchor_bottom'];
    const pr = this.__parent_size();
    const oldRect = this.get_rect();
    this[names[side]] = anchor;
    if (keep_offset) {
      // Conservamos el rect visual: recalculamos offsets con el nuevo ancla.
      const anchorPx = [pr.x * this.anchor_left, pr.y * this.anchor_top, pr.x * this.anchor_right, pr.y * this.anchor_bottom];
      this.__offset_left = oldRect.position.x - anchorPx[0];
      this.__offset_top = oldRect.position.y - anchorPx[1];
      this.__offset_right = oldRect.position.x + oldRect.size.x - anchorPx[2];
      this.__offset_bottom = oldRect.position.y + oldRect.size.y - anchorPx[3];
    }
    this.__mark_rect_dirty();
  }
  get_anchor(side) { return [this.anchor_left, this.anchor_top, this.anchor_right, this.anchor_bottom][side] || 0; }

  set_anchor_and_offset(side, anchor, offset) {
    this.set_anchor(side, anchor, false);
    this.set_offset(side, offset);
  }
  set_offset(side, offset) {
    const names = ['__offset_left', '__offset_top', '__offset_right', '__offset_bottom'];
    this[names[side]] = offset;
    this.__mark_rect_dirty();
  }
  get_offset(side) { return [this.__offset_left, this.__offset_top, this.__offset_right, this.__offset_bottom][side] || 0; }

  set_anchors_preset(preset, keep_offsets = false) {
    const a = PRESET_ANCHORS[preset] || PRESET_ANCHORS[PRESET_TOP_LEFT];
    const pr = this.__parent_size();
    const oldRect = this.get_rect();
    this.anchor_left = a[0]; this.anchor_top = a[1]; this.anchor_right = a[2]; this.anchor_bottom = a[3];
    if (keep_offsets) {
      this.__offset_left = oldRect.position.x - pr.x * a[0];
      this.__offset_top = oldRect.position.y - pr.y * a[1];
      this.__offset_right = oldRect.position.x + oldRect.size.x - pr.x * a[2];
      this.__offset_bottom = oldRect.position.y + oldRect.size.y - pr.y * a[3];
    } else {
      this.__offset_left = 0; this.__offset_top = 0; this.__offset_right = 0; this.__offset_bottom = 0;
    }
    this.layout_mode = LAYOUT_MODE_ANCHORS;
    this.__mark_rect_dirty();
  }

  /**
   * Ajusta los offsets para que el control encaje en el rectángulo del preset.
   * resize_mode decide si se conserva el tamaño mínimo, el ancho, el alto o el tamaño.
   */
  set_offsets_preset(preset, resize_mode = PRESET_MODE_MINSIZE, margin = 0) {
    const pr = this.__parent_size();
    const min = this.get_combined_minimum_size();
    const cur = this.get_size();
    let w = cur.x, h = cur.y;
    if (resize_mode === PRESET_MODE_MINSIZE) { w = min.x; h = min.y; }
    else if (resize_mode === PRESET_MODE_KEEP_WIDTH) { h = min.y; }
    else if (resize_mode === PRESET_MODE_KEEP_HEIGHT) { w = min.x; }
    // Rect destino usando los anchors actuales: si el ancla es un punto el rect
    // se alinea respecto a ese punto (0 = izquierda, 0.5 = centro, 1 = derecha);
    // si es un tramo (left < right) el control se estira para llenarlo.
    const al = pr.x * this.anchor_left, ar = pr.x * this.anchor_right;
    const at = pr.y * this.anchor_top, ab = pr.y * this.anchor_bottom;
    void preset;
    let x, y;
    if (Math.abs(this.anchor_left - this.anchor_right) < 1e-6) x = al - w * this.anchor_left;
    else { x = al; w = Math.max(w, ar - al); }
    if (Math.abs(this.anchor_top - this.anchor_bottom) < 1e-6) y = at - h * this.anchor_top;
    else { y = at; h = Math.max(h, ab - at); }
    x += margin; y += margin; w = Math.max(0, w - margin * 2); h = Math.max(0, h - margin * 2);
    this.__offset_left = x - al;
    this.__offset_top = y - at;
    this.__offset_right = x + w - ar;
    this.__offset_bottom = y + h - ab;
    this.__mark_rect_dirty();
  }

  set_anchors_and_offsets_preset(preset, resize_mode = PRESET_MODE_MINSIZE, margin = 0) {
    this.set_anchors_preset(preset, false);
    this.set_offsets_preset(preset, resize_mode, margin);
  }

  get_anchor_preset_name() { return PRESET_NAMES[this.__current_preset()] || 'custom'; }
  __current_preset() {
    for (let i = 0; i < PRESET_NAMES.length; i++) {
      const a = PRESET_ANCHORS[i];
      if (Math.abs(a[0] - this.anchor_left) < 1e-6 && Math.abs(a[1] - this.anchor_top) < 1e-6 &&
        Math.abs(a[2] - this.anchor_right) < 1e-6 && Math.abs(a[3] - this.anchor_bottom) < 1e-6) return i;
    }
    return -1;
  }

  // ── Tamaño mínimo ────────────────────────────────────────
  /** Tamaño mínimo propio (los widgets lo sobrescriben con _get_minimum_size). */
  get_minimum_size() {
    if (this.__min_dirty) {
      this.__min_size_cache = this._get_minimum_size() || new Vector2();
      this.__min_dirty = false;
    }
    return this.__min_size_cache.clone();
  }
  _get_minimum_size() { return new Vector2(); }
  get_combined_minimum_size() {
    const m = this.get_minimum_size();
    const c = this.__custom_minimum_size;
    return new Vector2(Math.max(m.x, c.x), Math.max(m.y, c.y));
  }
  set_custom_minimum_size(size) {
    this.__custom_minimum_size = size instanceof Vector2 ? size.clone() : new Vector2(size?.x || 0, size?.y || 0);
    this.update_minimum_size();
  }
  update_minimum_size() {
    this.__min_dirty = true;
    const p = this.get_parent();
    if (p instanceof Control) p.queue_sort();
    const ui = this.__ui();
    if (ui) ui.dirty = true;
  }
  __check_minimum_size() {
    const m = this.get_combined_minimum_size();
    if (Math.abs(m.x - this.__last_reported_min.x) > 0.01 || Math.abs(m.y - this.__last_reported_min.y) > 0.01) {
      this.__last_reported_min = m;
      this.emit_signal('minimum_size_changed');
      return true;
    }
    return false;
  }

  // ── Layout ───────────────────────────────────────────────
  /** Marca el control (y sus ancestros contenedores) para recalcular layout. */
  queue_sort() {
    if (this.__sorting) return;
    this.__sort_dirty = true;
    const p = this.get_parent();
    if (p instanceof Control) p.queue_sort();
    const ui = this.__ui();
    if (ui) ui.dirty = true;
  }
  __mark_rect_dirty() {
    this.__rect_dirty = true;
    const ui = this.__ui();
    if (ui) ui.dirty = true;
    // Propaga hacia arriba para que el padre vuelva a colocar a sus hijos.
    const p = this.get_parent();
    if (p instanceof Control && this.layout_mode === LAYOUT_MODE_CONTAINER) p.queue_sort();
  }
  is_layout_rtl() {
    if (this.layout_direction === LAYOUT_DIRECTION_RTL) return true;
    if (this.layout_direction === LAYOUT_DIRECTION_INHERITED) {
      let p = this.get_parent();
      while (p instanceof Control) {
        if (p.layout_direction === LAYOUT_DIRECTION_RTL) return true;
        if (p.layout_direction !== LAYOUT_DIRECTION_INHERITED && p.layout_direction !== LAYOUT_DIRECTION_LOCALE) return false;
        p = p.get_parent();
      }
    }
    return false;
  }

  /**
   * Recorre el árbol en preorden: primero el layout propio (los contenedores
   * colocan a sus hijos), después el DOM y por último los hijos.
   */
  __update_layout_tree() {
    if (!this.is_visible_in_tree()) {
      if (this.__dom && this.__dom.style.display !== 'none') this.__dom.style.display = 'none';
      return;
    }
    if (this.__sort_dirty) {
      this.__sort_dirty = false;
      if (typeof this.sort_children === 'function') this.sort_children();
    }
    this.__check_minimum_size();
    this.__sync_dom();
    if (this.__has_custom_draw() && this.__redraw_queued) this.__render_canvas();
    for (const c of this.__children) {
      if (c instanceof Control) c.__update_layout_tree();
    }
  }

  // ── DOM ──────────────────────────────────────────────────
  __ui() { return globalThis.__ui_manager || null; }

  /** Elemento contenedor donde debe colgarse el div de este control. */
  __dom_parent() {
    if (this.__dom_parent_override) return this.__dom_parent_override;
    const ui = this.__ui();
    if (this.top_level || this.__popup_layer) return ui?.overlay || null;
    const p = this.get_parent();
    if (p instanceof Control) return p.__ensure_dom();
    return ui?.overlay || null;
  }

  __ensure_dom() {
    if (this.__dom) {
      const parent = this.__dom_parent();
      if (parent && this.__dom.parentNode !== parent) parent.appendChild(this.__dom);
      return this.__dom;
    }
    if (typeof document === 'undefined' || !document.createElement) return null;
    const el = document.createElement('div');
    el.className = 'gd-control gd-' + String(this.get_class()).toLowerCase();
    if (this.__extra_classes.length) el.className += ' ' + this.__extra_classes.join(' ');
    try {
      el.setAttribute('data-gd-class', this.get_class());
      el.setAttribute('data-gd-name', this.name || '');
      el.__gd_control = this;
    } catch (e) { /* entorno DOM limitado */ }
    el.style.position = 'absolute';
    el.style.boxSizing = 'border-box';
    el.style.margin = '0';
    el.style.padding = '0';
    el.style.border = '0 solid transparent';
    // El overlay hace el picking; los divs no capturan eventos nativos.
    el.style.pointerEvents = 'none';
    el.style.userSelect = 'none';
    el.style.fontFamily = get_font_family();
    el.style.fontSize = px(this.get_theme_font_size('font_size'));
    el.style.lineHeight = px(line_height(this.get_theme_font_size('font_size')));
    el.style.color = css_color(this.get_theme_color('font_color'));
    el.style.whiteSpace = 'nowrap';
    this.__dom = el;
    this.__style_cache = Object.create(null);
    this.__build_dom(el);
    const parent = this.__dom_parent();
    if (parent) parent.appendChild(el);
    return el;
  }

  /** Punto de extensión para que los widgets creen su estructura interna. */
  __build_dom(el) { void el; }

  /** Punto de extensión: aplica estilo propio (fondo, bordes…) al div. */
  __sync_style(el) { void el; }

  /** Punto de extensión: actualiza el contenido (texto, filas, porcentajes…). */
  __sync_content(el) { void el; }

  /** Asigna un estilo solo si cambió (evita recálculos de estilo del navegador). */
  __set_style(el, prop, value) {
    if (this.__style_cache[prop] === value) return;
    this.__style_cache[prop] = value;
    el.style[prop] = value;
  }

  /** Modulate efectivo: acumula modulate/self_modulate de todos los ancestros. */
  get_effective_modulate() {
    let r = this.self_modulate.r * this.modulate.r;
    let g = this.self_modulate.g * this.modulate.g;
    let b = this.self_modulate.b * this.modulate.b;
    let a = this.self_modulate.a * this.modulate.a;
    let p = this.get_parent();
    while (p instanceof Control) {
      r *= p.modulate.r; g *= p.modulate.g; b *= p.modulate.b; a *= p.modulate.a;
      p = p.get_parent();
    }
    return new Color(r, g, b, a);
  }

  /** Sincroniza el rect, la visibilidad y los estilos del div con el estado Godot. */
  __sync_dom() {
    const dom = this.__ensure_dom();
    if (!dom) return;
    const rect = this.get_rect();
    const st = this.__style_cache;
    const left = px(rect.position.x);
    const top = px(rect.position.y);
    const width = px(rect.size.x);
    const height = px(rect.size.y);
    if (st.left !== left) { dom.style.left = left; st.left = left; }
    if (st.top !== top) { dom.style.top = top; st.top = top; }
    if (st.width !== width) { dom.style.width = width; st.width = width; }
    if (st.height !== height) { dom.style.height = height; st.height = height; }

    const visible = this.is_visible_in_tree();
    const display = visible ? '' : 'none';
    if (st.display !== display) { dom.style.display = display; st.display = display; }

    let transform = 'none';
    let origin = '0 0';
    if (Math.abs(this.rotation) > 1e-6 || this.scale.x !== 1 || this.scale.y !== 1) {
      transform = `rotate(${this.rotation}rad) scale(${this.scale.x},${this.scale.y})`;
      origin = `${px(this.pivot_offset.x)} ${px(this.pivot_offset.y)}`;
    }
    if (st.transform !== transform) { dom.style.transform = transform; st.transform = transform; }
    if (st.transformOrigin !== origin) { dom.style.transformOrigin = origin; st.transformOrigin = origin; }

    const mod = this.get_effective_modulate();
    const opacity = mod.a < 0.999 ? String(Math.round(mod.a * 1000) / 1000) : '';
    if (st.opacity !== opacity) { dom.style.opacity = opacity; st.opacity = opacity; }

    const overflow = this.clip_contents ? 'hidden' : 'visible';
    if (st.overflow !== overflow) { dom.style.overflow = overflow; st.overflow = overflow; }

    const z = this.z_index ? String(this.z_index) : '';
    if (st.zIndex !== z) { dom.style.zIndex = z; st.zIndex = z; }

    const cursor = CURSOR_CSS[this.mouse_default_cursor_shape] || '';
    if (st.cursor !== cursor) { dom.style.cursor = cursor; st.cursor = cursor; }

    // Color de texto modulado (los widgets que lo usan lo aplican a su span).
    if (mod.r < 0.999 || mod.g < 0.999 || mod.b < 0.999) {
      const c = this.get_theme_color('font_color');
      const m = new Color(c.r * mod.r, c.g * mod.g, c.b * mod.b, 1);
      const css = css_color(m);
      if (st.modColor !== css) { dom.style.color = css; st.modColor = css; }
    } else if (st.modColor && st.modColor !== '') {
      dom.style.color = css_color(this.get_theme_color('font_color'));
      st.modColor = '';
    }

    this.__sync_style(dom);
    this.__sync_content(dom);
  }

  /** Aplica un StyleBox como fondo CSS del div. */
  __apply_stylebox(el, box, prop = 'stylebox') {
    if (!(box instanceof StyleBox)) return;
    const css = box.to_css();
    if (this.__style_cache[prop] === css) return;
    this.__style_cache[prop] = css;
    // Solo tocamos las propiedades declaradas por el StyleBox y limpiamos las
    // que ya no aparecen, para no pisar el resto del estilo del widget.
    const decls = {};
    for (const d of css.split(';')) {
      const i = d.indexOf(':');
      if (i < 0) continue;
      const k = d.slice(0, i).trim();
      const v = d.slice(i + 1).trim();
      if (!k || !v) continue;
      decls[k] = v;
    }
    const prev = this.__style_cache[prop + ':keys'] || [];
    for (const k of prev) if (!(k in decls)) el.style[k] = '';
    for (const k in decls) el.style[k] = decls[k];
    this.__style_cache[prop + ':keys'] = Object.keys(decls);
  }

  /** Devuelve un rect interior reducido por los márgenes de contenido del StyleBox. */
  __content_rect(box) {
    const s = this.get_size();
    if (!(box instanceof StyleBox)) return new Rect2(0, 0, s.x, s.y);
    const l = box.get_content_margin(SIDE_LEFT);
    const t = box.get_content_margin(SIDE_TOP);
    const r = box.get_content_margin(SIDE_RIGHT);
    const b = box.get_content_margin(SIDE_BOTTOM);
    return new Rect2(l, t, Math.max(0, s.x - l - r), Math.max(0, s.y - t - b));
  }

  // ── Dibujo en canvas interno (para _draw personalizado) ───
  __has_custom_draw() {
    return !!this.__use_canvas_draw || !!(this.__script_instance?.has_method?.('_draw'));
  }
  queue_redraw() {
    super.queue_redraw();
    this.__canvas_dirty = true;
    const ui = this.__ui();
    if (ui) ui.dirty = true;
  }
  __redraw() {
    super.__redraw();
    this.__canvas_dirty = true;
    this.__render_canvas();
  }
  __ensure_canvas() {
    const dom = this.__dom;
    if (!dom || typeof document === 'undefined') return null;
    if (this.__canvas) return this.__canvas;
    const cv = document.createElement('canvas');
    cv.className = 'gd-canvas';
    cv.style.position = 'absolute';
    cv.style.left = '0';
    cv.style.top = '0';
    cv.style.pointerEvents = 'none';
    dom.appendChild(cv);
    this.__canvas = cv;
    return cv;
  }
  __render_canvas() {
    const cv = this.__ensure_canvas();
    if (!cv || typeof cv.getContext !== 'function') return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const ui = this.__ui();
    const dpr = (globalThis.devicePixelRatio || 1) * (ui?.scale || 1);
    const s = this.get_size();
    const w = Math.max(1, Math.round(s.x * dpr));
    const h = Math.max(1, Math.round(s.y * dpr));
    if (cv.width !== w) cv.width = w;
    if (cv.height !== h) cv.height = h;
    cv.style.width = px(s.x);
    cv.style.height = px(s.y);
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.scale(dpr, dpr);
    for (const cmd of this.__draw_cmds) {
      try { this.__draw_command(ctx, cmd); } catch (e) { /* comando no soportado */ }
    }
    ctx.restore();
    this.__canvas_dirty = false;
  }
  __draw_command(ctx, cmd) {
    switch (cmd.t) {
      case 'rect':
        ctx.fillStyle = css_color(cmd.color);
        if (cmd.filled === false) {
          ctx.strokeStyle = css_color(cmd.color);
          ctx.lineWidth = Math.max(1, cmd.width || 1);
          ctx.strokeRect(cmd.rect.position.x, cmd.rect.position.y, cmd.rect.size.x, cmd.rect.size.y);
        } else {
          ctx.fillRect(cmd.rect.position.x, cmd.rect.position.y, cmd.rect.size.x, cmd.rect.size.y);
        }
        break;
      case 'circle':
        ctx.beginPath();
        ctx.arc(cmd.position.x, cmd.position.y, Math.max(0, cmd.radius), 0, Math.PI * 2);
        if (cmd.filled === false) { ctx.strokeStyle = css_color(cmd.color); ctx.lineWidth = Math.max(1, cmd.width || 1); ctx.stroke(); }
        else { ctx.fillStyle = css_color(cmd.color); ctx.fill(); }
        break;
      case 'line':
        ctx.strokeStyle = css_color(cmd.color);
        ctx.lineWidth = Math.max(1, cmd.width || 1);
        ctx.beginPath();
        ctx.moveTo(cmd.from.x, cmd.from.y);
        ctx.lineTo(cmd.to.x, cmd.to.y);
        ctx.stroke();
        break;
      case 'dashed_line': {
        ctx.strokeStyle = css_color(cmd.color);
        ctx.lineWidth = Math.max(1, cmd.width || 1);
        ctx.setLineDash([cmd.dash, cmd.dash]);
        ctx.beginPath();
        ctx.moveTo(cmd.from.x, cmd.from.y);
        ctx.lineTo(cmd.to.x, cmd.to.y);
        ctx.stroke();
        ctx.setLineDash([]);
        break;
      }
      case 'polyline': {
        ctx.strokeStyle = css_color(cmd.color);
        ctx.lineWidth = Math.max(1, cmd.width || 1);
        ctx.beginPath();
        cmd.points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
        ctx.stroke();
        break;
      }
      case 'arc':
        ctx.strokeStyle = css_color(cmd.color);
        ctx.lineWidth = Math.max(1, cmd.width || 1);
        ctx.beginPath();
        ctx.arc(cmd.center.x, cmd.center.y, cmd.radius, cmd.start_angle, cmd.end_angle);
        ctx.stroke();
        break;
      case 'string':
        ctx.fillStyle = css_color(cmd.modulate);
        ctx.font = `${cmd.font_size || 13}px ${get_font_family()}`;
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(cmd.text, cmd.pos.x, cmd.pos.y);
        break;
      case 'stylebox':
        if (cmd.style?.draw) cmd.style.draw(ctx, cmd.rect, 1);
        break;
      case 'texture':
      case 'texture_region': {
        const url = cmd.texture?.__url || cmd.texture?.src || cmd.texture?.url;
        if (!url || typeof Image === 'undefined') break;
        const img = new Image();
        img.src = url;
        img.onload = () => {
          try {
            if (cmd.rect) ctx.drawImage(img, cmd.rect.position.x, cmd.rect.position.y, cmd.rect.size.x, cmd.rect.size.y);
            else ctx.drawImage(img, cmd.position.x, cmd.position.y);
          } catch (e) { /* textura aún no cargada */ }
        };
        break;
      }
      default:
        break;
    }
  }

  // ── Visibilidad ──────────────────────────────────────────
  show() {
    if (this.visible) return;
    super.show();
    if (this.__dom) this.__dom.style.display = this.is_visible_in_tree() ? '' : 'none';
    const ui = this.__ui();
    if (ui) ui.dirty = true;
  }
  hide() {
    if (!this.visible) return;
    super.hide();
    if (this.__dom) this.__dom.style.display = 'none';
    if (this.has_focus()) this.release_focus();
    const ui = this.__ui();
    if (ui) ui.dirty = true;
  }

  // ── Ratón / GUI ──────────────────────────────────────────
  /** Procesa el evento interno del widget; devuelve true si lo consume. */
  __handle_gui_event(event) { void event; return false; }

  /** Método virtual de Godot: se llama para cada evento GUI que llega al control. */
  _gui_input(event) {
    this.__call_script('_gui_input', [event]);
    this.emit_signal('gui_input', event);
  }

  /** Despacha un evento GUI: comportamiento del widget + señal/script. */
  __dispatch_gui(event) {
    if (!this.is_visible_in_tree() || this.mouse_filter === MOUSE_FILTER_IGNORE) return false;
    this.__event_accepted = false;
    event.__accepted = false;
    let consumed = false;
    try { consumed = this.__handle_gui_event(event) === true; } catch (e) { console.error(`[${this.name}] __handle_gui_event:`, e); }
    try { this._gui_input(event); } catch (e) { console.error(`[${this.name}] _gui_input:`, e); }
    return consumed || this.__event_accepted || event.__accepted;
  }

  accept_event() {
    this.__event_accepted = true;
    const ui = this.__ui();
    if (ui) ui.mark_input_handled();
    const vp = this.__tree?.root;
    if (vp && vp.set_input_as_handled) vp.set_input_as_handled();
  }
  is_inside_gui_dispatch() { return !!this.__inside_gui_dispatch; }

  __on_mouse_enter() {
    if (this.__hovered) return;
    this.__hovered = true;
    this.notification(NOTIFICATION_MOUSE_ENTER);
    this.emit_signal('mouse_entered');
    this.__mouse_entered_impl();
  }
  __on_mouse_exit() {
    if (!this.__hovered) return;
    this.__hovered = false;
    this.notification(NOTIFICATION_MOUSE_EXIT);
    this.emit_signal('mouse_exited');
    this.__mouse_exited_impl();
  }
  __mouse_entered_impl() {}
  __mouse_exited_impl() {}
  is_hovered() { return this.__hovered; }

  // ── Foco ─────────────────────────────────────────────────
  grab_focus() {
    const ui = this.__ui();
    if (ui) { ui.set_focus(this); return; }
    if (this.__has_focus) return;
    this.__has_focus = true;
    this.notification(NOTIFICATION_FOCUS_ENTER);
    this.emit_signal('focus_entered');
  }
  release_focus() {
    const ui = this.__ui();
    if (ui) { ui.release_focus(this); return; }
    if (!this.__has_focus) return;
    this.__has_focus = false;
    this.notification(NOTIFICATION_FOCUS_EXIT);
    this.emit_signal('focus_exited');
  }
  has_focus() { return this.__has_focus; }
  is_focus_owner() {
    const ui = this.__ui();
    if (ui) return ui.focused === this;
    return this.__has_focus;
  }
  find_next_valid_focus() {
    const ui = this.__ui();
    return ui ? ui.find_next_focus(this) : null;
  }
  find_prev_valid_focus() {
    const ui = this.__ui();
    return ui ? ui.find_next_focus(this, true) : null;
  }
  set_focus_mode(mode) { this.focus_mode = mode; }
  get_focus_mode() { return this.focus_mode; }
  is_focus_visible() { return this.__focus_visible; }

  // ── Tema ─────────────────────────────────────────────────
  /** Tipo de tema efectivo (variación de tipo o clase del control). */
  __theme_type(type) { return type || this.theme_type_variation || this.get_class(); }

  /** Recorre ancestros + tema de proyecto hasta encontrar el ítem. */
  __find_theme_item(kind, name, type) {
    const tn = this.__theme_type(type);
    const map = this.__theme_overrides[kind];
    const ovKey = tn + '::' + name;
    if (map.has(ovKey)) return { found: true, value: map.get(ovKey) };
    const defKey = '::' + name;
    if (map.has(defKey)) return { found: true, value: map.get(defKey) };
    // Cadena de tipos: variación → clase → clases base (CheckBox hereda de Button…).
    const types = [];
    const projectTheme = ThemeDB.get_project_theme();
    const variationBase = projectTheme.get_type_variation_base(tn);
    if (variationBase) types.push(variationBase);
    let t = tn;
    let guard = 0;
    while (t && guard++ < 10) { types.push(t); t = ClassDB.get_parent_class(t); }
    types.push('');
    const lookup = (th, tt) => {
      if (!th) return null;
      if (th['has_' + kind]?.(name, tt)) return { found: true, value: th['get_' + kind](name, tt) };
      return null;
    };
    let n = this;
    while (n) {
      if (n instanceof Control && n.theme) {
        const th = n.theme;
        for (const tt of types) {
          const r = lookup(th, tt);
          if (r) return r;
        }
      }
      n = n.get_parent();
    }
    for (const tt of types) {
      const r = lookup(projectTheme, tt);
      if (r) return r;
    }
    return { found: false, value: null };
  }

  get_theme_color(name, type = '') {
    const r = this.__find_theme_item('color', name, type);
    return r.found ? (r.value instanceof Color ? r.value.clone() : new Color(String(r.value))) : new Color(1, 1, 1, 1);
  }
  get_theme_stylebox(name, type = '') {
    const r = this.__find_theme_item('stylebox', name, type);
    return r.found && r.value instanceof StyleBox ? r.value : new StyleBoxEmpty();
  }
  get_theme_font_size(name, type = '') {
    const r = this.__find_theme_item('font_size', name, type);
    if (r.found) return Number(r.value) || ThemeDB.fallback_font_size;
    const def = this.__find_theme_item('font_size', 'font_size', type);
    return def.found ? Number(def.value) : ThemeDB.fallback_font_size;
  }
  get_theme_constant(name, type = '') {
    const r = this.__find_theme_item('constant', name, type);
    return r.found ? Number(r.value) : 0;
  }
  get_theme_icon(name, type = '') {
    const r = this.__find_theme_item('icon', name, type);
    return r.found ? r.value : null;
  }
  get_theme_font(name, type = '') {
    const r = this.__find_theme_item('font', name, type);
    return r.found ? r.value : ThemeDB.get_fallback_font();
  }
  get_theme_default_font() { return ThemeDB.get_fallback_font(); }
  get_theme_default_font_size() { return this.get_theme_font_size('font_size'); }
  get_theme_default_base_scale() { return ThemeDB.fallback_base_scale; }

  add_theme_color_override(name, color) { this.__theme_overrides.colors.set(this.__theme_type('') + '::' + name, color); this.__refresh_theme(); }
  add_theme_stylebox_override(name, box) { this.__theme_overrides.styleboxes.set(this.__theme_type('') + '::' + name, box); this.__refresh_theme(); }
  add_theme_font_size_override(name, size) { this.__theme_overrides.font_sizes.set(this.__theme_type('') + '::' + name, size); this.__refresh_theme(); }
  add_theme_constant_override(name, value) { this.__theme_overrides.constants.set(this.__theme_type('') + '::' + name, value); this.__refresh_theme(); }
  add_theme_icon_override(name, icon) { this.__theme_overrides.icons.set(this.__theme_type('') + '::' + name, icon); this.__refresh_theme(); }
  remove_theme_color_override(name) { this.__theme_overrides.colors.delete(this.__theme_type('') + '::' + name); this.__refresh_theme(); }
  remove_theme_stylebox_override(name) { this.__theme_overrides.styleboxes.delete(this.__theme_type('') + '::' + name); this.__refresh_theme(); }
  remove_theme_font_size_override(name) { this.__theme_overrides.font_sizes.delete(this.__theme_type('') + '::' + name); this.__refresh_theme(); }
  remove_theme_constant_override(name) { this.__theme_overrides.constants.delete(this.__theme_type('') + '::' + name); this.__refresh_theme(); }
  has_theme_color_override(name) { return this.__theme_overrides.colors.has(this.__theme_type('') + '::' + name); }
  has_theme_stylebox_override(name) { return this.__theme_overrides.styleboxes.has(this.__theme_type('') + '::' + name); }
  __refresh_theme() {
    this.__style_cache = Object.create(null);
    this.__content_key = '';
    this.__min_dirty = true;
    const ui = this.__ui();
    if (ui) ui.dirty = true;
  }

  // ── Varios ───────────────────────────────────────────────
  /** Llamado cada frame por UIManager (parpadeo de cursor, animaciones…). */
  __tick(dt) { void dt; }

  get_parent_control() {
    const p = this.get_parent();
    return p instanceof Control ? p : null;
  }

  /** El contenedor coloca al hijo en un rect exacto (coordenadas del padre). */
  fit_child_in_rect(child, rect) {
    if (!(child instanceof Control)) return;
    child.anchor_left = 0; child.anchor_top = 0; child.anchor_right = 0; child.anchor_bottom = 0;
    child.layout_mode = LAYOUT_MODE_CONTAINER;
    child.__offset_left = rect.position.x;
    child.__offset_top = rect.position.y;
    child.__offset_right = rect.position.x + rect.size.x;
    child.__offset_bottom = rect.position.y + rect.size.y;
    child.__mark_rect_dirty();
  }

  /** Alineación/estiramiento de un hijo según sus size_flags dentro de una celda. */
  fit_child_in_cell(child, cell, expand_h = false, expand_v = false) {
    const min = child.get_combined_minimum_size();
    const hf = child.size_flags_horizontal;
    const vf = child.size_flags_vertical;
    let x = cell.position.x, w = cell.size.x;
    let y = cell.position.y, h = cell.size.y;
    if (!expand_h && !(hf & SIZE_FILL)) {
      w = Math.min(min.x, cell.size.x);
      if (hf === SIZE_SHRINK_CENTER) x += (cell.size.x - w) / 2;
      else if (hf === SIZE_SHRINK_END) x += cell.size.x - w;
    }
    if (!expand_v && !(vf & SIZE_FILL)) {
      h = Math.min(min.y, cell.size.y);
      if (vf === SIZE_SHRINK_CENTER) y += (cell.size.y - h) / 2;
      else if (vf === SIZE_SHRINK_END) y += cell.size.y - h;
    }
    this.fit_child_in_rect(child, new Rect2(x, y, w, h));
  }

  /** Notificación de Godot (visibilidad, dibujo…). */
  _notification(what) {
    if (what === NOTIFICATION_DRAW) {
      this.__canvas_dirty = true;
    } else if (what === NOTIFICATION_VISIBILITY_CHANGED) {
      if (this.__dom) this.__dom.style.display = this.is_visible_in_tree() ? '' : 'none';
    }
  }

  /** Depuración: texto corto con clase, nombre y rect. */
  __debug_string() {
    const r = this.get_global_rect();
    return `${this.name || this.get_class()} ${Math.round(r.position.x)},${Math.round(r.position.y)} ${Math.round(r.size.x)}x${Math.round(r.size.y)}`;
  }
}

ClassDB.register_class(Control, {
  name: 'Control',
  base: 'CanvasItem',
  category: 'UI',
  icon: 'control',
  properties: [
    { name: 'position', type: 'Vector2', default: () => new Vector2() },
    { name: 'size', type: 'Vector2', default: () => new Vector2() },
    { name: 'anchor_left', type: 'float', default: 0 },
    { name: 'anchor_top', type: 'float', default: 0 },
    { name: 'anchor_right', type: 'float', default: 0 },
    { name: 'anchor_bottom', type: 'float', default: 0 },
    { name: 'offset_left', type: 'float', default: 0 },
    { name: 'offset_top', type: 'float', default: 0 },
    { name: 'offset_right', type: 'float', default: 0 },
    { name: 'offset_bottom', type: 'float', default: 0 },
    { name: 'pivot_offset', type: 'Vector2', default: () => new Vector2() },
    { name: 'rotation', type: 'float', default: 0, hint: 'rad' },
    { name: 'rotation_degrees', type: 'float', default: 0 },
    { name: 'scale', type: 'Vector2', default: () => new Vector2(1, 1) },
    { name: 'layout_mode', type: 'int', default: 0 },
    { name: 'size_flags_horizontal', type: 'int', default: 1 },
    { name: 'size_flags_vertical', type: 'int', default: 1 },
    { name: 'size_flags_stretch_ratio', type: 'float', default: 1 },
    { name: 'custom_minimum_size', type: 'Vector2', default: () => new Vector2() },
    { name: 'mouse_filter', type: 'int', default: 0 },
    { name: 'mouse_default_cursor_shape', type: 'int', default: 0 },
    { name: 'focus_mode', type: 'int', default: 0 },
    { name: 'tooltip_text', type: 'String', default: '' },
    { name: 'theme_type_variation', type: 'String', default: '' },
    { name: 'theme', type: 'Theme', default: null },
    { name: 'clip_contents', type: 'bool', default: false },
    { name: 'layout_direction', type: 'int', default: 0 },
    { name: 'modulate', type: 'Color', default: () => new Color(1, 1, 1, 1) },
    { name: 'self_modulate', type: 'Color', default: () => new Color(1, 1, 1, 1) },
  ],
  signals: [
    'resized', 'gui_input', 'mouse_entered', 'mouse_exited', 'focus_entered', 'focus_exited',
    'minimum_size_changed', 'visibility_changed', 'size_flags_changed', 'theme_changed',
  ],
  brief: 'Nodo base de la interfaz de usuario, dibujado sobre el overlay DOM.',
});

// ── Alias de propiedades offset_* (Godot usa offset_left en scripts) ──
// Definimos getters/setters para mantener la API de Godot sin duplicar estado.
for (const [prop, field] of [
  ['offset_left', '__offset_left'], ['offset_top', '__offset_top'],
  ['offset_right', '__offset_right'], ['offset_bottom', '__offset_bottom'],
]) {
  Object.defineProperty(Control.prototype, prop, {
    get() { return this[field]; },
    set(v) { this[field] = Number(v) || 0; this.__mark_rect_dirty(); },
    configurable: true,
  });
}

// Exportamos una lista de helpers para otros módulos de UI.
export const CONTROL_PRESETS = PRESET_NAMES;
export { PRESET_ANCHORS };
