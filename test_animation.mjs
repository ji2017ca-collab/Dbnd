#!/usr/bin/env node
/**
 * test_animation.mjs — Pruebas del módulo de animación, audio y navegación.
 *
 * Ejecutar con:  node tools/test_animation.mjs
 * No requiere navegador: usa el SceneTree real con nodos Node3D/Node2D y simula
 * el tiempo llamando a __process/advance. Imprime "OK" si todo pasa.
 */
import assert from 'node:assert/strict';

import { SceneTree } from '../engine/core/scene_tree.js';
import { Node, Node2D, Node3D } from '../engine/core/node.js';
import { NodePath, Vector2, Vector3, is_equal_approx } from '../engine/core/variant.js';

import {
  Animation, LOOP_NONE, LOOP_LINEAR, LOOP_PINGPONG,
  TYPE_VALUE, TYPE_METHOD, TYPE_BEZIER, TYPE_POSITION_3D,
  INTERPOLATION_LINEAR, INTERPOLATION_NEAREST, INTERPOLATION_CUBIC,
  UPDATE_DISCRETE, UPDATE_CAPTURE,
} from '../engine/animation/animation.js';
import { AnimationPlayer, AnimationLibrary } from '../engine/animation/animation_player.js';
import {
  AnimationTree, AnimationNodeStateMachine, AnimationNodeBlendTree,
  AnimationNodeBlend2, AnimationNodeAnimation,
} from '../engine/animation/animation_tree.js';

import { AudioServer, AudioEffectReverb, AudioEffectEQ } from '../engine/audio/audio_server.js';
import {
  AudioStreamPlayer, AudioStreamPlayer2D, AudioStreamPlayer3D,
  get_stream_length,
} from '../engine/audio/audio_stream_player.js';

import {
  NavigationMesh, NavigationServer2D, NavigationServer3D, NavigationGrid,
  NavigationRegion2D, NavigationAgent2D,
} from '../engine/navigation/navigation.js';

let passed = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  passed++;
}
function approx(a, b, eps = 1e-4, msg = '') {
  assert.ok(Math.abs(a - b) <= eps, `${msg} (${a} != ${b})`);
  passed++;
}
function section(name) { console.log(`  · ${name}`); }

// Nodo de prueba con un método para pistas de método.
class Receiver extends Node3D {
  constructor() {
    super();
    this.name = 'Receiver';
    this.calls = [];
  }
  on_anim(value) { this.calls.push(value); }
}
// Registro mínimo para que callv/ClassDB no se quejen.
import { ClassDB } from '../engine/core/class_db.js';
ClassDB.register_class(Receiver, { name: 'Receiver', base: 'Node3D', properties: [], brief: 'Nodo de prueba' });

