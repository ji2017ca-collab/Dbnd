#!/usr/bin/env node
/**
 * tools/test_2d.mjs — Pruebas matemáticas del renderizador 2D, sin DOM.
 *
 * Se ejecuta con `node tools/test_2d.mjs` e imprime OK si todo pasa.
 * Cubre:
 *   1. Matemática de cámara: screen↔world, zoom, offset, rotación y límites.
 *   2. Suavizado de posición de cámara.
 *   3. Bounds de Sprite2D (centrado, offset, hframes/vframes, región).
 *   4. Orden de dibujo: z_index, y-sort y CanvasLayer.
 *   5. pick() por forma (sprite, polígono, línea) y focus_on().
 *
 * No usa DOM: el canvas es un doble de prueba cuyo contexto 2D ignora todo.
 */

import { Vector2, Vector2i, Color, Rect2 } from '../engine/core/variant.js';
import { Node, Node2D, CanvasLayer } from '../engine/core/node.js';
import {
  Sprite2D, AnimatedSprite2D, SpriteFrames, Camera2D, Polygon2D, Line2D, Label,
  Marker2D, PointLight2D, TileSet, TileSetAtlasSource, TileMapLayer,
} from '../engine/scene/nodes2d.js';
import { Renderer2D } from '../engine/render/renderer2d.js';

// ─────────────────────────────────────────────────────────────
// Mini framework de asserts
// ─────────────────────────────────────────────────────────────
let checks = 0;
let failures = 0;

function fail(msg) {
  failures++;
  console.error(`  ✗ ${msg}`);
}

function ok(cond, msg) {
  checks++;
  if (!cond) fail(msg);
}

function near(a, b, eps, msg) {
  checks++;
  if (Math.abs(a - b) > eps) fail(`${msg} (${a} != ${b})`);
}

function near_vec(v, x, y, eps, msg) {
  near(v.x, x, eps, `${msg}.x`);
  near(v.y, y, eps, `${msg}.y`);
}

function eq(a, b, msg) {
  checks++;
  if (a !== b) fail(`${msg} (${String(a)} !== ${String(b)})`);
}

function section(title) {
  console.log(`- ${title}`);
}

// ─────────────────────────────────────────────────────────────
// Doble de prueba de canvas/contexto 2D
// ─────────────────────────────────────────────────────────────
function makeStubCanvas(width = 800, height = 600) {
  const gradient = { addColorStop() {} };
  const ctx = {
    canvas: null,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    strokeStyle: '#000',
    fillStyle: '#000',
    font: '16px sans-serif',
    textBaseline: 'alphabetic',
    textAlign: 'left',
    imageSmoothingEnabled: true,
    calls: { drawImage: 0, fill: 0, stroke: 0, fillText: 0, transforms: 0 },
    setTransform() { this.calls.transforms++; },
    resetTransform() {},
    save() {}, restore() {},
    translate() {}, rotate() {}, scale() {}, transform() {},
    beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, rect() {},
    arc() {}, ellipse() {}, quadraticCurveTo() {}, bezierCurveTo() {},
    clip() {}, stroke() { this.calls.stroke++; }, fill() { this.calls.fill++; },
    fillRect() {}, strokeRect() {}, clearRect() {},
    drawImage() { this.calls.drawImage++; },
    fillText() { this.calls.fillText++; },
    strokeText() {},
    measureText(t) { return { width: String(t).length * 8 }; },
    createLinearGradient() { return gradient; },
    createRadialGradient() { return gradient; },
    createPattern() { return null; },
    setLineDash() {},
    getLineDash() { return []; },
  };
  const canvas = {
    width,
    height,
    style: {},
    getContext(type) { return type === '2d' ? ctx : null; },
    getBoundingClientRect() { return { left: 0, top: 0, width, height }; },
  };
  ctx.canvas = canvas;
  return canvas;
}

/** Textura falsa: imagen HTML mínima con tamaño. */
function fakeTexture(w, h) {
  return { image: { width: w, height: h }, __fake: true };
}

