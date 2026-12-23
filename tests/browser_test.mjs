#!/usr/bin/env node
// Headless end-to-end check for Corpuscle. Opens the single offline HTML, exercises real pointer
// input, checks the Blood-backed state against the DOM, verifies replay, reset, drag, heparin,
// the info sheet, zero console errors and zero network requests.
//
//   PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs CHROME=/path/to/chrome \
//     node tests/browser_test.mjs
//
// Set REQUIRE_FPS=58 (and optionally SOFTWARE=1) to turn the measured rAF rate into a gate.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PAGE_URL = 'file://' + path.join(ROOT, 'corpuscle.html');

const pwSpec = process.env.PLAYWRIGHT_CORE || 'playwright-core';
const { chromium } = await import(pwSpec.startsWith('/') || pwSpec.startsWith('.') ? pathToFileURL(path.resolve(pwSpec)).href : pwSpec);

function findChrome() {
  const cands = [process.env.CHROME, '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  const pwRoot = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (fs.existsSync(pwRoot)) {
    for (const d of fs.readdirSync(pwRoot).sort().reverse()) {
      for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome']) {
        const c = path.join(pwRoot, d, sub);
        if (fs.existsSync(c)) return c;
      }
    }
  }
  throw new Error('No Chrome/Chromium found. Set CHROME=/path/to/chrome.');
}

const software = !!process.env.SOFTWARE;
const glArgs = software
  ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  : ['--use-gl=angle', '--use-angle=vulkan', '--enable-features=Vulkan', '--enable-gpu'];
const browser = await chromium.launch({
  executablePath: findChrome(),
  headless: true,
  args: ['--no-sandbox', '--ignore-gpu-blocklist', ...glArgs],
});

const results = [];
let failed = 0;
async function check(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log('  ok  ' + name); }
  catch (e) { failed++; results.push({ name, ok: false, error: e }); console.error('FAIL  ' + name + '\n      ' + (e && e.message ? e.message : e)); }
}

const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
const consoleErrors = [];
const pageErrors = [];
const requests = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => pageErrors.push(String(e)));
page.on('request', (r) => requests.push(r.url()));
page.on('dialog', async (d) => { await d.dismiss(); });

await page.goto(PAGE_URL + '#seed=424242&speed=1.25&injury=6&hep=0');
await page.waitForFunction(() => window.__corpuscle && window.__corpuscle.state().steps >= 75, null, { timeout: 10000 });
await page.waitForTimeout(250);

const S = () => page.evaluate(() => window.__corpuscle.state());
const stepManual = (n, sp, hp) => page.evaluate(([n, sp, hp]) => window.__corpuscle.step(n, sp, hp), [n, sp, hp]);
const pause = () => page.evaluate(() => window.__corpuscle.pause());

await check('loads as one offline HTML with no errors and no network', async () => {
  const info = await page.evaluate(() => ({ fatal: document.getElementById('fatal').hidden, title: document.title, has: !!window.__corpuscle, hdr: window.__corpuscle.state().hdr }));
  assert.equal(info.fatal, true);
  assert.equal(info.has, true);
  assert.equal(info.hdr, true);
  assert.match(info.title, /Corpuscle/);
  assert.deepEqual([...new Set(requests)], [PAGE_URL]);
  assert.deepEqual(consoleErrors, []);
  assert.deepEqual(pageErrors, []);
});