// ═══════════════════════════════════════════════════════════
// 1. ANIMATION: claves, interpolación y búsquedas
// ═══════════════════════════════════════════════════════════
section('Animation: claves e interpolación');
{
  const anim = new Animation();
  anim.length = 2.0;
  const track = anim.add_track(TYPE_VALUE);
  anim.track_set_path(track, 'Receiver:position');
  anim.track_insert_key(track, 0.0, new Vector3(0, 0, 0));
  anim.track_insert_key(track, 1.0, new Vector3(10, 0, 0));
  anim.track_insert_key(track, 2.0, new Vector3(10, 5, 0));

  ok(anim.get_track_count() === 1, 'una pista');
  ok(anim.track_get_key_count(0) === 3, 'tres claves');
  ok(anim.track_get_type(0) === TYPE_VALUE, 'tipo value');

  const v0 = anim.value_track_interpolate(0, 0);
  ok(v0 instanceof Vector3 && v0.is_zero_approx(), 'valor en t=0');
  const vMid = anim.value_track_interpolate(0, 0.5);
  approx(vMid.x, 5, 1e-6, 'interpolación lineal x');
  approx(vMid.y, 0, 1e-6, 'interpolación lineal y');
  const v15 = anim.value_track_interpolate(0, 1.5);
  approx(v15.x, 10, 1e-6, 'tramo 2 x');
  approx(v15.y, 2.5, 1e-6, 'tramo 2 y');
  const vEnd = anim.value_track_interpolate(0, 5);
  approx(vEnd.y, 5, 1e-6, 'clamp al final');

  // nearest
  anim.track_set_key_interpolation(0, 0, INTERPOLATION_NEAREST);
  const vNearest = anim.value_track_interpolate(0, 0.9);
  approx(vNearest.x, 0, 1e-6, 'nearest mantiene clave anterior');

  // cúbica: con claves 0,1,2 la tangente del primer tramo usa la clave final
  anim.track_set_key_interpolation(0, 0, INTERPOLATION_CUBIC);
  const vCubic = anim.value_track_interpolate(0, 0.5);
  ok(vCubic.x > 4 && vCubic.x < 6, `cúbica en rango (${vCubic.x})`);

  // transición (ease)
  anim.track_set_key_interpolation(0, 0, INTERPOLATION_LINEAR);
  anim.track_set_key_transition(0, 0, 2.0);
  const vEase = anim.value_track_interpolate(0, 0.5);
  approx(vEase.x, 2.5, 1e-6, 'transition=2 acelera al final');

  // búsquedas
  ok(anim.track_find_key(0, 1.0, 2) === 1, 'track_find_key exacto');
  ok(anim.track_find_key(0, 0.9, 0) === 1, 'track_find_key nearest');
  ok(anim.track_find_key(0, 0.9, 1, false, false) === 1, 'track_find_key approx');

  // modificación de tiempo y borrado
  anim.track_set_key_time(0, 2, 1.5);
  ok(anim.track_get_key_count(0) === 3, 'clave movida');
  approx(anim.track_get_key_time(0, 1), 1.0, 1e-6, 'orden tras mover');
  anim.track_remove_key_at_time(0, 1.5);
  ok(anim.track_get_key_count(0) === 2, 'clave eliminada');

  // valor de reinicio (índice -1)
  anim.track_set_key_value(0, -1, new Vector3(1, 2, 3));
  ok(anim.track_has_reset_value(0), 'pista con reset');
  const reset = anim.track_get_reset_value(0);
  approx(reset.y, 2, 1e-6, 'valor de reinicio');

  // bezier
  const bt = anim.add_track(TYPE_BEZIER);
  anim.track_set_path(bt, 'Receiver:custom');
  anim.bezier_track_insert_key(bt, 0, 0, new Vector2(), new Vector2(0.2, 0));
  anim.bezier_track_insert_key(bt, 1, 10, new Vector2(-0.2, 0), new Vector2());
  const bMid = anim.bezier_track_interpolate(bt, 0.5);
  approx(bMid, 5, 1e-2, 'bezier lineal en el punto medio');

  // optimize elimina claves repetidas en pistas discretas
  const disc = anim.add_track(TYPE_VALUE);
  anim.track_set_path(disc, 'Receiver:visible');
  anim.value_track_set_update_mode(disc, UPDATE_DISCRETE);
  anim.track_insert_key(disc, 0, true);
  anim.track_insert_key(disc, 1, true);
  anim.track_insert_key(disc, 2, false);
  const removed = anim.optimize();
  ok(removed >= 1, 'optimize elimina claves redundantes');
  ok(anim.track_get_key_count(disc) === 2, 'quedan 2 claves discretas');

  // duplicado profundo
  const copy = anim.duplicate();
  ok(copy.get_track_count() === anim.get_track_count(), 'duplicado con pistas');
  copy.track_set_path(0, 'Receiver:rotation');
  ok(anim.track_get_path(0).path === 'Receiver:position', 'duplicado independiente');
}

// ═══════════════════════════════════════════════════════════
// 2. ANIMATION PLAYER
// ═══════════════════════════════════════════════════════════
section('AnimationPlayer: reproducción sobre nodos');
const tree = new SceneTree();
const scene = new Node3D();
scene.name = 'Scene';
tree.root.add_child(scene);

