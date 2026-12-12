/**
 * containers.js — Contenedores de la interfaz (equivalente a los Container de Godot 4).
 *
 * Un Container no dibuja a sus hijos con anchors: los coloca él mismo en cada
 * pasada de layout (posición y tamaño exactos), respetando tamaño mínimo,
 * size_flags (FILL/EXPAND), separación, márgenes y alineación. El layout se
 * recalcula solo cuando algo cambia (queue_sort), nunca cada frame.
 */
import { ClassDB } from '../core/class_db.js';
import { Vector2, Rect2, Color } from '../core/variant.js';
import {
  Control, NOTIFICATION_SORT_CHILDREN, LAYOUT_MODE_CONTAINER,
  SIZE_FILL, SIZE_EXPAND, SIZE_EXPAND_FILL, SIZE_SHRINK_CENTER, SIZE_SHRINK_END,
  PRESET_FULL_RECT, MOUSE_FILTER_STOP, FOCUS_ALL, CURSOR_HSIZE, CURSOR_VSIZE,
  CURSOR_ARROW,
} from './control.js';
import { StyleBox, px, css_color, measure_text, line_height, SIDE_LEFT, SIDE_TOP, SIDE_RIGHT, SIDE_BOTTOM } from './theme.js';
import { MOUSE_BUTTON_LEFT, MOUSE_BUTTON_WHEEL_UP, MOUSE_BUTTON_WHEEL_DOWN, KEY_LEFT, KEY_RIGHT, KEY_UP, KEY_DOWN, KEY_PAGEUP, KEY_PAGEDOWN, KEY_HOME, KEY_END } from '../core/input.js';

// Alineaciones de BoxContainer y FlowContainer.
export const ALIGNMENT_BEGIN = 0;
export const ALIGNMENT_CENTER = 1;
export const ALIGNMENT_END = 2;

// Modos de scroll de ScrollContainer.
export const SCROLL_MODE_DISABLED = 0;
export const SCROLL_MODE_AUTO = 1;
export const SCROLL_MODE_SHOW_ALWAYS = 2;
export const SCROLL_MODE_SHOW_NEVER = 3;

// Modos de estiramiento de AspectRatioContainer.
export const STRETCH_WIDTH_CONTROLS_HEIGHT = 0;
export const STRETCH_HEIGHT_CONTROLS_WIDTH = 1;
export const STRETCH_FIT = 2;
export const STRETCH_COVER = 3;

/** Hijos Control visibles (los contenedores ignoran nodos que no son Control). */
export function visible_control_children(node) {
  const out = [];
  for (const c of node.get_children()) {
    if (c instanceof Control && c.visible) out.push(c);
  }
  return out;
}

/** ¿El hijo pide expandirse en el eje indicado? */
function wants_expand(child, vertical) {
  const f = vertical ? child.size_flags_vertical : child.size_flags_horizontal;
  return (f & SIZE_EXPAND) !== 0;
}
function wants_fill(child, vertical) {
  const f = vertical ? child.size_flags_vertical : child.size_flags_horizontal;
  return (f & SIZE_FILL) !== 0;
}

// ═══════════════════════════════════════════════════════════
// CONTAINER (base)
// ═══════════════════════════════════════════════════════════
export class Container extends Control {
  constructor() {
    super();
    this.__sorting = false;
    this.mouse_filter = MOUSE_FILTER_STOP;
  }

  /** Invalida el layout propio y el de todos los contenedores ancestros. */
  queue_sort() {
    if (this.__sorting) return;
    this.__min_dirty = true;
    super.queue_sort();
  }

  add_child(node, force_readable_name = false, internal = 0) {
    const r = super.add_child(node, force_readable_name, internal);
    this.queue_sort();
    return r;
  }
  remove_child(node) {
    const r = super.remove_child(node);
    this.queue_sort();
    return r;
  }

  /** Recoloca a los hijos: script `_sort_children` o implementación nativa. */
  sort_children() {
    if (this.__sorting) return;
    this.__sorting = true;
    try {
      if (this.__script_instance?.has_method?.('_sort_children')) this.__call_script('_sort_children', []);
      else this._sort_children();
    } catch (e) {
      console.error(`[${this.name}] sort_children():`, e);
    } finally {
      this.__sorting = false;
    }
    this.emit_signal('sort_children');
  }
  _sort_children() {}

  _get_minimum_size() { return this.__compute_minimum_size(); }
  /** Tamaño mínimo que necesita el contenedor (lo implementa cada subclase). */
  __compute_minimum_size() { return new Vector2(); }

  _notification(what) {
    if (what === NOTIFICATION_SORT_CHILDREN) this.queue_sort();
    super._notification(what);
  }
}
ClassDB.register_class(Container, {
  name: 'Container', base: 'Control', category: 'UI', icon: 'container', abstract: true,
  properties: [],
  signals: ['sort_children', 'pre_sort_children'],
  brief: 'Base de los nodos que ordenan automáticamente a sus hijos.',
});

// ═══════════════════════════════════════════════════════════
// BOXCONTAINER / HBOX / VBOX
// ═══════════════════════════════════════════════════════════
export class BoxContainer extends Container {
  constructor() {
    super();
    this.alignment = ALIGNMENT_BEGIN;
    this.vertical = false;
  }

  _get_minimum_size() { return this.__compute_minimum_size(); }

  __compute_minimum_size() {
    const kids = visible_control_children(this);
    const vertical = this.vertical;
    const sep = this.get_theme_constant('separation');
    let along = 0, cross = 0;
    for (const c of kids) {
      const m = c.get_combined_minimum_size();
      along += vertical ? m.y : m.x;
      cross = Math.max(cross, vertical ? m.x : m.y);
    }
    if (kids.length > 1) along += sep * (kids.length - 1);
    return vertical ? new Vector2(cross, along) : new Vector2(along, cross);
  }

