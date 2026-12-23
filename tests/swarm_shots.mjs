#!/usr/bin/env node
// Captures the visual-proof screenshots for CORPUSCLE: SWARM at 1920x1080 (JPEG q92):
//   docs/swarm-start.jpg  — title screen over the live attract scene (after 2.2 s settle)
//   docs/swarm-play.jpg   — playing with 2 breaches open
//   docs/swarm-hold.jpg   — mid-hold: reticle/clot ring sealing, swarm streaming at the breach
//   docs/swarm-win.jpg    — win overlay (HEMOSTASIS ACHIEVED) after auto-play through 5 waves
//
//   PLAYWRIGHT_CORE=... CHROME=... node tests/swarm_shots.mjs
// Env: SOFTWARE=1 for SwiftShader. OUT_DIR defaults to <repo>/docs.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PAGE_URL = 'file://' + path.join(ROOT, 'swarm.html');
const OUT_DIR = process.env.OUT_DIR || path.join(ROOT, 'docs');
fs.mkdirSync(OUT_DIR, { recursive: true });

const pwSpec = process.env.PLAYWRIGHT_CORE || 'playwright-core';
const { chromium } = await import(pwSpec.startsWith('/') || pwSpec.startsWith('.') ? pathToFileURL(path.resolve(pwSpec)).href : pwSpec);
const software = !!process.env.SOFTWARE;
const glArgs = software
  ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  : ['--use-gl=angle', '--use-angle=vulkan', '--enable-features=Vulkan', '--enable-gpu'];
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  headless: true,
  args: ['--no-sandbox', '--ignore-gpu-blocklist', ...glArgs],
});

const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
const consoleErrors = [], pageErrors = [], requests = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('request', (r) => requests.push(r.url()));

async function shot(name) {
  const file = path.join(OUT_DIR, name);
  const fatal = await page.evaluate(() => ({ fatal: !document.getElementById('fatal').hidden, screen: document.body.dataset.screen }));
  assert.equal(fatal.fatal, false, 'fatal overlay visible before ' + name);
  await page.screenshot({ path: file, type: 'jpeg', quality: 92 });
  const kb = (fs.statSync(file).size / 1024).toFixed(0);
  console.log(`  ${name}  ${kb} KB  (screen=${fatal.screen})`);
  return file;
}

await page.goto(PAGE_URL);
await page.waitForFunction(() => window.__swarm && window.__swarm.state().ready === true && window.__swarm.state().screen === 'start', null, { timeout: 15000 });

// 1) start screen after 2.2 s (entrance animations settled)
await page.waitForTimeout(2200);
const info = await page.evaluate(() => ({ st: window.__swarm.state(), info: window.__swarm.state().rendererInfo }));
console.log('renderer:', info.info.renderer, 'hdr=' + info.info.hdr, 'seed=' + info.st.seedHex);
assert.equal(info.info.hdr, true);
assert.equal(info.st.screen, 'start');
await shot('swarm-start.jpg');

// 2) play with 2 breaches open
await page.click('#btn-start');
await page.waitForFunction(() => {
  const s = window.__swarm.state();
  return s.screen === 'playing' && (window.__swarm.game()[8] | 0) >= 2;
}, null, { timeout: 8000, polling: 'raf' });
await page.waitForTimeout(180); // let the second breach popup + shake settle a touch, keep both open
const playState = await page.evaluate(() => ({ g: window.__swarm.game(), b: window.__swarm.breaches().filter((x) => x.state === 1).map((x) => ({ i: x.index, clot: x.clot, size: x.size })) }));
console.log('play:', 'breaches=' + JSON.stringify(playState.b), 'blood=' + playState.g[5].toFixed(1), 'wave=' + playState.g[1]);
assert.ok(playState.b.length >= 2, 'need 2 open breaches for play shot');
await shot('swarm-play.jpg');