// ─────────────────────────────────────────────────────────────
// 1) Cámara: screen ↔ world
// ─────────────────────────────────────────────────────────────
section('Cámara: screen_to_world / world_to_screen');
{
  const canvas = makeStubCanvas(800, 600);
  const r = new Renderer2D(canvas);
  r.resize(800, 600);

  const cam = new Camera2D();
  cam.position = new Vector2(100, 200);
  cam.zoom = new Vector2(2, 2);
  r.set_camera(cam);
  r.render(1 / 60);

  // El centro de la cámara debe caer en el centro del viewport.
  near_vec(r.world_to_screen(new Vector2(100, 200)), 400, 300, 1e-6, 'centro de cámara en el centro de pantalla');
  // Con zoom 2, 50 unidades del mundo son 100 píxeles.
  near_vec(r.world_to_screen(new Vector2(150, 200)), 500, 300, 1e-6, 'zoom 2 escala x2');
  // Ida y vuelta.
  const w = r.screen_to_world(500, 300);
  near_vec(w, 150, 200, 1e-6, 'screen_to_world inverso');
  const back = r.world_to_screen(r.screen_to_world(123, 456));
  near_vec(back, 123, 456, 1e-6, 'ida y vuelta screen→world→screen');

  // Sin cámara la transformada es la identidad (origen arriba-izquierda).
  r.set_camera(null);
  r.render(0);
  near_vec(r.world_to_screen(new Vector2(10, 20)), 10, 20, 1e-6, 'sin cámara la vista es identidad');
  r.dispose();
}

section('Cámara: offset, rotación y límites');
{
  const canvas = makeStubCanvas(800, 600);
  const r = new Renderer2D(canvas);
  r.resize(800, 600);

  const cam = new Camera2D();
  cam.position = new Vector2(100, 200);
  cam.offset = new Vector2(10, -20);
  r.set_camera(cam);
  r.render(0);
  near_vec(cam.get_target_position(), 110, 180, 1e-6, 'get_target_position incluye offset');
  near_vec(cam.get_screen_center_position(), 110, 180, 1e-6, 'el centro de pantalla usa el offset');

  // Rotación de cámara: ida y vuelta con ignore_rotation = false.
  cam.ignore_rotation = false;
  cam.rotation = Math.PI / 3;
  r.render(0);
  const p = new Vector2(37, -91);
  const s = r.world_to_screen(p);
  const p2 = r.screen_to_world(s);
  near_vec(p2, p.x, p.y, 1e-5, 'ida y vuelta con cámara rotada');
  near_vec(r.world_to_screen(cam.get_screen_center_position()), 400, 300, 1e-6, 'el centro sigue en el centro de pantalla');

  // Límites: el área (500x400) es menor que la vista (800x600) → se centra.
  cam.ignore_rotation = true;
  cam.rotation = 0;
  cam.offset = new Vector2(0, 0);
  cam.position = new Vector2(10, 10);
  cam.limit_left = 0;
  cam.limit_top = 0;
  cam.limit_right = 500;
  cam.limit_bottom = 400;
  cam.reset_smoothing();
  r.render(0);
  near_vec(cam.get_screen_center_position(), 250, 200, 1e-6, 'límites menores que la vista centran el área');

  // Área mayor que la vista: el centro se recorta a los márgenes.
  cam.limit_right = 2000;
  cam.limit_bottom = 1600;
  cam.position = new Vector2(-500, -500);
  cam.reset_smoothing();
  r.render(0);
  near_vec(cam.get_screen_center_position(), 400, 300, 1e-6, 'límite izquierdo/superior');
  cam.position = new Vector2(5000, 5000);
  cam.reset_smoothing();
  r.render(0);
  near_vec(cam.get_screen_center_position(), 1600, 1300, 1e-6, 'límite derecho/inferior');
  r.dispose();
}

// ─────────────────────────────────────────────────────────────
// 2) Suavizado de posición
// ─────────────────────────────────────────────────────────────
section('Cámara: suavizado de posición');
{
  const cam = new Camera2D();
  cam.position = new Vector2(0, 0);
  cam.position_smoothing_enabled = true;
  cam.position_smoothing_speed = 5;
  cam.__update(1 / 60, new Vector2(800, 600));
  near_vec(cam.get_screen_center_position(), 0, 0, 1e-6, 'primer update sin suavizado');

  cam.position = new Vector2(100, 0);
  cam.__update(1 / 60, new Vector2(800, 600));
  const after1 = cam.get_screen_center_position().x;
  ok(after1 > 0 && after1 < 100, 'el suavizado avanza parcialmente');
  ok(Math.abs(after1 - 100 * (1 - Math.exp(-5 / 60))) < 1e-6, 'suavizado exponencial correcto');

  for (let i = 0; i < 240; i++) cam.__update(1 / 60, new Vector2(800, 600));
  near(cam.get_screen_center_position().x, 100, 1e-3, 'el suavizado converge al objetivo');
}