  _sort_children() {
    const vertical = this.vertical;
    const kids = visible_control_children(this);
    if (kids.length === 0) return;
    const sep = this.get_theme_constant('separation');
    const size = this.get_size();
    const axisLen = vertical ? size.y : size.x;
    const crossLen = vertical ? size.x : size.y;

    const mins = [];
    let minTotal = 0, expandTotal = 0;
    for (const c of kids) {
      const m = c.get_combined_minimum_size();
      mins.push(m);
      minTotal += vertical ? m.y : m.x;
      if (wants_expand(c, vertical)) expandTotal += Math.max(0.01, c.size_flags_stretch_ratio);
    }
    const minAll = minTotal + sep * (kids.length - 1);
    const extra = Math.max(0, axisLen - minAll);
    const useExtra = expandTotal > 0 ? extra : 0;

    let pos = 0;
    if (this.alignment === ALIGNMENT_CENTER) pos = (extra - useExtra) * 0.5;
    else if (this.alignment === ALIGNMENT_END) pos = extra - useExtra;

    for (let i = 0; i < kids.length; i++) {
      const c = kids[i];
      const m = mins[i];
      let minAxis = vertical ? m.y : m.x;
      let alloc = minAxis;
      if (wants_expand(c, vertical) && expandTotal > 0) {
        alloc = minAxis + useExtra * (Math.max(0.01, c.size_flags_stretch_ratio) / expandTotal);
      }
      // Tamaño final en el eje: con FILL ocupa lo asignado; si no, su mínimo.
      let axisSize = wants_fill(c, vertical) ? alloc : Math.min(minAxis, alloc);
      const minCross = vertical ? m.x : m.y;
      let crossSize = crossLen;
      let crossPos = 0;
      const crossFlags = vertical ? c.size_flags_horizontal : c.size_flags_vertical;
      if (!(crossFlags & SIZE_FILL)) {
        crossSize = Math.min(minCross, crossLen);
        if (crossFlags === SIZE_SHRINK_CENTER) crossPos = (crossLen - crossSize) * 0.5;
        else if (crossFlags === SIZE_SHRINK_END) crossPos = crossLen - crossSize;
      }
      const rect = vertical
        ? new Rect2(crossPos, pos, crossSize, axisSize)
        : new Rect2(pos, crossPos, axisSize, crossSize);
      this.fit_child_in_rect(c, rect);
      pos += axisSize + sep;
    }
  }
}
ClassDB.register_class(BoxContainer, {
  name: 'BoxContainer', base: 'Container', category: 'UI', icon: 'vbox', abstract: true,
  properties: [{ name: 'alignment', type: 'int', default: 0 }],
  brief: 'Contenedor que apila a sus hijos en una fila o columna.',
});

export class HBoxContainer extends BoxContainer {
  constructor() { super(); this.vertical = false; }
}
ClassDB.register_class(HBoxContainer, {
  name: 'HBoxContainer', base: 'BoxContainer', category: 'UI', icon: 'hbox',
  properties: [], brief: 'Contenedor horizontal.',
});

export class VBoxContainer extends BoxContainer {
  constructor() { super(); this.vertical = true; }
}
ClassDB.register_class(VBoxContainer, {
  name: 'VBoxContainer', base: 'BoxContainer', category: 'UI', icon: 'vbox',
  properties: [], brief: 'Contenedor vertical.',
});

// ═══════════════════════════════════════════════════════════
// GRIDCONTAINER
// ═══════════════════════════════════════════════════════════
export class GridContainer extends Container {
  constructor() {
    super();
    this.columns = 2;
  }
  __grid() {
    const cols = Math.max(1, this.columns | 0);
    const kids = visible_control_children(this);
    const rows = Math.ceil(kids.length / cols);
    const colMin = new Array(cols).fill(0);
    const rowMin = new Array(rows).fill(0);
    const colExpand = new Array(cols).fill(false);
    const rowExpand = new Array(rows).fill(false);
    for (let i = 0; i < kids.length; i++) {
      const c = kids[i];
      const m = c.get_combined_minimum_size();
      const col = i % cols, row = Math.floor(i / cols);
      colMin[col] = Math.max(colMin[col], m.x);
      rowMin[row] = Math.max(rowMin[row], m.y);
      if (wants_expand(c, false)) colExpand[col] = true;
      if (wants_expand(c, true)) rowExpand[row] = true;
    }
    return { kids, cols, rows, colMin, rowMin, colExpand, rowExpand };
  }
  __compute_minimum_size() {
    const g = this.__grid();
    if (g.kids.length === 0) return new Vector2();
    const hs = this.get_theme_constant('h_separation');
    const vs = this.get_theme_constant('v_separation');
    let w = hs * (g.cols - 1), h = vs * (Math.max(1, g.rows) - 1);
    for (const v of g.colMin) w += v;
    for (const v of g.rowMin) h += v;
    return new Vector2(w, h);
  }
  _sort_children() {
    const g = this.__grid();
    if (g.kids.length === 0) return;
    const hs = this.get_theme_constant('h_separation');
    const vs = this.get_theme_constant('v_separation');
    const size = this.get_size();
    const colW = g.colMin.slice();
    const rowH = g.rowMin.slice();
    let baseW = hs * (g.cols - 1), baseH = vs * (Math.max(1, g.rows) - 1);
    for (const v of colW) baseW += v;
    for (const v of rowH) baseH += v;
    const extraW = Math.max(0, size.x - baseW);
    const extraH = Math.max(0, size.y - baseH);
    const expCols = g.colExpand.filter(Boolean).length;
    const expRows = g.rowExpand.filter(Boolean).length;
    if (expCols > 0) for (let c = 0; c < g.cols; c++) if (g.colExpand[c]) colW[c] += extraW / expCols;
    if (expRows > 0) for (let r = 0; r < g.rows; r++) if (g.rowExpand[r]) rowH[r] += extraH / expRows;

    const colX = new Array(g.cols).fill(0);
    for (let c = 1; c < g.cols; c++) colX[c] = colX[c - 1] + colW[c - 1] + hs;
    const rowY = new Array(Math.max(1, g.rows)).fill(0);
    for (let r = 1; r < g.rows; r++) rowY[r] = rowY[r - 1] + rowH[r - 1] + vs;

    for (let i = 0; i < g.kids.length; i++) {
      const c = g.kids[i];
      const col = i % g.cols, row = Math.floor(i / g.cols);
      const cell = new Rect2(colX[col], rowY[row], colW[col], rowH[row]);
      this.fit_child_in_cell(c, cell);
    }
  }
}
ClassDB.register_class(GridContainer, {
  name: 'GridContainer', base: 'Container', category: 'UI', icon: 'grid',
  properties: [{ name: 'columns', type: 'int', default: 2 }],
  brief: 'Contenedor en cuadrícula con columnas configurables.',
});