await check('opens already flowing with the full Blood world', async () => {
  const s = await S();
  assert.equal(s.phase, 0);
  assert.equal(s.clot, 0);
  assert.ok(s.flow > 0.98, 'flow at rest: ' + s.flow);
  assert.equal(s.rbc, 1500);
  assert.equal(s.plt, 300);
  assert.equal(s.wbc, 3);
  assert.equal(s.activated, 0);
  assert.equal(s.target, 0);
  assert.equal(s.speed, 1.25);
  assert.equal(s.injury, 6);
  assert.equal(s.heparin, 0);
  assert.equal(s.hdr, true);
  const c = await page.evaluate(() => ({
    counts: [...document.querySelectorAll('.counts b')].map((e) => e.textContent),
    status: document.getElementById('status-text').textContent,
    flowVal: document.getElementById('flow-val').textContent,
    injuryVal: document.getElementById('injury-val').textContent,
    hepVal: document.getElementById('hep-val').textContent,
    hash: location.hash,
  }));
  assert.deepEqual(c.counts, ['1,500', '300', '3']);
  assert.equal(c.status, 'FLOWING');
  assert.equal(c.flowVal, '1.25×');
  assert.equal(c.injuryVal, '6.0');
  assert.equal(c.hepVal, 'OFF');
  assert.match(c.hash, /seed=424242/);
});

let measuredFps = 0;
await check('renders the live simulation at display rate', async () => {
  const gpu = await page.evaluate(() => { const gl = document.getElementById('gl').getContext('webgl2'); const e = gl.getExtension('WEBGL_debug_renderer_info'); return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'unknown'; });
  const r = await page.evaluate(() => new Promise((resolve) => {
    let n = 0, first = 0, last = 0;
    function tick(t) { if (!first) first = t; last = t; n++; if (t - first < 2500) requestAnimationFrame(tick); else resolve({ frames: n, seconds: (last - first) / 1000, fps: (n - 1) / ((last - first) / 1000) }); }
    requestAnimationFrame(tick);
  }));
  measuredFps = r.fps;
  console.log(`      renderer: ${gpu}`);
  console.log(`      rAF: ${r.fps.toFixed(2)} fps over ${r.seconds.toFixed(2)}s (${r.frames} frames)`);
  assert.ok(r.fps > 15, 'browser is not rendering');
  if (process.env.REQUIRE_FPS) assert.ok(r.fps >= Number(process.env.REQUIRE_FPS), `fps ${r.fps.toFixed(1)} below ${process.env.REQUIRE_FPS}`);
});

let clickTarget = 0;
let clickSummary = null;
await check('real click on the wall injures it through the pointer path', async () => {
  await pause();
  const pt = await page.evaluate(() => window.__corpuscle.worldToScreen(96, window.__corpuscle.wallAt(96).top + 0.3));
  await page.mouse.move(pt.x, pt.y);
  await page.mouse.down();
  await page.waitForTimeout(70);
  await page.mouse.up();
  await page.waitForTimeout(60);
  clickSummary = await stepManual(1);
  clickTarget = clickSummary.target;
  assert.equal(clickSummary.phase, 1);
  assert.ok(clickTarget > 100, 'wound target was not written: ' + clickTarget);
  assert.ok(clickSummary.steps > 75);
  assert.deepEqual(consoleErrors, []);
  assert.deepEqual(pageErrors, []);
});

await check('in-browser Blood tick stays far under the 8 ms budget', async () => {
  await page.evaluate(() => { window.__corpuscle.reset(424242); window.__corpuscle.pause(); window.__corpuscle.injure(96, 6, 0); });
  const t = await page.evaluate(() => { const t0 = performance.now(); window.__corpuscle.step(360); return (performance.now() - t0) / 360; });
  console.log(`      Blood tick (1500 RBC + 300 PLT + 3 WBC + 96x54 chemistry): ${t.toFixed(3)} ms/tick average over 360 ticks`);
  assert.ok(t < 8, 'tick over 8 ms: ' + t);
  await page.evaluate(() => window.__corpuscle.reset(424242));
});