// ─────────────────────────────────────────────────────────────
// 3) Bounds de Sprite2D
// ─────────────────────────────────────────────────────────────
section('Sprite2D: bounds y frames');
{
  const tex = fakeTexture(64, 32);
  const s = new Sprite2D(tex);
  eq(s.get_texture(), tex, 'textura asignada');

  let rect = s.get_rect();
  near_vec(rect.position, -32, -16, 1e-9, 'centrado: posición');
  near_vec(rect.size, 64, 32, 1e-9, 'centrado: tamaño');

  s.offset = new Vector2(10, 5);
  rect = s.get_rect();
  near_vec(rect.position, -22, -11, 1e-9, 'offset aplicado');

  s.centered = false;
  rect = s.get_rect();
  near_vec(rect.position, 10, 5, 1e-9, 'sin centrar: posición = offset');
  s.centered = true;
  s.offset = new Vector2();

  // Hoja de sprites 2x1: frames de 32x32.
  s.hframes = 2;
  s.set_frame(1);
  let fr = s.__get_frame_rect();
  near_vec(fr.position, 32, 0, 1e-9, 'frame 1 de 2x1');
  near_vec(fr.size, 32, 32, 1e-9, 'tamaño del frame');
  rect = s.get_rect();
  near_vec(rect.position, -16, -16, 1e-9, 'bounds del frame centrado');

  // El frame se envuelve (Godot usa módulo, no clamp).
  s.set_frame(5);
  eq(s.get_frame(), 1, 'el frame se envuelve con módulo');
  s.set_frame_coords(new Vector2i(0, 0));
  eq(s.get_frame(), 0, 'set_frame_coords actualiza frame');

  // Región explícita.
  s.hframes = 1;
  s.region_enabled = true;
  s.region_rect = new Rect2(8, 4, 16, 16);
  fr = s.__get_frame_rect();
  near_vec(fr.position, 8, 4, 1e-9, 'región: posición');
  near_vec(fr.size, 16, 16, 1e-9, 'región: tamaño');

  // Sin textura se usa un tamaño por defecto de 64x64.
  const empty = new Sprite2D();
  near_vec(empty.get_sprite_size(), 64, 64, 1e-9, 'sprite sin textura: 64x64');
}

section('SpriteFrames + AnimatedSprite2D');
{
  const frames = new SpriteFrames();
  const t0 = fakeTexture(16, 16), t1 = fakeTexture(16, 16);
  frames.add_frame('default', t0, 0.1);
  frames.add_frame('default', t1, 0.2);
  eq(frames.get_frame_count('default'), 2, 'dos frames añadidos');
  frames.add_animation('run');
  eq(frames.has_animation('run'), true, 'animación creada');
  near(frames.get_animation_length('default'), 0.3, 1e-9, 'duración total');

  const spr = new AnimatedSprite2D();
  spr.set_sprite_frames(frames);
  spr.play('default');
  ok(spr.is_playing(), 'play() activa la reproducción');
  eq(spr.frame, 0, 'play() empieza en el frame 0');
  spr.__tick(0.15);
  eq(spr.frame, 1, 'avanza al segundo frame tras 0.15 s');
  spr.sprite_frames.set_animation_loop('default', false);
  spr.__tick(0.5);
  ok(!spr.is_playing(), 'sin loop la animación termina');
  eq(spr.frame, 1, 'queda en el último frame');
}

// ─────────────────────────────────────────────────────────────
// 4) Orden de dibujo
// ─────────────────────────────────────────────────────────────
section('Orden de dibujo: z_index, y-sort y CanvasLayer');
{
  const canvas = makeStubCanvas(800, 600);
  const r = new Renderer2D(canvas);
  r.resize(800, 600);
  r.debug_draw_order = true;

  const tex = fakeTexture(32, 32);
  const root = new Node2D();
  root.name = 'Root';

  const a = new Sprite2D(tex); a.name = 'A';
  const b = new Sprite2D(tex); b.name = 'B'; b.z_index = 5;
  const c = new Sprite2D(tex); c.name = 'C'; c.z_index = -1;
  root.add_child(a); root.add_child(b); root.add_child(c);

  const sorted = new Node2D();
  sorted.name = 'YSorted';
  sorted.y_sort_enabled = true;
  const low = new Sprite2D(tex); low.name = 'Low'; low.position = new Vector2(0, 100);
  const high = new Sprite2D(tex); high.name = 'High'; high.position = new Vector2(0, 10);
  sorted.add_child(low); sorted.add_child(high);
  root.add_child(sorted);

  r.set_root(root);
  r.render(0);

  const order = r.get_draw_order().map(s => s.split(':')[1]);
  const iC = order.indexOf('C'), iA = order.indexOf('A'), iB = order.indexOf('B');
  ok(iC >= 0 && iA >= 0 && iB >= 0, 'todos los sprites se dibujan');
  ok(iC < iA && iA < iB, 'z_index ordena de menor a mayor');

  const iHigh = order.indexOf('High'), iLow = order.indexOf('Low');
  ok(iHigh < iLow, 'y_sort dibuja primero el de menor Y');

  // CanvasLayer se dibuja después de la capa 0.
  const layer = new CanvasLayer();
  layer.name = 'HUD';
  layer.layer = 10;
  const hud = new Sprite2D(tex); hud.name = 'HudSprite';
  layer.add_child(hud);
  root.add_child(layer);
  r.render(0);
  const order2 = r.get_draw_order().map(s => s.split(':')[1]);
  ok(order2.indexOf('HudSprite') > order2.indexOf('B'), 'la CanvasLayer se dibuja encima');
  const stats = r.get_stats();
  eq(stats.layers, 2, 'dos capas de canvas');
  r.dispose();
}