const receiver = new Receiver();
scene.add_child(receiver);
const player = new AnimationPlayer();
player.name = 'Player';
scene.add_child(player);

function make_move_anim(length = 1.0, to = new Vector3(10, 0, 0)) {
  const a = new Animation();
  a.length = length;
  const t = a.add_track(TYPE_POSITION_3D);
  a.track_set_path(t, 'Receiver:position');
  a.track_insert_key(t, 0, new Vector3(0, 0, 0));
  a.track_insert_key(t, length, to);
  return a;
}

{
  const anim = make_move_anim();
  const lib = player.get_animation_library('');
  lib.add_animation('move', anim);
  ok(player.has_animation('move'), 'animación registrada');
  ok(player.get_animation_list().includes('move'), 'lista de animaciones');

  player.play('move');
  ok(player.is_playing(), 'reproduciendo');
  ok(player.current_animation === 'move', 'animación actual');

  player.__process(0.25);
  approx(player.get_current_animation_position(), 0.25, 1e-6, 'posición del reproductor');
  approx(receiver.position.x, 2.5, 1e-4, 'propiedad aplicada');

  player.__process(0.25);
  approx(receiver.position.x, 5, 1e-4, 'segundo cuarto');

  // seek no dispara métodos pero actualiza valores
  player.seek(0.75, true);
  approx(receiver.position.x, 7.5, 1e-4, 'seek actualiza valores');

  player.seek(0, true);
  approx(receiver.position.x, 0, 1e-4, 'seek a 0');

  // reproducción hasta el final -> señal finished
  let finishedName = null;
  player.connect('animation_finished', { object: { callv: (m, args) => { finishedName = args[0]; } }, method: 'x' });
  player.play('move');
  for (let i = 0; i < 10; i++) player.__process(0.1);
  ok(!player.is_playing(), 'terminó la reproducción');
  ok(finishedName === 'move', 'señal animation_finished');
  approx(receiver.position.x, 10, 1e-4, 'valor final');

  // play_backwards
  player.play_backwards('move');
  approx(player.get_current_animation_position(), 1.0, 1e-6, 'empieza al final');
  player.__process(0.5);
  approx(receiver.position.x, 5, 1e-3, 'hacia atrás');
  player.stop();
  approx(player.get_current_animation_position(), 0, 1e-6, 'stop reinicia');
}

// bucle lineal y pingpong
{
  const loopAnim = make_move_anim(1.0);
  loopAnim.loop_mode = LOOP_LINEAR;
  player.get_animation_library('').add_animation('loop', loopAnim);
  player.play('loop');
  player.__process(0.75);
  player.__process(0.5); // cruza el final
  approx(player.get_current_animation_position(), 0.25, 1e-4, 'bucle lineal posición');
  ok(player.is_playing(), 'el bucle no termina');

  const ping = make_move_anim(1.0);
  ping.loop_mode = LOOP_PINGPONG;
  player.get_animation_library('').add_animation('ping', ping);
  player.play('ping');
  player.__process(0.75);
  player.__process(0.5);
  approx(player.get_current_animation_position(), 0.75, 1e-4, 'pingpong refleja');
  player.stop();
}

// mezcla entre dos animaciones
{
  const a1 = make_move_anim(1.0, new Vector3(10, 0, 0));
  const a2 = make_move_anim(1.0, new Vector3(0, 10, 0));
  player.get_animation_library('').add_animation('blend_a', a1);
  player.get_animation_library('').add_animation('blend_b', a2);
  player.playback_default_blend_time = 0;
  player.play('blend_a');
  player.__process(0.5);
  approx(receiver.position.x, 5, 1e-3, 'antes de mezclar');
  player.play('blend_b', 0.5);
  player.__process(0.25); // mitad de la mezcla
  ok(receiver.position.x > 0.5 && receiver.position.x < 5, `mezcla x intermedia (${receiver.position.x})`);
  ok(receiver.position.y > 0.5 && receiver.position.y < 5, `mezcla y intermedia (${receiver.position.y})`);
  player.__process(0.5);
  approx(receiver.position.y, 7.5, 1e-3, 'mezcla completada');
  player.stop();
}

