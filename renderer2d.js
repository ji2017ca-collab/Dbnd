/**
 * renderer2d.js — Renderizador Canvas2D del árbol Node2D.
 *
 * El editor 2D lo usa exactamente así:
 *   const r = new Renderer2D(canvas);
 *   r.set_root(root); r.set_camera(cam);
 *   r.render(dt); r.resize(w, h); r.pick(x, y); r.focus_on(node);
 *   r.set_editor_mode(v); r.set_grid_visible(v);
 *   r.screen_to_world(x, y); r.dispose();
 *
 * Características:
 *  - Transformadas globales (composición de matrices propia, siempre fresca),
 *    z_index, modulate/self_modulate, visible, clip_children, CanvasLayer,
 *    y-sort (Node2D.y_sort_enabled) y cámara (zoom, offset, límites, rotación).
 *  - Comandos de `_draw` (`node.__draw_cmds`): line, dashed_line, polyline,
 *    multiline, arc, rect, circle, texture, texture_region, polygon, primitive,
 *    string, transform, transform_matrix, stylebox.
 *  - Contenido nativo de Sprite2D, AnimatedSprite2D, Polygon2D, Line2D, Label,
 *    TileMapLayer, partículas (pool), Path2D, Marker2D...
 *  - Texturas: `texture.__three_texture()` o imagen HTML (`texture.image`,
 *    `texture.__img`), con caché, filtros nearest/linear y tinte por modulate.
 *  - Luces 2D (gradiente radial), CanvasModulate, ParallaxBackground.
 *  - Cámara de editor con pan (botón medio o espacio) y zoom (rueda), grid,
 *    ejes, selección punteada, gizmos de cámara y colisiones.
 *
 * Convenio de matrices: columnas (como Godot y Canvas2D):
 *   x' = a*x + c*y + e ; y' = b*x + d*y + f
 * El núcleo (Transform2D.xform) transpone el basis; el renderer compone desde
 * position/rotation/scale para mantener el sentido de giro de Godot. Si se
 * necesita compatibilidad exacta con Transform2D.xform, usar
 * `renderer.transform_mode = 'engine'` (intercambia b y c en las matrices
 * locales).
 */

import { Vector2, Color, Rect2, TAU, PI, clamp, lerp, deg_to_rad } from '../core/variant.js';
import { CanvasItem, CanvasLayer, Node2D } from '../core/node.js';
import { push_warning } from '../core/object.js';

// ═══════════════════════════════════════════════════════════
// MATRICES 2D (a, b, c, d, e, f)
// ═══════════════════════════════════════════════════════════

/** Matriz identidad. */
export function mat_identity(out = {}) {
  out.a = 1; out.b = 0; out.c = 0; out.d = 1; out.e = 0; out.f = 0;
  return out;
}

/** Copia m en out. */
export function mat_copy(out, m) {
  out.a = m.a; out.b = m.b; out.c = m.c; out.d = m.d; out.e = m.e; out.f = m.f;
  return out;
}

/** out = A * B (aplica B y luego A). Admite out === A o out === B. */
export function mat_mul(out, A, B) {
  const a = A.a * B.a + A.c * B.b;
  const b = A.b * B.a + A.d * B.b;
  const c = A.a * B.c + A.c * B.d;
  const d = A.b * B.c + A.d * B.d;
  const e = A.a * B.e + A.c * B.f + A.e;
  const f = A.b * B.e + A.d * B.f + A.f;
  out.a = a; out.b = b; out.c = c; out.d = d; out.e = e; out.f = f;
  return out;
}

/** Matriz de traslación * rotación * escala (convención de columnas). */
export function mat_from_trs(out, tx, ty, rot, sx, sy) {
  const cos = Math.cos(rot), sin = Math.sin(rot);
  out.a = cos * sx;
  out.b = sin * sx;
  out.c = -sin * sy;
  out.d = cos * sy;
  out.e = tx;
  out.f = ty;
  return out;
}

/** Multiplica out por una traslación por la derecha (out = out * T). */
export function mat_translate(out, tx, ty) {
  out.e += out.a * tx + out.c * ty;
  out.f += out.b * tx + out.d * ty;
  return out;
}

/** Transforma un punto. */
export function mat_apply(m, x, y, out = { x: 0, y: 0 }) {
  out.x = m.a * x + m.c * y + m.e;
  out.y = m.b * x + m.d * y + m.f;
  return out;
}

/** Transforma un Vector2 devolviendo un Vector2 nuevo. */
export function mat_apply_vec(m, v) {
  return new Vector2(m.a * v.x + m.c * v.y + m.e, m.b * v.x + m.d * v.y + m.f);
}

/** Inversa de una matriz afín. */
export function mat_invert(out, m) {
  const det = m.a * m.d - m.b * m.c;
  if (Math.abs(det) < 1e-12) return mat_identity(out);
  const id = 1 / det;
  const a = m.d * id, b = -m.b * id, c = -m.c * id, d = m.a * id;
  out.a = a; out.b = b; out.c = c; out.d = d;
  out.e = -(a * m.e + c * m.f);
  out.f = -(b * m.e + d * m.f);
  return out;
}

/** Escala aproximada de los ejes (longitud de las columnas). */
export function mat_scale_of(m) {
  return { x: Math.hypot(m.a, m.b), y: Math.hypot(m.c, m.d) };
}

/** Aplica la matriz al contexto 2D. */
export function mat_set_ctx(ctx, m) {
  ctx.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
}

/**
 * Matriz local de un nodo 2D a partir de position/rotation/scale/skew.
 * Si el nodo tiene una transformada fijada con set_transform() se usa esa.
 */
export function mat_from_node(out, node, engine_mode = false) {
  if (node.__transform_dirty === false && node.__transform_cache && node.__transform_cache.x) {
    const t = node.__transform_cache;
    out.a = t.x.x; out.b = t.x.y; out.c = t.y.x; out.d = t.y.y;
    out.e = t.origin.x; out.f = t.origin.y;
    return out;
  }
  const px = node.position ? node.position.x : 0;
  const py = node.position ? node.position.y : 0;
  const sx = node.scale ? node.scale.x : 1;
  const sy = node.scale ? node.scale.y : 1;
  const rot = node.rotation || 0;
  const skew = node.skew || 0;
  const cos = Math.cos(rot), sin = Math.sin(rot);
  out.a = cos * sx;
  out.b = sin * sx;
  out.c = -Math.sin(rot + skew) * sy;
  out.d = Math.cos(rot + skew) * sy;
  out.e = px;
  out.f = py;
  if (engine_mode) {
    // Compatibilidad con Transform2D.xform del núcleo (basis transpuesto).
    const tmp = out.b;
    out.b = out.c;
    out.c = tmp;
  }
  return out;
}

/** Matriz de una CanvasLayer: S(dpr) * T(offset) * R(rotación) * S(escala). */
export function mat_from_canvas_layer(out, layer, dpr = 1) {
  const offset = layer.offset || { x: 0, y: 0 };
  const rot = layer.rotation || 0;
  const sc = layer.scale || { x: 1, y: 1 };
  const cos = Math.cos(rot), sin = Math.sin(rot);
  out.a = cos * sc.x * dpr;
  out.b = sin * sc.x * dpr;
  out.c = -sin * sc.y * dpr;
  out.d = cos * sc.y * dpr;
  out.e = offset.x * dpr;
  out.f = offset.y * dpr;
  return out;
}

// ═══════════════════════════════════════════════════════════
// UTILIDADES DE COLOR
// ═══════════════════════════════════════════════════════════

/** Convierte un Color (o null) a cadena CSS rgba(). */
export function color_css(c, alpha = 1) {
  const col = c instanceof Color ? c : new Color(1, 1, 1, 1);
  const a = clamp((col.a ?? 1) * alpha, 0, 1);
  return `rgba(${Math.round(clamp(col.r, 0, 1) * 255)},${Math.round(clamp(col.g, 0, 1) * 255)},${Math.round(clamp(col.b, 0, 1) * 255)},${a})`;
}

const ZERO = new Vector2();

// ═══════════════════════════════════════════════════════════
// RENDERER2D
// ═══════════════════════════════════════════════════════════
export class Renderer2D {
  constructor(canvas) {
    this.canvas = canvas || null;
    this.ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    this.width = canvas && canvas.width ? canvas.width : 1152;
    this.height = canvas && canvas.height ? canvas.height : 648;
    this.dpr = 1;
    this.__viewport = new Vector2(this.width, this.height);

    this.root = null;
    this.camera = null;

    // Opciones generales
    this.editor_mode = false;
    this.grid_visible = true;
    this.grid_size = 32;
    this.show_origin = true;
    this.show_camera_helpers = true;
    this.show_collision_shapes = false;
    this.show_selection = true;
    this.cull = false;
    this.auto_tick = true;
    this.transform_mode = 'godot';
    this.debug_draw_order = false;
    this.draw_order = [];
    this.clear_color = new Color(0.09, 0.09, 0.11, 1);
    this.selection_color = new Color(0.35, 0.75, 1, 1);
    this.grid_color_minor = new Color(1, 1, 1, 0.05);
    this.grid_color_major = new Color(1, 1, 1, 0.1);
    this.axis_color_x = new Color(1, 0.25, 0.3, 0.65);
    this.axis_color_y = new Color(0.3, 1, 0.4, 0.65);

    // Vista de editor: centro del mundo visible y zoom (uniforme).
    this.editor_view = { center: new Vector2(), zoom: 1 };
    this.use_editor_camera = true;
    this.follow_camera_in_editor = false;
    this.min_zoom = 0.02;
    this.max_zoom = 64;

    // Selección (el editor también puede marcar node.__editor_selected)
    this.selection = [];

    // Estado interno de vista
    this.__view = mat_identity({});
    this.__viewCenter = new Vector2();
    this.__viewZoom = new Vector2(1, 1);
    this.__viewRotation = 0;

    // Capas / items
    this.__layers = [];
    this.__layerMap = new Map();
    this.__itemPool = [];
    this.__itemCursor = 0;
    this.__localStack = [];
    this.__scratchM = mat_identity({});
    this.__scratchM2 = mat_identity({});
    this.__identityM = mat_identity({});
    this.__lights = [];
    this.__cameras = [];

    // Cachés
    this.__textureCache = new Map();
    this.__textureSeq = 1;
    this.__tintCache = new Map();
    this.__tintSeq = 0;
    this.__gradientCache = new Map();

    // Estadísticas
    this.frame = 0;
    this.dt = 0;
    this.__stats = {
      draw_calls: 0, nodes: 0, visible_nodes: 0, items: 0,
      particles: 0, lights: 0, culled: 0, frame_time: 0, fps: 0,
    };
    this.__fpsAccum = 0;
    this.__fpsFrames = 0;

    // Entrada de editor
    this.__panning = false;
    this.__panLast = { x: 0, y: 0 };
    this.__spaceDown = false;
    this.__listeners = [];
    this.disposed = false;

    this.__initInput();
  }

  // ═══════════════════════════════════════════════════════
  // CONFIGURACIÓN BÁSICA
  // ═══════════════════════════════════════════════════════
  set_root(node) { this.root = node || null; }

  set_camera(camera2d) {
    if (this.camera && this.camera !== camera2d) this.camera.__current = false;
    this.camera = camera2d || null;
    if (this.camera) this.camera.__current = true;
  }
  get_camera() { return this.camera; }

  set_editor_mode(v) {
    this.editor_mode = !!v;
    if (!this.editor_mode) {
      this.__panning = false;
      this.__spaceDown = false;
    }
  }
  is_editor_mode() { return this.editor_mode; }

  set_grid_visible(v) { this.grid_visible = !!v; }
  is_grid_visible() { return this.grid_visible; }
  set_grid_size(n) { this.grid_size = Math.max(1, Number(n) || 32); }
  get_grid_size() { return this.grid_size; }

  set_selection(nodes) {
    if (nodes === null || nodes === undefined) this.selection = [];
    else if (Array.isArray(nodes)) this.selection = nodes.filter(Boolean);
    else this.selection = [nodes];
  }
  get_selection() { return this.selection.slice(); }

  set_clear_color(c) { this.clear_color = c instanceof Color ? c.clone() : new Color(0.09, 0.09, 0.11, 1); }
  set_transform_mode(mode) { this.transform_mode = mode === 'engine' ? 'engine' : 'godot'; }
  set_show_collision_shapes(v) { this.show_collision_shapes = !!v; }
  set_use_editor_camera(v) { this.use_editor_camera = !!v; }

