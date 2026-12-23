# Corpuscle

**A living drop of blood — now a 3D blood game. Both written in Blood.**

Two builds, one obsession:

| | What | Live | Single offline file |
|---|---|---|---|
| **CORPUSCLE: SWARM** | A 3D capillary action game. Command 32 gold platelets, seal tearing breaches with your swarm, survive five waves before the blood runs dry. | **[decrux9812.github.io/corpuscle](https://decrux9812.github.io/corpuscle/)** | [`swarm.html`](swarm.html) · 232 KiB · 19.6 KiB wasm |
| **Corpuscle** | The original living-drop toy. Poke a capillary wall, platelets pile up, a clot forms, flow chokes. | [corpuscle.html](https://decrux9812.github.io/corpuscle/corpuscle.html) | [`corpuscle.html`](corpuscle.html) · 120.5 KiB · 30.4 KiB wasm |

**Repo:** [github.com/DECRUX9812/corpuscle](https://github.com/DECRUX9812/corpuscle)

Both are self-contained offline HTML files: simulation + tests compiled from **Blood → WebAssembly**, painted by a thin WebGL2 host. No server, CDN, accounts or network. The 3D game was built by a subagent swarm: one worker on the Blood core, one on the WebGL2 3D renderer, one on the game shell/HUD/audio, one on QA, with a written ABI contract keeping them in sync.

> Corpuscle is a simplified, scientifically inspired toy. It is **not** a medical device and **not** medical advice.

**Videos:** [25 s 2D launch clip](clip/corpuscle-launch.mp4) · [13.9 s 2D Discord cut (8.1 MB, captions + score)](clip/corpuscle-short.mp4)

---

# CORPUSCLE: SWARM — the 3D game

![CORPUSCLE: SWARM start screen](docs/swarm-start.jpg)
![CORPUSCLE: SWARM gameplay — bleeding breaches, 3D cells, gold swarm](docs/swarm-play.jpg)
![CORPUSCLE: SWARM — hold to seal, reticle ring fills](docs/swarm-hold.jpg)
![CORPUSCLE: SWARM — HEMOSTASIS ACHIEVED](docs/swarm-win.jpg)

**A 3D blood game written in Blood.** The capillary is tearing. You command a swarm of 32 gold platelets inside a curved, translucent vessel. Breaches rip open on the near wall and leak blood into the lumen.

- **AIM** — move the reticle with mouse, touch, or arrows/WASD. It snaps to the nearest bleeding breach within a generous radius.
- **HOLD** — hold click, touch, or `Space`. Your swarm streams to the breach and builds a fibrin clot; the reticle ring fills as the clot grows.
- **SEAL** — close every breach across **5 waves (2 / 3 / 4 / 4 / 5 = 18 breaches)** before blood volume hits zero. Fast seals stack a combo up to ×5. Wave 5 ends with a **RUPTURE**.
- **WIN → `HEMOSTASIS ACHIEVED`** · **LOSE → `EXSANGUINATED`** · `P` / `Esc` pause · `M` mute · seed in URL hash (`#seed=…`), Play Again increments, New Drop rolls a new seed.
- Audio is an original WebAudio synth born on the Start click: hold ticks, seal chords, breach alarm, rupture warning, low-blood heartbeat, wave/win/lose stingers, mute toggle.

### What is simulated in Blood (`swarm/swarm.blood`)

- **1,600 red cells + 220 ambient platelets** stream through a 3D curved capillary (shared tube geometry with a stenosis) — position, tumble, stretch, shade and size are computed in Blood every tick and written to flat f32 buffers.
- **32-platelet player swarm** eases from its hover cloud around tube centre to a tight, glowing attack orbit around the focused breach when you hold; brightness/orbit tighten with the simulation of focus + hold.
- **7 breach slots** drive the whole game in Blood: deterministic seeded placement on the camera-facing wall, five-wave spawn schedule, rupture, vector/AI-free blood leak at `(0.95 + 0.14·wave) · (0.25 + 0.75·(1−clot)) · size`, hold-gated clot fill, combo window 5.5 s, score, 7 blood regen on wave clear, win/lose and freeze.
- **Determinism:** stateless hash seeds every spawn/placement, fixed 1/60 dt, no hidden globals. Same seed + same inputs = identical world. Auto-play from seed `0xC0FFEE` wins in **54.57 s / 3,274 ticks**: 18 seals, score **21,106**, max combo ×5, 80.17 % blood. Never holding loses at **48.07 s** on wave 1.

The Blood core exports just two functions over host-owned buffers:

```text
swarm_init(seed, rbc, plt, swarm, breach, game) -> u32
swarm_step(seed, step, mode, hold, focus, speed, rbc, plt, swarm, breach, game) -> u32
```

See [`swarm/ABI.md`](swarm/ABI.md) for layouts, geometry and exact rules; it is the contract the core, renderer and shell were built against independently.

### What the WebGL2 host paints (`web/swarm-render.js`)

No Three.js, no libraries, no assets. A custom 3D pipeline:

- curved translucent capillary mesh with inner/back wall, glassy front membrane, rose rim light, plasma shimmer, depth fog and visible stenosis;
- 1,600 instanced 3D biconcave red cells as camera-facing impostors with perspective size attenuation, tumble/stretch from Blood, central pallor, crimson specular highlights;
- ambient gold platelets; 32 additive/HDR gold swarm orbs;
- breach impostors with ragged bleeding holes, hot rim, animated leak tendrils and a procedural gold/crimson fibrin clot that visibly fills them;
- HDR RGBA16F scene → bright pass → quarter-res separable Gaussian bloom → filmic highlight curve + grain + danger tint; RGBA8 fallback;
- camera with pointer parallax, idle drift, optional shake, and `project(x,y,z)` sharing the exact same matrices so the shell's reticle/focus aligns to the pixel.

### Shell, HUD & controls (`web/swarm.html|css|main.js`)

Title screen over live attract mode, glass HUD (wave pips, score, combo ×N + timer bar, blood volume bar, breach counter), snapping SVG reticle with `HOLD TO SEAL`/`SEALING %` ring, floating seal popups, wave/rupture banners, pause screen, `HEMOSTASIS ACHIEVED` and `EXSANGUINATED` sheets with stats, Play Again / New Drop, mute, link back to the 2D toy, responsive down to 320 px, reduced-motion, focus-visible rings, aria-live announcements, zero network requests.

Shell tests cover 204 assertions across boot/attract freeze, Start, real-rAF breach spawn, reticle snapping, hold-to-seal, pause/mute/resume, win/lose overlays, mobile/landscape layout, keyboard/touch, reduced-motion and fatal fallbacks. The Blood core has 13 native tests (`blood test` in `swarm/`); the repo end-to-end test is [`tests/swarm_browser_test.mjs`](tests/swarm_browser_test.mjs).

---

# Corpuscle — the original living-drop toy

## Try the 2D toy

Open **[`corpuscle.html`](corpuscle.html)** (or the [live page](https://decrux9812.github.io/corpuscle/corpuscle.html)).

- Opens already flowing: 1,500 red cells tumble through a narrowing capillary.
- **Click a vessel wall** (or click just inside/outside it) to wound it. **Drag along the wall** to widen the wound — a longer drag lays a bigger plug.
- Watch the **gold bloom** spread: that is ADP diffusing through a 96 × 54 chemistry grid. Gold platelets activate, roll to the open edge of the plug, stick and stack. Bright gold = activated; stacked = adhered.
- **White cells** roll along the walls. The nearest one on the injured wall turns toward the wound and sticks.
- As the plug thickens, the open lumen narrows, hydraulic resistance rises, the flow meter falls, red cells jam upstream, and the status chip moves **FLOWING → INJURED → CLOTTING → SEALED**.
- Three quiet sliders (they rise to full opacity on hover or focus):
  - **FLOW** — bulk flow speed, 0.35×–1.8×.
  - **INJURY** — click/poke radius, 3–12 world units.
  - **HEPARIN** — slows activation, ADP release and clot maturation. Still seals, just much later.
- **RESET** returns to the same seed. **COPY LINK** copies the `#seed=…&speed=…&injury=…&hep=…` URL. **?** opens the short explanation sheet.
- Keyboard: `R` reset, `H` toggle heparin, `?` / `I` about.
- The **`NEW · PLAY SWARM 3D ↗`** pill opens the 3D game.

The URL hash plus fixed 1/60 s timestep and seeded randomness make the drop replay identically. Interactive injuries themselves are not encoded in the hash.

## What is actually simulated (in Blood)

All of this lives in [`sim.blood`](sim.blood) and runs as the compiled WebAssembly module:

- **Red cells — 1,500 soft cells.** Overdamped advection in a pressure-driven parabolic flow, deterministic seeded brownian stir, a uniform collision hash (80 × 45 linked-list bins) with one position-based relaxation pass per tick, wall projection against the current lumen, soft white-cell exclusion. Per-cell stretch, orientation and tumble phase are updated from local speed, wall squeeze and shear for the renderer.
- **Platelets — 300.** Resting cells circulate and sense injury/ADP at their grid cell. Activated cells steer for the nearest still-open plug column, adhere at its surface, and deposit a stack increment in that column and its neighbours. Platelets keep releasing ADP while activated, closing the recruitment feedback loop.
- **ADP chemistry — 96 × 54 grid.** Explicit diffusion with a stability-safe coefficient, first-order decay, a continuous release from injured wall cells, and bursts from injury and activation. The injury fields are stored in the same grid.
- **Clot and flow.** The plug is a 96-column thickness/target profile for both walls. Targets form a smooth lens around the wound; adhered platelets build most of it, while ADP-driven fibrin maturation closes the remaining gap (slowed by heparin). Clot fraction is filled target area / total target area. Flow is computed every tick from the relative hydraulic resistance `Σ 1/(half-height)⁴` of the healthy stenosis versus the clot-narrowed lumen. A plug can therefore choke the flow before the last edge of the lens is filled.
- **White cells — 3.** Slow rollers alternating walls; each tick the nearest responder on a side with an open injury slows, turns toward it and sticks. Stuck cells ride outward as the plug thickens; others keep rolling.
- **Determinism.** No hidden global state: the host owns every buffer and passes it in. Randomness is a stateless hash of `(seed, cell, step)`. Same seed + same fixed steps + same injuries = bit-identical world.

The Blood file also exports flat buffers (`rbc`, `plt`, `wbc`, `grid`, `plug`, `geom`, `stats`, `scratch`) through `corpuscle_init`, `corpuscle_step` and `corpuscle_injure`. Every slice crosses as `(pointer, length)` in wasm linear memory.

The **WebGL2 host** in [`web/main.js`](web/main.js) does not simulate anything. It allocates buffers with `blood_alloc`, calls the three Blood exports, uploads the cells from Blood's memory as instanced quads, and paints procedural biconcave red cells, gold platelets, lobed white cells, tissue walls, plug geometry, ADP bloom, flow streaks and a two-level bloom. The 256 × 1 geometry texture Blood writes is what the background shader uses for the final wall shape, so cells and vessel always agree.

## Repo map

```text
swarm.html               ← CORPUSCLE: SWARM — single offline 3D game (open this for the game)
swarm.wasm               ← Blood 3D-game core build artifact (19.6 KB), inlined as base64
swarm/                   ← separate Blood package for the 3D game
  ABI.md                 ← the contract: geometry, buffer layouts, exports, rules, renderer/shell APIs
  swarm.blood            ← 3D streaming cells, platelet swarm, breaches, waves, clot, leaks, combo, win/lose
  swarm_tests.blood      ← 13 native Blood tests (incl. auto-player win, never-hold loss, determinism)
  package.blood
web/swarm.html|swarm.css|swarm-main.js   ← game shell, HUD, reticle, audio, input, wasm loop
web/swarm-render.js      ← custom WebGL2 3D renderer (tube, cells, breaches, swarm, HDR bloom, project)

corpuscle.html           ← the original 2D toy, single offline HTML (120.5 KiB)
sim.wasm                 ← 2D Blood core build artifact (30.4 KiB)
sim.blood                ← 2D simulation, chemistry, collision hash, exports
sim_tests.blood          ← 8 native Blood tests
package.blood
build.py                 ← builds BOTH packages → corpuscle.html + swarm.html (--only swarm is fast)
web/index.html|style.css|main.js   ← 2D host and HUD
tests/browser_test.mjs   ← 2D headless end-to-end (13 checks)
tests/swarm_browser_test.mjs ← 3D game headless end-to-end
tests/render_probe.*     ← renderer-only probe (synthetic buffers, HDR/RGBA8, resize, project, fps)
clip/record.mjs          ← 2D launch-clip recorder (real page, 60 fps deterministic frame stepping)
clip/corpuscle-launch.mp4← 25 s 2D launch clip, 1080p60
clip/make_short.sh       ← builds the punchy 13.9 s 2D Discord cut from the master
clip/corpuscle-short.mp4 ← 13.9 s Discord cut, 1080p60, 8.1 MB (under Discord's 10 MB cap)
clip/short/              ← caption sheet (ASS) and original synth score (score.py)
docs/                    ← 2D + SWARM screenshots
index.html               ← redirect: GitHub Pages root serves swarm.html (the 3D game)
```

## Build

Prerequisites: **Blood 0.0.19+**, **Clang 16+**, **wasm-ld**, Python 3. (On this workstation Blood is at `~/.local/blood` and a relocatable LLVM 21 is at `~/.local/llvmroot`; `build.py` finds both automatically.)

```sh
export PATH="$HOME/.local/blood:$PATH"     # if blood is not on PATH
python3 build.py                           # builds sim.wasm + swarm.wasm, writes corpuscle.html + swarm.html
python3 build.py --only swarm              # rebuild just the 3D game (blood + renderer + shell → swarm.html)
python3 build.py --skip-wasm               # re-inline host changes without rebuilding wasm
```

If tools are elsewhere, set `BLOOD=/path/to/blood`, `BLOOD_CC=/path/to/clang`, `BLOOD_WASM_LD=/path/to/wasm-ld`. `python3 build.py --skip-wasm` re-inlines both hosts around the existing wasms. The build is byte-for-byte reproducible with the same toolchain.

## Tests

```sh
blood test              # 8 native 2D tests (also: blood check, blood lint)
(cd swarm && blood test) # 13 native SWARM tests (also: blood check, blood lint)
```

Covered in Blood: unwounded flow and bounded cells, full 1,500/300 pool finiteness and separation, deterministic replay before and after a wound, wound → ADP → plug → seal inside a promised window, low flow after sealing, platelet adhesion, white-cell sticking, heparin slowing, reset clearing every trace, dragged/multi-wall target accumulation, and ADP diffusing into uninjured columns.

Browser end-to-end (needs Node 22+, Chrome/Chromium and `playwright-core`):

```sh
PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs \
CHROME=/path/to/chrome REQUIRE_FPS=58 \
node tests/browser_test.mjs
```

13 checks: offline single-file load with zero network requests and zero console errors; full world at start; real rAF rate; real pointer click; in-browser tick cost; clot climb / flow choke / white cell / `SEALED` DOM + milestone + hint; immediate reset HUD; real drag wound + eventual seal; exact replay of two same-seed runs and divergence for another seed; heparin comparison; sliders/keyboard/info sheet/copy link; portrait-phone layout bounds.

The test prints the renderer and measured numbers rather than baking machine-specific values into assertions. `SOFTWARE=1` forces SwiftShader if no GPU is available.

3D game end-to-end:

```sh
PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs CHROME=/path/to/chrome REQUIRE_FPS=58 \
node tests/swarm_browser_test.mjs
```

Covers single offline load / zero console errors & network, attract-mode freeze, real rAF rate, Start, breach spawn + leak, real pointer focus/hold/seal + HUD popup, hold/focus gating, auto-play through all five waves to the `HEMOSTASIS ACHIEVED` overlay, never-hold run to `EXSANGUINATED`, pause/mute/New Drop/Play Again, and phone layout. The renderer-only probe is `node tests/render_probe.mjs play hold win` (HDR, RGBA8 fallback, resize, projection, DPR cap, dispose, fps).

To rebuild the launch clip (GPU with Vulkan recommended):

```sh
PLAYWRIGHT_CORE=/path/to/playwright-core/index.mjs CHROME=/path/to/chrome \
node clip/record.mjs --out clip/corpuscle-launch.mp4
```

It drives the real page for 1,140 frame-stepped, exactly-one-tick-per-frame compositor screenshots (4.8 s click, virtual clock so HUD/milestone/ripple land deterministically), drops the page's cursor-ring overlay at 18.55 s, overlays the closing title card at 19.0 s, repeats that static real frame to fill the last 360 slots, and encodes with ffmpeg. Every non-title frame is a distinct real frame.

To rebuild the 13.9 s Discord cut (needs ffmpeg with libass and numpy; ~30 s):

```sh
sh clip/make_short.sh        # clip/corpuscle-short.mp4
```

It takes the best 10.4 s from the master (flow → poke → platelet plug → flow chokes → `HEMOSTASIS COMPLETE`), hard-cuts to 3.5 s of the real title card, adds crisp captions in `clip/short/captions.ass`, and lays an original numpy-synthesised score (`clip/short/score.py`: heartbeat, poke click, riser, seal chime, title sub-drop). Two-pass H.264 at 4.6 Mbps + AAC 128k keeps it at **8,078,709 bytes** (7.7 MiB).

## Measured on this machine

Measured with Chrome 159 headless (`--use-angle=vulkan --enable-gpu`, ANGLE Vulkan 1.4, **AMD Radeon Pro W6400 / RADV**), 1920 × 1080, DPR 1. Numbers are from this workstation only — frame rate and timings are hardware/driver dependent.

### CORPUSCLE: SWARM (3D game)

| Measurement | Result |
|---|---|
| Offline HTML, uncompressed | **237,569 bytes** (232.0 KiB) |
| Blood WebAssembly module | **19,606 bytes** (19.1 KiB) — 3D game core |
| Live render rate at 1080p | **60.00 fps** attract and **60.00 fps** play (rAF, 122 frames / 2.02 s and 92 frames / 1.52 s) |
| Renderer-only probe (uncapped) | **~156 fps** average at 1080p HDR, MSAA 4x — plenty of headroom for 60 Hz |
| Blood tick | **0.18–0.20 ms/tick** (Node WASM, 3,274-tick auto-player win; 1,820 ambient cells + 32 swarm + 7 breach/wave logic) |
| Auto-play, seed `0xC0FFEE` | **win in 54.57 s / 3,274 ticks** — 18 seals, score **21,106**, max combo ×5, blood 80.17 % |
| Never-hold run | **loses in 48.07 s** — blood 0, wave 1, score 0 |
| Browser end-to-end | **12/12 checks pass** (`tests/swarm_browser_test.mjs`, ~40 s): offline/zero errors, attract, Start, rAF 60, real pointer seal, focus gating, full 5-wave win overlay, seeds/pause/mute, lose overlay, mobile HUD/start fit, zero network |
| Native Blood tests | **13/13 pass** (`swarm/swarm_tests.blood`), `blood check` + `lint` clean |
| Renderer probe | HDR + RGBA8 fallback, resize, subarrays, NaN guard, DPR cap, dispose, project() — pass |

### Corpuscle (2D toy)

| Measurement | Result |
|---|---|
| Offline HTML, uncompressed | **123,401 bytes** (120.5 KiB) |
| Blood WebAssembly module | **31,103 bytes** (30.4 KiB) |
| Live render rate at 1080p | **59.6–60.0 fps** (60 Hz rAF, 150–152 frames / 2.5 s) |
| Blood tick, worst pool + grid | **0.43 ms/tick** average over 360 ticks in-browser (budget < 8 ms) |
| Default click → `SEALED` | ≈ 5.7 s of simulated time; test allows 3–13 s |
| Drag wound (target ≈5× a single click) | seals within 40 s of simulated time |
| Browser end-to-end | **13/13 checks pass** (`tests/browser_test.mjs`) |
| Native Blood tests | **8/8 pass** (`sim_tests.blood`), `blood check` + `lint` clean |
| Launch clip | 25.000 s, 1,500 frames, 1920 × 1080, 60 fps H.264 High, yuv420p / BT.709, **44.9 MB** (44,930,971 bytes) |
| Punchy Discord cut | 13.900 s, 834 frames, 1920 × 1080, 60 fps, AAC stereo 128k, captions + original score, **8.08 MB** (8,078,709 bytes; 7.7 MiB — under Discord's default 10 MB upload cap) |

Frame rates are measured on this machine, not universal promises. The clips and SWARM screenshots are from real runs, not mockups.

## Design notes / limits

**Corpuscle (2D toy)**
- A two-dimensional toy, not a full circulatory model. Red-cell collisions are a single soft relaxation pass, platelets do not collide with red cells while activated, and platelet activation assumes well-mixed local ADP rather than receptor kinetics.
- Clot targets are deliberately generous so a single poke visibly chokes the lumen like a sealing plug; real haemostasis is far more local and regulated.
- White-cell sticking is a deterministic nearest-responder rule, not rolling adhesion chemistry.
- Heparin is a slider that changes rate constants. No accounts, leaderboards, multiplayer, persistence, analytics or network code.
- The built-in title card and cursor ring are production hooks used by the clip recorder; normal visitors never see them.

**CORPUSCLE: SWARM (3D game)**
- Real gameplay state lives in Blood: wave schedule, breach placement/leak, hold-gated clot growth, combo/score, blood volume, win/lose. The JS shell only maps pointer pixels → focused breach using the renderer's projection, routes input, and paints HUD/audio.
- The 3D tube and cells are a cinematic capillary, not a CFD solve: ambient cells advect along the shared curved-centreline profile; they do not collide with one another. Breaches are camera-facing wall impostors; the 32-platelet swarm is a simulated homing/orbit cloud rather than individually colliding bodies.
- Camera-facing breach placement is deliberate so every threat is visible and targetable at 1080p and on phones.
- The game is offline and single-player; the only thing persisted locally is the mute preference. No backend, analytics, accounts, leaderboards or paid assets.
- The three.js-free WebGL2 renderer has a software fallback path but full visual/HDR quality needs WebGL2 with float render targets (or `EXT_color_buffer_half_float` / `RGBA8` fallback).
- Built collaboratively by a subagent swarm against `swarm/ABI.md`: Blood core (tests + wasm), WebGL2 renderer, shell/HUD/audio, QA/visual screenshots; integrated and end-to-end verified by the main agent.

## License

MIT — see [LICENSE](LICENSE).

With thanks to the [Blood](https://github.com/anomalyco/blood) language and [blood-lang.org](https://blood-lang.org); the split of a Blood WASM simulation core beside a thin WebGL host follows the path shown by [mandelblood](https://github.com/fbehrens/mandelblood).

**CORPUSCLE: SWARM** was built by a swarm: `blood-core` (simulation + 13 Blood tests + wasm), `renderer` (custom WebGL2 3D, HDR bloom, tube/impostors), `game-shell` (HUD, reticle, input, audio, lifecycle), `swarm-qa` (headless end-to-end + visual proof), under a written ABI contract (`swarm/ABI.md`).