// cola y método
{
  const a = make_move_anim(0.2);
  const b = make_move_anim(0.2, new Vector3(0, 0, 5));
  player.get_animation_library('').add_animation('q1', a);
  player.get_animation_library('').add_animation('q2', b);
  player.play('q1');
  player.queue('q2');
  ok(player.get_queue().length === 1, 'cola con una animación');
  player.__process(0.25);
  ok(player.current_animation === 'q2', 'pasa a la animación en cola');
  player.stop();
  player.clear_queue();

  const m = new Animation();
  m.length = 0.5;
  const mt = m.add_track(TYPE_METHOD);
  m.track_set_path(mt, 'Receiver:on_anim');
  m.track_insert_key(mt, 0.1, [42]);
  m.track_insert_key(mt, 0.3, [43]);
  player.get_animation_library('').add_animation('method', m);
  receiver.calls.length = 0;
  player.play('method');
  player.__process(0.05);
  ok(receiver.calls.length === 0, 'método aún no disparado');
  player.__process(0.1);
  ok(receiver.calls.includes(42), 'método disparado al cruzar la clave');
  player.__process(0.2);
  ok(receiver.calls.includes(43), 'segundo método disparado');
  player.stop();
}

// RESET al entrar: animación RESET y valores de reinicio
{
  const resetAnim = new Animation();
  resetAnim.length = 1;
  const rt = resetAnim.add_track(TYPE_POSITION_3D);
  resetAnim.track_set_path(rt, 'Receiver:position');
  resetAnim.track_insert_key(rt, 0, new Vector3(0, 0, 0));
  player.get_animation_library('').add_animation('RESET', resetAnim);

  receiver.position = new Vector3(5, 5, 5);
  player.apply_reset();
  approx(receiver.position.x, 0, 1e-6, 'RESET aplicado');

  // Valores de reinicio declarados en pistas
  const a = make_move_anim();
  a.track_set_reset_value(0, new Vector3(1, 1, 1));
  player.get_animation_library('').add_animation('with_reset', a);
  player.play('with_reset');
  receiver.position = new Vector3(9, 9, 9);
  player.apply_reset();
  approx(receiver.position.x, 1, 1e-6, 'valor reset de pista');
  player.stop();
}

// bibliotecas
{
  const lib = new AnimationLibrary();
  lib.add_animation('walk', make_move_anim());
  ok(player.add_animation_library('Characters', lib) === 0, 'añadir biblioteca');
  ok(player.has_animation('Characters/walk'), 'animación en biblioteca');
  ok(player.get_animation('Characters/walk') !== null, 'get_animation con biblioteca');
  ok(player.get_animation_library_list().includes('Characters'), 'lista de bibliotecas');
  ok(player.remove_animation_library('Characters') === 0, 'eliminar biblioteca');
}