  /** Cambia el tamaño lógico del canvas (CSS px) y, opcionalmente, el dpr. */
  resize(w, h, dpr = null) {
    this.width = Math.max(1, Math.round(w || this.width));
    this.height = Math.max(1, Math.round(h || this.height));
    if (dpr !== null) this.dpr = Math.max(0.1, Number(dpr) || 1);
    this.__viewport = new Vector2(this.width, this.height);
    if (this.canvas) {
      this.canvas.width = Math.round(this.width * this.dpr);
      this.canvas.height = Math.round(this.height * this.dpr);
    }
  }

  // ═══════════════════════════════════════════════════════
  // VISTA / CÁMARA
  // ═══════════════════════════════════════════════════════
  /** Construye la matriz de vista: S(dpr) * T(vp/2) * R(-rot) * S(zoom) * T(-centro). */
  __buildView(out, center, zoom, rot) {
    const vp = this.__viewport;
    const c = Math.cos(-rot), s = Math.sin(-rot);
    const zx = zoom.x || 1, zy = zoom.y || 1;
    const a = c * zx, b = s * zx, cc = -s * zy, d = c * zy;
    out.a = a * this.dpr;
    out.b = b * this.dpr;
    out.c = cc * this.dpr;
    out.d = d * this.dpr;
    out.e = (vp.x * 0.5 - (a * center.x + cc * center.y)) * this.dpr;
    out.f = (vp.y * 0.5 - (b * center.x + d * center.y)) * this.dpr;
    return out;
  }

  /** Actualiza la cámara activa o la vista del editor. */
  __updateCamera(dt) {
    const cam = this.camera;
    const vp = this.__viewport;

    if (this.editor_mode && this.use_editor_camera) {
      if (this.follow_camera_in_editor && cam) {
        cam.__update(dt, vp);
        this.editor_view.center = cam.get_screen_center_position();
        this.editor_view.zoom = cam.__get_zoom_effective().x || 1;
      }
      this.__viewCenter = this.editor_view.center.clone();
      const z = clamp(this.editor_view.zoom, this.min_zoom, this.max_zoom);
      this.editor_view.zoom = z;
      this.__viewZoom = new Vector2(z, z);
      this.__viewRotation = 0;
      this.__buildView(this.__view, this.__viewCenter, this.__viewZoom, 0);
      return;
    }

    if (cam) {
      cam.__update(dt, vp);
      this.__viewCenter = cam.get_screen_center_position();
      this.__viewZoom = cam.__get_zoom_effective();
      this.__viewRotation = cam.ignore_rotation ? 0 : cam.get_screen_rotation();
      this.__buildView(this.__view, this.__viewCenter, this.__viewZoom, this.__viewRotation);
      return;
    }

    // Sin cámara: transformada identidad (igual que el canvas transform por
    // defecto de Godot, el origen del mundo queda arriba a la izquierda).
    this.__viewCenter = new Vector2();
    this.__viewZoom = new Vector2(1, 1);
    this.__viewRotation = 0;
    mat_identity(this.__view);
    this.__view.a = this.dpr;
    this.__view.d = this.dpr;
  }

  /** Centro del mundo visible (cámara o vista de editor). */
  get_view_center() { return this.__viewCenter.clone(); }
  /** Zoom efectivo (Vector2). */
  get_view_zoom() { return this.__viewZoom.clone(); }
  /** Matriz de vista actual (copia). */
  get_view_matrix() { return mat_copy({}, this.__view); }

  /** Vista del editor: {center: Vector2, zoom: number}. */
  get_editor_view() {
    return { center: this.editor_view.center.clone(), zoom: this.editor_view.zoom };
  }
  set_editor_view(center, zoom = null) {
    if (center) this.editor_view.center = new Vector2(center.x ?? 0, center.y ?? 0);
    if (zoom !== null && zoom !== undefined) {
      this.editor_view.zoom = clamp(Number(zoom) || 1, this.min_zoom, this.max_zoom);
    }
  }

  /** Punto del mundo bajo la pantalla (x, y en píxeles CSS). */
  screen_to_world(x, y) {
    if (x && typeof x === 'object') { y = x.y; x = x.x; }
    const sx = (Number(x) || 0) * this.dpr;
    const sy = (Number(y) || 0) * this.dpr;
    const inv = mat_invert(this.__scratchM2, this.__view);
    return mat_apply_vec(inv, new Vector2(sx, sy));
  }

  /** Posición en pantalla (píxeles CSS) de un punto del mundo. */
  world_to_screen(v) {
    const p = v instanceof Vector2 ? v : new Vector2(v?.x ?? 0, v?.y ?? 0);
    const out = mat_apply(this.__view, p.x, p.y, { x: 0, y: 0 });
    return new Vector2(out.x / this.dpr, out.y / this.dpr);
  }

  /** Zoom del editor centrado en un punto de pantalla (rueda del ratón). */
  zoom_at(screen_x, screen_y, factor) {
    const before = this.screen_to_world(screen_x, screen_y);
    this.editor_view.zoom = clamp(this.editor_view.zoom * factor, this.min_zoom, this.max_zoom);
    // Recalcula la vista con el nuevo zoom para mantener el punto bajo el cursor.
    this.__viewZoom = new Vector2(this.editor_view.zoom, this.editor_view.zoom);
    this.__buildView(this.__view, this.editor_view.center, this.__viewZoom, 0);
    const after = this.screen_to_world(screen_x, screen_y);
    const delta = before.sub(after);
    this.editor_view.center = this.editor_view.center.add(delta);
  }

  /** Desplaza la vista del editor (pan en píxeles de pantalla). */
  pan_by(dx, dy) {
    const zoom = this.editor_view.zoom || 1;
    this.editor_view.center = this.editor_view.center.add(new Vector2(-dx / zoom, -dy / zoom));
  }