// ═══════════════════════════════════════════════════════════
// CENTERCONTAINER
// ═══════════════════════════════════════════════════════════
export class CenterContainer extends Container {
  constructor() {
    super();
    this.use_top_left = false;
  }
  __compute_minimum_size() {
    let m = new Vector2();
    for (const c of visible_control_children(this)) {
      const cm = c.get_combined_minimum_size();
      m = new Vector2(Math.max(m.x, cm.x), Math.max(m.y, cm.y));
    }
    return m;
  }
  _sort_children() {
    const size = this.get_size();
    for (const c of visible_control_children(this)) {
      const m = c.get_combined_minimum_size();
      const w = Math.min(m.x, size.x), h = Math.min(m.y, size.y);
      const x = this.use_top_left ? 0 : (size.x - w) * 0.5;
      const y = this.use_top_left ? 0 : (size.y - h) * 0.5;
      this.fit_child_in_rect(c, new Rect2(x, y, w, h));
    }
  }
}
ClassDB.register_class(CenterContainer, {
  name: 'CenterContainer', base: 'Container', category: 'UI', icon: 'center',
  properties: [{ name: 'use_top_left', type: 'bool', default: false }],
  brief: 'Centra a su único hijo (o hijos superpuestos) en su área.',
});

// ═══════════════════════════════════════════════════════════
// PANELCONTAINER
// ═══════════════════════════════════════════════════════════
export class PanelContainer extends Container {
  constructor() { super(); this.__panel_box = null; }
  __panel_style() { return this.get_theme_stylebox('panel', 'PanelContainer'); }
  __compute_minimum_size() {
    const box = this.__panel_style();
    let m = new Vector2();
    for (const c of visible_control_children(this)) {
      const cm = c.get_combined_minimum_size();
      m = new Vector2(Math.max(m.x, cm.x), Math.max(m.y, cm.y));
    }
    m = m.add(new Vector2(box.get_content_margin(SIDE_LEFT) + box.get_content_margin(SIDE_RIGHT),
      box.get_content_margin(SIDE_TOP) + box.get_content_margin(SIDE_BOTTOM)));
    return m.add(box.get_minimum_size());
  }
  _sort_children() {
    const box = this.__panel_style();
    const r = this.__content_rect(box);
    for (const c of visible_control_children(this)) this.fit_child_in_rect(c, r);
  }
  __sync_style(el) {
    const box = this.__panel_style();
    this.__apply_stylebox(el, box, 'panel');
  }
}
ClassDB.register_class(PanelContainer, {
  name: 'PanelContainer', base: 'Container', category: 'UI', icon: 'panel',
  properties: [], brief: 'Contenedor con un fondo de panel que ajusta a su contenido.',
});

// ═══════════════════════════════════════════════════════════
// MARGINCONTAINER
// ═══════════════════════════════════════════════════════════
export class MarginContainer extends Container {
  constructor() {
    super();
    this.margin_left = -1;
    this.margin_top = -1;
    this.margin_right = -1;
    this.margin_bottom = -1;
  }
  get_margin(side) {
    const own = [this.margin_left, this.margin_top, this.margin_right, this.margin_bottom][side];
    if (own >= 0) return own;
    const names = ['margin_left', 'margin_top', 'margin_right', 'margin_bottom'];
    return this.get_theme_constant(names[side]);
  }
  set_margin(side, value) {
    const names = ['margin_left', 'margin_top', 'margin_right', 'margin_bottom'];
    this[names[side]] = value;
    this.queue_sort();
  }
  __margins() {
    return [this.get_margin(SIDE_LEFT), this.get_margin(SIDE_TOP), this.get_margin(SIDE_RIGHT), this.get_margin(SIDE_BOTTOM)];
  }
  __compute_minimum_size() {
    const m = this.__margins();
    let s = new Vector2();
    for (const c of visible_control_children(this)) {
      const cm = c.get_combined_minimum_size();
      s = new Vector2(Math.max(s.x, cm.x), Math.max(s.y, cm.y));
    }
    return new Vector2(s.x + m[0] + m[2], s.y + m[1] + m[3]);
  }
  _sort_children() {
    const m = this.__margins();
    const size = this.get_size();
    const inner = new Rect2(m[0], m[1], Math.max(0, size.x - m[0] - m[2]), Math.max(0, size.y - m[1] - m[3]));
    for (const c of visible_control_children(this)) this.fit_child_in_rect(c, inner);
  }
}
ClassDB.register_class(MarginContainer, {
  name: 'MarginContainer', base: 'Container', category: 'UI', icon: 'margin',
  properties: [
    { name: 'margin_left', type: 'int', default: -1 },
    { name: 'margin_top', type: 'int', default: -1 },
    { name: 'margin_right', type: 'int', default: -1 },
    { name: 'margin_bottom', type: 'int', default: -1 },
  ],
  brief: 'Contenedor que añade márgenes alrededor de su contenido.',
});

// ═══════════════════════════════════════════════════════════
// SCROLLCONTAINER
// ═══════════════════════════════════════════════════════════
/** Barra de scroll ligera expuesta por ScrollContainer (API compatible). */
class ScrollBarInfo {
  constructor(vertical) {
    this.vertical = vertical;
    this.min_value = 0;
    this.max_value = 0;
    this.page = 0;
    this.value = 0;
    this.ratio = 0;
    this.visible = false;
  }
  get_ratio() { return this.ratio; }
  set_value(v) { this.value = v; }
  get_value() { return this.value; }
}

export class ScrollContainer extends Container {
  constructor() {
    super();
    this.horizontal_scroll_mode = SCROLL_MODE_AUTO;
    this.vertical_scroll_mode = SCROLL_MODE_AUTO;
    this.scroll_horizontal = 0;
    this.scroll_vertical = 0;
    this.follow_focus = false;
    this.scroll_deadzone = 0;
    this.clip_contents = true;
    this.focus_mode = FOCUS_ALL;
    this.__vbar = new ScrollBarInfo(true);
    this.__hbar = new ScrollBarInfo(false);
    this.__content_size = new Vector2();
    this.__bars_dom = null;
    this.__thumb_v = null;
    this.__thumb_h = null;
    this.__drag_start = false;
    this.__drag_last = new Vector2();
  }

  __content_child() {
    for (const c of this.get_children()) {
      if (c instanceof Control && c.visible) return c;
    }
    return null;
  }
  __bar_thickness() { return 10; }
  __scrollbar_visible(vertical) {
    const mode = vertical ? this.vertical_scroll_mode : this.horizontal_scroll_mode;
    if (mode === SCROLL_MODE_DISABLED || mode === SCROLL_MODE_SHOW_NEVER) return false;
    const content = vertical ? this.__content_size.y : this.__content_size.x;
    const view = vertical ? this.get_size().y : this.get_size().x;
    if (mode === SCROLL_MODE_SHOW_ALWAYS) return true;
    return content > view + 0.5;
  }

  __compute_minimum_size() {
    const child = this.__content_child();
    const m = child ? child.get_combined_minimum_size() : new Vector2();
    const bt = this.__bar_thickness();
    let w = this.horizontal_scroll_mode === SCROLL_MODE_DISABLED ? m.x : 0;
    let h = this.vertical_scroll_mode === SCROLL_MODE_DISABLED ? m.y : 0;
    if (this.vertical_scroll_mode !== SCROLL_MODE_DISABLED) w += bt;
    if (this.horizontal_scroll_mode !== SCROLL_MODE_DISABLED) h += bt;
    return new Vector2(w, h);
  }

