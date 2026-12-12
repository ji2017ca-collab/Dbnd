/**
 * viewport_manager.js — Viewports del editor.
 * Crea los renderizadores 3D (Three.js) y 2D (Canvas), gestiona las cámaras
 * del editor, las herramientas (seleccionar/mover/rotar/escalar), la rejilla,
 * el snapping, la vista previa de cámara, el modo juego y el perfilador.
 */
import { Node3D } from '../core/node.js';
import { Vector2, Vector3 } from '../core/variant.js';

export class ViewportManager {
  constructor(editor) {
    this.editor = editor;
    this.mode = '3d';
    this.root = null;
    this.renderer3d = null;
    this.renderer2d = null;
    this.game3d = null;
    this.game2d = null;
    this.gameTree = null;
    this.gameRoot = null;
    this.gameMode = '3d';
    this.tool = 'select';
    this.snap = false;
    this.snapStep = 0.5;
    this.localSpace = false;
    this.gridVisible = true;
    this.collisionsVisible = false;
    this.navigationVisible = false;
    this.cameraPreview = false;
    this.debug = false;
    this.view = 'persp';
    this.frameTimes = [];
    this.__ready = false;
    this.__loadError = null;
    this.__lastPick = 0;
  }

  async init() {
    this.canvas3d = document.getElementById('canvas-3d');
    this.canvas2d = document.getElementById('canvas-2d');
    this.canvasGame = document.getElementById('canvas-game');
    this.gameLayer = document.getElementById('game-ui-layer');
    this.info3d = document.getElementById('info-3d');
    this.info2d = document.getElementById('info-2d');
    this.profilerCanvas = document.getElementById('profiler-canvas');

    await this.__loadRenderers();
    this.__bindInput();
    this.__bindResize();
    this.resize();
    this.__ready = true;
    this.editor.output?.sys?.('Viewports inicializados: 3D ' + (this.renderer3d ? 'OK' : 'no disponible') + ' · 2D ' + (this.renderer2d ? 'OK' : 'no disponible'));
  }

  async __loadRenderers() {
    try {
      const mod = await import('../render/renderer3d.js');
      const Cls = mod.Renderer3D || mod.default;
      if (Cls) {
        this.renderer3d = new Cls(this.canvas3d);
        this.renderer3d.set_editor_mode?.(true);
        this.renderer3d.set_grid_visible?.(this.gridVisible);
        this.__initUiManager();
      }
    } catch (e) {
      this.__loadError = e;
      console.warn('Renderer3D no disponible:', e);
      this.editor.output?.warn?.('Renderizador 3D no disponible: ' + e.message);
    }
    try {
      const mod = await import('../render/renderer2d.js');
      const Cls = mod.Renderer2D || mod.default;
      if (Cls) {
        this.renderer2d = new Cls(this.canvas2d);
        this.renderer2d.set_editor_mode?.(true);
        this.renderer2d.set_grid_visible?.(this.gridVisible);
      }
    } catch (e) {
      this.__loadError = e;
      console.warn('Renderer2D no disponible:', e);
      this.editor.output?.warn?.('Renderizador 2D no disponible: ' + e.message);
    }
    if (!this.renderer3d && !this.renderer2d) this.__installFallback();
  }

  __initUiManager() {
    try {
      if (globalThis.UIManager && this.gameLayer) this.uiManager = new globalThis.UIManager();
    } catch (e) { /* opcional */ }
  }

