#!/usr/bin/env node
// Records the 25-second Corpuscle launch clip from the real page at 1920x1080 / 60 fps.
//
//   PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs \
//   CHROME=/path/to/chrome node clip/record.mjs [--out clip/corpuscle-launch.mp4] [--keep]
//
// Every frame is a real compositor screenshot of corpuscle.html, with the Blood world advanced
// by exactly one fixed 1/60 s tick per frame. Real pointer events are dispatched to the page's
// own canvas handlers. The page's small capture hook only swaps the wall clock for a virtual
// clock and switches CSS transitions off, so DOM animations and the HUD land on the same
// deterministic timeline. That guarantees 1500 distinct, evenly spaced frames (no frame-rate
// judder from a lossy screen-cast), then ffmpeg encodes a strict 60 fps H.264 file.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const flagValue = (flag, fallback) => { const i = args.indexOf(flag); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };

const OUT = path.resolve(flagValue('--out', path.join(HERE, 'corpuscle-launch.mp4')));
const KEEP = has('--keep');
const FPS = 60;
const DURATION = 25.0;
const TOTAL_FRAMES = Math.round(DURATION * FPS); // 1500
const WIDTH = 1920, HEIGHT = 1080;
const SEED = 0xC0A95C1E >>> 0;
const TITLE_FRAME = Math.round(19.0 * FPS);
const CLICK_FRAME = Math.round(4.8 * FPS);
const HOLD_FRAMES = 5;
const CURSOR_HIDE_FRAME = Math.round(18.55 * FPS);
const LIMIT = process.env.CLIP_LIMIT ? Math.max(1, Math.min(TITLE_FRAME + 1, Number(process.env.CLIP_LIMIT))) : TOTAL_FRAMES;
const HTML = 'file://' + path.join(ROOT, 'corpuscle.html');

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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'corpuscle-clip-'));
const seqDir = path.join(tmp, 'seq');
fs.mkdirSync(seqDir, { recursive: true });
console.log('Recording frame-by-frame from', HTML);

const browser = await chromium.launch({
  executablePath: findChrome(),
  headless: true,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=vulkan', '--enable-features=Vulkan', '--enable-gpu', '--ignore-gpu-blocklist', '--hide-scrollbars'],
});
const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('dialog', async (d) => { await d.dismiss(); });
await page.goto(HTML);
await page.waitForFunction(() => window.__corpuscle && window.__corpuscle.state().steps >= 75, null, { timeout: 10000 });
await page.waitForTimeout(200);
const gpu = await page.evaluate(() => { const gl = document.getElementById('gl').getContext('webgl2'); const e = gl && gl.getExtension('WEBGL_debug_renderer_info'); return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : 'unknown'; });
console.log('GPU:', gpu);

// Arm deterministic capture mode, reset to a clean drop, and place the pointer over the tissue.
await page.evaluate((seed) => {
  window.__corpuscle.pause();
  window.__corpuscle.captureStart();
  window.__corpuscle.reset(seed);
  window.__corpuscle.pause();
  window.__corpuscle.captureAt(0);
  window.__corpuscle.cursor(true);
}, SEED);

const worldToScreen = (wx, wy) => page.evaluate(([x, y]) => window.__corpuscle.worldToScreen(x, y), [wx, wy]);
const wallAt = (wx) => page.evaluate((x) => window.__corpuscle.wallAt(x), wx);
const ease = (t) => t * t * (3 - 2 * t);
const lerp = (a, b, u) => a + (b - a) * u;

const top83 = (await wallAt(83)).top;
const top96 = (await wallAt(96)).top;
const cursorStart = await worldToScreen(83, top83 - 3.2);
const glideStart = await worldToScreen(83, top83 - 1.1);
const clickPos = await worldToScreen(96, top96 + 0.35);
const parkPos = await worldToScreen(114, 58);
await page.mouse.move(cursorStart.x, cursorStart.y);

const settle = () => page.evaluate(() => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => res()))));
const T0 = Date.now();
let titleWritten = false;