  _sort_children() {
    const child = this.__content_child();
    const size = this.get_size();
    const bt = this.__bar_thickness();
    // Reservamos espacio para las barras visibles.
    const reserveV = this.vertical_scroll_mode === SCROLL_MODE_DISABLED || this.vertical_scroll_mode === SCROLL_MODE_SHOW_NEVER ? 0 : bt;
    const reserveH = this.horizontal_scroll_mode === SCROLL_MODE_DISABLED || this.horizontal_scroll_mode === SCROLL_MODE_SHOW_NEVER ? 0 : bt;
    const view = new Vector2(Math.max(0, size.x - reserveV), Math.max(0, size.y - reserveH));
    if (!child) { this.__content_size = view.clone(); return; }
    const min = child.get_combined_minimum_size();
    const cw = this.horizontal_scroll_mode === SCROLL_MODE_DISABLED ? view.x : Math.max(min.x, view.x);
    const ch = this.vertical_scroll_mode === SCROLL_MODE_DISABLED ? view.y : Math.max(min.y, view.y);
    this.__content_size = new Vector2(cw, ch);
    this.__clamp_scroll();
    this.fit_child_in_rect(child, new Rect2(-this.scroll_horizontal, -this.scroll_vertical, cw, ch));
    this.__sync_bars();
  }

  __clamp_scroll() {
    const size = this.get_size();
    const bt = this.__bar_thickness();
    const reserveV = this.vertical_scroll_mode === SCROLL_MODE_DISABLED || this.vertical_scroll_mode === SCROLL_MODE_SHOW_NEVER ? 0 : bt;
    const reserveH = this.horizontal_scroll_mode === SCROLL_MODE_DISABLED || this.horizontal_scroll_mode === SCROLL_MODE_SHOW_NEVER ? 0 : bt;
    const maxX = Math.max(0, this.__content_size.x - (size.x - reserveV));
    const maxY = Math.max(0, this.__content_size.y - (size.y - reserveH));
    this.scroll_horizontal = Math.max(0, Math.min(this.scroll_horizontal, maxX));
    this.scroll_vertical = Math.max(0, Math.min(this.scroll_vertical, maxY));
    this.__hbar.max_value = this.__content_size.x;
    this.__hbar.page = size.x - reserveV;
    this.__hbar.value = this.scroll_horizontal;
    this.__hbar.ratio = this.__hbar.max_value > 0 ? this.__hbar.page / this.__hbar.max_value : 1;
    this.__vbar.max_value = this.__content_size.y;
    this.__vbar.page = size.y - reserveH;
    this.__vbar.value = this.scroll_vertical;
    this.__vbar.ratio = this.__vbar.max_value > 0 ? this.__vbar.page / this.__vbar.max_value : 1;
    this.__hbar.visible = this.__hbar.max_value > this.__hbar.page + 0.5;
    this.__vbar.visible = this.__vbar.max_value > this.__vbar.page + 0.5;
  }

  __sync_bars() {
    const el = this.__dom;
    if (!el) return;
    if (!this.__bars_dom) {
      if (typeof document === 'undefined') return;
      const v = document.createElement('div');
      v.style.position = 'absolute';
      v.style.right = '0';
      v.style.top = '0';
      v.style.width = px(this.__bar_thickness());
      v.style.background = 'rgba(0,0,0,0.25)';
      v.style.borderRadius = '3px';
      v.style.pointerEvents = 'none';
      const thumbV = document.createElement('div');
      thumbV.style.position = 'absolute';
      thumbV.style.left = '1px';
      thumbV.style.width = px(this.__bar_thickness() - 2);
      thumbV.style.background = 'rgba(200,200,200,0.45)';
      thumbV.style.borderRadius = '2px';
      v.appendChild(thumbV);
      const h = document.createElement('div');
      h.style.position = 'absolute';
      h.style.bottom = '0';
      h.style.left = '0';
      h.style.height = px(this.__bar_thickness());
      h.style.background = 'rgba(0,0,0,0.25)';
      h.style.borderRadius = '3px';
      h.style.pointerEvents = 'none';
      const thumbH = document.createElement('div');
      thumbH.style.position = 'absolute';
      thumbH.style.top = '1px';
      thumbH.style.height = px(this.__bar_thickness() - 2);
      thumbH.style.background = 'rgba(200,200,200,0.45)';
      thumbH.style.borderRadius = '2px';
      h.appendChild(thumbH);
      el.appendChild(v);
      el.appendChild(h);
      this.__bars_dom = { v, h };
      this.__thumb_v = thumbV;
      this.__thumb_h = thumbH;
    }
    const size = this.get_size();
    const bt = this.__bar_thickness();
    const { v, h } = this.__bars_dom;
    v.style.display = this.__vbar.visible ? 'block' : 'none';
    h.style.display = this.__hbar.visible ? 'block' : 'none';
    v.style.height = px(Math.max(0, size.y - (this.__hbar.visible ? bt : 0)));
    h.style.width = px(Math.max(0, size.x - (this.__vbar.visible ? bt : 0)));
    if (this.__vbar.visible) {
      const track = Math.max(0, size.y - bt);
      const th = Math.max(12, track * this.__vbar.ratio);
      const t = (track - th) * (this.scroll_vertical / Math.max(1, this.__vbar.max_value - this.__vbar.page));
      this.__thumb_v.style.top = px(t);
      this.__thumb_v.style.height = px(th);
    }
    if (this.__hbar.visible) {
      const track = Math.max(0, size.x - bt);
      const tw = Math.max(12, track * this.__hbar.ratio);
      const t = (track - tw) * (this.scroll_horizontal / Math.max(1, this.__hbar.max_value - this.__hbar.page));
      this.__thumb_h.style.left = px(t);
      this.__thumb_h.style.width = px(tw);
    }
  }

  __scroll_by(dx, dy) {
    const beforeX = this.scroll_horizontal, beforeY = this.scroll_vertical;
    this.scroll_horizontal += dx;
    this.scroll_vertical += dy;
    this.__clamp_scroll();
    if (beforeX !== this.scroll_horizontal || beforeY !== this.scroll_vertical) {
      this.queue_sort();
      this.emit_signal('scrolled');
      return true;
    }
    return false;
  }