// 3) mid-hold sealing shot: aim at an open breach, hold until clot ~0.45-0.65, reticle 'sealing'
const target = await page.evaluate(() => {
  const Sw = window.__swarm;
  Sw.renderOnce();
  const active = Sw.breaches().filter((b) => b.state === 1);
  for (const b of active) {
    const p = Sw.projectPx(b.x, b.y, b.z);
    if (!p) continue;
    if (p.x < 120 || p.x > innerWidth - 120 || p.y < 140 || p.y > innerHeight - 200) continue;
    const el = document.elementFromPoint(p.x, p.y);
    if (el && el.closest && el.closest('button, a, input, select, textarea, [role="button"]')) continue;
    return { idx: b.index, x: p.x, y: p.y };
  }
  return null;
});
assert.ok(target, 'no targetable breach for hold shot');
await page.mouse.move(target.x - 3, target.y - 3);
await page.mouse.move(target.x, target.y);
await page.mouse.down();
await page.waitForFunction((idx) => {
  const Sw = window.__swarm;
  const b = Sw.breaches()[idx];
  const st = Sw.state();
  return st.hold === 1 && st.focus === idx && st.reticle.state === 'sealing' && b.clot >= 0.45 && b.clot < 0.9 && b.state === 1;
}, target.idx, { timeout: 6000, polling: 'raf' });
const mid = await page.evaluate((idx) => {
  const Sw = window.__swarm;
  const b = Sw.breaches()[idx];
  const st = Sw.state();
  return { idx, clot: b.clot, state: b.state, ret: st.reticle, focus: st.focus, hold: st.hold, game: Sw.game() };
}, target.idx);
console.log(`hold: idx=${mid.idx} clot=${mid.clot.toFixed(3)} state=${mid.state} reticle=${mid.ret.state} "${mid.ret.label}" focus=${mid.focus} hold=${mid.hold}`);
assert.equal(mid.ret.state, 'sealing');
assert.equal(mid.hold, 1);
assert.ok(mid.clot >= 0.4 && mid.clot < 0.95, 'clot not mid-fill: ' + mid.clot);
await shot('swarm-hold.jpg');
await page.mouse.up();
await page.waitForFunction(() => window.__swarm.state().hold === 0, null, { timeout: 1000, polling: 'raf' });

// 4) win overlay after auto-play through 5 waves
const res = await page.evaluate(() => {
  const Sw = window.__swarm;
  let steps = 0;
  const maxSteps = 60 * 150;
  while (steps < maxSteps) {
    if (document.body.dataset.screen !== 'playing') break;
    const br = Sw.breaches();
    let idx = 7;
    for (let i = 0; i < br.length; i++) if (br[i].state === 1) { idx = i; break; }
    const r = Sw.stepPlay(1, { hold: idx < 7, focus: idx, render: false });
    steps++;
    if (r.screen !== 'playing') break;
    if ((Sw.game()[0] | 0) !== 0) break;
  }
  Sw.renderOnce();
  return { steps, game: Sw.game(), screen: Sw.state().screen };
});
console.log(`auto-play: steps=${res.steps} phase=${res.game[0]} wave=${res.game[1]} sealed=${res.game[7]} score=${res.game[2]} blood=${res.game[5].toFixed(1)} maxCombo=${res.game[12]}`);
assert.equal(res.game[0], 1, 'auto-play did not reach phase 1');
assert.equal(res.game[7] | 0, 18);
// delayed win overlay (780 ms) + panel entrance animation
await page.waitForFunction(() => !document.getElementById('win-screen').hidden && document.body.dataset.screen === 'won', null, { timeout: 4000 });
await page.waitForTimeout(650);
const win = await page.evaluate(() => ({
  title: document.getElementById('win-title').textContent.replace(/\s+/g, ' ').trim(),
  score: document.getElementById('win-score').textContent,
  blood: document.getElementById('win-blood').textContent,
  combo: document.getElementById('win-combo').textContent,
  time: document.getElementById('win-time').textContent,
  fatal: !document.getElementById('fatal').hidden,
  loseHidden: document.getElementById('lose-screen').hidden,
  game: window.__swarm.game(),
}));
assert.equal(win.fatal, false);
assert.equal(win.loseHidden, true);
assert.equal(win.title, 'HEMOSTASIS ACHIEVED');
assert.equal(win.score, String(Math.round(win.game[2])).replace(/\B(?=(\d{3})+(?!\d))/g, ','));
console.log(`win overlay: "${win.title}" score=${win.score} blood=${win.blood} combo=${win.combo} time=${win.time}`);
await shot('swarm-win.jpg');

assert.deepEqual([...new Set(requests)], [PAGE_URL], 'unexpected network: ' + JSON.stringify(requests));
assert.deepEqual(consoleErrors, [], 'console errors: ' + consoleErrors.join(' | '));
assert.deepEqual(pageErrors, [], 'page errors: ' + pageErrors.join(' | '));
await browser.close();
console.log('shots written to ' + OUT_DIR);