section('visible = false y modulate en cascada');
{
  const canvas = makeStubCanvas(400, 300);
  const r = new Renderer2D(canvas);
  r.resize(400, 300);
  r.debug_draw_order = true;

  const tex = fakeTexture(16, 16);
  const root = new Node2D();
  const parent = new Node2D();
  parent.name = 'Parent';
  parent.modulate = new Color(0.5, 0.5, 0.5, 0.5);
  const child = new Sprite2D(tex);
  child.name = 'Child';
  parent.add_child(child);
  const hidden = new Sprite2D(tex);
  hidden.name = 'Hidden';
  hidden.visible = false;
  root.add_child(parent);
  root.add_child(hidden);

  r.set_root(root);
  r.render(0);
  const order = r.get_draw_order().map(s => s.split(':')[1]);
  ok(order.includes('Child'), 'el hijo visible se dibuja');
  ok(!order.includes('Hidden'), 'el nodo oculto no se dibuja');
  r.dispose();
}

// ─────────────────────────────────────────────────────────────
// 5) pick() y focus_on()
// ─────────────────────────────────────────────────────────────
section('pick(): bounds y formas');
{
  const canvas = makeStubCanvas(800, 600);
  const r = new Renderer2D(canvas);
  r.resize(800, 600);

  const cam = new Camera2D();
  cam.position = new Vector2(0, 0);
  r.set_camera(cam);

  const root = new Node2D();
  const sprite = new Sprite2D(fakeTexture(64, 32));
  sprite.name = 'Sprite';
  sprite.position = new Vector2(100, 100);
  root.add_child(sprite);

  const poly = new Polygon2D();
  poly.name = 'Poly';
  poly.position = new Vector2(-100, 0);
  poly.set_polygon([new Vector2(-20, -20), new Vector2(20, -20), new Vector2(0, 20)]);
  root.add_child(poly);

  const line = new Line2D();
  line.name = 'Line';
  line.position = new Vector2(0, 150);
  line.width = 8;
  line.add_point(new Vector2(-50, 0));
  line.add_point(new Vector2(50, 0));
  root.add_child(line);

  r.set_root(root);
  r.render(0);

  // Mundo (0,0) está en el centro de pantalla (400, 300).
  const s = r.world_to_screen(new Vector2(100, 100));
  eq(r.pick(s.x, s.y), sprite, 'pick sobre el sprite');
  eq(r.pick(10, 10), null, 'pick en el vacío');

  const ps = r.world_to_screen(new Vector2(-100, 0));
  eq(r.pick(ps.x, ps.y), poly, 'pick dentro del polígono');
  const pout = r.world_to_screen(new Vector2(-100, 30));
  eq(r.pick(pout.x, pout.y), null, 'pick fuera del polígono');

  const ls = r.world_to_screen(new Vector2(0, 150));
  eq(r.pick(ls.x, ls.y), line, 'pick sobre la línea');
  const lout = r.world_to_screen(new Vector2(0, 170));
  eq(r.pick(lout.x, lout.y), null, 'pick lejos de la línea');

  // focus_on ajusta el zoom del editor al tamaño del sprite.
  r.set_editor_mode(true);
  r.focus_on(sprite);
  const view = r.get_editor_view();
  near_vec(view.center, 100, 100, 1e-6, 'focus_on centra en el nodo');
  near(view.zoom, Math.min(800 / 64, 600 / 32) * 0.8, 1e-6, 'focus_on ajusta el zoom');
  r.dispose();
}

