/**
 * ui_manager.js — Puente entre el árbol de Control y el DOM.
 *
 * Responsabilidades:
 *   - Crear/actualizar el overlay DOM donde viven los controles.
 *   - Ejecutar el layout (top-down) cuando algo cambia.
 *   - Convertir eventos DOM (ratón, táctil, teclado) en InputEvent de Godot.
 *   - Hacer picking por geometría (respeta rotación/escala y mouse_filter).
 *   - Gestionar hover, foco (Tab), tooltips, popups y depuración visual.
 *
 * El editor crea la instancia (`globalThis.__ui_manager = new UIManager()`),
 * la engancha con `attach(root, overlayEl)` y llama a `update()` cada frame.
 */
import {
  Control, MOUSE_FILTER_IGNORE, MOUSE_FILTER_STOP, MOUSE_FILTER_PASS,
  FOCUS_NONE, FOCUS_ALL, NOTIFICATION_FOCUS_ENTER, NOTIFICATION_FOCUS_EXIT,
} from './control.js';
import {
  InputEventMouseButton, InputEventMouseMotion, InputEventKey,
  InputEventScreenTouch, InputEventScreenDrag,
  keycode_from_dom, KEY_TAB, KEY_ESCAPE,
  MOUSE_BUTTON_LEFT, MOUSE_BUTTON_MIDDLE, MOUSE_BUTTON_RIGHT,
  MOUSE_BUTTON_WHEEL_UP, MOUSE_BUTTON_WHEEL_DOWN,
  MOUSE_BUTTON_XBUTTON1, MOUSE_BUTTON_XBUTTON2,
} from '../core/input.js';
import { Vector2, Rect2, Color } from '../core/variant.js';
import { ThemeDB, px, css_color } from './theme.js';

const DOUBLE_CLICK_MS = 400;
const DOUBLE_CLICK_DISTANCE = 6;

/** Convierte el botón DOM (0 izq, 1 medio, 2 der) al índice de Godot. */
function dom_button_to_godot(button) {
  switch (button) {
    case 0: return MOUSE_BUTTON_LEFT;
    case 1: return MOUSE_BUTTON_MIDDLE;
    case 2: return MOUSE_BUTTON_RIGHT;
    case 3: return MOUSE_BUTTON_XBUTTON1;
    case 4: return MOUSE_BUTTON_XBUTTON2;
    default: return MOUSE_BUTTON_LEFT;
  }
}

export class UIManager {
  constructor() {
    this.root = null;                 // nodo raíz de la escena (Node)
    this.overlay = null;              // elemento DOM del overlay
    this.scale = 1;                   // escala global de la UI
    this.controls = new Set();        // todos los Control registrados
    this.hovered = null;              // control bajo el ratón
    this.focused = null;              // control con foco de teclado
    this.pressed = null;              // control que recibió el mousedown
    this.dragging = null;             // control que está siendo arrastrado
    this.mouse_position = new Vector2();
    this.last_mouse_position = new Vector2();
    this.mouse_inside = false;
    this.enabled = true;
    this.dirty = true;
    this.time = 0;
    this.debug = false;
    this.tooltip_delay = 0.5;
    this.tooltip_text = '';
    this.tooltip_control = null;
    this.tooltip_timer = 0;
    this.tooltip_el = null;
    this.debug_el = null;
    this.__popups = [];
    this.__listeners = [];
    this.__handled = false;
    this.__last_click_time = 0;
    this.__last_click_pos = new Vector2();
    this.__last_click_control = null;
    this.__touch_map = new Map();
    this.__keys_down = new Set();
    this.__last_dom_event = null;
    this.__debug_canvas = null;
    this.__frame = 0;
    this.__layout_time = 0;
    // El editor suele crear la instancia; si no existe, nos publicamos.
    if (!globalThis.__ui_manager) globalThis.__ui_manager = this;
  }

  // ═══════════════════════════════════════════════════════
  // Enganche con el DOM
  // ═══════════════════════════════════════════════════════
  /**
   * Engancha el gestor a un overlay DOM y registra el árbol de controles.
   * @param {Node} root nodo raíz de la escena (puede ser null).
   * @param {HTMLElement} overlayEl contenedor DOM (normalmente #ui-layer).
   */
  attach(root, overlayEl) {
    this.detach();
    this.root = root || null;
    let overlay = overlayEl || null;
    if (!overlay && typeof document !== 'undefined' && document.getElementById) {
      overlay = document.getElementById('ui-layer');
      if (!overlay && document.body && document.createElement) {
        overlay = document.createElement('div');
        overlay.id = 'ui-layer';
        document.body.appendChild(overlay);
      }
    }
    this.overlay = overlay || null;
    if (this.overlay) {
      const st = this.overlay.style;
      if (st) {
        if (!st.position || st.position === 'static') st.position = 'absolute';
        st.left = st.left || '0';
        st.top = st.top || '0';
        st.overflow = 'visible';
        st.pointerEvents = 'auto';
        st.fontFamily = ThemeDB.fallback_font.family;
        st.userSelect = 'none';
        st.webkitUserSelect = 'none';
        st.touchAction = 'none';
      }
      this.__install_listeners();
    }
    if (root) this.attach_tree(root);
    this.dirty = true;
    return this;
  }