// ═══════════════════════════════════════════════════════════
// 3. MÁQUINA DE ESTADOS Y ÁRBOL DE ANIMACIÓN
// ═══════════════════════════════════════════════════════════
section('AnimationTree: máquina de estados');
{
  const idle = new Animation();
  idle.length = 1;
  idle.loop_mode = LOOP_LINEAR;
  const it = idle.add_track(TYPE_VALUE);
  idle.track_set_path(it, 'Receiver:position');
  idle.track_insert_key(it, 0, new Vector3(0, 0, 0));

  const walk = make_move_anim(1.0, new Vector3(10, 0, 0));
  walk.loop_mode = LOOP_LINEAR;
  player.get_animation_library('').add_animation('idle', idle);
  player.get_animation_library('').add_animation('walk', walk);

  const sm = new AnimationNodeStateMachine();
  const nIdle = new AnimationNodeAnimation(); nIdle.animation = 'idle';
  const nWalk = new AnimationNodeAnimation(); nWalk.animation = 'walk';
  sm.add_node('idle', nIdle);
  sm.add_node('walk', nWalk);
  ok(sm.has_node('idle') && sm.has_node('walk'), 'estados añadidos');
  sm.add_transition('idle', 'walk', { xfade_time: 0.2 });
  sm.add_transition('walk', 'idle', { xfade_time: 0.2 });
  ok(sm.has_transition('idle', 'walk'), 'transición creada');
  ok(sm.__find_path('idle', 'walk').length === 2, 'camino BFS');

  const at = new AnimationTree();
  at.name = 'Tree';
  scene.add_child(at);
  at.anim_player = new NodePath('../Player');
  at.tree_root = sm;

  const playback = sm.get_playback();
  playback.start('idle');
  ok(playback.is_playing(), 'playback iniciado');
  ok(playback.get_current_node() === 'idle', 'estado inicial');

  playback.travel('walk');
  ok(playback.get_current_node() === 'idle', 'transición en curso');

  at.advance(0.1);
  ok(playback.get_current_node() === 'idle', 'sigue en idle durante el xfade');
  at.advance(0.15);
  ok(playback.get_current_node() === 'walk', 'llega a walk tras el xfade');
  ok(playback.get_current_play_position() >= 0, 'posición del estado');

  at.advance(0.5);
  ok(player.current_animation === 'walk', 'el reproductor sigue el estado');
  ok(receiver.position.x > 0, 'valores aplicados por el árbol');

  playback.travel('idle');
  at.advance(0.5);
  ok(playback.get_current_node() === 'idle', 'vuelve a idle');
  playback.stop();
  ok(!playback.is_playing(), 'playback detenido');
  at.active = false;
}

section('AnimationTree: BlendTree');
{
  const bt = new AnimationNodeBlendTree();
  const a = new AnimationNodeAnimation(); a.animation = 'blend_a';
  const b = new AnimationNodeAnimation(); b.animation = 'blend_b';
  const blend = new AnimationNodeBlend2();
  blend.blend_amount = 0.5;
  bt.add_node('a', a);
  bt.add_node('b', b);
  bt.add_node('blend', blend);
  ok(bt.connect_nodes('a', 0, 'blend', 0), 'conectar entrada 0');
  ok(bt.connect_nodes('b', 0, 'blend', 1), 'conectar entrada 1');
  ok(bt.connect_nodes('blend', 0, 'output', 0), 'conectar salida');
  ok(bt.get_node_list().includes('output'), 'nodo output presente');

  const layers = bt.__evaluate(null);
  ok(layers.length === 2, 'dos capas en la mezcla');
  approx(layers[0].weight, 0.5, 1e-6, 'peso capa 0');
  approx(layers[1].weight, 0.5, 1e-6, 'peso capa 1');

  const at2 = new AnimationTree();
  at2.name = 'Tree2';
  scene.add_child(at2);
  at2.anim_player = new NodePath('../Player');
  at2.tree_root = bt;
  at2.advance(0.1);
  ok(player.current_animation === 'blend_a' || player.current_animation === 'blend_b', 'árbol aplica mezcla');
  at2.active = false;
}

// ═══════════════════════════════════════════════════════════
// 4. NAVEGACIÓN
// ═══════════════════════════════════════════════════════════
section('NavigationMesh: horneado');
{
  const mesh = new NavigationMesh();
  // Dos triángulos: uno horizontal (caminable) y otro vertical (descartado).
  const tris = [
    new Vector3(0, 0, 0), new Vector3(10, 0, 0), new Vector3(0, 0, 10),
    new Vector3(0, 0, 0), new Vector3(0, 10, 0), new Vector3(0, 0, 10),
  ];
  const added = mesh.create_from_mesh({ get_faces: () => tris });
  ok(added === 1, `solo el triángulo horizontal es caminable (${added})`);
  ok(mesh.get_polygon_count() === 1, 'un polígono');
  ok(mesh.get_vertices().length === 3, 'tres vértices');

  const gridMesh = new NavigationMesh();
  const quads = gridMesh.bake_from_grid(4, 3, 1, () => true, new Vector2(0, 0), 2);
  ok(quads === 1, 'la rejilla completa se fusiona en un rectángulo');
  ok(gridMesh.get_polygon_count() === 1, 'polígono de rejilla');
  ok(gridMesh.get_vertices()[0] instanceof Vector2, 'vértices 2D');
}