  // ═══════════════════════════════════════════════════════
  // ENTRADA DE EDITOR (pan / zoom)
  // ═══════════════════════════════════════════════════════
  __listen(target, type, fn, opts) {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, fn, opts);
    this.__listeners.push({ target, type, fn, opts });
  }

  __initInput() {
    const canvas = this.canvas;
    if (!canvas || typeof canvas.addEventListener !== 'function') return;

    const localPos = (ev) => {
      const rect = typeof canvas.getBoundingClientRect === 'function'
        ? canvas.getBoundingClientRect()
        : { left: 0, top: 0 };
      return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
    };

    this.__listen(canvas, 'pointerdown', (ev) => {
      if (!this.editor_mode) return;
      const isMiddle = ev.button === 1;
      const isSpacePan = this.__spaceDown && ev.button === 0;
      if (isMiddle || isSpacePan) {
        this.__panning = true;
        this.__panLast = localPos(ev);
        if (canvas.setPointerCapture) { try { canvas.setPointerCapture(ev.pointerId); } catch (e) { /* opcional */ } }
        ev.preventDefault();
      }
    });

    this.__listen(canvas, 'pointermove', (ev) => {
      if (!this.editor_mode || !this.__panning) return;
      const p = localPos(ev);
      this.pan_by(p.x - this.__panLast.x, p.y - this.__panLast.y);
      this.__panLast = p;
      ev.preventDefault();
    });

    const endPan = (ev) => {
      if (!this.__panning) return;
      this.__panning = false;
      if (canvas.releasePointerCapture && ev && ev.pointerId !== undefined) {
        try { canvas.releasePointerCapture(ev.pointerId); } catch (e) { /* opcional */ }
      }
    };
    this.__listen(canvas, 'pointerup', endPan);
    this.__listen(canvas, 'pointercancel', endPan);
    this.__listen(canvas, 'pointerleave', endPan);

    this.__listen(canvas, 'wheel', (ev) => {
      if (!this.editor_mode) return;
      const p = localPos(ev);
      const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
      this.zoom_at(p.x, p.y, factor);
      ev.preventDefault();
    }, { passive: false });

    this.__listen(canvas, 'contextmenu', (ev) => {
      if (this.editor_mode) ev.preventDefault();
    });

    // Barra espaciadora como modificador de pan (solo en el editor).
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      this.__listen(window, 'keydown', (ev) => {
        if (!this.editor_mode) return;
        if (ev.code === 'Space') this.__spaceDown = true;
      });
      this.__listen(window, 'keyup', (ev) => {
        if (ev.code === 'Space') this.__spaceDown = false;
      });
      this.__listen(window, 'blur', () => { this.__spaceDown = false; this.__panning = false; });
    }
  }

  // ═══════════════════════════════════════════════════════
  // RECOLECCIÓN DE ITEMS
  // ═══════════════════════════════════════════════════════
  __now() {
    return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
  }

  /** Devuelve (o reutiliza) una capa de canvas. */
  __newLayer(node, layerNum, view, order) {
    const layer = {
      node, layer: layerNum, view, items: [], order,
    };
    this.__layers.push(layer);
    return layer;
  }

  /** Item reutilizable del pool. */
  __getItem() {
    let it = this.__itemPool[this.__itemCursor];
    if (!it) {
      it = {
        node: null, kind: '', a: 1, b: 0, c: 0, d: 1, e: 0, f: 0,
        r: 1, g: 1, b_: 1, alpha: 1, z: 0, order: 0, clip: null,
        mirror: null, light: false,
      };
      this.__itemPool.push(it);
    }
    this.__itemCursor++;
    return it;
  }

  /** Matriz local de scratch por profundidad de árbol. */
  __localAt(depth) {
    let m = this.__localStack[depth];
    if (!m) { m = mat_identity({}); this.__localStack[depth] = m; }
    return m;
  }

  /** Recorre el árbol y llena las capas de items. */
  __collect() {
    this.__layers.length = 0;
    this.__lights.length = 0;
    this.__cameras.length = 0;
    this.__itemCursor = 0;
    this.__stats.nodes = 0;
    this.__stats.visible_nodes = 0;
    this.__stats.items = 0;
    this.__stats.lights = 0;
    this.__stats.culled = 0;
    this.draw_order.length = 0;
    if (!this.root) return;

    const base = this.__newLayer(null, 0, mat_copy({}, this.__view), 0);
    this.__walk(this.root, this.__identityM, 1, 1, 1, 1, 0, base, null, 0, 0);

    // Orden de dibujo: z_index y, a igual z, el orden de inserción (árbol).
    for (const layer of this.__layers) {
      if (layer.items.length > 1) {
        layer.items.sort((i1, i2) => (i1.z - i2.z) || (i1.order - i2.order));
      }
    }
  }

  /**
   * Recorrido recursivo.
   * parentM: matriz padre en espacio de la capa; parentZ: z acumulado.
   */
  __walk(node, parentM, r, g, b, a, parentZ, layer, clip, depth, extraOrder) {
    if (!node || depth > 64) return;
    if (node.__queued_free || node.__freed) return;
    this.__stats.nodes++;

    // ── CanvasLayer: abre una capa nueva y se dibuja aparte ──
    if (node instanceof CanvasLayer) {
      if (node.visible === false) return;
      const view = mat_from_canvas_layer({}, node, this.dpr);
      const nl = this.__newLayer(node, node.layer || 0, view, this.__layers.length);
      for (const c of node.__children) {
        this.__walk(c, this.__identityM, 1, 1, 1, 1, 0, nl, null, depth + 1, 0);
      }
      return;
    }

    // ── Nodo no dibujable: solo atraviesa hijos ──
    if (!(node instanceof CanvasItem)) {
      if (typeof node.__tick === 'function' && this.auto_tick) this.__safeTick(node);
      for (const c of node.__children) {
        this.__walk(c, parentM, r, g, b, a, parentZ, layer, clip, depth + 1, extraOrder);
      }
      return;
    }

    if (node.visible === false) return;

    if (this.auto_tick && typeof node.__tick === 'function') this.__safeTick(node);

    const isNode2D = node instanceof Node2D;
    const local = this.__localAt(depth);
    if (isNode2D) {
      mat_from_node(local, node, this.transform_mode === 'engine');
      // Las capas de parallax desplazan su contenido sin tocar position.
      if (node.__mirror_offsets && node.motion_offset) {
        mat_translate(local, node.motion_offset.x, node.motion_offset.y);
      }
    } else {
      mat_identity(local);
    }

    const pm = (isNode2D && node.top_level) ? this.__identityM : parentM;

    // modulate (CanvasItem) se multiplica en cascada
    const mod = node.modulate || null;
    const r2 = r * (mod ? mod.r : 1);
    const g2 = g * (mod ? mod.g : 1);
    const b2 = b * (mod ? mod.b : 1);
    const a2 = a * (mod ? mod.a : 1);
    if (r2 <= 0.001 && g2 <= 0.001 && b2 <= 0.001) { /* negro: sigue dibujando (tinte) */ }

    let z = parentZ;
    if (isNode2D) z = node.z_as_relative === false ? (node.z_index || 0) : parentZ + (node.z_index || 0);

    // Item del nodo
    const it = this.__getItem();
    it.node = node;
    it.kind = node.get_class();
    mat_mul(it, pm, local);
    it.r = r2; it.g = g2; it.b_ = b2; it.alpha = a2;
    it.z = z;
    it.order = layer.items.length;
    it.clip = clip;
    it.mirror = null;
    it.light = false;
    layer.items.push(it);
    this.__stats.items++;
    if (this.debug_draw_order) this.draw_order.push(it.kind + ':' + node.name);

    // ¿Recorta a sus hijos?
    let childClip = clip;
    if (node.clip_children) {
      const rect = this.__localBounds(node);
      childClip = {
        a: it.a, b: it.b, c: it.c, d: it.d, e: it.e, f: it.f,
        x: rect.position.x, y: rect.position.y, w: rect.size.x, h: rect.size.y,
        includeSelf: node.clip_children === 2,
      };
      // clip_children = 2 (CLIP_CHILDREN_AND_DRAW) recorta también al propio nodo.
      if (node.clip_children === 2) it.clip = childClip;
    }

    // CanvasModulate: tiñe toda la capa al final del dibujado.
    if (it.kind === 'CanvasModulate' && node.color instanceof Color) {
      layer.canvasModulate = node.color;
    }

    // Luces y cámaras (se dibujan después de los items de la capa)
    if (it.kind === 'PointLight2D' || it.kind === 'DirectionalLight2D') {
      it.light = true;
      this.__lights.push({ node, item: it, layer });
      this.__stats.lights++;
    } else if (it.kind === 'Camera2D') {
      this.__cameras.push({ node, item: it, layer });
    }

    // Espejo de parallax: cada item se dibuja una vez por offset.
    if (isNode2D && node.__mirror_offsets && node.__mirror_offsets.length > 1) {
      it.mirror = node.__mirror_offsets;
    }

    // ── Hijos (con y-sort opcional) ──
    const children = node.__children;
    if (children.length === 0) return;
    let list = children;
    if (node.y_sort_enabled) {
      list = children.slice();
      // Orden por Y global (sin usar la caché de Transform2D del núcleo).
      const lm = this.__localAt(depth + 1);
      const keys = new Map();
      for (const c of list) {
        let y = 0;
        if (c instanceof Node2D) {
          mat_from_node(lm, c, this.transform_mode === 'engine');
          y = it.b * lm.e + it.d * lm.f + it.f;
        }
        keys.set(c, y);
      }
      list.sort((c1, c2) => keys.get(c1) - keys.get(c2));
    }
    let order = 0;
    for (const c of list) {
      this.__walk(c, it, r2, g2, b2, a2, z, layer, childClip, depth + 1, order++);
    }
  }

  __safeTick(node) {
    try {
      node.__tick(this.dt);
    } catch (e) {
      push_warning(`Renderer2D: error en __tick de ${node.name}: ${e.message}`);
    }
  }

  /** Avanza el estado nativo (partículas, animaciones) de todo el árbol. */
  __tickTree(dt) {
    if (!this.auto_tick) return;
    // El recorrido de __collect ya hace tick de los nodos visibles; aquí se
    // actualizan los ParallaxBackground con la cámara actual.
    const walk = (n) => {
      if (!n) return;
      if (n instanceof CanvasLayer && typeof n.__update_scroll === 'function') {
        try { n.__update_scroll(this.__viewCenter, this.__viewZoom, this.__viewport); } catch (e) { /* opcional */ }
      }
      if (n.__children) for (const c of n.__children) walk(c);
    };
    walk(this.root);
  }

  /** Capas ordenadas por número de capa y orden de creación. */
  __sortedLayers() {
    return this.__layers.slice().sort((l1, l2) => (l1.layer - l2.layer) || (l1.order - l2.order));
  }

  /** Matriz de vista de una capa concreta (copia). */
  __layerView(layer) { return mat_copy({}, layer.view); }

  // ═══════════════════════════════════════════════════════
  // BUCLE DE RENDER
  // ═══════════════════════════════════════════════════════
  render(dt = 0) {
    const ctx = this.ctx;
    if (!ctx || this.disposed) return;
    const t0 = this.__now();
    this.dt = dt;
    this.frame++;
    this.__stats.draw_calls = 0;
    this.__stats.particles = 0;
    this.__stats.frame_time = 0;

    // 1) cámara y estado nativo (animaciones, partículas, parallax)
    this.__updateCamera(dt);
    this.__tickTree(dt);

    // 2) recolección del árbol
    this.__collect();

    // 3) limpiar el lienzo
    const pw = this.canvas && this.canvas.width ? this.canvas.width : Math.round(this.width * this.dpr);
    const ph = this.canvas && this.canvas.height ? this.canvas.height : Math.round(this.height * this.dpr);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    if (this.clear_color && this.clear_color.a > 0) {
      ctx.fillStyle = color_css(this.clear_color);
      ctx.fillRect(0, 0, pw, ph);
    } else {
      ctx.clearRect(0, 0, pw, ph);
    }

    // 4) capas de canvas en orden
    const layers = this.__sortedLayers();
    for (const layer of layers) {
      if (layer.node && layer.node.visible === false) continue;
      this.__drawLayer(layer);
      this.__drawLightsFor(layer);
      this.__applyCanvasModulate(layer);
    }

    // 5) ayudas del editor
    if (this.editor_mode) this.__drawEditor();
    if (this.editor_mode && this.show_camera_helpers) this.__drawCameraHelpers();
    if (this.show_selection) this.__drawSelection();

    // 6) restaurar estado del contexto
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.imageSmoothingEnabled = true;
    ctx.setLineDash([]);

    // 7) estadísticas
    this.__stats.frame_time = this.__now() - t0;
    this.__fpsAccum += dt > 0 ? dt : 1 / 60;
    this.__fpsFrames++;
    if (this.__fpsAccum >= 0.5) {
      this.__stats.fps = this.__fpsFrames / this.__fpsAccum;
      this.__fpsAccum = 0;
      this.__fpsFrames = 0;
    }
  }

  /** Dibuja los items de una capa (respetando espejos de parallax). */
  __drawLayer(layer) {
    for (const item of layer.items) {
      if (item.light && !this.editor_mode) continue;
      if (item.mirror && item.mirror.length > 1) {
        for (const off of item.mirror) this.__drawItem(item, layer, off);
      } else {
        this.__drawItem(item, layer, null);
      }
    }
  }

  /** Dibuja un item concreto aplicando clip, transformada y modulate. */
  __drawItem(item, layer, offset) {
    const ctx = this.ctx;
    const node = item.node;
    if (!node) return;

    const m = this.__scratchM;
    mat_mul(m, layer.view, item);
    if (offset) {
      m.e += offset.x * layer.view.a + offset.y * layer.view.c;
      m.f += offset.x * layer.view.b + offset.y * layer.view.d;
    }

    // Culling opcional (por origen del nodo, margen amplio para no cortar sprites)
    if (this.cull) {
      const sx = m.e / this.dpr, sy = m.f / this.dpr;
      const margin = Math.max(this.width, this.height) * 2;
      if (sx < -margin || sy < -margin || sx > this.width + margin || sy > this.height + margin) {
        this.__stats.culled++;
        return;
      }
    }

    const needsClip = !!item.clip;
    if (needsClip) {
      ctx.save();
      this.__applyClip(item.clip, layer.view);
    }

    ctx.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
    ctx.globalAlpha = clamp(item.alpha, 0, 1);
    ctx.globalCompositeOperation = 'source-over';

    this.__drawContent(item);

    if (needsClip) ctx.restore();
    else ctx.globalAlpha = 1;
  }

  /** Define la región de recorte de un item (en su espacio de capa). */
  __applyClip(clip, layerView) {
    const ctx = this.ctx;
    const cm = this.__scratchM2;
    mat_copy(cm, clip);
    mat_mul(cm, layerView, cm);
    ctx.setTransform(cm.a, cm.b, cm.c, cm.d, cm.e, cm.f);
    ctx.beginPath();
    ctx.rect(clip.x, clip.y, clip.w, clip.h);
    ctx.clip();
  }

  /** Contenido propio del nodo + comandos de _draw. */
  __drawContent(item) {
    const node = item.node;
    const kind = item.kind;
    const ctx = this.ctx;
    try {
      switch (kind) {
        case 'Sprite2D': this.__drawSprite2D(node, item); break;
        case 'AnimatedSprite2D': this.__drawAnimatedSprite(node, item); break;
        case 'Polygon2D': this.__drawPolygon2D(node, item); break;
        case 'Line2D': this.__drawLine2D(node, item); break;
        case 'Label': this.__drawLabel(node, item); break;
        case 'ColorRect': this.__drawColorRect(node); break;
        case 'Panel': this.__drawColorRect(node, new Color(0.15, 0.17, 0.22, 1)); break;
        case 'TileMapLayer': this.__drawTileMapLayer(node, item); break;
        case 'CPUParticles2D':
        case 'GPUParticles2D': this.__drawParticles(node, item); break;
        case 'Path2D': if (this.editor_mode) this.__drawPathGizmo(node); break;
        case 'Marker2D': if (this.editor_mode) this.__drawMarkerGizmo(node); break;
        case 'Camera2D': if (this.editor_mode) this.__drawCameraGizmo(node); break;
        case 'PointLight2D': if (this.editor_mode) this.__drawLightGizmo(node); break;
        case 'ParallaxLayer': if (this.editor_mode) this.__drawParallaxGizmo(node); break;
        case 'RemoteTransform2D': if (this.editor_mode) this.__drawRemoteGizmo(node); break;
        default: break;
      }
      // Comandos de _draw (se dibujan por encima del contenido del nodo)
      if (node.__draw_cmds && node.__draw_cmds.length > 0) this.__drawCommands(node, item);
    } catch (e) {
      // Un nodo con datos corruptos no debe tumbar el bucle de render.
      push_warning(`Renderer2D: error dibujando ${kind} "${node.name}": ${e.message}`);
    }
    ctx.globalAlpha = clamp(item.alpha, 0, 1);
  }

  // ═══════════════════════════════════════════════════════
  // SPRITES
  // ═══════════════════════════════════════════════════════
  __drawSprite2D(node, item) {
    const texture = node.get_texture ? node.get_texture() : node.texture;
    const rec = this.__resolveTexture(texture);
    const frame = node.__get_frame_rect ? node.__get_frame_rect() : new Rect2(0, 0, rec ? rec.w : 0, rec ? rec.h : 0);
    if (!rec) {
      if (this.editor_mode) this.__drawSpritePlaceholder(node, frame);
      return;
    }
    const size = new Vector2(
      frame.size.x > 0 ? frame.size.x : rec.w,
      frame.size.y > 0 ? frame.size.y : rec.h);
    if (size.x <= 0 || size.y <= 0) return;

    const offset = node.offset instanceof Vector2 ? node.offset : ZERO;
    let px = offset.x, py = offset.y;
    if (node.centered) { px -= size.x * 0.5; py -= size.y * 0.5; }

    const img = this.__tinted(rec, item.r, item.g, item.b_);
    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = this.__filterFor(node, rec);
    if (node.flip_h || node.flip_v) {
      ctx.save();
      ctx.translate(px + size.x * 0.5, py + size.y * 0.5);
      ctx.scale(node.flip_h ? -1 : 1, node.flip_v ? -1 : 1);
      ctx.drawImage(img, frame.position.x, frame.position.y, size.x, size.y,
        -size.x * 0.5, -size.y * 0.5, size.x, size.y);
      ctx.restore();
    } else {
      ctx.drawImage(img, frame.position.x, frame.position.y, size.x, size.y, px, py, size.x, size.y);
    }
    this.__stats.draw_calls++;
  }

  __drawAnimatedSprite(node, item) {
    const texture = node.__get_texture ? node.__get_texture() : null;
    const rec = this.__resolveTexture(texture);
    if (!rec) {
      if (this.editor_mode) this.__drawSpritePlaceholder(node, new Rect2(0, 0, 64, 64));
      return;
    }
    const size = new Vector2(rec.w, rec.h);
    const offset = node.offset instanceof Vector2 ? node.offset : ZERO;
    let px = offset.x, py = offset.y;
    if (node.centered) { px -= size.x * 0.5; py -= size.y * 0.5; }
    const img = this.__tinted(rec, item.r, item.g, item.b_);
    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = this.__filterFor(node, rec);
    if (node.flip_h || node.flip_v) {
      ctx.save();
      ctx.translate(px + size.x * 0.5, py + size.y * 0.5);
      ctx.scale(node.flip_h ? -1 : 1, node.flip_v ? -1 : 1);
      ctx.drawImage(img, 0, 0, size.x, size.y, -size.x * 0.5, -size.y * 0.5, size.x, size.y);
      ctx.restore();
    } else {
      ctx.drawImage(img, 0, 0, size.x, size.y, px, py, size.x, size.y);
    }
    this.__stats.draw_calls++;
  }

  /** Rectángulo punteado para texturas no cargadas (solo editor). */
  __drawSpritePlaceholder(node, frame) {
    const ctx = this.ctx;
    const size = (frame && frame.size && (frame.size.x > 0 || frame.size.y > 0))
      ? frame.size : new Vector2(64, 64);
    const offset = node.offset instanceof Vector2 ? node.offset : ZERO;
    let px = offset.x, py = offset.y;
    if (node.centered !== false) { px -= size.x * 0.5; py -= size.y * 0.5; }
    const scale = mat_scale_of(this.__scratchM);
    const inv = 1 / Math.max(0.0001, (scale.x + scale.y) * 0.5);
    ctx.save();
    ctx.fillStyle = 'rgba(255,0,170,0.12)';
    ctx.fillRect(px, py, size.x, size.y);
    ctx.setLineDash([6 * inv, 4 * inv]);
    ctx.lineWidth = 1.5 * inv;
    ctx.strokeStyle = 'rgba(255,0,170,0.8)';
    ctx.strokeRect(px, py, size.x, size.y);
    ctx.restore();
  }

  // ═══════════════════════════════════════════════════════
  // POLYGON2D / LINE2D
  // ═══════════════════════════════════════════════════════
  __drawPolygon2D(node, item) {
    const pts = node.__local_points ? node.__local_points() : [];
    if (pts.length < 3) return;
    const ctx = this.ctx;
    const color = node.color instanceof Color ? node.color : new Color(1, 1, 1, 1);
    const r = color.r * item.r, g = color.g * item.g, b = color.b * item.b_;
    const texture = node.get_texture ? node.get_texture() : node.texture;
    const rec = texture ? this.__resolveTexture(texture) : null;

    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.closePath();

    if (node.invert_enabled) {
      // Relleno exterior aproximado: trazo grueso hacia fuera.
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(1, node.invert_border || 1) * 2;
      ctx.strokeStyle = color_css(new Color(r, g, b, color.a));
      ctx.stroke();
    }

    if (rec) {
      ctx.save();
      ctx.clip();
      const T = this.__uvTransform(node, pts, rec);
      if (T) {
        ctx.transform(T.a, T.b, T.c, T.d, T.e, T.f);
        const img = this.__tinted(rec, r, g, b);
        ctx.imageSmoothingEnabled = this.__filterFor(node, rec);
        ctx.drawImage(img, 0, 0);
        this.__stats.draw_calls++;
      }
      ctx.restore();
    } else {
      ctx.fillStyle = color_css(new Color(r, g, b, color.a));
      ctx.fill();
      this.__stats.draw_calls++;
    }
  }

  /**
   * Matriz que lleva coordenadas locales del polígono a píxeles de textura,
   * calculada con las 3 primeras correspondencias (punto, uv).
   */
  __uvTransform(node, pts, rec) {
    const uvs = node.__effective_uv ? node.__effective_uv() : [];
    const out = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    const texW = rec.w || 1, texH = rec.h || 1;
    if (uvs.length >= 3 && pts.length >= 3) {
      const p0 = pts[0], p1 = pts[1], p2 = pts[2];
      const u0 = uvs[0], u1 = uvs[1], u2 = uvs[2];
      const ax = p1.x - p0.x, ay = p1.y - p0.y;
      const bx = p2.x - p0.x, by = p2.y - p0.y;
      const det = ax * by - ay * bx;
      if (Math.abs(det) > 1e-9) {
        const inv = 1 / det;
        const cax = u1.x - u0.x, cay = u1.y - u0.y;
        const cbx = u2.x - u0.x, cby = u2.y - u0.y;
        const a = (cax * by - cbx * ay) * inv;
        const b = (cay * by - cby * ay) * inv;
        const c = (cbx * ax - cax * bx) * inv;
        const d = (cby * ax - cay * bx) * inv;
        out.a = a; out.b = b; out.c = c; out.d = d;
        out.e = u0.x - (a * p0.x + c * p0.y);
        out.f = u0.y - (b * p0.x + d * p0.y);
        // Transformación adicional de textura (offset, escala, rotación).
        const ts = node.texture_scale instanceof Vector2 ? node.texture_scale : new Vector2(1, 1);
        const toff = node.texture_offset instanceof Vector2 ? node.texture_offset : ZERO;
        const trot = node.texture_rotation || 0;
        const extra = mat_from_trs({}, toff.x, toff.y, trot, ts.x, ts.y);
        mat_mul(out, extra, out);
        return out;
      }
    }
    // Sin UV válidos: la textura ocupa el rectángulo del polígono.
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
    }
    const w = Math.max(0.0001, maxX - minX), h = Math.max(0.0001, maxY - minY);
    mat_from_trs(out, minX, minY, 0, w / texW, h / texH);
    return out;
  }

  __drawLine2D(node, item) {
    const pts = node.__baked_points ? node.__baked_points() : (node.points || []);
    if (pts.length === 0) return;
    const ctx = this.ctx;
    const color = node.default_color instanceof Color ? node.default_color : new Color(1, 1, 1, 1);
    const width = Math.max(0.1, node.width || 1);
    ctx.lineWidth = width;
    ctx.lineJoin = node.joint_mode === 2 ? 'round' : (node.joint_mode === 1 ? 'bevel' : 'miter');
    ctx.lineCap = (node.begin_cap_mode === 2 || node.end_cap_mode === 2) ? 'round'
      : ((node.begin_cap_mode === 1 || node.end_cap_mode === 1) ? 'square' : 'butt');
    ctx.miterLimit = 6;

    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, width * 0.5, 0, TAU);
      ctx.fillStyle = color_css(new Color(color.r * item.r, color.g * item.g, color.b * item.b_, color.a));
      ctx.fill();
      return;
    }

    if (node.gradient && typeof node.gradient.sample === 'function') {
      const n = pts.length - 1;
      for (let i = 1; i <= n; i++) {
        const c = node.gradient.sample(n > 0 ? (i - 1) / n : 0);
        ctx.beginPath();
        ctx.moveTo(pts[i - 1].x, pts[i - 1].y);
        ctx.lineTo(pts[i].x, pts[i].y);
        ctx.strokeStyle = color_css(new Color(c.r * item.r, c.g * item.g, c.b * item.b_, c.a * color.a));
        ctx.stroke();
        this.__stats.draw_calls++;
      }
      return;
    }

    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.strokeStyle = color_css(new Color(color.r * item.r, color.g * item.g, color.b * item.b_, color.a));
    ctx.stroke();
    this.__stats.draw_calls++;
  }

  // ═══════════════════════════════════════════════════════
  // LABEL
  // ═══════════════════════════════════════════════════════
  __drawLabel(node, item) {
    const ctx = this.ctx;
    const text = node.__effective_text ? node.__effective_text() : String(node.text || '');
    if (!text) return;

    const family = node.__font_family ? node.__font_family() : 'sans-serif';
    const italic = node.__is_italic && node.__is_italic() ? 'italic ' : '';
    const bold = node.__is_bold && node.__is_bold() ? 'bold ' : '';
    const fontSize = Math.max(1, node.font_size || 16);
    ctx.font = `${italic}${bold}${fontSize}px ${family}`;
    ctx.textBaseline = 'top';

    const lineH = node.get_line_height ? node.get_line_height() : Math.round(fontSize * 1.2);
    const wrapWidth = node.autowrap_width > 0 ? node.autowrap_width : 0;
    let lines;
    if (node.autowrap_mode && wrapWidth > 0) {
      lines = this.__wrapText(text, wrapWidth, node.autowrap_mode);
    } else {
      lines = text.split('\n');
    }
    if (node.max_lines_visible > 0) lines = lines.slice(0, node.max_lines_visible);
    if (lines.length === 0) return;

    let boxW = wrapWidth;
    if (boxW <= 0) {
      boxW = 0;
      for (const l of lines) boxW = Math.max(boxW, ctx.measureText(l).width);
    }
    const parSep = node.paragraph_separation || 0;
    const boxH = lines.length * lineH + parSep * Math.max(0, lines.length - 1);
    const align = node.horizontal_alignment | 0;
    const vAlign = node.vertical_alignment | 0;
    const boxHeight = (node.size && node.size.y > 0) ? node.size.y : boxH;
    let y = 0;
    if (vAlign === 1) y = (boxHeight - boxH) * 0.5;
    else if (vAlign === 2) y = boxHeight - boxH;

    ctx.textAlign = align === 1 ? 'center' : (align === 2 ? 'right' : 'left');
    const baseColor = node.color instanceof Color ? node.color : new Color(1, 1, 1, 1);
    const tinted = new Color(baseColor.r * item.r, baseColor.g * item.g, baseColor.b * item.b_, baseColor.a);
    const fillStyle = color_css(tinted);
    const outlineSize = node.outline_size || 0;
    const outlineColor = node.outline_color instanceof Color ? node.outline_color : new Color(0, 0, 0, 1);
    const shadowOffset = node.shadow_offset instanceof Vector2 ? node.shadow_offset : ZERO;
    const shadowColor = node.shadow_color instanceof Color ? node.shadow_color : null;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const ly = y + i * (lineH + parSep);
      let lx = 0;
      if (align === 1) lx = boxW * 0.5;
      else if (align === 2) lx = boxW;
      if (shadowColor && (shadowOffset.x !== 0 || shadowOffset.y !== 0)) {
        ctx.fillStyle = color_css(shadowColor);
        ctx.fillText(line, lx + shadowOffset.x, ly + shadowOffset.y);
      }
      if (outlineSize > 0) {
        ctx.lineWidth = outlineSize * 2;
        ctx.strokeStyle = color_css(outlineColor);
        ctx.lineJoin = 'round';
        ctx.strokeText(line, lx, ly);
      }
      ctx.fillStyle = fillStyle;
      ctx.fillText(line, lx, ly);
      this.__stats.draw_calls++;
    }
  }

  /** Rellena el rectángulo de un Control (ColorRect / Panel). */
  __drawColorRect(node, fallback = null) {
    if (!node || typeof node.get_rect !== 'function') return;
    const rect = node.get_rect();
    if (rect.size.x <= 0 || rect.size.y <= 0) return;
    const color = node.color instanceof Color ? node.color
      : (node.modulate instanceof Color && node.modulate.a > 0 ? node.modulate : fallback);
    if (!color) return;
    const ctx = this.ctx;
    ctx.fillStyle = color_css(color);
    ctx.fillRect(rect.position.x, rect.position.y, rect.size.x, rect.size.y);
    this.__stats.draw_calls++;
  }

  /** Ajuste de línea simple por palabras o caracteres. */
  __wrapText(text, width, mode) {
    const ctx = this.ctx;
    const out = [];
    for (const paragraph of String(text).split('\n')) {
      if (mode === 1) {
        // Arbitrario: corta por caracteres.
        let line = '';
        for (const ch of paragraph) {
          const test = line + ch;
          if (ctx.measureText(test).width > width && line !== '') {
            out.push(line);
            line = ch;
          } else {
            line = test;
          }
        }
        out.push(line);
      } else {
        // Por palabras (WORD / WORD_SMART).
        const words = paragraph.split(' ');
        let line = '';
        for (const w of words) {
          const test = line === '' ? w : `${line} ${w}`;
          if (ctx.measureText(test).width > width && line !== '') {
            out.push(line);
            line = w;
          } else {
            line = test;
          }
        }
        out.push(line);
      }
    }
    return out;
  }

  // ═══════════════════════════════════════════════════════
  // TILEMAPLAYER
  // ═══════════════════════════════════════════════════════
  __drawTileMapLayer(node, item) {
    if (node.enabled === false) return;
    const tileSet = node.tile_set;
    const data = node.tile_map_data;
    if (!tileSet || !data || data.size === 0) return;
    const ctx = this.ctx;
    const ts = node.get_tile_size ? node.get_tile_size() : new Vector2(16, 16);

    for (const [key, cell] of data) {
      const source = tileSet.get_source ? tileSet.get_source(cell.source_id) : null;
      if (!source) continue;
      const comma = key.indexOf(',');
      const cx = Number(key.slice(0, comma));
      const cy = Number(key.slice(comma + 1));
      const region = source.get_tile_texture_region
        ? source.get_tile_texture_region(cell.atlas_coords)
        : new Rect2(cell.atlas_coords.x * ts.x, cell.atlas_coords.y * ts.y, ts.x, ts.y);
      const cells = source.get_tile_size_in_atlas ? source.get_tile_size_in_atlas(cell.atlas_coords) : new Vector2(1, 1);
      const dw = ts.x * (cells.x || 1), dh = ts.y * (cells.y || 1);
      const dx = cx * ts.x, dy = cy * ts.y;
      const rec = this.__resolveTexture(source.texture);
      if (rec) {
        const img = this.__tinted(rec, item.r, item.g, item.b_);
        ctx.imageSmoothingEnabled = this.__filterFor(node, rec);
        ctx.drawImage(img, region.position.x, region.position.y, region.size.x, region.size.y, dx, dy, dw, dh);
        this.__stats.draw_calls++;
      } else if (this.editor_mode) {
        ctx.strokeStyle = 'rgba(255,0,170,0.6)';
        ctx.lineWidth = 1;
        ctx.strokeRect(dx + 0.5, dy + 0.5, dw - 1, dh - 1);
      }
    }

    if (this.editor_mode && this.show_collision_shapes) this.__drawTileCollisions(node);
  }

  __drawTileCollisions(node) {
    if (!node.__get_collision_shapes) return;
    const shapes = node.__get_collision_shapes();
    if (shapes.length === 0) return;
    const ctx = this.ctx;
    const scale = mat_scale_of(this.__scratchM);
    const inv = 1 / Math.max(0.0001, (scale.x + scale.y) * 0.5);
    ctx.save();
    ctx.strokeStyle = 'rgba(0,255,180,0.85)';
    ctx.fillStyle = 'rgba(0,255,180,0.12)';
    ctx.lineWidth = 1.2 * inv;
    for (const s of shapes) {
      if (!s.polygon || s.polygon.length < 3) continue;
      ctx.beginPath();
      ctx.moveTo(s.polygon[0].x, s.polygon[0].y);
      for (let i = 1; i < s.polygon.length; i++) ctx.lineTo(s.polygon[i].x, s.polygon[i].y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // ═══════════════════════════════════════════════════════
  // PARTÍCULAS
  // ═══════════════════════════════════════════════════════
  __drawParticles(node, item) {
    const pool = node.__pool;
    if (!pool || pool.length === 0) return;
    const ctx = this.ctx;
    const texture = node.texture || null;
    const rec = texture ? this.__resolveTexture(texture) : null;
    const baseAlpha = ctx.globalAlpha;
    const hasCurve = !!node.scale_amount_curve;

    for (const p of pool) {
      if (!p.active) continue;
      const c = node.__particle_color(p);
      const alpha = clamp(c.a, 0, 1) * baseAlpha;
      if (alpha <= 0.004) continue;
      const s = hasCurve || node.__particle_scale ? node.__particle_scale(p) : p.scale;
      if (rec) {
        const w = rec.w * s, h = rec.h * s;
        if (w < 0.5 || h < 0.5) continue;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.globalAlpha = alpha;
        const img = this.__tinted(rec, item.r * c.r, item.g * c.g, item.b_ * c.b);
        ctx.imageSmoothingEnabled = this.__filterFor(node, rec);
        ctx.drawImage(img, -w * 0.5, -h * 0.5, w, h);
        ctx.restore();
        this.__stats.draw_calls++;
        this.__stats.particles++;
      } else {
        const radius = Math.max(0.4, 2 * s);
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius, 0, TAU);
        ctx.fillStyle = color_css(new Color(c.r * item.r, c.g * item.g, c.b * item.b_, 1), alpha);
        ctx.fill();
        this.__stats.draw_calls++;
        this.__stats.particles++;
      }
    }
    ctx.globalAlpha = baseAlpha;
  }

  // ═══════════════════════════════════════════════════════
  // COMANDOS DE _draw (node.__draw_cmds)
  // ═══════════════════════════════════════════════════════
  /**
   * Ejecuta la lista de comandos que el nodo acumuló en su `_draw`.
   * `draw_set_transform` cambia la matriz local de los comandos siguientes;
   * se compone con la matriz del item sin tocar el estado global.
   */
  __drawCommands(node, item) {
    const ctx = this.ctx;
    const cmds = node.__draw_cmds;
    const base = this.__scratchM;
    // base contiene view*layer del item; se reconstruye desde el contexto actual.
    // Para poder componer transformaciones locales guardamos la matriz actual.
    const cur = this.__scratchM2;
    mat_copy(cur, this.__currentItemMatrix());
    const local = mat_identity({});
    const tmp = mat_identity({});
    const alphaBase = ctx.globalAlpha;

    const applyLocal = () => {
      mat_mul(tmp, cur, local);
      ctx.setTransform(tmp.a, tmp.b, tmp.c, tmp.d, tmp.e, tmp.f);
    };

    for (const cmd of cmds) {
      if (!cmd) continue;
      const color = cmd.color instanceof Color ? cmd.color : null;
      const fill = color ? color_css(new Color(color.r * item.r, color.g * item.g, color.b * item.b_, color.a)) : 'rgba(255,255,255,1)';
      switch (cmd.t) {
        case 'transform': {
          const p = cmd.position || ZERO;
          mat_from_trs(local, p.x, p.y, cmd.rotation || 0,
            cmd.scale ? cmd.scale.x : 1, cmd.scale ? cmd.scale.y : 1);
          applyLocal();
          break;
        }
        case 'transform_matrix': {
          if (cmd.xform) {
            local.a = cmd.xform.x.x; local.b = cmd.xform.x.y;
            local.c = cmd.xform.y.x; local.d = cmd.xform.y.y;
            local.e = cmd.xform.origin.x; local.f = cmd.xform.origin.y;
          } else {
            mat_identity(local);
          }
          applyLocal();
          break;
        }
        case 'line': {
          const w = cmd.width > 0 ? cmd.width : 1;
          ctx.lineWidth = w;
          ctx.strokeStyle = fill;
          ctx.beginPath();
          ctx.moveTo(cmd.from.x, cmd.from.y);
          ctx.lineTo(cmd.to.x, cmd.to.y);
          ctx.stroke();
          this.__stats.draw_calls++;
          break;
        }
        case 'dashed_line': {
          const w = cmd.width > 0 ? cmd.width : 1;
          const dash = Math.max(0.5, cmd.dash || 2);
          const scale = mat_scale_of(cur);
          const inv = 1 / Math.max(0.0001, (scale.x + scale.y) * 0.5);
          ctx.save();
          ctx.setLineDash([dash * inv, dash * inv]);
          ctx.lineWidth = w;
          ctx.strokeStyle = fill;
          ctx.beginPath();
          ctx.moveTo(cmd.from.x, cmd.from.y);
          ctx.lineTo(cmd.to.x, cmd.to.y);
          ctx.stroke();
          ctx.restore();
          this.__stats.draw_calls++;
          break;
        }
        case 'polyline': {
          const pts = cmd.points || [];
          if (pts.length < 2) break;
          ctx.lineWidth = cmd.width > 0 ? cmd.width : 1;
          ctx.strokeStyle = fill;
          ctx.lineJoin = 'round';
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
          ctx.stroke();
          this.__stats.draw_calls++;
          break;
        }
        case 'multiline': {
          const pts = cmd.points || [];
          ctx.lineWidth = cmd.width > 0 ? cmd.width : 1;
          ctx.strokeStyle = fill;
          ctx.beginPath();
          for (let i = 0; i + 1 < pts.length; i += 2) {
            ctx.moveTo(pts[i].x, pts[i].y);
            ctx.lineTo(pts[i + 1].x, pts[i + 1].y);
          }
          ctx.stroke();
          this.__stats.draw_calls++;
          break;
        }
        case 'arc': {
          const c = cmd.center || ZERO;
          const steps = Math.max(2, cmd.point_count || 16);
          ctx.lineWidth = cmd.width > 0 ? cmd.width : 1;
          ctx.strokeStyle = fill;
          ctx.beginPath();
          if (steps <= 2) {
            ctx.arc(c.x, c.y, Math.abs(cmd.radius), cmd.start_angle, cmd.end_angle);
          } else {
            for (let i = 0; i <= steps; i++) {
              const t = cmd.start_angle + (cmd.end_angle - cmd.start_angle) * (i / steps);
              const x = c.x + Math.cos(t) * cmd.radius;
              const y = c.y + Math.sin(t) * cmd.radius;
              if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
            }
          }
          ctx.stroke();
          this.__stats.draw_calls++;
          break;
        }
        case 'rect': {
          const r = cmd.rect || new Rect2();
          if (cmd.filled === false) {
            ctx.lineWidth = cmd.width > 0 ? cmd.width : 1;
            ctx.strokeStyle = fill;
            ctx.strokeRect(r.position.x, r.position.y, r.size.x, r.size.y);
          } else {
            ctx.fillStyle = fill;
            ctx.fillRect(r.position.x, r.position.y, r.size.x, r.size.y);
          }
          this.__stats.draw_calls++;
          break;
        }
        case 'circle': {
          const c = cmd.position || ZERO;
          const radius = Math.abs(cmd.radius || 0);
          ctx.beginPath();
          ctx.arc(c.x, c.y, radius, 0, TAU);
          if (cmd.filled === false) {
            ctx.lineWidth = cmd.width > 0 ? cmd.width : 1;
            ctx.strokeStyle = fill;
            ctx.stroke();
          } else {
            ctx.fillStyle = fill;
            ctx.fill();
          }
          this.__stats.draw_calls++;
          break;
        }
        case 'texture': {
          const rec = this.__resolveTexture(cmd.texture);
          if (!rec) break;
          const img = this.__tinted(rec, item.r, item.g, item.b_);
          const mod = cmd.modulate instanceof Color ? cmd.modulate : null;
          const prevAlpha = ctx.globalAlpha;
          if (mod) ctx.globalAlpha = prevAlpha * clamp(mod.a, 0, 1);
          ctx.imageSmoothingEnabled = this.__filterFor(node, rec);
          if (cmd.rect) {
            ctx.drawImage(img, cmd.rect.position.x, cmd.rect.position.y, cmd.rect.size.x, cmd.rect.size.y);
          } else {
            const p = cmd.position || ZERO;
            ctx.drawImage(img, p.x, p.y);
          }
          ctx.globalAlpha = prevAlpha;
          this.__stats.draw_calls++;
          break;
        }
        case 'texture_region': {
          const rec = this.__resolveTexture(cmd.texture);
          if (!rec) break;
          const img = this.__tinted(rec, item.r, item.g, item.b_);
          const r = cmd.rect || new Rect2();
          const s = cmd.src_rect || new Rect2(0, 0, rec.w, rec.h);
          const mod = cmd.modulate instanceof Color ? cmd.modulate : null;
          const prevAlpha = ctx.globalAlpha;
          if (mod) ctx.globalAlpha = prevAlpha * clamp(mod.a, 0, 1);
          ctx.imageSmoothingEnabled = this.__filterFor(node, rec);
          ctx.drawImage(img, s.position.x, s.position.y, s.size.x, s.size.y,
            r.position.x, r.position.y, r.size.x, r.size.y);
          ctx.globalAlpha = prevAlpha;
          this.__stats.draw_calls++;
          break;
        }
        case 'polygon':
        case 'primitive': {
          const pts = cmd.points || [];
          if (pts.length < 3) break;
          const colors = cmd.colors || [];
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
          ctx.closePath();
          const rec = cmd.texture ? this.__resolveTexture(cmd.texture) : null;
          if (rec && cmd.uvs && cmd.uvs.length >= 3) {
            // Mapea la textura con las 3 primeras correspondencias UV.
            const fakeNode = { texture_scale: new Vector2(1, 1), texture_offset: ZERO, texture_rotation: 0, __effective_uv: () => cmd.uvs };
            ctx.save();
            ctx.clip();
            const T = this.__uvTransform(fakeNode, pts, rec);
            if (T) {
              ctx.transform(T.a, T.b, T.c, T.d, T.e, T.f);
              ctx.drawImage(this.__tinted(rec, item.r, item.g, item.b_), 0, 0);
            }
            ctx.restore();
          } else {
            ctx.fillStyle = colors[0] instanceof Color
              ? color_css(new Color(colors[0].r * item.r, colors[0].g * item.g, colors[0].b * item.b_, colors[0].a))
              : fill;
            ctx.fill();
          }
          this.__stats.draw_calls++;
          break;
        }
        case 'string': {
          const fontSize = Math.max(1, cmd.font_size || 16);
          const family = cmd.font && cmd.font.font_name ? `"${cmd.font.font_name}", sans-serif` : 'sans-serif';
          ctx.font = `${fontSize}px ${family}`;
          ctx.textBaseline = 'alphabetic';
          ctx.textAlign = 'left';
          const mod = cmd.modulate instanceof Color ? cmd.modulate : null;
          ctx.fillStyle = mod ? color_css(new Color(mod.r * item.r, mod.g * item.g, mod.b * item.b_, mod.a))
            : fill;
          const p = cmd.pos || ZERO;
          ctx.fillText(String(cmd.text ?? ''), p.x, p.y);
          this.__stats.draw_calls++;
          break;
        }
        case 'stylebox': {
          // Aproximación: caja rellena + borde.
          const r = cmd.rect || new Rect2();
          const sb = cmd.style || {};
          const bg = sb.bg_color instanceof Color ? sb.bg_color : new Color(0.2, 0.2, 0.22, 1);
          const border = sb.border_color instanceof Color ? sb.border_color : new Color(0, 0, 0, 1);
          ctx.fillStyle = color_css(bg);
          ctx.fillRect(r.position.x, r.position.y, r.size.x, r.size.y);
          ctx.strokeStyle = color_css(border);
          ctx.lineWidth = 1;
          ctx.strokeRect(r.position.x, r.position.y, r.size.x, r.size.y);
          this.__stats.draw_calls++;
          break;
        }
        default:
          break;
      }
    }
    // Restaurar la transformada del item para los comandos restantes.
    mat_set_ctx(ctx, cur);
    ctx.globalAlpha = alphaBase;
  }

  /** Matriz del item que se está dibujando (sin la vista de la capa). */
  __currentItemMatrix() {
    return this.__scratchM;
  }

  // ═══════════════════════════════════════════════════════
  // TEXTURAS
  // ═══════════════════════════════════════════════════════
  /**
   * Resuelve una textura a un registro { img, w, h } dibujable por Canvas2D.
   * Acepta Texture2D del motor (`__three_texture()`), imágenes HTML
   * (`texture.image`), `texture.__img`, `texture.canvas` y URLs (carga diferida).
   */
  __resolveTexture(texture) {
    if (!texture) return null;
    const cached = this.__textureCache.get(texture);
    if (cached) return cached.ok ? cached : null;

    const rec = {
      id: this.__textureSeq++, img: null, w: 0, h: 0,
      ok: false, pending: false, filter: 0,
    };
    this.__textureCache.set(texture, rec);

    let src = texture;
    if (typeof texture.__three_texture === 'function') {
      try {
        const t = texture.__three_texture();
        if (t) src = t;
      } catch (e) {
        src = texture;
      }
    }
    if (src && src.image) src = src.image;
    else if (src && src.__img) src = src.__img;
    else if (src && src.canvas) src = src.canvas;
    else if (src && src.__canvas) src = src.__canvas;

    // URL: se carga de forma asíncrona y se reintenta en el siguiente frame.
    if (typeof src === 'string') {
      if (typeof Image !== 'undefined') {
        const img = new Image();
        rec.pending = true;
        img.onload = () => {
          rec.img = img;
          rec.w = img.naturalWidth || img.width || 0;
          rec.h = img.naturalHeight || img.height || 0;
          rec.ok = rec.w > 0 && rec.h > 0;
          rec.pending = false;
        };
        img.onerror = () => { rec.pending = false; rec.ok = false; };
        img.src = src;
      }
      return null;
    }

    if (src && typeof src === 'object' && (src.width || src.height)) {
      rec.img = src;
      rec.w = src.width || 0;
      rec.h = src.height || 0;
      rec.ok = rec.w > 0 && rec.h > 0;
      if (texture.filter !== undefined) rec.filter = texture.filter | 0;
      else if (texture.texture_filter !== undefined) rec.filter = texture.texture_filter | 0;
      return rec.ok ? rec : null;
    }

    // Último recurso: tamaño declarado sin imagen (aún no cargada).
    if (typeof texture.get_width === 'function') {
      rec.w = texture.get_width() || 0;
      rec.h = texture.get_height ? texture.get_height() : 0;
    }
    return null;
  }

  /** Filtro efectivo (true = suavizado lineal, false = nearest). */
  __filterFor(node, rec) {
    const f = node ? (node.texture_filter | 0) : 0;
    if (f === 1 || f === 3 || f === 5) return false; // nearest (con/sin mipmaps)
    if (f === 2 || f === 4) return true;             // linear
    if (rec && rec.filter === 1) return false;
    if (rec && rec.filter === 2) return true;
    return true;
  }

  /**
   * Devuelve la imagen teñida (modulate) usando un canvas auxiliar y caché.
   * Si el tinte es blanco devuelve la imagen original sin coste.
   */
  __tinted(rec, r, g, b) {
    if (!rec || !rec.img) return null;
    if (Math.abs(r - 1) < 0.004 && Math.abs(g - 1) < 0.004 && Math.abs(b - 1) < 0.004) return rec.img;
    const cr = clamp(r, 0, 1), cg = clamp(g, 0, 1), cb = clamp(b, 0, 1);
    const key = `${rec.id}|${Math.round(cr * 255)},${Math.round(cg * 255)},${Math.round(cb * 255)}`;
    const hit = this.__tintCache.get(key);
    if (hit) {
      // LRU simple: mover al final.
      this.__tintCache.delete(key);
      this.__tintCache.set(key, hit);
      return hit;
    }
    if (typeof document === 'undefined' || !document.createElement) return rec.img;
    if (!rec.w || !rec.h) return rec.img;
    const cnv = document.createElement('canvas');
    cnv.width = Math.max(1, Math.round(rec.w));
    cnv.height = Math.max(1, Math.round(rec.h));
    const g2 = cnv.getContext ? cnv.getContext('2d') : null;
    if (!g2) return rec.img;
    try {
      g2.drawImage(rec.img, 0, 0);
      g2.globalCompositeOperation = 'multiply';
      g2.fillStyle = `rgb(${Math.round(cr * 255)},${Math.round(cg * 255)},${Math.round(cb * 255)})`;
      g2.fillRect(0, 0, cnv.width, cnv.height);
      g2.globalCompositeOperation = 'destination-in';
      g2.drawImage(rec.img, 0, 0);
    } catch (e) {
      return rec.img;
    }
    this.__tintCache.set(key, cnv);
    // Límite de caché para no crecer sin control.
    if (this.__tintCache.size > 64) {
      const first = this.__tintCache.keys().next();
      if (!first.done) this.__tintCache.delete(first.value);
    }
    return cnv;
  }

  /** Invalida la caché de texturas (p. ej. tras recargar recursos). */
  clear_texture_cache() {
    this.__textureCache.clear();
    this.__tintCache.clear();
  }

  // ═══════════════════════════════════════════════════════
  // LUCES 2D Y CANVASMODULATE
  // ═══════════════════════════════════════════════════════
  __drawLightsFor(layer) {
    if (this.__lights.length === 0) return;
    const ctx = this.ctx;
    const prevOp = ctx.globalCompositeOperation;
    const prevAlpha = ctx.globalAlpha;

    for (const entry of this.__lights) {
      if (entry.layer !== layer) continue;
      const node = entry.node;
      if (node.enabled === false) continue;
      if (node.editor_only && !this.editor_mode) continue;
      const color = node.color instanceof Color ? node.color : new Color(1, 1, 1, 1);
      const energy = Math.max(0, node.energy ?? 1);

      if (entry.item.kind === 'DirectionalLight2D') {
        // Luz ambiental: velo uniforme sobre toda la pantalla.
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        ctx.globalCompositeOperation = node.blend_mode === 1 ? 'multiply' : 'lighter';
        ctx.globalAlpha = clamp(energy * 0.18 * (node.blend_mode === 1 ? 1 : color.a), 0, 1);
        ctx.fillStyle = color_css(new Color(color.r, color.g, color.b, 1));
        ctx.fillRect(0, 0, this.width, this.height);
        ctx.globalAlpha = prevAlpha;
        continue;
      }

      // PointLight2D
      const m = this.__scratchM;
      mat_mul(m, layer.view, entry.item);
      ctx.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
      const radius = node.get_radius ? node.get_radius() : 100;
      if (radius <= 0) continue;
      const off = node.offset instanceof Vector2 ? node.offset : ZERO;
      const rec = node.texture ? this.__resolveTexture(node.texture) : null;

      ctx.globalCompositeOperation = node.blend_mode === 1 ? 'multiply'
        : (node.blend_mode === 2 ? 'source-over' : 'lighter');
      ctx.globalAlpha = clamp(energy * (node.blend_mode === 1 ? 1 : color.a), 0, 1);

      if (node.shadow_enabled) {
        // Sombra aproximada: elipse oscura bajo la luz.
        ctx.save();
        ctx.globalCompositeOperation = 'multiply';
        const sc = node.shadow_color instanceof Color ? node.shadow_color : new Color(0, 0, 0, 0.35);
        const grad = ctx.createRadialGradient(off.x, off.y + radius * 0.15, 0, off.x, off.y + radius * 0.15, radius);
        grad.addColorStop(0, color_css(sc, 1));
        grad.addColorStop(1, color_css(sc, 0));
        ctx.fillStyle = grad;
        ctx.fillRect(off.x - radius, off.y - radius * 0.85, radius * 2, radius * 1.7);
        ctx.restore();
      }

      if (rec) {
        const w = rec.w * (node.texture_scale || 1), h = rec.h * (node.texture_scale || 1);
        const img = this.__tinted(rec, color.r, color.g, color.b);
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(img, off.x - w * 0.5, off.y - h * 0.5, w, h);
      } else {
        const grad = ctx.createRadialGradient(off.x, off.y, 0, off.x, off.y, radius);
        grad.addColorStop(0, color_css(color, 1));
        grad.addColorStop(0.5, color_css(color, 0.45));
        grad.addColorStop(1, color_css(color, 0));
        ctx.fillStyle = grad;
        ctx.fillRect(off.x - radius, off.y - radius, radius * 2, radius * 2);
      }
      this.__stats.draw_calls++;
    }
    ctx.globalCompositeOperation = prevOp;
    ctx.globalAlpha = prevAlpha;
  }

  /** Aplica el CanvasModulate de la capa (multiplicación de color). */
  __applyCanvasModulate(layer) {
    const color = layer.canvasModulate;
    if (!color) return;
    if (Math.abs(color.r - 1) < 0.002 && Math.abs(color.g - 1) < 0.002 &&
      Math.abs(color.b - 1) < 0.002 && Math.abs(color.a - 1) < 0.002) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalCompositeOperation = 'multiply';
    ctx.globalAlpha = clamp(color.a, 0, 1);
    ctx.fillStyle = `rgb(${Math.round(clamp(color.r, 0, 1) * 255)},${Math.round(clamp(color.g, 0, 1) * 255)},${Math.round(clamp(color.b, 0, 1) * 255)})`;
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.restore();
  }

  // ═══════════════════════════════════════════════════════
  // EDITOR: GRID, EJES, GIZMOS Y SELECCIÓN
  // ═══════════════════════════════════════════════════════
  __drawEditor() {
    if (this.grid_visible) this.__drawGrid();
    if (this.show_origin) this.__drawAxes();
    if (this.show_collision_shapes) this.__drawCollisionHelpers();
  }

  /** Rectángulo del mundo visible (AABB), útil para grid y culling. */
  get_visible_world_rect() {
    const inv = mat_invert({}, this.__view);
    const w = this.width * this.dpr, h = this.height * this.dpr;
    const p0 = mat_apply_vec(inv, new Vector2(0, 0));
    const p1 = mat_apply_vec(inv, new Vector2(w, 0));
    const p2 = mat_apply_vec(inv, new Vector2(0, h));
    const p3 = mat_apply_vec(inv, new Vector2(w, h));
    const minX = Math.min(p0.x, p1.x, p2.x, p3.x);
    const minY = Math.min(p0.y, p1.y, p2.y, p3.y);
    const maxX = Math.max(p0.x, p1.x, p2.x, p3.x);
    const maxY = Math.max(p0.y, p1.y, p2.y, p3.y);
    return new Rect2(minX, minY, maxX - minX, maxY - minY);
  }

  __drawGrid() {
    const ctx = this.ctx;
    const view = this.__view;
    const zoomAvg = (Math.abs(this.__viewZoom.x) + Math.abs(this.__viewZoom.y)) * 0.5 * this.dpr;
    if (zoomAvg <= 0) return;
    const rect = this.get_visible_world_rect();

    // Paso adaptativo: nunca menos de 8 px en pantalla.
    let step = this.grid_size;
    let guard = 0;
    while (step * zoomAvg < 8 && guard++ < 24) step *= 2;
    const major = step * 8;

    ctx.save();
    mat_set_ctx(ctx, view);
    const lw = 1 / zoomAvg;

    // Rejilla menor (se saltan las líneas que coinciden con la mayor).
    ctx.beginPath();
    const startX = Math.floor(rect.position.x / step) * step;
    const endX = rect.position.x + rect.size.x;
    const startY = Math.floor(rect.position.y / step) * step;
    const endY = rect.position.y + rect.size.y;
    let count = 0;
    for (let x = startX; x <= endX && count < 4000; x += step, count++) {
      if (Math.abs(x % major) < 1e-6) continue;
      ctx.moveTo(x, rect.position.y);
      ctx.lineTo(x, endY);
    }
    for (let y = startY; y <= endY && count < 4000; y += step, count++) {
      if (Math.abs(y % major) < 1e-6) continue;
      ctx.moveTo(rect.position.x, y);
      ctx.lineTo(endX, y);
    }
    ctx.lineWidth = lw;
    ctx.strokeStyle = color_css(this.grid_color_minor);
    ctx.stroke();

    // Rejilla mayor
    ctx.beginPath();
    count = 0;
    const mStartX = Math.floor(rect.position.x / major) * major;
    const mStartY = Math.floor(rect.position.y / major) * major;
    for (let x = mStartX; x <= endX && count < 1000; x += major, count++) {
      ctx.moveTo(x, rect.position.y);
      ctx.lineTo(x, endY);
    }
    for (let y = mStartY; y <= endY && count < 1000; y += major, count++) {
      ctx.moveTo(rect.position.x, y);
      ctx.lineTo(endX, y);
    }
    ctx.lineWidth = lw;
    ctx.strokeStyle = color_css(this.grid_color_major);
    ctx.stroke();
    ctx.restore();
  }

  __drawAxes() {
    const ctx = this.ctx;
    const zoomAvg = (Math.abs(this.__viewZoom.x) + Math.abs(this.__viewZoom.y)) * 0.5 * this.dpr;
    if (zoomAvg <= 0) return;
    const rect = this.get_visible_world_rect();
    ctx.save();
    mat_set_ctx(ctx, this.__view);
    ctx.lineWidth = 1.5 / zoomAvg;
    // Eje X (y = 0)
    if (rect.position.y <= 0 && rect.position.y + rect.size.y >= 0) {
      ctx.strokeStyle = color_css(this.axis_color_x);
      ctx.beginPath();
      ctx.moveTo(rect.position.x, 0);
      ctx.lineTo(rect.position.x + rect.size.x, 0);
      ctx.stroke();
    }
    // Eje Y (x = 0)
    if (rect.position.x <= 0 && rect.position.x + rect.size.x >= 0) {
      ctx.strokeStyle = color_css(this.axis_color_y);
      ctx.beginPath();
      ctx.moveTo(0, rect.position.y);
      ctx.lineTo(0, rect.position.y + rect.size.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Ayudas de cámara: rectángulo de vista, límites y cruz de pivote. */
  __drawCameraHelpers() {
    const ctx = this.ctx;
    const zoomAvg = (Math.abs(this.__viewZoom.x) + Math.abs(this.__viewZoom.y)) * 0.5 * this.dpr;
    const cam = this.camera;
    if (!cam) return;
    ctx.save();
    mat_set_ctx(ctx, this.__view);
    const inv = 1 / Math.max(0.0001, zoomAvg);
    // Límites de la cámara
    if (cam.limit_right > cam.limit_left && cam.limit_bottom > cam.limit_top &&
      Math.abs(cam.limit_right) < 1e7 && Math.abs(cam.limit_bottom) < 1e7) {
      ctx.setLineDash([8 * inv, 6 * inv]);
      ctx.lineWidth = 1.5 * inv;
      ctx.strokeStyle = 'rgba(255,210,60,0.9)';
      ctx.strokeRect(cam.limit_left, cam.limit_top, cam.limit_right - cam.limit_left, cam.limit_bottom - cam.limit_top);
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  __drawCameraGizmo(node) {
    const ctx = this.ctx;
    const scale = mat_scale_of(this.__scratchM);
    const inv = 1 / Math.max(0.0001, (scale.x + scale.y) * 0.5);
    const vp = this.__viewport;
    const z = (node.__get_zoom_effective ? node.__get_zoom_effective() : (node.zoom || new Vector2(1, 1)));
    const w = vp.x / (z.x || 1), h = vp.y / (z.y || 1);
    ctx.save();
    ctx.lineWidth = 1.5 * inv;
    ctx.strokeStyle = node.__current ? 'rgba(90,220,255,0.95)' : 'rgba(90,220,255,0.55)';
    ctx.setLineDash([10 * inv, 6 * inv]);
    ctx.strokeRect(-w * 0.5, -h * 0.5, w, h);
    ctx.setLineDash([]);
    // Icono de cámara
    ctx.fillStyle = 'rgba(90,220,255,0.85)';
    ctx.beginPath();
    ctx.moveTo(-10 * inv, -6 * inv);
    ctx.lineTo(6 * inv, -6 * inv);
    ctx.lineTo(6 * inv, -2 * inv);
    ctx.lineTo(12 * inv, -8 * inv);
    ctx.lineTo(12 * inv, 8 * inv);
    ctx.lineTo(6 * inv, 2 * inv);
    ctx.lineTo(6 * inv, 6 * inv);
    ctx.lineTo(-10 * inv, 6 * inv);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  __drawMarkerGizmo(node) {
    const ctx = this.ctx;
    const scale = mat_scale_of(this.__scratchM);
    const inv = 1 / Math.max(0.0001, (scale.x + scale.y) * 0.5);
    const e = (node.gizmo_extents || 10) * inv;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,220,80,0.9)';
    ctx.lineWidth = 1.5 * inv;
    ctx.beginPath();
    ctx.moveTo(-e, 0); ctx.lineTo(e, 0);
    ctx.moveTo(0, -e); ctx.lineTo(0, e);
    ctx.stroke();
    ctx.restore();
  }

  __drawPathGizmo(node) {
    const pts = node.__get_polyline ? node.__get_polyline() : [];
    if (pts.length < 2) return;
    const ctx = this.ctx;
    const scale = mat_scale_of(this.__scratchM);
    const inv = 1 / Math.max(0.0001, (scale.x + scale.y) * 0.5);
    ctx.save();
    ctx.strokeStyle = 'rgba(120,220,255,0.8)';
    ctx.lineWidth = 1.5 * inv;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
    // Puntos de control
    ctx.fillStyle = 'rgba(120,220,255,0.95)';
    const s = 3 * inv;
    for (const p of pts) ctx.fillRect(p.x - s, p.y - s, s * 2, s * 2);
    ctx.restore();
  }

  __drawLightGizmo(node) {
    const ctx = this.ctx;
    const scale = mat_scale_of(this.__scratchM);
    const inv = 1 / Math.max(0.0001, (scale.x + scale.y) * 0.5);
    const radius = node.get_radius ? node.get_radius() : 100;
    const off = node.offset instanceof Vector2 ? node.offset : ZERO;
    const c = node.color instanceof Color ? node.color : new Color(1, 1, 1, 1);
    ctx.save();
    ctx.strokeStyle = color_css(new Color(c.r, c.g, c.b, 0.55));
    ctx.lineWidth = 1.5 * inv;
    ctx.setLineDash([6 * inv, 4 * inv]);
    ctx.beginPath();
    ctx.arc(off.x, off.y, radius, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = color_css(new Color(c.r, c.g, c.b, 0.8));
    ctx.beginPath();
    ctx.arc(off.x, off.y, 4 * inv, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  __drawParallaxGizmo(node) {
    const ctx = this.ctx;
    const scale = mat_scale_of(this.__scratchM);
    const inv = 1 / Math.max(0.0001, (scale.x + scale.y) * 0.5);
    const mirror = node.motion_mirroring;
    if (!mirror || (mirror.x <= 0 && mirror.y <= 0)) return;
    ctx.save();
    ctx.strokeStyle = 'rgba(200,140,255,0.7)';
    ctx.lineWidth = 1.5 * inv;
    ctx.setLineDash([8 * inv, 6 * inv]);
    ctx.strokeRect(0, 0, mirror.x, mirror.y);
    ctx.setLineDash([]);
    ctx.restore();
  }

  __drawRemoteGizmo(node) {
    const target = node.__resolve_target ? node.__resolve_target() : null;
    if (!target || !target.get_global_position) return;
    const ctx = this.ctx;
    const scale = mat_scale_of(this.__scratchM);
    const inv = 1 / Math.max(0.0001, (scale.x + scale.y) * 0.5);
    // La línea se dibuja en espacio local: convertir la posición global remota.
    const gm = this.__globalMatrix(node);
    const invM = mat_invert({}, gm);
    const tp = mat_apply_vec(invM, target.get_global_position());
    ctx.save();
    ctx.strokeStyle = 'rgba(255,150,80,0.8)';
    ctx.lineWidth = 1.5 * inv;
    ctx.setLineDash([6 * inv, 4 * inv]);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(tp.x, tp.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  __drawCollisionHelpers() {
    const walk = (n) => {
      if (!n) return;
      if (n.__get_collision_shapes) {
        const m = this.__globalMatrix(n);
        const screen = this.__scratchM;
        mat_mul(screen, this.__view, m);
        const scale = mat_scale_of(screen);
        const inv = 1 / Math.max(0.0001, (scale.x + scale.y) * 0.5);
        const ctx = this.ctx;
        ctx.save();
        ctx.setTransform(screen.a, screen.b, screen.c, screen.d, screen.e, screen.f);
        ctx.strokeStyle = 'rgba(0,255,180,0.9)';
        ctx.lineWidth = 1.2 * inv;
        for (const s of n.__get_collision_shapes()) {
          if (!s.polygon || s.polygon.length < 3) continue;
          ctx.beginPath();
          ctx.moveTo(s.polygon[0].x, s.polygon[0].y);
          for (let i = 1; i < s.polygon.length; i++) ctx.lineTo(s.polygon[i].x, s.polygon[i].y);
          ctx.closePath();
          ctx.stroke();
        }
        ctx.restore();
      }
      for (const c of n.__children || []) walk(c);
    };
    walk(this.root);
  }

  /** Nodos marcados como seleccionados (si el editor no usa set_selection). */
  __collectSelected() {
    const out = [];
    const walk = (n) => {
      if (!n) return;
      if (n.__editor_selected) out.push(n);
      for (const c of n.__children || []) walk(c);
    };
    walk(this.root);
    return out;
  }

  __drawSelection() {
    const nodes = this.selection.length > 0 ? this.selection : this.__collectSelected();
    if (nodes.length === 0) return;
    const ctx = this.ctx;
    const zoomAvg = (Math.abs(this.__viewZoom.x) + Math.abs(this.__viewZoom.y)) * 0.5 * this.dpr;
    const inv = 1 / Math.max(0.0001, zoomAvg);
    ctx.save();
    mat_set_ctx(ctx, this.__view);
    ctx.strokeStyle = color_css(this.selection_color);
    ctx.lineWidth = 1.5 * inv;
    ctx.setLineDash([6 * inv, 4 * inv]);
    for (const node of nodes) {
      const rect = this.__nodeWorldBounds(node, false) || this.__nodeWorldBounds(node, true);
      if (!rect) continue;
      ctx.strokeRect(rect.position.x, rect.position.y, rect.size.x, rect.size.y);
      // Pivote del nodo
      if (node.get_global_position) {
        const gp = node.get_global_position();
        ctx.setLineDash([]);
        const s = 5 * inv;
        ctx.beginPath();
        ctx.moveTo(gp.x - s, gp.y); ctx.lineTo(gp.x + s, gp.y);
        ctx.moveTo(gp.x, gp.y - s); ctx.lineTo(gp.x, gp.y + s);
        ctx.stroke();
        ctx.setLineDash([6 * inv, 4 * inv]);
      }
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  // ═══════════════════════════════════════════════════════
  // BOUNDS, PICK Y FOCUS
  // ═══════════════════════════════════════════════════════
  /** Rectángulo local que ocupa un nodo (sin transformar). */
  __localBounds(node) {
    const kind = node.get_class ? node.get_class() : '';
    try {
      switch (kind) {
        case 'Sprite2D':
        case 'AnimatedSprite2D':
          return node.get_rect ? node.get_rect() : new Rect2(-32, -32, 64, 64);
        case 'Polygon2D':
        case 'Line2D':
        case 'Label':
        case 'TileMapLayer':
        case 'Path2D':
        case 'Marker2D':
          return node.get_rect ? node.get_rect() : new Rect2(-8, -8, 16, 16);
        case 'PointLight2D': {
          const r = node.get_radius ? node.get_radius() : 100;
          const o = node.offset instanceof Vector2 ? node.offset : ZERO;
          return new Rect2(o.x - r, o.y - r, r * 2, r * 2);
        }
        case 'Camera2D':
          return new Rect2(-16, -16, 32, 32);
        default:
          // Controles (ColorRect, Panel, Button...): usan su rectángulo real.
          if (typeof node.get_rect === 'function') return node.get_rect();
          return new Rect2(-8, -8, 16, 16);
      }
    } catch (e) {
      return new Rect2(-8, -8, 16, 16);
    }
  }

  /** Matriz global de un nodo 2D (componiendo padres hasta el primero no-2D). */
  __globalMatrix(node) {
    const chain = [];
    let n = node;
    while (n instanceof Node2D) {
      chain.push(n);
      if (n.top_level) break;
      n = n.get_parent();
    }
    const m = mat_identity({});
    const tmp = mat_identity({});
    for (let i = chain.length - 1; i >= 0; i--) {
      mat_from_node(tmp, chain[i], this.transform_mode === 'engine');
      mat_mul(m, m, tmp);
    }
    return m;
  }

  /** AABB en coordenadas de mundo de un rectángulo local transformado. */
  __transformRect(m, rect) {
    const corners = [
      mat_apply_vec(m, new Vector2(rect.position.x, rect.position.y)),
      mat_apply_vec(m, new Vector2(rect.position.x + rect.size.x, rect.position.y)),
      mat_apply_vec(m, new Vector2(rect.position.x, rect.position.y + rect.size.y)),
      mat_apply_vec(m, new Vector2(rect.position.x + rect.size.x, rect.position.y + rect.size.y)),
    ];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of corners) {
      minX = Math.min(minX, c.x); minY = Math.min(minY, c.y);
      maxX = Math.max(maxX, c.x); maxY = Math.max(maxY, c.y);
    }
    return new Rect2(minX, minY, maxX - minX, maxY - minY);
  }

  /** Bounds en mundo de un nodo (y opcionalmente de todo su subárbol). */
  __nodeWorldBounds(node, includeChildren = true) {
    if (!node) return null;
    let rect = null;
    if (node instanceof CanvasItem) {
      const local = this.__localBounds(node);
      const m = this.__globalMatrix(node);
      if (local.size.x > 0 || local.size.y > 0) rect = this.__transformRect(m, local);
    }
    if (includeChildren && node.__children) {
      for (const c of node.__children) {
        if (!(c instanceof CanvasItem)) {
          const r = this.__nodeWorldBounds(c, true);
          if (r) rect = rect ? rect.merge(r) : r;
          continue;
        }
        const r = this.__nodeWorldBounds(c, true);
        if (r) rect = rect ? rect.merge(r) : r;
      }
    }
    return rect;
  }

  /** API pública: rectángulo en mundo que ocupa un nodo (y sus hijos). */
  get_node_rect(node, include_children = true) {
    const r = this.__nodeWorldBounds(node, include_children);
    return r || new Rect2();
  }

  /** Devuelve el nodo bajo el punto de pantalla (x, y en píxeles CSS). */
  pick(x, y) {
    if (!this.root) return null;
    if (this.__layers.length === 0) {
      this.__updateCamera(0);
      this.__collect();
    }
    if (x && typeof x === 'object') { y = x.y; x = x.x; }
    const sx = (Number(x) || 0) * this.dpr;
    const sy = (Number(y) || 0) * this.dpr;
    const layers = this.__sortedLayers();
    for (let li = layers.length - 1; li >= 0; li--) {
      const layer = layers[li];
      if (layer.node && layer.node.visible === false) continue;
      const invView = mat_invert({}, layer.view);
      const wp = mat_apply(invView, sx, sy, { x: 0, y: 0 });
      const world = new Vector2(wp.x, wp.y);
      for (let i = layer.items.length - 1; i >= 0; i--) {
        const it = layer.items[i];
        if (it.light) continue;
        if (this.__hitTestItem(it, world)) return it.node;
      }
    }
    return null;
  }

  /** Todos los nodos bajo el punto, del más superficial al más profundo. */
  pick_all(x, y) {
    const out = [];
    if (!this.root) return out;
    if (this.__layers.length === 0) { this.__updateCamera(0); this.__collect(); }
    if (x && typeof x === 'object') { y = x.y; x = x.x; }
    const sx = (Number(x) || 0) * this.dpr;
    const sy = (Number(y) || 0) * this.dpr;
    const layers = this.__sortedLayers();
    for (let li = layers.length - 1; li >= 0; li--) {
      const layer = layers[li];
      if (layer.node && layer.node.visible === false) continue;
      const invView = mat_invert({}, layer.view);
      const wp = mat_apply(invView, sx, sy, { x: 0, y: 0 });
      const world = new Vector2(wp.x, wp.y);
      for (let i = layer.items.length - 1; i >= 0; i--) {
        const it = layer.items[i];
        if (it.light) continue;
        if (this.__hitTestItem(it, world)) out.push(it.node);
      }
    }
    return out;
  }

  /** Comprueba si un punto (en espacio de la capa) toca un item. */
  __hitTestItem(it, worldPoint) {
    const node = it.node;
    if (!node || !(node instanceof CanvasItem)) return false;
    const inv = mat_invert(this.__scratchM2, it);
    const local = mat_apply_vec(inv, worldPoint);
    const scale = mat_scale_of(it);
    const slop = 4 / Math.max(0.0001, (scale.x + scale.y) * 0.5);
    const kind = it.kind;

    switch (kind) {
      case 'Sprite2D':
      case 'AnimatedSprite2D': {
        const rect = node.get_rect ? node.get_rect() : new Rect2(-32, -32, 64, 64);
        return rect.has_point(local);
      }
      case 'Polygon2D':
        return node.__contains_local_point ? node.__contains_local_point(local) : false;
      case 'Line2D': {
        const d = node.__distance_to_local_point ? node.__distance_to_local_point(local) : Infinity;
        return d <= (node.width || 1) * 0.5 + slop;
      }
      case 'Label': {
        const rect = node.get_rect ? node.get_rect() : new Rect2(0, 0, 0, 0);
        return rect.grow(slop).has_point(local);
      }
      case 'TileMapLayer': {
        if (!node.local_to_map || !node.tile_map_data) return false;
        const cell = node.local_to_map(local);
        return node.get_cell_source_id(cell) >= 0;
      }
      case 'Path2D': {
        const pts = node.__get_polyline ? node.__get_polyline() : [];
        let best = Infinity;
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1], b = pts[i];
          const abx = b.x - a.x, aby = b.y - a.y;
          const len2 = abx * abx + aby * aby;
          let t = len2 > 1e-9 ? ((local.x - a.x) * abx + (local.y - a.y) * aby) / len2 : 0;
          t = clamp(t, 0, 1);
          best = Math.min(best, Math.hypot(local.x - (a.x + abx * t), local.y - (a.y + aby * t)));
        }
        return best <= 6 * slop;
      }
      case 'Marker2D':
        return local.length() <= Math.max(node.gizmo_extents || 10, slop * 2);
      case 'PointLight2D':
        return local.length() <= (node.get_radius ? node.get_radius() : 100);
      case 'Camera2D':
        return local.length() <= Math.max(16, slop * 4);
      default: {
        // Nodo con _draw: se usa su rect local o un pequeño gizmo.
        const rect = this.__localBounds(node);
        if (rect.size.x > 0 && rect.size.y > 0 && rect.grow(slop).has_point(local)) return true;
        return local.length() <= Math.max(8, slop * 2);
      }
    }
  }

  /** Centra la vista (o la cámara) en un nodo, ajustando el zoom al tamaño. */
  focus_on(node) {
    if (!node) return;
    const rect = this.__nodeWorldBounds(node, true) || new Rect2(-16, -16, 32, 32);
    const center = rect.get_center();
    const vp = this.__viewport;
    const w = Math.max(rect.size.x, 16);
    const h = Math.max(rect.size.y, 16);
    let zoom = Math.min(vp.x / w, vp.y / h) * 0.8;
    if (!Number.isFinite(zoom) || zoom <= 0) zoom = 1;
    zoom = clamp(zoom, this.min_zoom, this.max_zoom);

    if (this.editor_mode || !this.camera) {
      this.editor_view.center = center;
      this.editor_view.zoom = zoom;
    } else {
      const cam = this.camera;
      if (typeof cam.set_global_position === 'function') cam.set_global_position(center);
      if (typeof cam.set_zoom === 'function') cam.set_zoom(new Vector2(zoom, zoom));
      if (typeof cam.reset_smoothing === 'function') cam.reset_smoothing();
    }
  }

  /** Ajusta la vista a un rectángulo del mundo. */
  fit_rect(rect, margin = 0.9) {
    if (!rect) return;
    const vp = this.__viewport;
    const w = Math.max(rect.size.x, 1), h = Math.max(rect.size.y, 1);
    const zoom = clamp(Math.min(vp.x / w, vp.y / h) * margin, this.min_zoom, this.max_zoom);
    this.editor_view.center = rect.get_center();
    this.editor_view.zoom = zoom;
  }

  // ═══════════════════════════════════════════════════════
  // ESTADÍSTICAS Y LIMPIEZA
  // ═══════════════════════════════════════════════════════
  get_stats() {
    return {
      frame: this.frame,
      fps: Math.round(this.__stats.fps),
      frame_time_ms: Math.round(this.__stats.frame_time * 100) / 100,
      nodes: this.__stats.nodes,
      visible_nodes: this.__stats.visible_nodes,
      items: this.__stats.items,
      draw_calls: this.__stats.draw_calls,
      layers: this.__layers.length,
      lights: this.__stats.lights,
      particles: this.__stats.particles,
      culled: this.__stats.culled,
      textures_cached: this.__textureCache.size,
      tint_cache: this.__tintCache.size,
      camera: {
        mode: this.editor_mode ? 'editor' : (this.camera ? 'camera' : 'identity'),
        center: this.__viewCenter.clone(),
        zoom: this.__viewZoom.clone(),
        rotation: this.__viewRotation,
      },
      viewport: this.__viewport.clone(),
      dpr: this.dpr,
      selection: this.selection.length,
    };
  }

  /** Devuelve el orden de dibujo del último frame (si debug_draw_order). */
  get_draw_order() { return this.draw_order.slice(); }

  dispose() {
    if (this.disposed) return;
    for (const l of this.__listeners) {
      try { l.target.removeEventListener(l.type, l.fn, l.opts); } catch (e) { /* opcional */ }
    }
    this.__listeners.length = 0;
    this.__textureCache.clear();
    this.__tintCache.clear();
    this.__gradientCache.clear();
    this.__layers.length = 0;
    this.__itemPool.length = 0;
    this.__lights.length = 0;
    this.__cameras.length = 0;
    this.selection = [];
    this.root = null;
    this.camera = null;
    this.ctx = null;
    this.canvas = null;
    this.disposed = true;
  }
}