section('pick() con cámara desplazada y rotada');
{
  const canvas = makeStubCanvas(640, 480);
  const r = new Renderer2D(canvas);
  r.resize(640, 480);
  const cam = new Camera2D();
  cam.position = new Vector2(500, -300);
  cam.zoom = new Vector2(1.5, 1.5);
  r.set_camera(cam);

  const root = new Node2D();
  const sprite = new Sprite2D(fakeTexture(40, 40));
  sprite.position = new Vector2(520, -290);
  root.add_child(sprite);
  r.set_root(root);
  r.render(0);

  const s = r.world_to_screen(new Vector2(520, -290));
  eq(r.pick(s.x, s.y), sprite, 'pick con cámara desplazada');
  const off = r.world_to_screen(new Vector2(520, -240));
  eq(r.pick(off.x, off.y), null, 'pick fuera con cámara desplazada');
  r.dispose();
}

// ─────────────────────────────────────────────────────────────
// 6) Nodos adicionales: Label, TileMapLayer, luces, partículas
// ─────────────────────────────────────────────────────────────
section('Label, TileMapLayer, luces y partículas');
{
  const canvas = makeStubCanvas(800, 600);
  const r = new Renderer2D(canvas);
  r.resize(800, 600);

  const root = new Node2D();
  const label = new Label('Hola mundo');
  label.name = 'Label';
  label.font_size = 20;
  label.position = new Vector2(10, 10);
  root.add_child(label);
  eq(label.get_line_count(), 1, 'Label de una línea');
  eq(label.get_line_height(), 24, 'alto de línea 20*1.2');

  // TileMapLayer con atlas simple 16x16.
  const atlas = new TileSetAtlasSource(fakeTexture(64, 64));
  atlas.texture_region_size = new Vector2i(16, 16);
  atlas.create_tile(new Vector2i(0, 0));
  atlas.create_tile(new Vector2i(1, 0));
  const ts = new TileSet();
  ts.tile_size = new Vector2i(16, 16);
  const sid = ts.add_source(atlas);
  const map = new TileMapLayer();
  map.name = 'Map';
  map.tile_set = ts;
  map.set_cell(new Vector2i(0, 0), sid, new Vector2i(0, 0));
  map.set_cell(new Vector2i(1, 0), sid, new Vector2i(1, 0));
  root.add_child(map);
  eq(map.get_cell_source_id(new Vector2i(1, 0)), sid, 'get_cell_source_id');
  eq(map.get_used_cells().length, 2, 'dos celdas usadas');
  near_vec(map.map_to_local(new Vector2i(0, 0)), 8, 8, 1e-9, 'map_to_local centra la celda');
  eq(map.local_to_map(new Vector2(20, 5)).x, 1, 'local_to_map');

  const light = new PointLight2D();
  light.name = 'Light';
  light.range = 120;
  root.add_child(light);

  const marker = new Marker2D();
  marker.name = 'Marker';
  root.add_child(marker);

  r.set_root(root);
  r.set_editor_mode(true);
  r.set_grid_visible(true);
  r.render(1 / 60);
  const stats = r.get_stats();
  ok(stats.items >= 4, 'se recolectan los items');
  eq(stats.lights, 1, 'una luz registrada');
  ok(stats.draw_calls > 0, 'se emiten llamadas de dibujo');
  r.dispose();
}

// ─────────────────────────────────────────────────────────────
// 7) resize / set_grid_size / dispose
// ─────────────────────────────────────────────────────────────
section('Configuración del renderer');
{
  const canvas = makeStubCanvas(100, 100);
  const r = new Renderer2D(canvas);
  r.resize(320, 240);
  eq(canvas.width, 320, 'resize actualiza el ancho del canvas');
  eq(canvas.height, 240, 'resize actualiza el alto del canvas');
  r.resize(160, 120, 2);
  eq(canvas.width, 320, 'resize con dpr duplica el ancho real');
  const cam = new Camera2D();
  cam.position = new Vector2(0, 0);
  r.set_camera(cam);
  r.render(0);
  near_vec(r.world_to_screen(new Vector2(0, 0)), 80, 60, 1e-6, 'dpr mantiene coordenadas CSS');
  r.set_grid_size(16);
  eq(r.get_grid_size(), 16, 'set_grid_size');
  r.set_grid_visible(false);
  eq(r.is_grid_visible(), false, 'set_grid_visible');
  r.set_editor_mode(true);
  ok(r.is_editor_mode(), 'set_editor_mode');
  r.dispose();
  ok(r.disposed, 'dispose marca el renderer');
  r.render(0); // no debe lanzar
}

// ─────────────────────────────────────────────────────────────
// Resultado
// ─────────────────────────────────────────────────────────────
if (failures > 0) {
  console.error(`\nFALLARON ${failures} de ${checks} comprobaciones`);
  process.exit(1);
}
console.log(`\nOK — ${checks} comprobaciones matemáticas de 2D superadas`);