  __handle_gui_event(event) {
    if (event.button_index !== undefined) {
      if (event.pressed && event.button_index === MOUSE_BUTTON_WHEEL_UP) {
        if (this.__scroll_by(0, -48 * (event.factor || 1))) this.accept_event();
        return true;
      }
      if (event.pressed && event.button_index === MOUSE_BUTTON_WHEEL_DOWN) {
        if (this.__scroll_by(0, 48 * (event.factor || 1))) this.accept_event();
        return true;
      }
      // Arrastre con el botón izquierdo sobre el fondo para desplazar el contenido.
      if (event.button_index === MOUSE_BUTTON_LEFT) {
        if (event.pressed) { this.__drag_start = true; this.__drag_last = event.position.clone(); }
        else this.__drag_start = false;
      }
    }
    if (event.relative) {
      if (this.__drag_start) {
        const rel = event.relative;
        this.__scroll_by(-rel.x, -rel.y);
        this.accept_event();
        return true;
      }
    }
    return false;
  }

  __handle_key(event) {
    if (!event.pressed) return false;
    const step = 24;
    const page = this.get_size().y * 0.9;
    switch (event.keycode) {
      case KEY_UP: this.__scroll_by(0, -step); return true;
      case KEY_DOWN: this.__scroll_by(0, step); return true;
      case KEY_LEFT: this.__scroll_by(-step, 0); return true;
      case KEY_RIGHT: this.__scroll_by(step, 0); return true;
      case KEY_PAGEUP: this.__scroll_by(0, -page); return true;
      case KEY_PAGEDOWN: this.__scroll_by(0, page); return true;
      case KEY_HOME: this.__scroll_by(0, -1e9); return true;
      case KEY_END: this.__scroll_by(0, 1e9); return true;
      default: return false;
    }
  }

  ensure_control_visible(control) {
    if (!(control instanceof Control)) return;
    const child = this.__content_child();
    if (!child) return;
    const ctrlGlobal = control.get_global_rect();
    const viewGlobal = this.get_global_rect();
    const relTop = ctrlGlobal.position.y - viewGlobal.position.y;
    const relLeft = ctrlGlobal.position.x - viewGlobal.position.x;
    if (relTop < 0) this.__scroll_by(0, relTop);
    else if (relTop + ctrlGlobal.size.y > viewGlobal.size.y) this.__scroll_by(0, relTop + ctrlGlobal.size.y - viewGlobal.size.y);
    if (relLeft < 0) this.__scroll_by(relLeft, 0);
    else if (relLeft + ctrlGlobal.size.x > viewGlobal.size.x) this.__scroll_by(relLeft + ctrlGlobal.size.x - viewGlobal.size.x, 0);
  }

  set_h_scroll(value) { this.__scroll_by(value - this.scroll_horizontal, 0); }
  get_h_scroll() { return this.scroll_horizontal; }
  set_v_scroll(value) { this.__scroll_by(0, value - this.scroll_vertical); }
  get_v_scroll() { return this.scroll_vertical; }
  get_h_scroll_bar() { return this.__hbar; }
  get_v_scroll_bar() { return this.__vbar; }
}
ClassDB.register_class(ScrollContainer, {
  name: 'ScrollContainer', base: 'Container', category: 'UI', icon: 'scroll',
  properties: [
    { name: 'horizontal_scroll_mode', type: 'int', default: 1 },
    { name: 'vertical_scroll_mode', type: 'int', default: 1 },
    { name: 'scroll_horizontal', type: 'int', default: 0 },
    { name: 'scroll_vertical', type: 'int', default: 0 },
    { name: 'follow_focus', type: 'bool', default: false },
    { name: 'scroll_deadzone', type: 'int', default: 0 },
  ],
  signals: ['scrolled'],
  brief: 'Contenedor desplazable con barras de scroll.',
});

// ═══════════════════════════════════════════════════════════
// TABCONTAINER
// ═══════════════════════════════════════════════════════════
export class TabContainer extends Container {
  constructor() {
    super();
    this.current_tab = 0;
    this.tabs_visible = true;
    this.tab_alignment = 0;
    this.tab_focus_mode = 1;
    this.clip_tabs = true;
    this.tab_close_display_policy = 0;
    this.drag_to_rearrange_enabled = false;
    this.__tab_titles = new Map();
    this.__tab_hovered = -1;
    this.__tab_bar_dom = null;
    this.__tab_nodes = [];
    this.__tab_key = '';
  }