section('NavigationServer3D: camino con funnel');
{
  const map = NavigationServer3D.map_create();
  const mesh = new NavigationMesh();
  // Forma de L: pasillo horizontal (10x2) + pasillo vertical (2x10).
  mesh.bake_from_grid(10, 10, 1, (x, y) => (y < 2 || x < 2), new Vector2(0, 0), 3);
  ok(mesh.get_polygon_count() >= 2, `malla en L con ${mesh.get_polygon_count()} polígonos`);

  const region = NavigationServer3D.region_create();
  NavigationServer3D.region_set_map(region, map);
  NavigationServer3D.region_set_navigation_polygon(region, mesh);

  const path = NavigationServer3D.map_get_path(map, new Vector3(9, 0, 1), new Vector3(1, 0, 9));
  ok(path.length >= 3, `camino con esquinas (${path.length} puntos)`);
  ok(path[0].distance_to(new Vector3(9, 0, 1)) < 1e-3, 'empieza en el origen');
  ok(path[path.length - 1].distance_to(new Vector3(1, 0, 9)) < 1e-3, 'termina en el destino');
  // El camino debe pasar cerca de la esquina interior (2, 2).
  const nearCorner = path.some(p => p.distance_to(new Vector3(2, 0, 2)) < 2.5);
  ok(nearCorner, 'el camino rodea la esquina de la L');

  const closest = NavigationServer3D.map_get_closest_point(map, new Vector3(9, 0, 5));
  ok(closest.distance_to(new Vector3(9, 0, 1.5)) < 2.0, `punto más cercano de la malla (${closest})`);

  // Región deshabilitada: sin camino útil
  NavigationServer3D.region_set_enabled(region, false);
  NavigationServer3D.map_force_update(map);
  const noPath = NavigationServer3D.map_get_path(map, new Vector3(9, 0, 1), new Vector3(1, 0, 9));
  ok(noPath.length === 2, 'sin región devuelve línea directa');
  NavigationServer3D.region_set_enabled(region, true);
  NavigationServer3D.region_free(region);
  NavigationServer3D.free_map(map);
}

section('NavigationServer2D y nodos de región/agente');
{
  const poly = new NavigationMesh();
  poly.set_vertices([
    new Vector2(0, 0), new Vector2(10, 0), new Vector2(10, 10), new Vector2(0, 10),
  ]);
  poly.add_polygon([0, 1, 2, 3]);

  const region = new NavigationRegion2D();
  region.name = 'Region';
  region.navigation_polygon = poly;
  scene.add_child(region);
  region.set_navigation_polygon(poly);
  ok(region.get_region_rid() > 0, 'región registrada');
  ok(NavigationServer2D.map_get_regions(region.get_navigation_map()).length >= 1, 'región en el mapa');

  const path = NavigationServer2D.map_get_path(region.get_navigation_map(), new Vector2(1, 1), new Vector2(9, 9));
  ok(path.length >= 2, 'camino 2D');
  ok(path[0].distance_to(new Vector2(1, 1)) < 1e-3, 'origen 2D');
  ok(path[path.length - 1].distance_to(new Vector2(9, 9)) < 1e-3, 'destino 2D');

  const agent = new NavigationAgent2D();
  agent.name = 'Agent';
  agent.position = new Vector2(1, 1);
  agent.target_desired_distance = 0.5;
  scene.add_child(agent);
  agent.set_target_position(new Vector2(9, 9));
  const next = agent.get_next_path_position();
  ok(next instanceof Vector2, 'siguiente posición del agente');
  ok(!agent.is_navigation_finished(), 'el agente aún no ha llegado');
  ok(agent.get_path_length() > 0, 'longitud del camino del agente');
  ok(agent.get_current_navigation_path().length >= 2, 'camino del agente');
  agent.position = new Vector2(9, 9);
  ok(agent.is_target_reached(), 'objetivo alcanzado');

  scene.remove_child(region);
  scene.remove_child(agent);
}