for (let k = 0; k < LIMIT; k++) {
  const t = k / FPS;
  await page.evaluate((ms) => window.__corpuscle.captureAt(ms), t * 1000);

  if (k === TITLE_FRAME) {
    await page.evaluate(() => window.__corpuscle.title(true));
    titleWritten = true;
    await settle();
    await page.screenshot({ path: path.join(seqDir, `f_${String(k).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 95 });
    break;
  }

  // Pointer choreography: glide along the top wall → press → release → drift away → hide.
  let cur = null;
  const glide0 = Math.round(0.7 * FPS), glide1 = Math.round(4.55 * FPS);
  if (k < Math.round(0.6 * FPS)) cur = cursorStart;
  else if (k <= glide1) cur = { x: lerp(glideStart.x, clickPos.x, ease((k - glide0) / (glide1 - glide0))), y: lerp(glideStart.y, clickPos.y, ease((k - glide0) / (glide1 - glide0))) };
  else if (k <= CLICK_FRAME + HOLD_FRAMES) cur = clickPos;
  else if (k <= Math.round(6.9 * FPS)) {
    const u = ease((k - (CLICK_FRAME + HOLD_FRAMES)) / (Math.round(6.9 * FPS) - (CLICK_FRAME + HOLD_FRAMES)));
    cur = { x: lerp(clickPos.x, parkPos.x, u), y: lerp(clickPos.y, parkPos.y, u) };
  } else cur = parkPos;
  if (k === CURSOR_HIDE_FRAME) {
    await page.evaluate(() => window.__corpuscle.cursor(false));
  } else if (cur) {
    await page.mouse.move(cur.x, cur.y);
  }
  if (k === CLICK_FRAME) {
    await page.mouse.move(clickPos.x, clickPos.y);
    await page.mouse.down();
  }
  if (k === CLICK_FRAME + HOLD_FRAMES) await page.mouse.up();

  // Exactly one fixed Blood tick per output frame.
  await page.evaluate(() => { window.__corpuscle.step(1, 1.0, 0.0); });
  await settle();
  await page.screenshot({ path: path.join(seqDir, `f_${String(k).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 95 });
  if ((k + 1) % 120 === 0) {
    const el = (Date.now() - T0) / 1000;
    console.log(`frame ${k + 1}/${LIMIT}  (${(el / (k + 1) * 1000).toFixed(1)} ms/frame, ${el.toFixed(0)}s elapsed)`);
  }
}

if (LIMIT > TITLE_FRAME) {
  if (!titleWritten) {
    await page.evaluate(() => window.__corpuscle.captureAt(19000));
    await page.evaluate(() => window.__corpuscle.title(true));
    await settle();
    await page.screenshot({ path: path.join(seqDir, `f_${String(TITLE_FRAME).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 95 });
  }
  // The closing card is a static full-bleed overlay: repeat its real frame for the remaining slots.
  for (let k = TITLE_FRAME + 1; k < TOTAL_FRAMES; k++) {
    fs.symlinkSync(path.join(seqDir, `f_${String(TITLE_FRAME).padStart(5, '0')}.jpg`), path.join(seqDir, `f_${String(k).padStart(5, '0')}.jpg`));
  }
}
await browser.close();
if (errors.length) console.log('Page errors:', errors.slice(0, 5));

const frames = Math.min(LIMIT, TOTAL_FRAMES);
const duration = frames / FPS;
fs.mkdirSync(path.dirname(OUT), { recursive: true });
console.log(`Captured ${frames} real frames at ${WIDTH}x${HEIGHT}. Encoding ${OUT} …`);
const ff = spawnSync('ffmpeg', [
  '-y', '-hide_banner', '-loglevel', 'error',
  '-framerate', String(FPS), '-i', path.join(seqDir, 'f_%05d.jpg'),
  '-vf', 'scale=in_range=full:out_range=tv,format=yuv420p',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-level', '4.2',
  '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
  '-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709',
  '-r', String(FPS), '-an', '-movflags', '+faststart', OUT,
], { stdio: 'inherit' });
if (ff.status !== 0) throw new Error('ffmpeg failed');
const stat = fs.statSync(OUT);
console.log(`Wrote ${OUT} — ${(stat.size / 1e6).toFixed(1)} MB, ${duration.toFixed(2)}s @ ${FPS} fps, ${WIDTH}x${HEIGHT}`);
if (!KEEP) fs.rmSync(tmp, { recursive: true, force: true });
else console.log('Kept frames in', tmp);