  /** Pestañas = todos los hijos Control (los no activos se ocultan). */
  __tab_children() { return this.get_children().filter(c => c instanceof Control); }
  get_tab_count() { return this.__tab_children().length; }
  get_tab_idx_from_control(control) { return this.__tab_children().indexOf(control); }
  get_current_tab_control() { return this.__tab_children()[this.current_tab] || null; }
  get_tab_control(idx) { return this.__tab_children()[idx] || null; }
  set_tab_title(tab_idx, title) {
    const c = this.__tab_children()[tab_idx];
    if (!c) return;
    this.__tab_titles.set(c, String(title));
    this.__tab_key = '';
    this.queue_sort();
  }
  get_tab_title(tab_idx) {
    const c = this.__tab_children()[tab_idx];
    if (!c) return '';
    return this.__tab_titles.get(c) ?? c.name;
  }
  set_tab_icon(tab_idx, icon) {
    const c = this.__tab_children()[tab_idx];
    if (c) { this.__tab_icons = this.__tab_icons || new Map(); this.__tab_icons.set(c, icon); this.__tab_key = ''; }
  }
  get_tab_icon(tab_idx) {
    const c = this.__tab_children()[tab_idx];
    return (c && this.__tab_icons?.get(c)) || null;
  }
  set_tab_disabled(tab_idx, disabled) {
    const c = this.__tab_children()[tab_idx];
    if (c) { this.__tab_disabled = this.__tab_disabled || new Map(); this.__tab_disabled.set(c, !!disabled); }
  }
  is_tab_disabled(tab_idx) {
    const c = this.__tab_children()[tab_idx];
    return !!(c && this.__tab_disabled?.get(c));
  }
  set_current_tab(tab_idx) {
    const kids = this.__tab_children();
    const idx = Math.max(0, Math.min(kids.length - 1, tab_idx | 0));
    if (idx === this.current_tab) return;
    this.current_tab = idx;
    this.__apply_tab_visibility();
    this.queue_sort();
    this.__tab_key = '';
    this.emit_signal('tab_changed', idx);
  }
  get_current_tab() { return this.current_tab; }
  get_previous_tab() { return Math.max(0, this.current_tab - 1); }
  set_tab_alignment(align) { this.tab_alignment = align; this.__tab_key = ''; this.queue_sort(); }
  get_tab_bar() { return this; }
  get_tabs_rearrange_group() { return -1; }
  remove_tab(tab_idx) {
    const c = this.__tab_children()[tab_idx];
    if (!c) return;
    this.__tab_titles.delete(c);
    c.visible = false;
    this.remove_child(c);
    this.current_tab = Math.min(this.current_tab, Math.max(0, this.get_tab_count() - 1));
    this.__apply_tab_visibility();
    this.queue_sort();
  }
  __apply_tab_visibility() {
    const kids = this.__tab_children();
    for (let i = 0; i < kids.length; i++) {
      kids[i].visible = i === this.current_tab;
    }
  }
  __tab_height() {
    const box = this.get_theme_stylebox('tab_selected');
    const fs = this.get_theme_font_size('font_size');
    return Math.max(22, line_height(fs) + box.get_content_margin(SIDE_TOP) + box.get_content_margin(SIDE_BOTTOM) + 2);
  }
  __tab_rects() {
    const rects = [];
    let x = 0;
    const h = this.__tab_height();
    const kids = this.__tab_children();
    for (let i = 0; i < kids.length; i++) {
      const title = this.get_tab_title(i);
      const w = measure_text(title, this.get_theme_font_size('font_size')) + 24;
      rects.push(new Rect2(x, 0, w, h));
      x += w + this.get_theme_constant('tab_separation');
    }
    return rects;
  }
  __compute_minimum_size() {
    let m = new Vector2();
    for (const c of this.__tab_children()) {
      const cm = c.get_combined_minimum_size();
      m = new Vector2(Math.max(m.x, cm.x), Math.max(m.y, cm.y));
    }
    const bar = this.__tab_rects();
    const barW = bar.length ? bar[bar.length - 1].position.x + bar[bar.length - 1].size.x : 0;
    const tabH = this.tabs_visible ? this.__tab_height() : 0;
    return new Vector2(Math.max(m.x, barW), m.y + tabH);
  }
  _sort_children() {
    const size = this.get_size();
    const tabH = this.tabs_visible ? this.__tab_height() : 0;
    const kids = this.__tab_children();
    for (let i = 0; i < kids.length; i++) {
      this.fit_child_in_rect(kids[i], new Rect2(0, tabH, size.x, Math.max(0, size.y - tabH)));
    }
  }
  __handle_gui_event(event) {
    if (event.position && this.tabs_visible) {
      const p = this.get_global_transform_2d().affine_inverse().xform(event.position);
      const rects = this.__tab_rects();
      let hit = -1;
      for (let i = 0; i < rects.length; i++) {
        if (p.x >= rects[i].position.x && p.x <= rects[i].position.x + rects[i].size.x && p.y >= 0 && p.y <= rects[i].size.y) hit = i;
      }
      if (event.button_index !== undefined) {
        if (event.pressed && event.button_index === MOUSE_BUTTON_LEFT && hit >= 0) {
          this.emit_signal('tab_clicked', hit);
          if (!this.is_tab_disabled(hit)) { this.set_current_tab(hit); this.emit_signal('tab_selected', hit); }
          this.accept_event();
          return true;
        }
      } else if (event.relative) {
        if (hit !== this.__tab_hovered) {
          this.__tab_hovered = hit;
          this.__tab_key = '';
        }
      }
    }
    return false;
  }
  __handle_key(event) {
    if (!event.pressed) return false;
    if (event.keycode === KEY_LEFT) { this.set_current_tab(Math.max(0, this.current_tab - 1)); return true; }
    if (event.keycode === KEY_RIGHT) { this.set_current_tab(Math.min(this.get_tab_count() - 1, this.current_tab + 1)); return true; }
    return false;
  }
  __sync_content(el) {
    if (typeof document === 'undefined') return;
    if (!this.tabs_visible) {
      if (this.__tab_bar_dom) this.__tab_bar_dom.style.display = 'none';
      return;
    }
    if (!this.__tab_bar_dom) {
      const bar = document.createElement('div');
      bar.style.position = 'absolute';
      bar.style.left = '0';
      bar.style.top = '0';
      bar.style.display = 'flex';
      bar.style.alignItems = 'flex-end';
      bar.style.pointerEvents = 'none';
      el.appendChild(bar);
      this.__tab_bar_dom = bar;
    }
    this.__tab_bar_dom.style.display = 'flex';
    this.__tab_bar_dom.style.height = px(this.__tab_height());
    this.__tab_bar_dom.style.width = px(this.get_size().x);
    const key = this.__tab_rects().map((r, i) => `${i}:${this.get_tab_title(i)}:${r.size.x}`).join('|') + `#${this.current_tab}:${this.__tab_hovered}`;
    if (key === this.__tab_key) return;
    this.__tab_key = key;
    while (this.__tab_bar_dom.firstChild) this.__tab_bar_dom.removeChild(this.__tab_bar_dom.firstChild);
    const rects = this.__tab_rects();
    for (let i = 0; i < rects.length; i++) {
      const selected = i === this.current_tab;
      const box = selected ? this.get_theme_stylebox('tab_selected')
        : (i === this.__tab_hovered ? this.get_theme_stylebox('tab_hovered') : this.get_theme_stylebox('tab_unselected'));
      const tab = document.createElement('div');
      tab.style.position = 'absolute';
      tab.style.left = px(rects[i].position.x);
      tab.style.top = '0';
      tab.style.width = px(rects[i].size.x);
      tab.style.height = px(rects[i].size.y);
      tab.style.boxSizing = 'border-box';
      tab.style.display = 'flex';
      tab.style.alignItems = 'center';
      tab.style.justifyContent = 'center';
      tab.style.fontSize = px(this.get_theme_font_size('font_size'));
      tab.style.color = css_color(this.get_theme_color(selected ? 'font_selected_color' : 'font_unselected_color'));
      tab.style.cssText += ';' + box.to_css();
      tab.textContent = this.get_tab_title(i);
      this.__tab_bar_dom.appendChild(tab);
    }
  }
}
ClassDB.register_class(TabContainer, {
  name: 'TabContainer', base: 'Container', category: 'UI', icon: 'tabs',
  properties: [
    { name: 'current_tab', type: 'int', default: 0 },
    { name: 'tabs_visible', type: 'bool', default: true },
    { name: 'tab_alignment', type: 'int', default: 0 },
    { name: 'tab_focus_mode', type: 'int', default: 1 },
    { name: 'clip_tabs', type: 'bool', default: true },
    { name: 'tab_close_display_policy', type: 'int', default: 0 },
  ],
  signals: ['tab_changed', 'tab_selected', 'tab_clicked', 'tab_button_pressed'],
  brief: 'Muestra un hijo por pestaña con una barra de pestañas.',
});

