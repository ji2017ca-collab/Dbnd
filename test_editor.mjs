/**
 * test_editor.mjs — Prueba end-to-end del editor con Chromium headless.
 * Uso: node tools/test_editor.mjs [url] [carpeta_salida]
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const URL = process.argv[2] || 'http://localhost:8099/index.html';
const OUT = process.argv[3] || '/home/ubuntu/godot4web/screenshots';
fs.mkdirSync(OUT, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/chromium',
  headless: 'new',
  args: ['--no-sandbox', '--disable-gpu', '--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1600,1000'],
  defaultViewport: { width: 1600, height: 1000 },
  protocolTimeout: 120000,
});
const page = await browser.newPage();
const logs = [];
page.on('console', (m) => {
  if (['error', 'warning'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
await new Promise(r => setTimeout(r, 2500));
await page.waitForFunction(() => document.getElementById('boot-screen')?.classList.contains('hidden'), { timeout: 60000 });
await new Promise(r => setTimeout(r, 500));
await page.screenshot({ path: path.join(OUT, '01_project_manager.png') });

// Abrir el primer proyecto de la lista
const opened = await page.evaluate(() => {
  const btn = document.querySelector('.pm-card [data-open]');
  if (!btn) return false;
  setTimeout(() => btn.click(), 0);
  return true;
});
if (!opened) console.log('No se encontró ningún proyecto para abrir');
await page.waitForFunction(() => !document.getElementById('editor')?.classList.contains('hidden'), { timeout: 20000 }).catch(() => {});
await new Promise(r => setTimeout(r, 1200));

const state = await page.evaluate(() => {
  const ed = globalThis.__editor;
  return {
    hasEditor: !!ed,
    project: ed?.project?.name,
    scene: ed?.currentScenePath,
    mode: ed?.mode,
    nodes: ed?.sceneRoot ? (function count(n) { let c = 1; for (const ch of n.get_children()) c += count(ch); return c; })(ed.sceneRoot) : 0,
    classes: globalThis.ClassDB?.get_class_list?.().length,
    treeHtml: document.getElementById('scene-tree')?.innerText?.slice(0, 400),
    inspectorHtml: document.getElementById('inspector-scroll')?.innerText?.slice(0, 300),
    fileRows: document.querySelectorAll('.file-row').length,
    renderers: { r3: !!ed?.viewports?.renderer3d, r2: !!ed?.viewports?.renderer2d },
  };
});
console.log('ESTADO:', JSON.stringify(state, null, 2));
await page.screenshot({ path: path.join(OUT, '02_editor_3d.png') });

// Vista 2D
await page.evaluate(() => globalThis.__editor?.setScreen('2d'));
await new Promise(r => setTimeout(r, 800));
await page.screenshot({ path: path.join(OUT, '03_editor_2d.png') });

// Editor de script: abrir el primer .gd
const scriptOpened = await page.evaluate(() => {
  const ed = globalThis.__editor;
  const file = ed?.fs?.list_recursive('').find(e => !e.dir && e.path.endsWith('.gd'));
  if (!file) return null;
  ed.scriptEditor.open(file.path);
  return file.path;
});
await new Promise(r => setTimeout(r, 800));
console.log('SCRIPT:', scriptOpened, await page.evaluate(() => document.getElementById('code-errors')?.innerText));
await page.screenshot({ path: path.join(OUT, '04_script_editor.png') });

// Ejecutar el proyecto
await page.evaluate(() => globalThis.__editor?.play(false));
await new Promise(r => setTimeout(r, 2500));
const game = await page.evaluate(() => ({
  playing: globalThis.__editor?.playing,
  nodes: globalThis.__tree?.get_node_count?.(),
  stats: document.getElementById('game-stats')?.textContent,
  badge: document.getElementById('game-badge')?.textContent,
}));
console.log('JUEGO:', JSON.stringify(game));
await page.screenshot({ path: path.join(OUT, '05_game.png') });

// Volver y abrir otro proyecto (2D)
await page.evaluate(() => { globalThis.__editor?.stop(); globalThis.__editor?.showProjectManager(); });
await new Promise(r => setTimeout(r, 400));
const opened2d = await page.evaluate(() => {
  const cards = document.querySelectorAll('.pm-card [data-open]');
  if (cards[1]) { cards[1].click(); return true; }
  return false;
});
if (opened2d) {
  await new Promise(r => setTimeout(r, 1500));
  await page.screenshot({ path: path.join(OUT, '06_editor_demo2d.png') });
}

const errors = logs.filter(l => !/No se pudo cargar|Failed to fetch dynamically imported module/.test(l));
console.log('--- CONSOLA (sin módulos pendientes) ---');
console.log(errors.slice(0, 40).join('\n') || '(sin errores)');
console.log('--- MÓDULOS PENDIENTES ---');
console.log(logs.filter(l => /No se pudo cargar/.test(l)).length + ' avisos');
await browser.close();