  __installFallback() {
    // Renderizador mínimo de emergencia: rejilla y mensaje en el canvas 2D.
    const self = this;
    const make = (canvas) => ({
      canvas, root: null, editor_mode: true,
      set_root(n) { this.root = n; },
      set_editor_mode(v) { this.editor_mode = v; },
      set_grid_visible(v) { this.gridVisible = v; },
      set_selection() {},
      attach_gizmo() {}, detach_gizmo() {}, set_gizmo_mode() {}, set_gizmo_space() {},
      set_gizmo_snap() {},
      pick() { return null; },
      focus_on() {},
      render(dt) { self.__fallbackDraw(this); },
      resize(w, h) { this.canvas.width = w; this.canvas.height = h; },
      get_stats() { return { objects: 0, triangles: 0, drawCalls: 0 }; },
      dispose() {},
    });
    this.renderer3d = this.renderer3d || make(this.canvas3d);
    this.renderer2d = this.renderer2d || make(this.canvas2d);
    this.__fallbackDraw = (r) => {
      const ctx = r.canvas.getContext('2d');
      if (!ctx) return;
      const w = r.canvas.width, h = r.canvas.height;
      ctx.fillStyle = '#1d1d20';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#2a2a2e';
      ctx.lineWidth = 1;
      for (let x = 0; x < w; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
      for (let y = 0; y < h; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
      ctx.fillStyle = '#8a8a92';
      ctx.font = '13px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Renderizador no disponible: revisa la consola de salida', w / 2, h / 2);
    };
  }

  // ── Modo y raíz ─────────────────────────────────────────
  setMode(mode) {
    this.mode = mode;
    const pages = {
      '3d': document.getElementById('viewport-3d'),
      '2d': document.getElementById('viewport-2d'),
      'game': document.getElementById('viewport-game'),
      'script': document.getElementById('viewport-script'),
    };
    for (const [k, el] of Object.entries(pages)) el?.classList.toggle('hidden', k !== mode);
    if (mode === '3d' && this.renderer3d) this.renderer3d.set_root?.(this.root);
    if (mode === '2d' && this.renderer2d) {
      this.renderer2d.set_root?.(this.root);
      this.__ensure2DCamera();
    }
    setTimeout(() => this.resize(), 20);
  }

  setRoot(root) {
    this.root = root;
    this.renderer3d?.set_root?.(root);
    this.renderer2d?.set_root?.(root);
    if (root) {
      const cam = this.__findCamera2D(root);
      if (cam) this.renderer2d?.set_camera?.(cam);
    }
  }

  __ensure2DCamera() {
    if (!this.root) return;
    const cam = this.__findCamera2D(this.root);
    this.renderer2d?.set_camera?.(cam || null);
  }

  __findCamera2D(node) {
    if (!node) return null;
    if (node.get_class?.() === 'Camera2D') return node;
    for (const c of node.get_children?.() || []) {
      const r = this.__findCamera2D(c);
      if (r) return r;
    }
    return null;
  }

  __findCamera3D(node) {
    if (!node) return null;
    if (node.get_class?.() === 'Camera3D') return node;
    for (const c of node.get_children?.() || []) {
      const r = this.__findCamera3D(c);
      if (r) return r;
    }
    return null;
  }

  // ── Entrada ─────────────────────────────────────────────
  __bindInput() {
    const bindPick = (canvas, which) => {
      if (!canvas) return;
      let down = null;
      canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
      canvas.addEventListener('pointerup', (e) => {
        if (!down) return;
        const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
        const dt = performance.now() - down.t;
        down = null;
        if (dist > 4 || dt > 400) return;
        if (e.button !== 0) return;
        const r = which === '3d' ? this.renderer3d : this.renderer2d;
        const rect = canvas.getBoundingClientRect();
        const x = e.clientX - rect.left, y = e.clientY - rect.top;
        let node = null;
        try { node = r?.pick?.(x, y); } catch (err) { console.warn(err); }
        if (node) {
          if (e.shiftKey) this.editor.setSelection(node, true);
          else this.editor.setSelection(node);
        } else if (!e.shiftKey) {
          this.editor.setSelection(null);
        }
      });
      canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    };
    bindPick(this.canvas3d, '3d');
    bindPick(this.canvas2d, '2d');
  }

  __bindResize() {
    const area = document.getElementById('viewport-area');
    if (area && 'ResizeObserver' in window) {
      this.__resizeObserver = new ResizeObserver(() => this.resize());
      this.__resizeObserver.observe(area);
    }
  }

  resize() {
    const fit = (canvas) => {
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(1, Math.floor(rect.width));
      const h = Math.max(1, Math.floor(rect.height));
      return { w, h };
    };
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const s3 = fit(this.canvas3d);
    if (s3 && this.renderer3d) {
      this.canvas3d.width = Math.floor(s3.w * dpr);
      this.canvas3d.height = Math.floor(s3.h * dpr);
      try { this.renderer3d.resize?.(s3.w, s3.h, dpr); } catch (e) {}
    }
    const s2 = fit(this.canvas2d);
    if (s2 && this.renderer2d) {
      this.canvas2d.width = Math.floor(s2.w * dpr);
      this.canvas2d.height = Math.floor(s2.h * dpr);
      try { this.renderer2d.resize?.(s2.w, s2.h, dpr); } catch (e) {}
    }
    const sg = fit(this.canvasGame);
    if (sg) {
      this.canvasGame.width = Math.floor(sg.w * dpr);
      this.canvasGame.height = Math.floor(sg.h * dpr);
      const gr = this.gameMode === '2d' ? this.game2d : this.game3d;
      try { gr?.resize?.(sg.w, sg.h, dpr); } catch (e) {}
    }
    if (this.mode === '3d') this.render(0);
    else if (this.mode === '2d') this.render(0);
  }

  // ── Render ──────────────────────────────────────────────
  render(dt) {
    if (!this.__ready) return;
    const t0 = performance.now();
    try {
      if (this.mode === '2d') {
        this.renderer2d?.render?.(dt);
        if (this.info2d && this.renderer2d?.get_view_zoom) {
          const z = this.renderer2d.get_view_zoom();
          this.info2d.textContent = `Vista 2D · ${Math.round((z?.x ?? 1) * 100)} %`;
        }
      } else if (this.mode === '3d') {
        this.renderer3d?.render?.(dt);
      }
    } catch (e) {
      if (!this.__renderError) {
        this.__renderError = true;
        this.editor.output?.error?.('Error de render: ' + e.message, e.stack);
      }
    }
    const ms = performance.now() - t0;
    this.frameTimes.push(ms);
    if (this.frameTimes.length > 180) this.frameTimes.shift();
  }

  onNodeChanged(node) {
    if (node && node.visible === false) {
      this.renderer3d?.set_root?.(this.root);
    }
    this.render(0);
  }

  attachGizmo(node) {
    if (!node) { this.detachGizmo(); return; }
    try {
      if (this.mode === '2d') {
        this.renderer2d?.set_selection?.([node]);
      } else {
        this.renderer3d?.attach_gizmo?.(node);
        this.renderer3d?.set_gizmo_mode?.(this.tool);
        this.renderer3d?.set_gizmo_space?.(this.localSpace ? 'local' : 'global');
      }
    } catch (e) { /* el renderizador puede no soportar gizmos */ }
  }

  detachGizmo() {
    try {
      this.renderer3d?.detach_gizmo?.();
      this.renderer2d?.set_selection?.([]);
    } catch (e) {}
  }

  // ── Herramientas ────────────────────────────────────────
  setTool(tool) {
    this.tool = tool;
    document.querySelectorAll('.vt-btn[data-tool], .vt-btn[data-tool2d]').forEach(b => {
      b.classList.toggle('active', b.dataset.tool === tool || b.dataset.tool2d === tool);
    });
    this.renderer3d?.set_gizmo_mode?.(tool);
    this.renderer3d?.set_tool?.(tool);
    this.renderer2d?.set_tool?.(tool);
    if (this.editor.selection) this.attachGizmo(this.editor.selection);
    this.editor.setStatusMessage('Herramienta: ' + ({ select: 'Seleccionar', move: 'Mover', rotate: 'Rotar', scale: 'Escalar' }[tool] || tool));
  }

  toggleSnap() {
    this.snap = !this.snap;
    const step = this.snap ? this.snapStep : 0;
    this.renderer3d?.set_gizmo_snap?.(step);
    this.renderer2d?.set_snap?.(step);
    document.getElementById('btn-snap')?.classList.toggle('active', this.snap);
    document.getElementById('btn-snap-2d')?.classList.toggle('active', this.snap);
    this.editor.toast('Ajuste ' + (this.snap ? 'activado (0.5)' : 'desactivado'));
  }

  toggleSpace() {
    this.localSpace = !this.localSpace;
    this.renderer3d?.set_gizmo_space?.(this.localSpace ? 'local' : 'global');
    const b = document.getElementById('btn-local-space');
    if (b) b.textContent = this.localSpace ? 'Local' : 'Global';
    this.editor.toast('Espacio ' + (this.localSpace ? 'local' : 'global'));
  }

  toggleGrid() {
    this.gridVisible = !this.gridVisible;
    this.renderer3d?.set_grid_visible?.(this.gridVisible);
    this.renderer2d?.set_grid_visible?.(this.gridVisible);
    document.getElementById('btn-grid-3d')?.classList.toggle('active', this.gridVisible);
    document.getElementById('btn-grid-2d')?.classList.toggle('active', this.gridVisible);
  }

  focusSelection() {
    const node = this.editor.selection;
    if (!node) { this.editor.toast('Selecciona un nodo para centrar', 'warn'); return; }
    try {
      if (this.mode === '2d') {
        const p = node.get_global_position?.() || new Vector2();
        this.renderer2d?.set_editor_view?.(new Vector2(p.x, p.y), this.renderer2d.get_view_zoom?.() || new Vector2(1, 1));
      } else {
        this.renderer3d?.focus_on?.(node);
      }
    } catch (e) { this.editor.toast('No se pudo centrar la vista', 'warn'); }
  }

  setView(view) {
    this.view = view;
    document.querySelectorAll('#vtoolbar-3d .vt-btn[id^="btn-view-"]').forEach(b => b.classList.toggle('active', b.id === 'btn-view-' + view));
    const map = { persp: 'perspectiva', top: 'superior', front: 'frontal', side: 'lateral' };
    if (this.info3d) this.info3d.textContent = 'Vista 3D · ' + (map[view] || view);
    try {
      this.renderer3d?.set_view?.(view);
      this.renderer3d?.set_editor_view?.(view);
      const positions = {
        persp: [new Vector3(6, 5, 8), new Vector3(0, 0, 0)],
        top: [new Vector3(0, 12, 0.001), new Vector3(0, 0, 0)],
        front: [new Vector3(0, 0, 12), new Vector3(0, 0, 0)],
        side: [new Vector3(12, 0, 0), new Vector3(0, 0, 0)],
      };
      const p = positions[view];
      if (p) this.renderer3d?.set_camera_transform?.(p[0], p[1]);
    } catch (e) {}
  }

  toggleCameraPreview() {
    this.cameraPreview = !this.cameraPreview;
    document.getElementById('btn-camera-preview')?.classList.toggle('active', this.cameraPreview);
    try {
      const cam = this.__findCamera3D(this.root);
      this.renderer3d?.set_preview_camera?.(this.cameraPreview ? cam : null);
    } catch (e) {}
    this.editor.toast('Vista previa de cámara ' + (this.cameraPreview ? 'activada' : 'desactivada'));
  }

  toggleCollisions() {
    this.collisionsVisible = !this.collisionsVisible;
    this.renderer3d?.set_show_collision_shapes?.(this.collisionsVisible);
    this.renderer2d?.set_show_collision_shapes?.(this.collisionsVisible);
    this.editor.toast('Colisiones ' + (this.collisionsVisible ? 'visibles' : 'ocultas'));
  }

  toggleNavigation() {
    this.navigationVisible = !this.navigationVisible;
    this.renderer3d?.set_show_navigation?.(this.navigationVisible);
    this.renderer2d?.set_show_navigation?.(this.navigationVisible);
    this.editor.toast('Navegación ' + (this.navigationVisible ? 'visible' : 'oculta'));
  }

  // ── Juego ───────────────────────────────────────────────
  async startGame(tree, root, mode) {
    this.gameTree = tree;
    this.gameRoot = root;
    this.gameMode = mode;
    this.stopGame(true);
    this.gameTree = tree;
    this.gameRoot = root;
    this.gameMode = mode;
    this.__installFallbackIfNeeded();
    try {
      if (mode === '2d') {
        const mod = await import('../render/renderer2d.js');
        const Cls = mod.Renderer2D || mod.default;
        this.game2d = new Cls(this.canvasGame);
        this.game2d.set_editor_mode?.(false);
        this.game2d.set_grid_visible?.(false);
        this.game2d.set_root?.(root);
        const cam = this.__findCamera2D(root);
        if (cam) this.game2d.set_camera?.(cam);
      } else {
        const mod = await import('../render/renderer3d.js');
        const Cls = mod.Renderer3D || mod.default;
        this.game3d = new Cls(this.canvasGame);
        this.game3d.set_editor_mode?.(false);
        this.game3d.set_grid_visible?.(false);
        this.game3d.set_root?.(root);
        const cam = this.__findCamera3D(root);
        if (cam && this.game3d.set_camera) this.game3d.set_camera(cam);
      }
      this.resize();
    } catch (e) {
      this.editor.output.error('No se pudo crear el renderizador del juego: ' + e.message, e.stack);
    }
    this.__attachUi(root);
  }

  __installFallbackIfNeeded() {
    if (!this.__fallbackDraw) {
      this.__fallbackDraw = (r) => {};
    }
  }

  __attachUi(root) {
    if (!this.gameLayer) return;
    this.gameLayer.innerHTML = '';
    try {
      const mod = globalThis.__UIManagerClass;
      if (this.uiManager?.attach) this.uiManager.attach(root, this.gameLayer);
      else if (globalThis.UIManager) {
        this.uiManager = new globalThis.UIManager();
        this.uiManager.attach?.(root, this.gameLayer);
      }
    } catch (e) { console.warn('UI no disponible:', e); }
  }

  updateGame(dt) {
    try {
      if (this.gameMode === '2d') this.game2d?.render?.(dt);
      else this.game3d?.render?.(dt);
      this.uiManager?.update?.(dt);
    } catch (e) {
      if (!this.__gameError) { this.__gameError = true; this.editor.output?.error?.('Error de render en juego: ' + e.message, e.stack); }
    }
  }

  stopGame(silent = false) {
    try { this.game2d?.dispose?.(); } catch (e) {}
    try { this.game3d?.dispose?.(); } catch (e) {}
    this.game2d = null;
    this.game3d = null;
    this.gameTree = null;
    this.gameRoot = null;
    this.__gameError = false;
    if (this.gameLayer) this.gameLayer.innerHTML = '';
    this.uiManager?.detach?.();
    this.uiManager = null;
  }

  showLoading(show) {
    document.getElementById('viewport-loading')?.classList.toggle('hidden', !show);
  }

  // ── Estadísticas y perfilador ──────────────────────────
  getStats() {
    const base = { objects: 0, triangles: 0, drawCalls: 0 };
    try {
      const s3 = this.renderer3d?.get_stats?.();
      const s2 = this.renderer2d?.get_stats?.();
      return Object.assign(base, s2 || {}, s3 || {});
    } catch (e) { return base; }
  }

  drawProfiler() {
    const canvas = this.profilerCanvas;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(200, Math.floor(rect.width));
    canvas.height = Math.max(80, Math.floor(rect.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width, h = canvas.height;
    ctx.fillStyle = '#141416';
    ctx.fillRect(0, 0, w, h);
    // Líneas de referencia 16.6 / 33.3 ms
    ctx.strokeStyle = '#3a3a40';
    ctx.setLineDash([3, 4]);
    for (const ms of [16.67, 33.33]) {
      const y = h - (ms / 50) * h;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
      ctx.fillStyle = '#6a6a72';
      ctx.font = '9px monospace';
      ctx.fillText(ms.toFixed(1) + ' ms', 4, y - 2);
    }
    ctx.setLineDash([]);
    const data = this.frameTimes;
    if (!data.length) return;
    ctx.strokeStyle = '#5aa9e6';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    const step = w / Math.max(1, data.length - 1);
    data.forEach((ms, i) => {
      const y = h - Math.min(1, ms / 50) * h;
      if (i === 0) ctx.moveTo(0, y); else ctx.lineTo(i * step, y);
    });
    ctx.stroke();
    ctx.fillStyle = '#8a8a92';
    ctx.font = '10px monospace';
    ctx.fillText(`Fotograma: ${data[data.length - 1].toFixed(2)} ms`, w - 150, 12);
  }
}
