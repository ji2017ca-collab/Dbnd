/**
 * main.js — Punto de entrada del motor y del editor.
 * Carga los módulos, inicializa el árbol de escena y arranca el editor.
 */
import { SceneTree } from './core/scene_tree.js';
import { Input } from './core/input.js';
import { Engine, Time, ProjectSettings } from './core/engine.js';
import { print as gd_print, push_error } from './core/object.js';
import { Vector2, Color, Variant } from './core/variant.js';
import { Editor } from './editor/editor.js';

const boot = document.getElementById('boot-screen');
const bootBar = document.getElementById('boot-progress');
const bootStatus = document.getElementById('boot-status');
const bootErrors = document.getElementById('boot-errors');

const loadErrors = [];
function progress(pct, text) {
  if (bootBar) bootBar.style.width = pct + '%';
  if (bootStatus && text) bootStatus.textContent = text;
}

function recordError(label, err) {
  const msg = `${label}: ${err?.message || err}`;
  loadErrors.push(msg);
  console.error(msg, err);
  if (bootErrors) bootErrors.textContent = loadErrors.slice(-6).join('\n');
}

// ── Registro de módulos opcionales ─────────────────────────
// Se cargan en orden de dependencia; si un módulo falla, el editor sigue
// arrancando y muestra el error en la consola.
const MODULES = [
  { name: 'Física: formas', files: ['./physics/shapes.js'] },
  { name: 'Recursos', files: [
    './resources/image.js', './resources/texture.js', './resources/font.js',
    './resources/audio_stream.js', './resources/mesh.js', './resources/material.js',
    './resources/environment.js', './resources/curve.js', './resources/theme.js',
    './resources/packed_scene.js', './resources/tscn.js', './resources/resource_loader.js',
    './resources/resource_saver.js', './resources/config_file.js',
  ] },
  { name: 'Nodos 3D', files: ['./scene/nodes3d.js'] },
  { name: 'Nodos 2D', files: ['./scene/nodes2d.js'] },
  { name: 'Física: nodos', files: ['./scene/physics_nodes2d.js', './scene/physics_nodes3d.js'] },
  { name: 'Física: mundos', files: ['./physics/physics2d.js', './physics/physics3d.js'] },
  { name: 'UI: tema', files: ['./control/theme.js'] },
  { name: 'UI: Control', files: ['./control/control.js'] },
  { name: 'UI: contenedores', files: ['./control/containers.js'] },
  { name: 'UI: widgets', files: ['./control/widgets.js'] },
  { name: 'UI: gestor', files: ['./control/ui_manager.js'] },
  { name: 'Animación', files: ['./animation/animation.js', './animation/animation_player.js', './animation/animation_tree.js'] },
  { name: 'Audio', files: ['./audio/audio_server.js', './audio/audio_stream_player.js'] },
  { name: 'Navegación', files: ['./navigation/navigation.js'] },
  { name: 'Render 3D', files: ['./render/renderer3d.js'] },
  { name: 'Render 2D', files: ['./render/renderer2d.js'] },
  { name: 'GDScript', files: ['./script/gdscript_lexer.js', './script/gdscript_ast.js', './script/gdscript_parser.js', './script/gdscript_builtins.js', './script/gdscript_interpreter.js', './script/gdscript.js'] },
];

async function loadModules() {
  let done = 0;
  for (const group of MODULES) {
    progress(6 + (done / MODULES.length) * 58, `Cargando ${group.name}…`);
    for (const file of group.files) {
      try {
        await import(file);
      } catch (err) {
        // Un archivo ausente no debe impedir el arranque del resto del motor.
        recordError(`No se pudo cargar ${file}`, err);
      }
    }
    done++;
    await new Promise(r => setTimeout(r, 0));
  }
}

async function installGlobals(tree) {
  globalThis.__tree = tree;
  globalThis.__editor_mode = true;
  globalThis.__gd_print = (text) => {
    if (globalThis.__editor?.output) globalThis.__editor.output.info(text);
    else console.log(text);
  };
  globalThis.__gd_error = (text) => {
    if (globalThis.__editor?.output) globalThis.__editor.output.error(text);
    else console.error(text);
  };
  globalThis.__gd_warning = (text) => {
    if (globalThis.__editor?.output) globalThis.__editor.output.warn(text);
    else console.warn(text);
  };
  globalThis.__editor_report_error = (err, node) => {
    if (globalThis.__editor?.output) globalThis.__editor.output.error(err?.message || String(err), err?.stack, node?.name);
    else console.error(err);
  };
  globalThis.Input = Input;
  globalThis.Engine = Engine;
  globalThis.Time = Time;
  globalThis.ProjectSettings = ProjectSettings;
  globalThis.Vector2 = Vector2;
  const variant = await import('./core/variant.js');
  globalThis.Vector3 = variant.Vector3;
  globalThis.Color = Color;
  globalThis.print = gd_print;
  globalThis.push_error = push_error;
  const st = await import('./core/scene_tree.js');
  globalThis.Tween = st.Tween;
}

async function bootEngine() {
  progress(3, 'Inicializando núcleo…');
  const tree = new SceneTree();
  await installGlobals(tree);

  await loadModules();

  progress(70, 'Preparando el editor…');
  let editor;
  try {
    editor = new Editor(tree);
    globalThis.__editor = editor;
  } catch (err) {
    recordError('Error creando el editor', err);
    progress(100, 'Error fatal al iniciar el editor');
    if (bootStatus) bootStatus.style.color = '#ff8a8a';
    throw err;
  }

  progress(88, 'Cargando proyectos…');
  try {
    await editor.init();
  } catch (err) {
    recordError('Error inicializando el editor', err);
  }

  progress(100, 'Listo');
  setTimeout(() => {
    if (boot) boot.classList.add('hidden');
    if (editor && editor.hasProject()) editor.showEditor();
    else editor.showProjectManager();
  }, 220);

  // ── Bucle principal ──────────────────────────────────────
  let last = performance.now();
  let acc = 0, frames = 0, fpsTime = 0, fps = 60;
  function frame(now) {
    requestAnimationFrame(frame);
    let dt = (now - last) / 1000;
    last = now;
    if (dt > 0.25) dt = 0.25;
    if (dt < 0) dt = 0;
    try {
      editor.update(dt);
    } catch (err) {
      console.error(err);
      if (!editor.__lastLoopError || now - editor.__lastLoopError > 1000) {
        editor.__lastLoopError = now;
        editor.output?.error(err.message, err.stack);
      }
    }
    Input.__end_frame();
    frames++; fpsTime += dt;
    if (fpsTime >= 0.5) {
      fps = frames / fpsTime;
      frames = 0; fpsTime = 0;
      const el = document.getElementById('status-fps');
      if (el) el.textContent = Math.round(fps) + ' FPS';
    }
  }
  requestAnimationFrame(frame);
}

window.addEventListener('error', (ev) => {
  if (ev.error) recordError('Error no controlado', ev.error);
});
window.addEventListener('unhandledrejection', (ev) => {
  recordError('Promesa rechazada', ev.reason);
});

bootEngine().catch(err => {
  console.error(err);
  if (bootStatus) { bootStatus.textContent = 'No se pudo iniciar: ' + err.message; bootStatus.style.color = '#ff8a8a'; }
});
