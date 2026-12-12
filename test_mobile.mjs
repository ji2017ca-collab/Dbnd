/** Prueba responsive para teléfonos pequeños. */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const URL = process.argv[2] || 'http://localhost:8099/index.html';
const OUT = process.argv[3] || '/home/ubuntu/godot4web/screenshots';
fs.mkdirSync(OUT, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: '/usr/bin/chromium', headless: 'new',
  args: ['--no-sandbox', '--disable-gpu', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
  defaultViewport: { width: 360, height: 740, isMobile: true, hasTouch: true },
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => document.getElementById('boot-screen')?.classList.contains('hidden'), { timeout: 60000 });
await new Promise(r => setTimeout(r, 700));
const manager = await page.evaluate(() => ({
  width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
  side: getComputedStyle(document.querySelector('.pm-side')).display,
  cards: document.querySelectorAll('.pm-card').length,
}));
await page.screenshot({ path: `${OUT}/07_mobile_project_manager.png`, fullPage: true });
await page.click('.pm-card [data-open]');
await page.waitForFunction(() => !document.getElementById('editor')?.classList.contains('hidden'), { timeout: 20000 });
await new Promise(r => setTimeout(r, 1000));
const editor = await page.evaluate(() => ({
  width: innerWidth, scrollWidth: document.documentElement.scrollWidth,
  toolbar: !!document.getElementById('mobile-toolbar'),
  toolbarDisplay: getComputedStyle(document.getElementById('mobile-toolbar')).display,
  center: !!document.getElementById('center'),
  centerWidth: document.getElementById('center')?.getBoundingClientRect().width,
  leftOpen: document.getElementById('left-dock')?.classList.contains('mobile-open'),
}));
await page.screenshot({ path: `${OUT}/08_mobile_editor.png` });
await page.click('[data-mobile="scene"]');
const sceneOpen = await page.$eval('#left-dock', el => el.classList.contains('mobile-open'));
await page.click('[data-mobile="inspector"]');
const inspectorOpen = await page.$eval('#right-dock', el => el.classList.contains('mobile-open'));
await page.click('[data-mobile="output"]');
const outputOpen = await page.$eval('#bottom-panel', el => !el.classList.contains('collapsed'));
await page.screenshot({ path: `${OUT}/09_mobile_panels.png` });
await browser.close();

const landscapeBrowser = await puppeteer.launch({
  executablePath: '/usr/bin/chromium', headless: 'new',
  args: ['--no-sandbox', '--disable-gpu', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
  defaultViewport: { width: 800, height: 420, isMobile: true, hasTouch: true },
});
const landscapePage = await landscapeBrowser.newPage();
const landscapeErrors = [];
landscapePage.on('pageerror', e => landscapeErrors.push(e.message));
await landscapePage.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
await landscapePage.waitForFunction(() => document.getElementById('boot-screen')?.classList.contains('hidden'), { timeout: 60000 });
await new Promise(r => setTimeout(r, 700));
await landscapePage.click('.pm-card [data-open]');
await landscapePage.waitForFunction(() => !document.getElementById('editor')?.classList.contains('hidden'), { timeout: 20000 });
await new Promise(r => setTimeout(r, 700));
const landscape = await landscapePage.evaluate(() => ({
  width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth,
  leftWidth: document.getElementById('left-dock')?.getBoundingClientRect().width,
  centerWidth: document.getElementById('center')?.getBoundingClientRect().width,
  rightWidth: document.getElementById('right-dock')?.getBoundingClientRect().width,
  toolbar: getComputedStyle(document.getElementById('mobile-toolbar')).display,
  screens: getComputedStyle(document.getElementById('main-screens')).display,
}));
await landscapePage.screenshot({ path: `${OUT}/10_landscape_editor.png` });
const result = { manager, editor, sceneOpen, inspectorOpen, outputOpen, landscape, errors: [...errors, ...landscapeErrors] };
console.log(JSON.stringify(result, null, 2));
if (manager.scrollWidth > manager.width || editor.scrollWidth > editor.width || !editor.toolbar || !editor.centerWidth || landscape.scrollWidth > landscape.width || landscape.centerWidth < 180 || landscape.screens === 'none') process.exitCode = 1;
await landscapeBrowser.close();
await browser.close();