// ═══════════════════════════════════════════════════════════
// SPLITCONTAINER
// ═══════════════════════════════════════════════════════════
export class SplitContainer extends Container {
  constructor() {
    super();
    this.split_offset = 0;
    this.collapsed = false;
    this.dragger_visibility = 0;
    this.vertical = false;
    this.dragging_enabled = true;
    this.__dragging = false;
    this.__hover_sep = false;
    this.__sep_dom = null;
  }
  __separation() { return Math.max(4, this.get_theme_constant('separation')); }
  __kids() { return visible_control_children(this).slice(0, 2); }

  __compute_minimum_size() {
    const kids = this.__kids();
    const sep = this.__separation();
    let w = sep, h = sep;
    for (const c of kids) {
      const m = c.get_combined_minimum_size();
      if (this.vertical) { w = Math.max(w, m.x); h += m.y; }
      else { h = Math.max(h, m.y); w += m.x; }
    }
    return new Vector2(w, h);
  }

  __split_pos() {
    const size = this.get_size();
    const sep = this.__separation();
    const axis = this.vertical ? size.y : size.x;
    if (this.collapsed) return this.split_offset < 0 ? 0 : axis;
    return Math.round((axis - sep) * 0.5 + this.split_offset);
  }

  _sort_children() {
    const kids = this.__kids();
    if (kids.length === 0) return;
    const size = this.get_size();
    const sep = this.__separation();
    const pos = Math.max(0, Math.min(this.__split_pos(), (this.vertical ? size.y : size.x) - sep));
    if (this.vertical) {
      this.fit_child_in_rect(kids[0], new Rect2(0, 0, size.x, pos));
      if (kids[1]) this.fit_child_in_rect(kids[1], new Rect2(0, pos + sep, size.x, Math.max(0, size.y - pos - sep)));
    } else {
      this.fit_child_in_rect(kids[0], new Rect2(0, 0, pos, size.y));
      if (kids[1]) this.fit_child_in_rect(kids[1], new Rect2(pos + sep, 0, Math.max(0, size.x - pos - sep), size.y));
    }
    this.__sync_separator();
  }

  __local_from_event(event) {
    return this.get_global_transform_2d().affine_inverse().xform(event.position);
  }
  __near_separator(p) {
    const sep = this.__separation();
    const pos = this.__split_pos();
    const v = this.vertical ? p.y : p.x;
    return Math.abs(v - (pos + sep * 0.5)) <= Math.max(sep, this.get_theme_constant('minimum_grab_thickness')) * 0.75;
  }

  __handle_gui_event(event) {
    if (!event.position) return false;
    const p = this.__local_from_event(event);
    if (event.button_index !== undefined) {
      if (event.button_index === MOUSE_BUTTON_LEFT) {
        if (event.pressed && this.__near_separator(p) && this.dragging_enabled) {
          this.__dragging = true;
          this.__drag_start = this.vertical ? p.y : p.x;
          this.__drag_offset0 = this.split_offset;
          this.emit_signal('drag_started');
          this.accept_event();
          return true;
        }
        if (!event.pressed && this.__dragging) {
          this.__dragging = false;
          this.emit_signal('dragged', this.split_offset);
          this.emit_signal('drag_ended');
          this.accept_event();
          return true;
        }
      }
    } else if (event.relative) {
      if (this.__dragging) {
        const v = this.vertical ? p.y : p.x;
        const axis = this.vertical ? this.get_size().y : this.get_size().x;
        const delta = v - this.__drag_start;
        this.split_offset = Math.round(this.__drag_offset0 + delta);
        const sep = this.__separation();
        const half = (axis - sep) * 0.5;
        this.split_offset = Math.max(-half, Math.min(half, this.split_offset));
        this.collapsed = this.split_offset <= -half + 1 || this.split_offset >= half - 1;
        this.queue_sort();
        this.emit_signal('dragged', this.split_offset);
        this.accept_event();
        return true;
      }
      const near = this.__near_separator(p);
      if (near !== this.__hover_sep) {
        this.__hover_sep = near;
        this.mouse_default_cursor_shape = near ? (this.vertical ? CURSOR_VSIZE : CURSOR_HSIZE) : CURSOR_ARROW;
        this.__style_cache = Object.create(null);
      }
    }
    return false;
  }

  __sync_separator() {
    if (typeof document === 'undefined') return;
    const el = this.__dom;
    if (!el) return;
    if (!this.__sep_dom) {
      const d = document.createElement('div');
      d.style.position = 'absolute';
      d.style.pointerEvents = 'none';
      el.appendChild(d);
      this.__sep_dom = d;
    }
    const size = this.get_size();
    const sep = this.__separation();
    const pos = Math.max(0, Math.min(this.__split_pos(), (this.vertical ? size.y : size.x) - sep));
    const box = this.get_theme_stylebox('separator');
    const d = this.__sep_dom;
    d.style.cssText = box.to_css();
    if (this.vertical) {
      d.style.left = '0'; d.style.width = px(size.x);
      d.style.top = px(pos); d.style.height = px(sep);
    } else {
      d.style.top = '0'; d.style.height = px(size.y);
      d.style.left = px(pos); d.style.width = px(sep);
    }
    d.style.opacity = this.dragger_visibility === 2 ? '0' : '1';
  }
}
ClassDB.register_class(SplitContainer, {
  name: 'SplitContainer', base: 'Container', category: 'UI', icon: 'split', abstract: true,
  properties: [
    { name: 'split_offset', type: 'int', default: 0 },
    { name: 'collapsed', type: 'bool', default: false },
    { name: 'dragger_visibility', type: 'int', default: 0 },
    { name: 'dragging_enabled', type: 'bool', default: true },
  ],
  signals: ['dragged', 'drag_started', 'drag_ended'],
  brief: 'Divide su área en dos paneles redimensionables.',
});

export class HSplitContainer extends SplitContainer {
  constructor() { super(); this.vertical = false; }
}
ClassDB.register_class(HSplitContainer, {
  name: 'HSplitContainer', base: 'SplitContainer', category: 'UI', icon: 'split',
  properties: [], brief: 'Dos paneles separados por una línea vertical arrastrable.',
});

export class VSplitContainer extends SplitContainer {
  constructor() { super(); this.vertical = true; }
}
ClassDB.register_class(VSplitContainer, {
  name: 'VSplitContainer', base: 'SplitContainer', category: 'UI', icon: 'split',
  properties: [], brief: 'Dos paneles separados por una línea horizontal arrastrable.',
});