await check('clot climbs, flow chokes, white cell sticks, and the DOM crosses SEALED', async () => {
  // Use the real mouse path once more on the fresh reset.
  await pause();
  const pt = await page.evaluate(() => window.__corpuscle.worldToScreen(96, window.__corpuscle.wallAt(96).top + 0.3));
  await page.mouse.move(pt.x, pt.y);
  await page.mouse.down(); await page.waitForTimeout(60); await page.mouse.up();
  let s = await stepManual(1);
  const flowBefore = s.flow;
  assert.equal(s.phase, 1);
  const early = [];       // early in clotting
  await page.evaluate(() => window.__corpuscle.step(60));
  s = await (async () => { await page.waitForFunction(() => document.getElementById('status-text').textContent !== 'FLOWING', null, { timeout: 5000 }); return S(); })();
  early.push(s);
  await stepManual(120);
  await page.waitForFunction(() => ['CLOTTING', 'SEALED'].includes(document.getElementById('status-text').textContent), null, { timeout: 5000 });
  const mid = await S();
  assert.ok(mid.clot > 0.2 && mid.clot < 0.999, 'expected partial clot, got ' + mid.clot);
  assert.ok(mid.activated > 5, 'expected activated platelets, got ' + mid.activated);
  assert.ok(mid.flow < flowBefore, 'flow should have dropped');
  const domMid = await page.evaluate(() => ({ status: document.getElementById('status-text').textContent, clot: document.getElementById('clot-pct').textContent, flow: document.getElementById('flow-pct').textContent }));
  assert.equal(domMid.status, 'CLOTTING');
  assert.notEqual(domMid.clot, '0%');
  assert.notEqual(domMid.flow, '100%');

  // Finish seeding the model and look at the DOM after the next frame.
  await stepManual(700);
  await page.waitForFunction(() => document.getElementById('status-text').textContent === 'SEALED', null, { timeout: 5000 });
  const done = await S();
  const domDone = await page.evaluate(() => ({
    status: document.getElementById('status-text').textContent,
    phase: document.getElementById('status').dataset.phase,
    clot: document.getElementById('clot-pct').textContent,
    flow: document.getElementById('flow-pct').textContent,
    milestoneHidden: document.getElementById('milestone').hidden,
    milestoneText: document.getElementById('milestone').textContent.replace(/\s+/g, ' ').trim(),
    hintGone: document.getElementById('hint').classList.contains('gone'),
  }));
  assert.ok(done.clot >= 0.975, 'clot did not reach completion: ' + done.clot);
  assert.equal(done.phase, 3);
  assert.ok(done.adhered >= 20, 'too few adhered platelets: ' + done.adhered);
  assert.ok(done.stuck >= 1, 'a white cell did not stick');
  assert.ok(done.flow < flowBefore * 0.15, 'flow did not choke: ' + done.flow);
  assert.equal(domDone.status, 'SEALED');
  assert.equal(domDone.phase, '3');
  assert.equal(domDone.clot, '100%');
  assert.ok(parseInt(domDone.flow, 10) <= 5, 'flow meter should drop: ' + domDone.flow);
  assert.equal(domDone.milestoneHidden, false);
  assert.match(domDone.milestoneText, /HEMOSTASIS COMPLETE/);
  assert.equal(domDone.hintGone, true);
  // Once the milestone has shown, it should retire on its own after about six seconds.
  await page.waitForTimeout(6500);
  assert.equal(await page.evaluate(() => document.getElementById('milestone').hidden), true);
  console.log(`      sealed: clot=${(done.clot * 100).toFixed(1)}% flow=${(done.flow * 100).toFixed(1)}% adhered=${done.adhered} stuckWBC=${done.stuck} activated=${done.activated}`);
});

await check('reset clears wound, clot, flow and every HUD state immediately', async () => {
  await page.click('#reset');
  await page.waitForTimeout(80);
  const s = await S();
  const dom = await page.evaluate(() => ({
    status: document.getElementById('status-text').textContent,
    phase: document.getElementById('status').dataset.phase,
    clot: document.getElementById('clot-pct').textContent,
    flow: document.getElementById('flow-pct').textContent,
    milestoneHidden: document.getElementById('milestone').hidden,
    hintGone: document.getElementById('hint').classList.contains('gone'),
    hintOpacity: getComputedStyle(document.getElementById('hint')).opacity,
  }));
  assert.equal(s.phase, 0); assert.equal(s.clot, 0); assert.equal(s.flow, 1); assert.equal(s.target, 0);
  assert.equal(s.activated, 0); assert.equal(s.adhered, 0); assert.equal(s.stuck, 0);
  assert.equal(dom.status, 'FLOWING'); assert.equal(dom.phase, '0');
  assert.equal(dom.clot, '0%'); assert.equal(dom.flow, '100%');
  assert.equal(dom.milestoneHidden, true); assert.equal(dom.hintGone, false);
  // The onboarding hint replays its arrival animation after a reset (0.5s delay + 1.4s fade-in).
  await page.waitForTimeout(2200);
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('hint')).opacity), '1');
});

