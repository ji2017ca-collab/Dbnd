/**
 * capture_all.mjs — Genera todas las capturas del proyecto y del juego.
 * Uso: node tools/capture_all.mjs [url_base] [carpeta_salida]
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.argv[2] || 'http://localhost:8099';
const OUT = process.argv[3] || '/home/ubuntu/godot4web/screenshots';
fs.mkdirSync(OUT, { recursive: true });
const shot = (page, name) => page.screenshot({ path: path.join(OUT, name) });
const wait = (ms) => new Promise(r => setTimeout(r, ms));

const args = ['--no-sandbox', '--disable-gpu', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'];
const errors = [];

// ── Escritorio: editor ─────────────────────────────────────
const desk = await puppeteer.launch({
  executablePath: '/usr/bin/chromium', headless: 'new', args,
  defaultViewport: { width: 1600, height: 1000 }, protocolTimeout: 120000,
});
const page = await desk.newPage();
page.on('pageerror', e => errors.push(e.message));
await page.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => document.getElementById('boot-screen')?.classList.contains('hidden'), { timeout: 60000 });
await wait(700);
await shot(page, '40_manager_all.png');

await page.evaluate(() => {
  const card = [...document.querySelectorAll('.pm-card')].find(c => c.innerText.includes('Parkour'));
  card.querySelector('[data-open]').click();
});
await wait(2000);
await page.evaluate(() => globalThis.__editor?.viewports?.renderer3d?.focus_on?.(null, 0.5, [0.12, 0.5, 1]));
await wait(700);
await shot(page, '41_editor_parkour_3d.png');

await page.evaluate(() => globalThis.__editor.scriptEditor.open('res://scripts/parkour_player.gd'));
await wait(800);
await shot(page, '42_script_parkour.png');

await page.evaluate(() => globalThis.__editor.showProjectManager());
await wait(600);
await page.evaluate(() => {
  const card = [...document.querySelectorAll('.pm-card')].find(c => c.innerText.includes('Demo 2D'));
  card?.querySelector('[data-open]')?.click();
});
await wait(1600);
await shot(page, '43_editor_demo2d.png');

await page.evaluate(() => globalThis.__editor.showProjectManager());
await wait(600);
await page.evaluate(() => {
  const card = [...document.querySelectorAll('.pm-card')].find(c => c.innerText.includes('Demo 3D'));
  card?.querySelector('[data-open]')?.click();
});
await wait(1600);
await shot(page, '44_editor_demo3d.png');
await desk.close();

// ── Escritorio: juego ─────────────────────────────────────
const game = await puppeteer.launch({
  executablePath: '/usr/bin/chromium', headless: 'new', args,
  defaultViewport: { width: 1280, height: 760 },
});
const gp = await game.newPage();
gp.on('pageerror', e => errors.push(e.message));
await gp.goto(BASE + '/parkour/index.html', { waitUntil: 'load' });
await wait(600);
await shot(gp, '45_game_menu.png');
await gp.click('#ov-btn');
for (let i = 0; i < 5; i++) {
  await wait(620);
  await gp.keyboard.down('Space');
  await wait(250);
  await gp.keyboard.up('Space');
}
await gp.evaluate(() => { document.getElementById('overlay').style.display = 'none'; });
await shot(gp, '46_game_run.png');
const state = await gp.evaluate(() => ({
  score: document.getElementById('score-value').textContent,
  dist: document.getElementById('dist').textContent,
  lives: document.getElementById('lives').textContent,
}));
// Fin de partida determinista para la captura
await gp.evaluate(() => {
  document.getElementById('overlay').style.display = '';
  window.__neon?.endGame('CHOQUE');
});
await wait(700);
await shot(gp, '47_game_over.png');
const over = await gp.evaluate(() => !document.getElementById('overlay').classList.contains('hidden'));
await game.close();

// ── Móvil ─────────────────────────────────────────────────
const mob = await puppeteer.launch({
  executablePath: '/usr/bin/chromium', headless: 'new', args,
  defaultViewport: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
});
const mp = await mob.newPage();
mp.on('pageerror', e => errors.push(e.message));
await mp.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded' });
await mp.waitForFunction(() => document.getElementById('boot-screen')?.classList.contains('hidden'), { timeout: 60000 });
await wait(600);
await shot(mp, '48_mobile_manager.png');
await mp.evaluate(() => {
  const card = [...document.querySelectorAll('.pm-card')].find(c => c.innerText.includes('Parkour'));
  card.querySelector('[data-open]').click();
});
await wait(2000);
await shot(mp, '49_mobile_editor_parkour.png');
await mp.tap('[data-mobile="scene"]');
await wait(500);
await shot(mp, '50_mobile_scene_panel.png');
await mob.close();

const mobg = await puppeteer.launch({
  executablePath: '/usr/bin/chromium', headless: 'new', args,
  defaultViewport: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
});
const mg = await mobg.newPage();
mg.on('pageerror', e => errors.push(e.message));
await mg.goto(BASE + '/parkour/index.html', { waitUntil: 'load' });
await wait(600);
await shot(mg, '51_mobile_game_menu.png');
await mg.tap('#ov-btn');
for (let i = 0; i < 4; i++) { await wait(680); await mg.tap('#btn-jump'); }
await shot(mg, '52_mobile_game_run.png');
const mobOverflow = await mg.evaluate(() => document.documentElement.scrollWidth > innerWidth);
await mobg.close();

console.log(JSON.stringify({ state, over, mobOverflow, errors }, null, 2));