// ═══════════════════════════════════════════════════════════
// ASPECTRATIOCONTAINER
// ═══════════════════════════════════════════════════════════
export class AspectRatioContainer extends Container {
  constructor() {
    super();
    this.ratio = 1;
    this.stretch_mode = STRETCH_FIT;
    this.alignment_horizontal = 1;
    this.alignment_vertical = 1;
  }
  __compute_minimum_size() {
    let m = new Vector2();
    for (const c of visible_control_children(this)) {
      const cm = c.get_combined_minimum_size();
      m = new Vector2(Math.max(m.x, cm.x), Math.max(m.y, cm.y));
    }
    return m;
  }
  _sort_children() {
    const size = this.get_size();
    const ratio = Math.max(0.01, this.ratio);
    let w = size.x, h = size.y;
    if (this.stretch_mode === STRETCH_WIDTH_CONTROLS_HEIGHT) h = w / ratio;
    else if (this.stretch_mode === STRETCH_HEIGHT_CONTROLS_WIDTH) w = h * ratio;
    else if (this.stretch_mode === STRETCH_FIT) {
      if (size.x / ratio <= size.y) h = size.x / ratio; else w = size.y * ratio;
    } else {
      if (size.x / ratio >= size.y) h = size.x / ratio; else w = size.y * ratio;
    }
    const ax = this.alignment_horizontal === 0 ? 0 : (this.alignment_horizontal === 2 ? size.x - w : (size.x - w) * 0.5);
    const ay = this.alignment_vertical === 0 ? 0 : (this.alignment_vertical === 2 ? size.y - h : (size.y - h) * 0.5);
    for (const c of visible_control_children(this)) this.fit_child_in_rect(c, new Rect2(ax, ay, w, h));
  }
}
ClassDB.register_class(AspectRatioContainer, {
  name: 'AspectRatioContainer', base: 'Container', category: 'UI', icon: 'aspect',
  properties: [
    { name: 'ratio', type: 'float', default: 1 },
    { name: 'stretch_mode', type: 'int', default: 2 },
    { name: 'alignment_horizontal', type: 'int', default: 1 },
    { name: 'alignment_vertical', type: 'int', default: 1 },
  ],
  brief: 'Mantiene la proporción de aspecto de sus hijos.',
});

// ═══════════════════════════════════════════════════════════
// FLOWCONTAINER
// ═══════════════════════════════════════════════════════════
export class FlowContainer extends Container {
  constructor() {
    super();
    this.alignment = ALIGNMENT_BEGIN;
    this.vertical = false;
    this.last_wrap_alignment = ALIGNMENT_BEGIN;
    this.reverse_fill = false;
  }
  __seps() {
    return new Vector2(this.get_theme_constant('h_separation'), this.get_theme_constant('v_separation'));
  }
  /** Reparte los hijos en líneas según el espacio disponible. */
  __lines(limit) {
    const kids = visible_control_children(this);
    const vertical = this.vertical;
    const sep = this.__seps();
    const mainSep = vertical ? sep.y : sep.x;
    const crossSep = vertical ? sep.x : sep.y;
    const lines = [];
    let line = { items: [], main: 0, cross: 0 };
    for (const c of kids) {
      const m = c.get_combined_minimum_size();
      const mainSize = vertical ? m.y : m.x;
      const crossSize = vertical ? m.x : m.y;
      const need = line.items.length ? mainSep + mainSize : mainSize;
      if (line.items.length && line.main + need > limit + 0.5) {
        lines.push(line);
        line = { items: [], main: 0, cross: 0 };
      }
      if (line.items.length) line.main += mainSep;
      line.items.push({ c, mainSize, crossSize, min: m });
      line.main += mainSize;
      line.cross = Math.max(line.cross, crossSize);
    }
    if (line.items.length) lines.push(line);
    // Tamaño en el eje principal de cada línea (para alinear la última).
    for (const l of lines) l.crossTotal = l.cross;
    void crossSep;
    return lines;
  }
  __compute_minimum_size() {
    const kids = visible_control_children(this);
    if (!kids.length) return new Vector2();
    const sep = this.__seps();
    let maxW = 0, maxH = 0, sumW = 0, sumH = 0;
    for (const c of kids) {
      const m = c.get_combined_minimum_size();
      maxW = Math.max(maxW, m.x); maxH = Math.max(maxH, m.y);
      sumW += m.x; sumH += m.y;
    }
    // Al envolver, el mínimo es el mayor hijo en ambos ejes (el resto salta de línea).
    void sep; void sumW; void sumH;
    return new Vector2(maxW, maxH);
  }
  _sort_children() {
    const size = this.get_size();
    const vertical = this.vertical;
    const sep = this.__seps();
    const limit = vertical ? size.y : size.x;
    const lines = this.__lines(limit);
    if (!lines.length) return;
    const mainSep = vertical ? sep.y : sep.x;
    const crossSep = vertical ? sep.x : sep.y;
    let crossPos = 0;
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      const last = li === lines.length - 1;
      const align = last && this.last_wrap_alignment !== undefined ? this.last_wrap_alignment : this.alignment;
      const free = (vertical ? size.x : size.y) - line.cross;
      let start = 0;
      if (align === ALIGNMENT_CENTER) start = free * 0.5;
      else if (align === ALIGNMENT_END) start = free;
      let mainPos = 0;
      for (const it of line.items) {
        const cell = vertical
          ? new Rect2(start, crossPos + mainPos, line.cross, it.mainSize)
          : new Rect2(crossPos + mainPos, start, it.mainSize, line.cross);
        this.fit_child_in_cell(it.c, cell);
        mainPos += it.mainSize + mainSep;
      }
      crossPos += line.cross + crossSep;
    }
  }
}
ClassDB.register_class(FlowContainer, {
  name: 'FlowContainer', base: 'Container', category: 'UI', icon: 'flow', abstract: true,
  properties: [
    { name: 'alignment', type: 'int', default: 0 },
    { name: 'last_wrap_alignment', type: 'int', default: 0 },
    { name: 'reverse_fill', type: 'bool', default: false },
  ],
  brief: 'Coloca a sus hijos en líneas que se ajustan al ancho disponible.',
});

export class HFlowContainer extends FlowContainer {
  constructor() { super(); this.vertical = false; }
}
ClassDB.register_class(HFlowContainer, {
  name: 'HFlowContainer', base: 'FlowContainer', category: 'UI', icon: 'flow',
  properties: [], brief: 'Flujo horizontal con salto de línea.',
});

export class VFlowContainer extends FlowContainer {
  constructor() { super(); this.vertical = true; }
}
ClassDB.register_class(VFlowContainer, {
  name: 'VFlowContainer', base: 'FlowContainer', category: 'UI', icon: 'flow',
  properties: [], brief: 'Flujo vertical con salto de columna.',
});