section('NavigationGrid: A* sobre rejilla');
{
  const grid = new NavigationGrid(10, 10, 1, new Vector2());
  grid.fill_rect(0, 0, 10, 10, true);
  grid.fill_rect(4, 0, 2, 8, false); // muro con paso al final
  const path = grid.find_path(new Vector2(1.5, 1.5), new Vector2(8.5, 1.5));
  ok(path.length >= 3, `la rejilla rodea el muro (${path.length} puntos)`);
  ok(path[0].distance_to(new Vector2(1.5, 1.5)) < 1e-6, 'inicio de rejilla');
  ok(path[path.length - 1].distance_to(new Vector2(8.5, 1.5)) < 1e-6, 'fin de rejilla');
  ok(path.some(p => p.y > 8), 'pasa por el hueco inferior');

  const map = NavigationServer2D.map_create();
  NavigationServer2D.map_set_navigation_grid(map, grid);
  const serverPath = NavigationServer2D.map_get_path(map, new Vector2(1.5, 1.5), new Vector2(8.5, 1.5));
  ok(serverPath.length >= 3, 'camino por rejilla a través del servidor');
  NavigationServer2D.free_map(map);
}

// ═══════════════════════════════════════════════════════════
// 5. AUDIO
// ═══════════════════════════════════════════════════════════
section('AudioServer: buses y efectos');
{
  ok(AudioServer.get_bus_count() >= 1, 'bus Master');
  ok(AudioServer.get_bus_name(0) === 'Master', 'nombre del bus 0');
  const music = AudioServer.add_bus();
  AudioServer.set_bus_name(music, 'Music');
  ok(AudioServer.get_bus_index('Music') === music, 'índice del bus Music');
  AudioServer.set_bus_volume_db(music, -6);
  approx(AudioServer.get_bus_volume_db(music), -6, 1e-6, 'volumen del bus');
  AudioServer.set_bus_mute(music, true);
  ok(AudioServer.is_bus_mute(music), 'bus silenciado');
  AudioServer.set_bus_mute(music, false);
  AudioServer.set_bus_send(music, 'Master');
  ok(AudioServer.get_bus_send(music) === 'Master', 'envío del bus');
  AudioServer.set_bus_solo(music, true);
  ok(AudioServer.is_bus_solo(music), 'solo del bus');
  AudioServer.set_bus_solo(music, false);

  const reverb = new AudioEffectReverb();
  reverb.wet = 0.5;
  ok(AudioServer.add_bus_effect(music, reverb) === 0, 'efecto añadido');
  ok(AudioServer.get_bus_effect_count(music) === 1, 'un efecto');
  const eq = new AudioEffectEQ();
  eq.set_band_gain_db(3, 4.5);
  AudioServer.add_bus_effect(music, eq);
  ok(AudioServer.get_bus_effect_count(music) === 2, 'dos efectos');
  approx(eq.get_band_gain_db(3), 4.5, 1e-6, 'ganancia de banda');
  AudioServer.remove_bus_effect(music, 1);
  ok(AudioServer.get_bus_effect_count(music) === 1, 'efecto eliminado');

  const layout = AudioServer.generate_bus_layout();
  ok(Array.isArray(layout.buses) && layout.buses.length >= 2, 'layout serializable');
  ok(layout.buses.some(b => b.name === 'Music'), 'layout conserva el nombre');

  AudioServer.set_master_volume_db(-3);
  approx(AudioServer.get_master_volume_db(), -3, 1e-6, 'volumen maestro');
  AudioServer.set_master_volume_db(0);
  AudioServer.set_pause(true);
  ok(AudioServer.is_paused(), 'audio pausado');
  AudioServer.set_pause(false);
  ok(!AudioServer.is_paused(), 'audio reanudado');
  ok(AudioServer.get_driver_name() === 'Dummy', 'sin WebAudio en Node');
  ok(AudioServer.remove_bus(music), 'bus eliminado');
  ok(AudioServer.get_bus_index('Music') === -1, 'bus ya no existe');
}