await check('a drag makes a larger wound and still seals', async () => {
  await pause();
  const a = await page.evaluate(() => window.__corpuscle.worldToScreen(58, window.__corpuscle.wallAt(58).top));
  const b = await page.evaluate(() => window.__corpuscle.worldToScreen(86, window.__corpuscle.wallAt(86).top + 0.2));
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) { await page.mouse.move(a.x + (b.x - a.x) * i / 12, a.y + (b.y - a.y) * i / 12); await page.waitForTimeout(12); }
  await page.mouse.up();
  await page.waitForTimeout(60);
  let s = await stepManual(1);
  assert.ok(s.target > clickTarget * 2, `drag target ${s.target.toFixed(1)} should exceed click target ${clickTarget.toFixed(1)}`);
  console.log(`      target: click=${clickTarget.toFixed(1)} drag=${s.target.toFixed(1)}`);
  s = await stepManual(2400);
  assert.ok(s.phase === 3 && s.clot >= 0.975, `dragged wound did not seal: phase=${s.phase} clot=${s.clot}`);
  console.log(`      dragged wound sealed within 40 s of simulated time: clot=${(s.clot * 100).toFixed(1)}% adhered=${s.adhered}`);
  await page.evaluate(() => window.__corpuscle.reset(424242));
  await page.waitForTimeout(60);
});

await check('fixed seed and fixed input replay exactly; another seed diverges', async () => {
  const r = await page.evaluate(() => {
    const run = (seed, hp) => {
      window.__corpuscle.reset(seed);
      window.__corpuscle.pause();
      window.__corpuscle.injure(96, 5, 0);
      return window.__corpuscle.step(300, 1.0, hp);
    };
    const a = run(31337, 0), b = run(31337, 0), c = run(31338, 0), h = run(31337, 1);
    const pick = (s) => ({ clot: s.clot, flow: s.flow, activated: s.activated, adhered: s.adhered, stuck: s.stuck, adp: s.adp, target: s.target, steps: s.steps });
    return { a: pick(a), b: pick(b), c: pick(c), h: pick(h) };
  });
  assert.deepEqual(r.a, r.b);
  assert.notDeepEqual(r.a, r.c);
  assert.ok(r.a.clot > r.h.clot + 0.08, `heparin should slow clotting: ${r.a.clot} vs ${r.h.clot}`);
  assert.ok(r.a.flow < r.h.flow, `heparin should preserve more flow: ${r.a.flow} vs ${r.h.flow}`);
  console.log(`      replay digest fields: ${JSON.stringify(r.a)}`);
  console.log(`      5s heparin comparison: clot ${(r.a.clot * 100).toFixed(1)}% vs ${(r.h.clot * 100).toFixed(1)}%; flow ${(r.a.flow * 100).toFixed(1)}% vs ${(r.h.flow * 100).toFixed(1)}%`);
  await page.evaluate(() => window.__corpuscle.reset(424242));
  await page.waitForTimeout(100);
});

