/**
 * test_parkour.mjs — Prueba del juego Neon Parkour 2.5D.
 * Verifica arranque, salto, puntuación, vidas, fin de partida y controles táctiles.
 * Uso: node tools/test_parkour.mjs [url_base]
 */
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] || 'http://localhost:8099';
const URL = BASE + '/parkour/index.html';
const args = ['--no-sandbox', '--disable-gpu', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'];
const wait = (ms) => new Promise(r => setTimeout(r, ms));
const results = {};
const errors = [];

async function desktop() {
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/chromium', headless: 'new', args,
    defaultViewport: { width: 1280, height: 760 },
  });
  const page = await browser.newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(URL, { waitUntil: 'load' });
  await wait(500);
  const menu = await page.evaluate(() => ({
    overlay: !document.getElementById('overlay').classList.contains('hidden'),
    title: document.getElementById('ov-title').textContent,
  }));
  await page.click('#ov-btn');
  await wait(900);
  for (let i = 0; i < 5; i++) {
    await page.keyboard.down('Space');
    await wait(240);
    await page.keyboard.up('Space');
    await wait(500);
  }
  const running = await page.evaluate(() => ({
    state: window.__neon.G.state,
    score: +document.getElementById('score-value').textContent,
    dist: document.getElementById('dist').textContent,
    lives: document.getElementById('lives').textContent,
  }));
  await page.evaluate(() => window.__neon.endGame('CHOQUE'));
  await wait(400);
  const over = await page.evaluate(() => ({
    state: window.__neon.G.state,
    overlay: !document.getElementById('overlay').classList.contains('hidden'),
    button: document.getElementById('ov-btn').textContent,
  }));
  await page.click('#ov-btn');
  await wait(500);
  const restart = await page.evaluate(() => window.__neon.G.state);
  await browser.close();
  return { menu, running, over, restart };
}

async function mobile() {
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/chromium', headless: 'new', args,
    defaultViewport: { width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
  });
  const page = await browser.newPage();
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(URL, { waitUntil: 'load' });
  await wait(500);
  await page.tap('#ov-btn');
  await wait(700);
  for (let i = 0; i < 3; i++) { await page.tap('#btn-jump'); await wait(650); }
  await page.tap('#btn-slide');
  await wait(300);
  const state = await page.evaluate(() => ({
    state: window.__neon.G.state,
    score: +document.getElementById('score-value').textContent,
    overflowX: document.documentElement.scrollWidth > innerWidth,
    jumpButton: document.getElementById('btn-jump').getBoundingClientRect().height,
    slideButton: document.getElementById('btn-slide').getBoundingClientRect().height,
    controls: getComputedStyle(document.getElementById('controls')).display,
  }));
  await browser.close();
  return state;
}

results.desktop = await desktop();
results.mobile = await mobile();
results.errors = errors;

const ok = results.desktop.menu.overlay
  && results.desktop.running.state === 'run'
  && results.desktop.running.score > 0
  && results.desktop.over.state === 'over'
  && results.desktop.restart === 'run'
  && results.mobile.state === 'run'
  && results.mobile.score > 0
  && !results.mobile.overflowX
  && results.mobile.jumpButton >= 44
  && errors.length === 0;

console.log(JSON.stringify(results, null, 2));
console.log(ok ? 'PARKOUR OK' : 'PARKOUR FALLÓ');
if (!ok) process.exitCode = 1;