  /** Alias explícito para registrar un árbol ya creado. */
  attach_tree(root) {
    if (!root) return;
    const walk = (node) => {
      if (node instanceof Control) this.register_control(node);
      for (const c of node.get_children?.() || []) walk(c);
    };
    walk(root);
  }

  detach() {
    for (const [target, type, handler, opts] of this.__listeners) {
      try { target.removeEventListener?.(type, handler, opts); } catch (e) { /* ya no existe */ }
    }
    this.__listeners = [];
    this.controls.clear();
    this.hovered = null;
    this.focused = null;
    this.pressed = null;
    this.__popups = [];
    this.overlay = null;
  }

  __listen(target, type, handler, opts) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler, opts);
    this.__listeners.push([target, type, handler, opts]);
  }

  __install_listeners() {
    const el = this.overlay;
    if (!el) return;
    const passiveFalse = { passive: false };
    this.__listen(el, 'mousedown', (e) => this.handle_event(e));
    this.__listen(el, 'mouseup', (e) => this.handle_event(e));
    this.__listen(el, 'mousemove', (e) => this.handle_event(e));
    this.__listen(el, 'mouseleave', (e) => this.handle_event(e));
    this.__listen(el, 'wheel', (e) => this.handle_event(e), passiveFalse);
    this.__listen(el, 'contextmenu', (e) => { if (this.__on_context_menu(e)) e.preventDefault(); });
    this.__listen(el, 'dblclick', (e) => e.preventDefault());
    this.__listen(el, 'touchstart', (e) => this.handle_event(e), passiveFalse);
    this.__listen(el, 'touchmove', (e) => this.handle_event(e), passiveFalse);
    this.__listen(el, 'touchend', (e) => this.handle_event(e), passiveFalse);
    this.__listen(el, 'touchcancel', (e) => this.handle_event(e), passiveFalse);
    const win = typeof window !== 'undefined' ? window : null;
    if (win) {
      this.__listen(win, 'keydown', (e) => this.handle_event(e));
      this.__listen(win, 'keyup', (e) => this.handle_event(e));
      this.__listen(win, 'blur', () => this.__keys_down.clear());
    }
    // Hook del SceneTree: Input.parse_input_event() → GUI.
    globalThis.__gui_dispatch_input = (event) => this.dispatch_input_event(event);
  }

  // ═══════════════════════════════════════════════════════
  // Registro de controles
  // ═══════════════════════════════════════════════════════
  register_control(control) {
    if (!(control instanceof Control)) return;
    if (this.controls.has(control)) return;
    this.controls.add(control);
    this.dirty = true;
  }

  unregister_control(control) {
    this.controls.delete(control);
    if (this.hovered === control) this.hovered = null;
    if (this.focused === control) this.focused = null;
    if (this.pressed === control) this.pressed = null;
    const i = this.__popups.indexOf(control);
    if (i >= 0) this.__popups.splice(i, 1);
    this.dirty = true;
  }

  /** Controles sin padre Control (raíces del layout). */
  get_root_controls() {
    const roots = [];
    for (const c of this.controls) {
      const p = c.get_parent();
      if (!(p instanceof Control)) roots.push(c);
    }
    return roots;
  }

  // ═══════════════════════════════════════════════════════
  // Bucle de actualización
  // ═══════════════════════════════════════════════════════
  /**
   * Sincroniza layout y DOM. Debe llamarse una vez por frame.
   * @param {number} dt delta en segundos (para parpadeo de cursor y tooltips).
   */
  update(dt = 0) {
    if (!this.overlay) return;
    this.time += dt;
    this.__frame++;
    if (this.dirty || this.__force_layout) {
      const t0 = (globalThis.performance?.now?.() ?? 0);
      const roots = this.get_root_controls();
      for (const c of roots) {
        try { c.__update_layout_tree(); } catch (e) { console.error(`[UI] layout ${c.name}:`, e); }
      }
      this.dirty = false;
      this.__force_layout = false;
      this.__layout_time = (globalThis.performance?.now?.() ?? 0) - t0;
    }
    // Ticks (cursor parpadeante, animaciones de widgets).
    for (const c of this.controls) {
      if (c.__tick) { try { c.__tick(dt); } catch (e) { console.error(`[UI] tick ${c.name}:`, e); } }
    }
    this.__update_tooltip(dt);
    if (this.debug) this.__draw_debug_frame();
  }

  /** Fuerza un layout completo en el próximo update(). */
  request_layout() { this.__force_layout = true; this.dirty = true; }

  set_scale(s) {
    this.scale = Math.max(0.1, Math.min(8, Number(s) || 1));
    if (this.overlay && this.overlay.style) {
      // `zoom` escala el layout (no solo lo visual) y mantiene coherentes las
      // coordenadas de los hijos con las del overlay.
      this.overlay.style.zoom = this.scale === 1 ? '' : String(this.scale);
      this.overlay.style.transformOrigin = '0 0';
    }
    this.request_layout();
  }

  get_viewport_rect() {
    let w = 1152, h = 648;
    if (this.overlay) {
      w = this.overlay.clientWidth || this.overlay.offsetWidth || w;
      h = this.overlay.clientHeight || this.overlay.offsetHeight || h;
    }
    return new Rect2(0, 0, w, h);
  }

  get_mouse_position() { return this.mouse_position.clone(); }
  is_mouse_inside() { return this.mouse_inside; }
  mark_input_handled() { this.__handled = true; }
  is_input_handled() { return this.__handled; }

  // ═══════════════════════════════════════════════════════
  // Picking
  // ═══════════════════════════════════════════════════════
  /**
   * Devuelve el Control más profundo bajo el punto (coordenadas de la UI).
   * Respeta visibilidad, rotación/escala, clip_contents y mouse_filter.
   */
  pick(x, y, ignore_filter = false) {
    const point = new Vector2(x, y);
    const visit = (c) => {
      if (!c.visible) return null;
      if (!c.is_visible_in_tree()) return null;
      const gr = c.get_global_rect();
      if (x < gr.position.x || y < gr.position.y ||
        x > gr.position.x + gr.size.x || y > gr.position.y + gr.size.y) return null;
      const inside = c.has_point_global(point);
      // Si el control recorta a sus hijos, un punto fuera de él no llega abajo.
      if (!(c.clip_contents && !inside)) {
        const kids = c.__children;
        for (let i = kids.length - 1; i >= 0; i--) {
          const ch = kids[i];
          if (ch instanceof Control) {
            const r = visit(ch);
            if (r) return r;
          }
        }
      }
      if (!inside) return null;
      if (!ignore_filter && c.mouse_filter === MOUSE_FILTER_IGNORE) return null;
      return c;
    };
    for (let i = this.__popups.length - 1; i >= 0; i--) {
      const p = this.__popups[i];
      if (p && p.visible) {
        const r = visit(p);
        if (r) return r;
      }
    }
    const roots = this.get_root_controls();
    for (let i = roots.length - 1; i >= 0; i--) {
      const r = visit(roots[i]);
      if (r) return r;
    }
    return null;
  }

  /** Lista de controles bajo el punto, de hijo a raíz (para hover con PASS). */
  pick_chain(x, y) {
    const chain = [];
    const hit = this.pick(x, y);
    let c = hit;
    while (c instanceof Control) { chain.push(c); c = c.get_parent_control(); }
    return chain;
  }

  // ═══════════════════════════════════════════════════════
  // Eventos DOM
  // ═══════════════════════════════════════════════════════
  __event_position(ev) {
    const rect = this.overlay?.getBoundingClientRect?.() || { left: 0, top: 0 };
    const left = rect.left || 0;
    const top = rect.top || 0;
    const cx = ev.clientX ?? ev.pageX ?? 0;
    const cy = ev.clientY ?? ev.pageY ?? 0;
    const s = this.scale || 1;
    return new Vector2((cx - left) / s, (cy - top) / s);
  }

  __modifiers(ev, event) {
    event.shift_pressed = !!ev.shiftKey;
    event.ctrl_pressed = !!ev.ctrlKey;
    event.alt_pressed = !!ev.altKey;
    event.meta_pressed = !!ev.metaKey;
    return event;
  }

  __make_mouse_button(pos, button, pressed, ev, double_click = false) {
    const e = new InputEventMouseButton();
    e.button_index = button;
    e.pressed = pressed;
    e.position = pos.clone();
    e.global_position = pos.clone();
    e.button_mask = pressed ? (1 << (button - 1)) : 0;
    e.factor = ev?.deltaY ? Math.sign(-ev.deltaY) : 1;
    e.double_click = double_click;
    this.__modifiers(ev || {}, e);
    return e;
  }

  __make_motion(pos, relative, ev) {
    const e = new InputEventMouseMotion();
    e.position = pos.clone();
    e.global_position = pos.clone();
    e.relative = relative.clone();
    e.screen_relative = relative.clone();
    e.velocity = relative.mul(60);
    e.screen_velocity = e.velocity.clone();
    e.button_mask = this.pressed ? 1 : 0;
    this.__modifiers(ev || {}, e);
    return e;
  }

  __is_native_target(ev) {
    const t = ev?.target;
    if (!t) return false;
    if (t.__gd_native) return true;
    const tag = String(t.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  /**
   * Punto de entrada principal: recibe un evento DOM y lo traduce a GUI.
   * Devuelve true si el evento fue consumido por la interfaz.
   */
  handle_event(domEvent) {
    if (!domEvent || !this.enabled) return false;
    if (this.__is_native_target(domEvent) && domEvent.type !== 'keydown' && domEvent.type !== 'keyup') return false;
    this.__last_dom_event = domEvent;
    this.__handled = false;
    const type = domEvent.type;
    let result = false;
    switch (type) {
      case 'mousedown': result = this.__on_mouse_down(domEvent); break;
      case 'mouseup': result = this.__on_mouse_up(domEvent); break;
      case 'mousemove': result = this.__on_mouse_move(domEvent); break;
      case 'mouseleave': result = this.__on_mouse_leave(domEvent); break;
      case 'wheel': result = this.__on_wheel(domEvent); break;
      case 'keydown': result = this.__on_key_down(domEvent); break;
      case 'keyup': result = this.__on_key_up(domEvent); break;
      case 'touchstart': result = this.__on_touch_start(domEvent); break;
      case 'touchmove': result = this.__on_touch_move(domEvent); break;
      case 'touchend':
      case 'touchcancel': result = this.__on_touch_end(domEvent); break;
      default: break;
    }
    if (result) this.__handled = true;
    return result;
  }

  __on_context_menu(ev) {
    const pos = this.__event_position(ev);
    const control = this.pick(pos.x, pos.y);
    if (!control) return false;
    const e = this.__make_mouse_button(pos, MOUSE_BUTTON_RIGHT, true, ev);
    this.__dispatch(control, e);
    const up = this.__make_mouse_button(pos, MOUSE_BUTTON_RIGHT, false, ev);
    this.__dispatch(control, up);
    return true;
  }

  __on_mouse_down(ev) {
    const pos = this.__event_position(ev);
    this.last_mouse_position = this.mouse_position.clone();
    this.mouse_position = pos;
    this.mouse_inside = true;
    const button = dom_button_to_godot(ev.button ?? 0);
    // Doble clic: mismo control, poco tiempo y poca distancia.
    const now = this.time * 1000;
    const control = this.pick(pos.x, pos.y);
    const isDouble = control !== null && control === this.__last_click_control &&
      now - this.__last_click_time < DOUBLE_CLICK_MS &&
      pos.distance_to(this.__last_click_pos) < DOUBLE_CLICK_DISTANCE;
    this.__last_click_time = now;
    this.__last_click_pos = pos.clone();
    this.__last_click_control = control;

    // Cerrar popups si el clic cae fuera de ellos.
    if (this.__popups.length) {
      const insidePopup = control && this.__popups.some(p => p === control || p.is_ancestor_of(control));
      if (!insidePopup) this.close_all_popups();
    }
    if (!control) {
      this.release_focus();
      return false;
    }
    // Foco por clic en el control o en su ancestro enfocable más cercano.
    let focusTarget = control;
    while (focusTarget && focusTarget.focus_mode === FOCUS_NONE) focusTarget = focusTarget.get_parent_control();
    if (focusTarget && focusTarget.focus_mode !== FOCUS_NONE) this.set_focus(focusTarget, true);
    else this.release_focus();

    this.pressed = control;
    this.dragging = control;
    const e = this.__make_mouse_button(pos, button, true, ev, isDouble);
    const handled = this.__dispatch(control, e);
    if (ev.preventDefault && handled) ev.preventDefault();
    return handled;
  }

  __on_mouse_up(ev) {
    const pos = this.__event_position(ev);
    this.mouse_position = pos;
    const button = dom_button_to_godot(ev.button ?? 0);
    const target = this.pressed || this.pick(pos.x, pos.y);
    const e = this.__make_mouse_button(pos, button, false, ev);
    let handled = false;
    if (target) handled = this.__dispatch(target, e);
    // Si el ratón se soltó fuera del control presionado, avisamos también al
    // control bajo el cursor para que actualice su estado visual.
    const hover = this.pick(pos.x, pos.y);
    if (hover && hover !== target) this.__dispatch(hover, this.__make_mouse_button(pos, button, false, ev));
    this.pressed = null;
    this.dragging = null;
    if (ev.preventDefault && handled) ev.preventDefault();
    return handled;
  }

  __on_mouse_move(ev) {
    const pos = this.__event_position(ev);
    const rel = pos.sub(this.mouse_position);
    if (rel.length_squared() > 0) this.__reset_tooltip();
    this.last_mouse_position = this.mouse_position.clone();
    this.mouse_position = pos;
    this.mouse_inside = true;
    const motion = this.__make_motion(pos, rel, ev);

    let handled = false;
    // Arrastre: el control presionado recibe el movimiento (aunque salga).
    if (this.dragging) handled = this.__dispatch(this.dragging, motion) || handled;
    const hover = this.pick(pos.x, pos.y);
    if (hover && hover !== this.dragging) handled = this.__dispatch(hover, motion) || handled;
    this.__update_hover(hover);
    this.__update_cursor(hover);
    return handled;
  }

  __on_mouse_leave() {
    this.mouse_inside = false;
    this.__update_hover(null);
    this.__reset_tooltip();
    return false;
  }

  __on_wheel(ev) {
    const pos = this.__event_position(ev);
    this.mouse_position = pos;
    const control = this.pick(pos.x, pos.y);
    if (!control) return false;
    const dy = ev.deltaY || 0;
    const dx = ev.deltaX || 0;
    let handled = false;
    if (Math.abs(dy) > 0) {
      const btn = dy < 0 ? MOUSE_BUTTON_WHEEL_UP : MOUSE_BUTTON_WHEEL_DOWN;
      const e = this.__make_mouse_button(pos, btn, true, ev);
      e.factor = Math.max(0.2, Math.min(4, Math.abs(dy) / 50 || 1));
      handled = this.__dispatch(control, e) || handled;
    }
    if (Math.abs(dx) > 0) {
      // Desplazamiento horizontal: lo modelamos como rueda izquierda/derecha.
      const btn = dx < 0 ? 6 : 7;
      const e = this.__make_mouse_button(pos, btn, true, ev);
      handled = this.__dispatch(control, e) || handled;
    }
    if (handled && ev.preventDefault) ev.preventDefault();
    return handled;
  }

  __update_hover(control) {
    if (control === this.hovered) return;
    const old = this.hovered;
    this.hovered = control;
    if (old) { try { old.__on_mouse_exit(); } catch (e) { console.error(e); } }
    if (control) {
      try { control.__on_mouse_enter(); } catch (e) { console.error(e); }
      this.__reset_tooltip();
      this.tooltip_control = control;
      this.tooltip_timer = 0;
    } else {
      this.__hide_tooltip();
    }
    this.dirty = true;
  }

  __update_cursor(control) {
    let cursor = '';
    let c = control;
    while (c instanceof Control) {
      if (c.mouse_default_cursor_shape) {
        cursor = ['default', 'text', 'pointer', 'crosshair', 'grab', 'ew-resize', 'ns-resize'][c.mouse_default_cursor_shape] || '';
        break;
      }
      c = c.get_parent_control();
    }
    if (this.overlay?.style) {
      const want = cursor || '';
      if (this.__cursor !== want) { this.overlay.style.cursor = want; this.__cursor = want; }
    }
  }

  // ── Teclado ─────────────────────────────────────────────
  __make_key(ev, pressed) {
    const e = new InputEventKey();
    e.pressed = pressed;
    e.keycode = keycode_from_dom(ev);
    e.physical_keycode = e.keycode;
    e.key_label = e.keycode;
    e.unicode = ev.key && ev.key.length === 1 ? ev.key.charCodeAt(0) : 0;
    e.echo = !!ev.repeat;
    this.__modifiers(ev, e);
    return e;
  }

  __on_key_down(ev) {
    if (this.__is_native_target(ev)) return false;
    const e = this.__make_key(ev, true);
    this.__keys_down.add(e.keycode);
    // Tab: navegación de foco (Godot la gestiona en el Viewport).
    if (e.keycode === KEY_TAB) {
      const next = this.focus_next(!!ev.shiftKey);
      if (ev.preventDefault) ev.preventDefault();
      return !!next;
    }
    if (e.keycode === KEY_ESCAPE) {
      if (this.__popups.length) { this.close_all_popups(); if (ev.preventDefault) ev.preventDefault(); return true; }
      if (this.focused) { this.release_focus(); if (ev.preventDefault) ev.preventDefault(); return true; }
    }
    const target = this.focused;
    if (!target) return false;
    let handled = false;
    if (typeof target.__handle_key === 'function') {
      try { handled = target.__handle_key(e) === true; } catch (err) { console.error(`[${target.name}] __handle_key:`, err); }
    }
    // Los scripts también reciben el evento por _gui_input/script.
    if (!handled) handled = this.__dispatch(target, e);
    if (handled && ev.preventDefault) ev.preventDefault();
    return handled;
  }

  __on_key_up(ev) {
    const e = this.__make_key(ev, false);
    this.__keys_down.delete(e.keycode);
    const target = this.focused;
    if (!target) return false;
    let handled = false;
    if (typeof target.__handle_key_up === 'function') {
      try { handled = target.__handle_key_up(e) === true; } catch (err) { console.error(err); }
    }
    if (!handled) handled = this.__dispatch(target, e);
    if (handled && ev.preventDefault) ev.preventDefault();
    return handled;
  }

  // ── Táctil ──────────────────────────────────────────────
  __touch_pos(touch) {
    const rect = this.overlay?.getBoundingClientRect?.() || { left: 0, top: 0 };
    const s = this.scale || 1;
    return new Vector2(((touch.clientX || 0) - (rect.left || 0)) / s, ((touch.clientY || 0) - (rect.top || 0)) / s);
  }

  __on_touch_start(ev) {
    if (ev.preventDefault) ev.preventDefault();
    const touches = ev.changedTouches || [];
    let handled = false;
    for (const t of touches) {
      const pos = this.__touch_pos(t);
      this.mouse_position = pos;
      this.mouse_inside = true;
      const control = this.pick(pos.x, pos.y);
      this.__touch_map.set(t.identifier, { control, pos });
      if (!control) continue;
      let focusTarget = control;
      while (focusTarget && focusTarget.focus_mode === FOCUS_NONE) focusTarget = focusTarget.get_parent_control();
      if (focusTarget) this.set_focus(focusTarget, true);
      this.pressed = control;
      this.dragging = control;
      const e = new InputEventScreenTouch();
      e.index = t.identifier; e.position = pos; e.pressed = true;
      handled = this.__dispatch(control, e) || handled;
      const mb = this.__make_mouse_button(pos, MOUSE_BUTTON_LEFT, true, ev);
      handled = this.__dispatch(control, mb) || handled;
    }
    return handled;
  }

  __on_touch_move(ev) {
    if (ev.preventDefault) ev.preventDefault();
    const touches = ev.changedTouches || [];
    let handled = false;
    for (const t of touches) {
      const pos = this.__touch_pos(t);
      const prev = this.__touch_map.get(t.identifier);
      const rel = prev ? pos.sub(prev.pos) : new Vector2();
      if (prev) prev.pos = pos;
      this.mouse_position = pos;
      const target = this.dragging || this.pick(pos.x, pos.y);
      if (!target) continue;
      const de = new InputEventScreenDrag();
      de.index = t.identifier; de.position = pos; de.relative = rel;
      handled = this.__dispatch(target, de) || handled;
      const mm = this.__make_motion(pos, rel, ev);
      handled = this.__dispatch(target, mm) || handled;
    }
    return handled;
  }

  __on_touch_end(ev) {
    if (ev.preventDefault) ev.preventDefault();
    const touches = ev.changedTouches || [];
    let handled = false;
    for (const t of touches) {
      const pos = this.__touch_pos(t);
      const rec = this.__touch_map.get(t.identifier);
      this.__touch_map.delete(t.identifier);
      const target = rec?.control || this.pressed;
      if (!target) continue;
      const te = new InputEventScreenTouch();
      te.index = t.identifier; te.position = pos; te.pressed = false;
      handled = this.__dispatch(target, te) || handled;
      const mb = this.__make_mouse_button(pos, MOUSE_BUTTON_LEFT, false, ev);
      handled = this.__dispatch(target, mb) || handled;
    }
    this.pressed = null;
    this.dragging = null;
    return handled;
  }

  // ═══════════════════════════════════════════════════════
  // Despacho y propagación
  // ═══════════════════════════════════════════════════════
  /**
   * Envía un evento al control y, si no lo acepta, a sus ancestros (PASS).
   * STOP corta la propagación aunque el control no lo acepte.
   */
  __dispatch(control, event) {
    let c = control;
    let handled = false;
    let guard = 0;
    while (c instanceof Control && guard++ < 64) {
      if (!c.is_visible_in_tree()) break;
      const h = c.__dispatch_gui(event);
      if (h) handled = true;
      if (event.__accepted || c.__event_accepted) { handled = true; break; }
      if (c.mouse_filter === MOUSE_FILTER_STOP && event.button_index !== undefined) break;
      if (c.mouse_filter === MOUSE_FILTER_IGNORE) { c = c.get_parent_control(); continue; }
      c = c.get_parent_control();
    }
    return handled;
  }

  /** Compatibilidad con InputEvent recibidos desde SceneTree/Input. */
  dispatch_input_event(event) {
    if (!event) return false;
    if (event instanceof InputEventKey) {
      if (!event.pressed) return false;
      const target = this.focused;
      if (!target) return false;
      let handled = false;
      if (typeof target.__handle_key === 'function') handled = target.__handle_key(event) === true;
      if (!handled) handled = this.__dispatch(target, event);
      if (handled) this.__mark_tree_handled();
      return handled;
    }
    if (event.position instanceof Vector2) {
      const pos = event.position;
      this.mouse_position = pos.clone();
      if (event instanceof InputEventMouseButton) {
        const control = this.pick(pos.x, pos.y);
        if (!control) return false;
        const handled = this.__dispatch(control, event);
        if (handled) this.__mark_tree_handled();
        return handled;
      }
      if (event instanceof InputEventMouseMotion) {
        const control = this.pick(pos.x, pos.y);
        this.__update_hover(control);
        if (!control) return false;
        const handled = this.__dispatch(control, event);
        if (handled) this.__mark_tree_handled();
        return handled;
      }
    }
    return false;
  }

  __mark_tree_handled() {
    const tree = this.root?.get_tree?.() || globalThis.__tree;
    tree?.set_input_as_handled?.();
  }

  // ═══════════════════════════════════════════════════════
  // Foco
  // ═══════════════════════════════════════════════════════
  /** Lista de controles enfocables en orden de árbol. */
  get_focusable_controls() {
    const out = [];
    const walk = (c) => {
      if (!c.visible || !c.is_visible_in_tree()) return;
      if (c.focus_mode !== FOCUS_NONE) out.push(c);
      for (const ch of c.__children) if (ch instanceof Control) walk(ch);
    };
    for (const r of this.get_root_controls()) walk(r);
    return out;
  }

  set_focus(control, by_click = false) {
    if (!(control instanceof Control)) return;
    if (this.focused === control) {
      control.__focus_visible = !by_click;
      return;
    }
    const old = this.focused;
    if (old) {
      old.__has_focus = false;
      old.__focus_visible = false;
      this.focused = null;
      try { old.notification(NOTIFICATION_FOCUS_EXIT); } catch (e) { /* script */ }
      old.emit_signal('focus_exited');
    }
    this.focused = control;
    control.__has_focus = true;
    control.__focus_visible = !by_click;
    try { control.notification(NOTIFICATION_FOCUS_ENTER); } catch (e) { /* script */ }
    control.emit_signal('focus_entered');
    this.dirty = true;
  }

  release_focus(control = null) {
    if (!this.focused) return;
    if (control && this.focused !== control) return;
    const old = this.focused;
    this.focused = null;
    old.__has_focus = false;
    old.__focus_visible = false;
    try { old.notification(NOTIFICATION_FOCUS_EXIT); } catch (e) { /* script */ }
    old.emit_signal('focus_exited');
    this.dirty = true;
  }

  focus_next(reverse = false) {
    const list = this.get_focusable_controls();
    if (!list.length) return null;
    let idx = this.focused ? list.indexOf(this.focused) : -1;
    if (idx < 0) idx = reverse ? 0 : -1;
    const next = list[(idx + (reverse ? list.length - 1 : 1)) % list.length];
    if (next) this.set_focus(next, false);
    return next;
  }

  find_next_focus(from, reverse = false) {
    const list = this.get_focusable_controls();
    if (!list.length) return null;
    const idx = list.indexOf(from);
    if (idx < 0) return list[0];
    return list[(idx + (reverse ? list.length - 1 : 1)) % list.length];
  }

  // ═══════════════════════════════════════════════════════
  // Popups
  // ═══════════════════════════════════════════════════════
  open_popup(popup) {
    if (!popup) return;
    if (!this.__popups.includes(popup)) this.__popups.push(popup);
    popup.__popup_layer = true;
    popup.top_level = true;
    // El DOM del popup va al final del overlay para quedar por encima.
    const el = popup.__ensure_dom();
    if (el && this.overlay) this.overlay.appendChild(el);
    this.request_layout();
  }

  close_popup(popup) {
    const i = this.__popups.indexOf(popup);
    if (i < 0) return;
    this.__popups.splice(i, 1);
    popup.__popup_layer = false;
    popup.visible = false;
    if (popup.__dom) popup.__dom.style.display = 'none';
    popup.emit_signal('popup_hide');
    if (this.focused === popup || (popup.is_ancestor_of?.(this.focused))) this.release_focus();
    this.dirty = true;
  }

  close_all_popups() {
    for (const p of this.__popups.slice().reverse()) this.close_popup(p);
  }

  is_popup_open() { return this.__popups.length > 0; }

  // ═══════════════════════════════════════════════════════
  // Tooltips
  // ═══════════════════════════════════════════════════════
  __reset_tooltip() {
    this.tooltip_timer = 0;
    this.__hide_tooltip();
  }

  __update_tooltip(dt) {
    if (!this.hovered) { this.__hide_tooltip(); return; }
    const text = this.hovered.tooltip_text;
    if (!text) { this.__hide_tooltip(); return; }
    if (this.tooltip_text === text && this.tooltip_el) return;
    this.tooltip_timer += dt;
    if (this.tooltip_timer >= this.tooltip_delay) this.__show_tooltip(this.hovered, text);
  }

  __show_tooltip(control, text) {
    if (typeof document === 'undefined') { this.tooltip_text = text; return; }
    if (!this.overlay) return;
    if (!this.tooltip_el) {
      const el = document.createElement('div');
      el.className = 'gd-tooltip';
      el.style.position = 'absolute';
      el.style.pointerEvents = 'none';
      el.style.zIndex = '100000';
      el.style.whiteSpace = 'pre';
      el.style.boxSizing = 'border-box';
      this.overlay.appendChild(el);
      this.tooltip_el = el;
    }
    const box = ThemeDB.get_default_theme().get_stylebox('panel', 'TooltipPanel');
    const el = this.tooltip_el;
    el.style.cssText = 'position:absolute;pointer-events:none;z-index:100000;white-space:pre;box-sizing:border-box;' + box.to_css();
    el.style.fontFamily = ThemeDB.fallback_font.family;
    el.style.fontSize = px(ThemeDB.get_default_theme().get_font_size('font_size', 'TooltipLabel') || 12);
    el.style.color = css_color(ThemeDB.get_default_theme().get_color('font_color', 'TooltipLabel'));
    el.textContent = text;
    el.style.display = 'block';
    const pad = 8;
    el.style.left = px(this.mouse_position.x + 14);
    el.style.top = px(this.mouse_position.y + 18);
    el.style.maxWidth = px(Math.max(120, this.get_viewport_rect().size.x - this.mouse_position.x - pad));
    this.tooltip_text = text;
    this.tooltip_control = control;
  }

  __hide_tooltip() {
    if (this.tooltip_el) this.tooltip_el.style.display = 'none';
    this.tooltip_text = '';
  }

  // ═══════════════════════════════════════════════════════
  // Depuración visual
  // ═══════════════════════════════════════════════════════
  draw_debug() {
    this.debug = !this.debug;
    if (!this.debug && this.debug_el) this.debug_el.style.display = 'none';
    if (this.debug) {
      if (!this.debug_el) this.__ensure_debug_canvas();
      if (this.debug_el) this.debug_el.style.display = 'block';
    }
    this.request_layout();
    return this.debug;
  }

  __ensure_debug_canvas() {
    if (typeof document === 'undefined' || !this.overlay) return null;
    if (this.debug_el) return this.debug_el;
    const cv = document.createElement('canvas');
    cv.className = 'gd-debug';
    cv.style.position = 'absolute';
    cv.style.left = '0';
    cv.style.top = '0';
    cv.style.pointerEvents = 'none';
    cv.style.zIndex = '99999';
    this.overlay.appendChild(cv);
    this.debug_el = cv;
    return cv;
  }

  __draw_debug_frame() {
    const cv = this.__ensure_debug_canvas();
    if (!cv || typeof cv.getContext !== 'function') return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const vp = this.get_viewport_rect().size;
    const dpr = globalThis.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(vp.x * dpr)), h = Math.max(1, Math.round(vp.y * dpr));
    if (cv.width !== w) cv.width = w;
    if (cv.height !== h) cv.height = h;
    cv.style.width = px(vp.x);
    cv.style.height = px(vp.y);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, vp.x, vp.y);
    ctx.font = '11px ' + ThemeDB.fallback_font.family;
    ctx.textBaseline = 'top';
    for (const c of this.controls) {
      if (!c.is_visible_in_tree()) continue;
      const r = c.get_global_rect();
      ctx.strokeStyle = c === this.hovered ? '#ffd24a' : (c === this.focused ? '#ff5c5c' : 'rgba(71,140,191,0.55)');
      ctx.lineWidth = c === this.hovered || c === this.focused ? 1.5 : 1;
      ctx.strokeRect(r.position.x + 0.5, r.position.y + 0.5, r.size.x - 1, r.size.y - 1);
      if (c === this.hovered || c === this.focused) {
        ctx.fillStyle = 'rgba(0,0,0,0.65)';
        const label = c.__debug_string();
        const tw = ctx.measureText(label).width + 6;
        ctx.fillRect(r.position.x, r.position.y - 15, tw, 14);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(label, r.position.x + 3, r.position.y - 14);
      }
    }
    ctx.fillStyle = '#ff5c5c';
    ctx.beginPath();
    ctx.arc(this.mouse_position.x, this.mouse_position.y, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  /** Estadísticas para el editor (nodos, layout ms, hover/foco). */
  get_stats() {
    let visible = 0;
    for (const c of this.controls) if (c.is_visible_in_tree()) visible++;
    return {
      controls: this.controls.size,
      visible,
      layout_ms: Math.round(this.__layout_time * 100) / 100,
      hovered: this.hovered?.name || '',
      focused: this.focused?.name || '',
      popups: this.__popups.length,
      scale: this.scale,
    };
  }
}

/** Crea (o devuelve) el gestor global de la UI. */
export function get_ui_manager() {
  if (!globalThis.__ui_manager) globalThis.__ui_manager = new UIManager();
  return globalThis.__ui_manager;
}

export { MOUSE_FILTER_IGNORE, MOUSE_FILTER_STOP, MOUSE_FILTER_PASS };