section('AudioStreamPlayer: reproducción simulada');
{
  const stream = { __length: 0.5, loop: false };
  ok(get_stream_length(stream) === 0.5, 'longitud del stream');

  const p = new AudioStreamPlayer();
  p.name = 'Sfx';
  scene.add_child(p);
  p.stream = stream;
  let finished = 0;
  p.connect('finished', { object: { callv: () => { finished++; } }, method: 'x' });

  p.play();
  ok(p.is_playing(), 'reproduciendo');
  p.__process(0.2);
  approx(p.get_playback_position(), 0.2, 1e-6, 'posición de reproducción');
  p.seek(0.4);
  approx(p.get_playback_position(), 0.4, 1e-6, 'seek');
  p.__process(0.2);
  ok(!p.is_playing(), 'terminó');
  ok(finished === 1, 'señal finished');
  ok(p.has_stream_played(), 'ha reproducido');

  // pitch acelera el reloj
  p.play();
  p.pitch_scale = 2;
  p.__process(0.1);
  approx(p.get_playback_position(), 0.2, 1e-6, 'pitch afecta a la posición');
  p.stop();
  ok(!p.is_playing(), 'stop');
  scene.remove_child(p);
}

section('AudioStreamPlayer2D/3D: atenuación y paneo');
{
  const p2 = new AudioStreamPlayer2D();
  p2.name = 'P2';
  p2.position = new Vector2(500, 0);
  p2.max_distance = 1000;
  p2.attenuation = 1;
  scene.add_child(p2);
  p2.stream = { __length: 5 };
  const sp = p2.__compute_spatial(null);
  ok(sp.pan > 0, `paneo a la derecha (${sp.pan})`);
  ok(sp.volume_db < 0, `atenuado por distancia (${sp.volume_db})`);
  p2.position = new Vector2(0, 0);
  const sp0 = p2.__compute_spatial(null);
  approx(sp0.pan, 0, 1e-6, 'centro sin paneo');
  approx(sp0.volume_db, 0, 1e-6, 'sin atenuación en el origen');
  scene.remove_child(p2);

  const p3 = new AudioStreamPlayer3D();
  p3.name = 'P3';
  p3.position = new Vector3(100, 0, 0);
  p3.unit_size = 10;
  p3.max_distance = 200;
  scene.add_child(p3);
  const g1 = p3.__attenuation_gain(100);
  ok(g1 > 0 && g1 < 1, `atenuación inversa (${g1})`);
  approx(p3.__attenuation_gain(5), 1, 1e-6, 'dentro de unit_size');
  approx(p3.__attenuation_gain(500), 0, 1e-6, 'más allá de max_distance');
  p3.attenuation_model = 1; // inversa al cuadrado
  ok(p3.__attenuation_gain(100) < g1, 'inversa cuadrada atenúa más');
  p3.attenuation_model = 3; // deshabilitada
  approx(p3.__attenuation_gain(100), 1, 1e-6, 'atenuación deshabilitada');
  scene.remove_child(p3);
}

// ═══════════════════════════════════════════════════════════
// 6. INTEGRACIÓN CON EL BUCLE DEL ÁRBOL
// ═══════════════════════════════════════════════════════════
section('Integración con SceneTree.process');
{
  const a = make_move_anim(1.0, new Vector3(4, 0, 0));
  player.get_animation_library('').add_animation('integ', a);
  player.play('integ');
  tree.process(1 / 60);
  ok(player.get_current_animation_position() > 0, 'el bucle avanza el reproductor');
  ok(receiver.position.x > 0, 'el bucle aplica valores');
  player.stop();
}

// Cierre: limpiar recursos de navegación
NavigationServer3D.region_free;
console.log(`\nOK — ${passed} comprobaciones superadas`);