await check('sliders, heparin toggle, keyboard and the info sheet work', async () => {
  await page.locator('#flow').evaluate((el) => { el.value = '0.7'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.locator('#injury').evaluate((el) => { el.value = '8'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  let st = await S();
  assert.ok(Math.abs(st.speed - 0.7) < 1e-9);
  assert.ok(Math.abs(st.injury - 8) < 1e-9);
  assert.equal(await page.locator('#flow-val').textContent(), '0.70×');
  assert.equal(await page.locator('#injury-val').textContent(), '8.0');
  let hash = await page.evaluate(() => location.hash);
  assert.match(hash, /speed=0\.7/); assert.match(hash, /injury=8/);
  await page.locator('#hep').evaluate((el) => { el.value = '1'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  st = await S();
  assert.equal(st.heparin, 1);
  assert.equal(await page.locator('#hep-val').textContent(), 'ON');
  hash = await page.evaluate(() => location.hash);
  assert.match(hash, /hep=1/);
  await page.click('#info-btn');
  await page.waitForTimeout(120);
  assert.equal(await page.evaluate(() => document.getElementById('about').open), true);
  const sheet = await page.locator('#about').textContent();
  assert.match(sheet, /not a medical device or medical advice/i);
  assert.match(sheet, /Written in Blood/i);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);
  assert.equal(await page.evaluate(() => document.getElementById('about').open), false);
  // Keyboard H flips heparin back off while the canvas has focus.
  await page.locator('#gl').focus();
  await page.keyboard.press('h');
  assert.equal((await S()).heparin, 0);
  assert.equal(await page.locator('#hep-val').textContent(), 'OFF');
});

await check('copy-link produces the seed URL and a toast', async () => {
  await page.click('#share');
  await page.waitForTimeout(200);
  const t = await page.evaluate(() => ({ text: document.getElementById('toast').textContent, shown: document.getElementById('toast').classList.contains('show'), hash: location.hash }));
  assert.match(t.hash, /seed=424242/);
  assert.match(t.text, /LINK COPIED|Copy this link/i);
  if (t.shown) assert.match(t.text, /LINK COPIED/);
});

await check('about sheet stays readable and the page stays offline', async () => {
  assert.deepEqual([...new Set(requests)], [PAGE_URL]);
  assert.deepEqual(consoleErrors, []);
  assert.deepEqual(pageErrors, []);
});

// Mobile layout sanity on a separate page.
const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
const mErrors = [];
mobile.on('pageerror', (e) => mErrors.push(String(e)));
await mobile.goto(PAGE_URL);
await mobile.waitForFunction(() => window.__corpuscle && window.__corpuscle.state().steps >= 75, null, { timeout: 10000 });
await mobile.waitForTimeout(350);
await check('portrait phone layout keeps HUD and controls inside the viewport', async () => {
  const geo = await mobile.evaluate(() => {
    const box = (id) => { const r = document.getElementById(id).getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height }; };
    return { topLeft: box('top-left'), topRight: box('top-right'), controls: box('controls'), vw: innerWidth, vh: innerHeight, scrollW: document.documentElement.scrollWidth, state: window.__corpuscle.state() };
  });
  assert.ok(geo.scrollW <= geo.vw, `horizontal overflow: ${geo.scrollW} > ${geo.vw}`);
  assert.ok(geo.topLeft.l >= 0 && geo.topLeft.r <= geo.vw);
  assert.ok(geo.topRight.l >= geo.topLeft.r - 2, `HUD clusters overlap: ${geo.topLeft.r} > ${geo.topRight.l}`);
  assert.ok(geo.topRight.r <= geo.vw + 0.5);
  assert.ok(geo.controls.l >= 0 && geo.controls.r <= geo.vw + 0.5, `controls overflow: ${geo.controls.l}..${geo.controls.r} vs ${geo.vw}`);
  assert.ok(geo.controls.b <= geo.vh + 0.5 && geo.controls.t > geo.vh * 0.7);
  assert.equal(geo.state.rbc, 1500);
  assert.deepEqual(mErrors, []);
});
await mobile.close();

await browser.close();
console.log('\n' + '─'.repeat(64));
for (const r of results) console.log((r.ok ? '  ok  ' : 'FAIL  ') + r.name);
if (failed) {
  console.error(`\n${failed} check(s) failed.`);
  process.exit(1);
}
console.log(`\nAll ${results.length} headless checks passed. Measured rAF: ${measuredFps.toFixed(2)} fps.`);
