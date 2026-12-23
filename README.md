# Corpuscle

**A living drop of blood — now a 3D blood game. Both written in Blood.**

Two Blood builds, one obsession — plus a new red-cell arcade game:

| | What | Live | Single offline file |
|---|---|---|---|
| **CORPUSCLE: SWARM — THE LAST CLOT** | A story-driven 3D blood game. 03:07 AM: Maya, 29, hit-and-run. You are 32 platelets inside her torn capillary. Seal five chapters of breaches before her blood runs out. | **[decrux9812.github.io/corpuscle](https://decrux9812.github.io/corpuscle/)** | [`swarm.html`](swarm.html) · 280.8 KiB · 19.6 KiB wasm |
| **Corpuscle** | The original living-drop toy. Poke a capillary wall, platelets pile up, a clot forms, flow chokes. | [corpuscle.html](https://decrux9812.github.io/corpuscle/corpuscle.html) | [`corpuscle.html`](corpuscle.html) · 120.5 KiB · 30.4 KiB wasm |
| **LAST BEAT — A RED-CELL ODYSSEY** | A rhythm arcade game: you are RBC-7, the last oxygen-carrying red cell in a body with sixty seconds to live. Ride three acts and hit ten beats to restart the heart. | **[decrux9812.github.io/corpuscle/last-beat](https://decrux9812.github.io/corpuscle/last-beat/)** | [`last-beat/index.html`](last-beat/index.html) · 141.9 KiB · WebGL2 |

**Repo:** [github.com/DECRUX9812/corpuscle](https://github.com/DECRUX9812/corpuscle)

The Blood builds are self-contained offline HTML files: simulation + tests compiled from **Blood → WebAssembly**, painted by a thin WebGL2 host. No server, CDN, accounts or network. The 3D game was built by two subagent swarms against written contracts: v1 core/renderer/shell/QA (`swarm/ABI.md`), then v2 story + true-3D graphics (`swarm/V2_BRIEF.md`).

> Corpuscle is a simplified, scientifically inspired toy. It is **not** a medical device and **not** medical advice.

**Videos:** [25 s 2D launch clip](clip/corpuscle-launch.mp4) · [13.9 s 2D Discord cut (8.1 MB, captions + score)](clip/corpuscle-short.mp4)

---

## LAST BEAT — a red-cell odyssey

A standalone rhythm arcade game (WebGL2, no Blood, no dependencies): you are **RBC-7**, the last oxygen-carrying red cell in a body with sixty seconds to live. Ride the bloodstream through **The Artery**, **The Capillary** and **The Heart**, then hit ten beats on the mark to **Restart the Heart**.

**▶ Play: [decrux9812.github.io/corpuscle/last-beat](https://decrux9812.github.io/corpuscle/last-beat/)** · single offline file [`last-beat/index.html`](last-beat/index.html) · 141.9 KiB

![LAST BEAT title](last-beat/screenshots/title.jpg)
![LAST BEAT finale — Restart the Heart](last-beat/screenshots/finale-restart-the-heart.jpg)

Move with mouse, touch drag, or WASD/arrows. Surge on the beat with Space, click, tap, or the on-screen SURGE button: a perfect surge shatters clots, pulls in oxygen, and builds the combo. Collect cyan oxygen orbs, avoid dark clots and yellow crystals, and pass pulse gates on the beat. Includes procedural WebAudio heartbeat music and SFX, SA NODE / RBC-7 story subtitles, act cards, ranks, a 1200×630 share-card PNG export, copy-result text, localStorage bests, Endless mode, and a mobile layout. Source, build script and screenshots live in [`last-beat/`](last-beat/).

---

# CORPUSCLE: SWARM — THE LAST CLOT (3D story game)

![CORPUSCLE: SWARM — The Last Clot start screen](docs/swarm-start.jpg)
![CORPUSCLE: SWARM — chapter card, Trauma Bay 2](docs/swarm-story.jpg)
![CORPUSCLE: SWARM gameplay — bleeding breaches, 3D cells, gold swarm](docs/swarm-play.jpg)
![CORPUSCLE: SWARM — hold to seal, reticle ring fills](docs/swarm-hold.jpg)
![CORPUSCLE: SWARM — HEMOSTASIS ACHIEVED](docs/swarm-win.jpg)

**A story-driven 3D blood game written in Blood.**

> **03:07 AM. Trauma Bay 2.** Maya, 29, hit-and-run on a night ride. One capillary is tearing. You are not the surgeon. You are not the scalpel. You are **thirty-two platelets** inside her leg — and the clock is bleeding out.

**The story:** five chapters, `THE FIRST TEAR` → `PRESSURE DROP` → `THE CASCADE` → `RUPTURE` → `THE LAST WALL`. Between waves the game freezes for a cinematic chapter card (with a pulled-back 3D camera): an ER timestamp, one story beat, and a radio line from `TRAUMA 2`. During play a patient monitor derives Maya's BP and HR from blood volume, and a live radio ticker reacts to seals, waves and low blood. Winning ends with *“The bleeding stops. Maya's pressure climbs. In the OR they buy three hours — and she gets them. Thirty-two platelets were enough.”* Losing ends in Bay 2, with the monitor flatlining before the OR is ready. It is a simplified drama, clearly labelled **not medical advice**.

- **AIM** — move the reticle with mouse, touch, or arrows/WASD. It snaps to the nearest bleeding breach within a generous radius.
- **HOLD** — hold click, touch, or `Space`. Your swarm streams to the breach and builds a fibrin clot; the reticle ring fills as the clot grows.
- **SEAL** — close every breach across **5 waves (2 / 3 / 4 / 4 / 5 = 18 breaches)** before blood volume hits zero. Fast seals stack a combo up to ×5. Wave 5 ends with a **RUPTURE**.
- **WIN → `HEMOSTASIS ACHIEVED`** · **LOSE → `EXSANGUINATED`** · `P` / `Esc` pause · `M` mute · seed in URL hash (`#seed=…`), Play Again increments, New Drop rolls a new seed.
- Audio is an original WebAudio synth born on the Start click: hold ticks, seal chords, breach alarm, rupture warning, low-blood heartbeat, wave/win/lose stingers, mute toggle.

### What is simulated in Blood (`swarm/swarm.blood`)

- **1,600 red cells + 220 ambient platelets** stream through a 3D curved capillary (shared tube geometry with a stenosis) — position, tumble, stretch, shade and size are computed in Blood every tick and written to flat f32 buffers.
- **32-platelet player swarm** eases from its hover cloud around tube centre to a tight, glowing attack orbit around the focused breach when you hold; brightness/orbit tighten with the simulation of focus + hold.
- Chapter pacing: five waves (2/3/4/4/5 breaches). Story cards freeze the step clock at wave starts 2–5; the Blood state is fresh (`waveClock=0, waveSpawned=0, waveState=0`) when the player resumes.
- **7 breach slots** drive the whole game in Blood: deterministic seeded placement on the camera-facing wall, five-wave spawn schedule, rupture, vector/AI-free blood leak at `(0.95 + 0.14·wave) · (0.25 + 0.75·(1−clot)) · size`, hold-gated clot fill, combo window 5.5 s, score, 7 blood regen on wave clear, win/lose and freeze.
- **Determinism:** stateless hash seeds every spawn/placement, fixed 1/60 dt, no hidden globals. Same seed + same inputs = identical world. Auto-play from seed `0xC0FFEE` wins in **54.57 s / 3,274 ticks**: 18 seals, score **21,106**, max combo ×5, 80.17 % blood. Never holding loses at **48.07 s** on wave 1.

The Blood core exports just two functions over host-owned buffers:

```text
swarm_init(seed, rbc, plt, swarm, breach, game) -> u32
swarm_step(seed, step, mode, hold, focus, speed, rbc, plt, swarm, breach, game) -> u32
```

See [`swarm/ABI.md`](swarm/ABI.md) for layouts, geometry and exact rules; it is the contract the core, renderer and shell were built against independently.

### What the WebGL2 host paints (`web/swarm-render.js`, v2)

No Three.js, no libraries, no assets. A custom 3D pipeline:

- **True 3D cells:** 1,600 instanced parametric **biconcave red-cell meshes** (288 tris each, analytic normals, full 3D tumble from Blood's phase, axial stretch), wrapped-subsurface crimson shading, central pallor, Fresnel rim, wet specular, depth-tested occlusion. Ambient platelets are true 3D gold meshes.
- **Glassy capillary:** inner membrane + thick outer wall with screen-space chromatic refraction of the resolved scene behind the front wall, Fresnel reflections, two-light specular, flowing plasma filaments, hold-driven gold shimmer, depth fog and visible stenosis.
- **Volumetric breaches:** torn-rim breach geometry anchored to the wall normal, 44 instanced lumpy 3D fibrin spheres per breach that grow rim→centre as `clot` → 1, glowing sealed pulse, plus up to 26 parabolic 3D leak droplets per bleeding breach.
- **Swarm & ambient life:** 32 solid 3D gold cores inside additive halos with velocity streak ribbons; 140 plasma dust streaks; 10 pale white-cell spheres drifting inside the lumen (visual only); bokeh orbs and light shafts in surrounding tissue.
- **Cinematic camera + post:** story mode pulls the camera back with DOF/bokeh (`frame.story = 1`), parallax and idle drift; ACES tonemap, quarter+eighth bloom, smooth 5-pass anamorphic gold streak, radial chromatic aberration, danger/win/lose/story grading, vignette and grain. HDR RGBA16F scene with RGBA8 fallback, DPR cap, exact `project()` targeting.
### Shell, HUD & controls (`web/swarm.html|css|main.js`)

Story-led title screen over live attract mode, glass HUD (chapter label, wave pips, score, combo ×N + timer bar, blood volume bar, breach counter, patient BP/HR vitals derived from blood, `TRAUMA 2` radio ticker, AND a small rail legend), story chapter cards with Continue, snapping SVG reticle with `HOLD TO SEAL`/`SEALING %` ring, floating seal popups, rupture banners, pause screen, `HEMOSTASIS ACHIEVED` / `EXSANGUINATED` epilogue sheets with stats, Play Again / New Drop, mute, link back to the 2D toy, responsive down to 320 px, reduced-motion, focus-visible rings, aria-live announcements, zero network requests.

Shell probes covered 204 assertions in v1 plus story-card hold/Continue, vitals, radio lines, epilogues, keyboard/touch and overlay layouts in v2. The Blood core has 13 native tests (`blood test` in `swarm/`); the repo end-to-end test is [`tests/swarm_browser_test.mjs`](tests/swarm_browser_test.mjs) (**12/12 pass**).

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
  ABI.md                 ← v1 contract: geometry, buffer layouts, exports, rules, renderer/shell APIs
  V2_BRIEF.md            ← v2 story copy + next-level graphics contract (frame.story, true-3D pipeline)
  swarm.blood            ← 3D streaming cells, platelet swarm, breaches, waves, clot, leaks, combo, win/lose
  swarm_tests.blood      ← 13 native Blood tests (incl. auto-player win, never-hold loss, determinism)
  package.blood
web/swarm.html|swarm.css|swarm-main.js   ← game shell, HUD, reticle, audio, input, wasm loop
web/swarm-render.js      ← v2 custom WebGL2 3D renderer (true-3D cells, glass refraction, clot mass, DOF, ACES, project)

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
docs/                    ← 2D screenshots + SWARM start/story/play/hold/win stills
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
| Offline HTML, uncompressed | **287,476 bytes** (280.8 KiB) |
| Blood WebAssembly module | **19,606 bytes** (19.1 KiB) — 3D game core |
| Live render rate at 1080p | **59.5–60.0 fps** attract / **60.00 fps** play (60 Hz rAF in QA run; integrated uncapped 131–206 fps) |
| Renderer-only probe v2 (uncapped) | **~111 fps** average at 1080p HDR, MSAA 4x (play 116, hold 118, story 104, win 106; RGBA8 fallback clean) |
| Blood tick | **0.18–0.20 ms/tick** (Node WASM, 3,274-tick auto-player win; 1,820 ambient cells + 32 swarm + 7 breach/wave logic) |
| Auto-play, seed `0xC0FFEE` | **win in 54.57 s / 3,274 ticks** — 18 seals, score **21,106**, max combo ×5, blood 80.17 % |
| Never-hold run | **loses in 48.07 s** — blood 0, wave 1, score 0 |
| Browser end-to-end | **12/12 checks pass** (`tests/swarm_browser_test.mjs`, ~40 s): offline/zero errors, attract, Start, rAF 60, real pointer seal, focus gating, full 5-wave win overlay, seeds/pause/mute, lose overlay, mobile HUD/start fit, zero network |
| Story checks (probe) | chapter hold freezes stepping while rendering, Click/Enter/Space/`dismissStory` Continue, chapter 2–5 copy, vitals/radio priority, win/lose epilogues, card text fits at 1920×1080/1366×768/390×844/320×568/844×390 |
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
- Real gameplay state lives in Blood: wave schedule, breach placement/leak, hold-gated clot growth, combo/score, blood volume, win/lose. The JS shell maps pointer pixels → focused breach using the renderer's projection, routes input, freezes the step clock at story cards, and paints HUD/audio. Story copy, chapter cards, vitals and radio lines are shell data (not blood simulation).
- The 3D cells are real meshes now, but the surrounding fiction stays honest: five waves, five chapters, one simplified capillary; no claims of clinical accuracy.
- The 3D tube is a cinematic capillary, not a CFD solve: ambient cells advect along the shared curved-centreline profile; they do not collide with one another. Breaches sit on the camera-facing wall; the 32-platelet swarm is a simulated homing/orbit cloud rather than individually colliding bodies. Red cells/platelets are true 3D meshes, the glass front uses screen-space refraction, and clots/leaks are 3D instanced masses/droplets.
- Camera-facing breach placement is deliberate so every threat is visible and targetable at 1080p and on phones.
- The game is offline and single-player; the only thing persisted locally is the mute preference. No backend, analytics, accounts, leaderboards or paid assets.
- The three.js-free WebGL2 renderer has a software fallback path but full visual/HDR quality needs WebGL2 with float render targets (or `EXT_color_buffer_half_float` / `RGBA8` fallback).
- Built collaboratively by a subagent swarm against `swarm/ABI.md`: Blood core (tests + wasm), WebGL2 renderer, shell/HUD/audio, QA/visual screenshots; integrated and end-to-end verified by the main agent.

## License

MIT — see [LICENSE](LICENSE).

With thanks to the [Blood](https://github.com/anomalyco/blood) language and [blood-lang.org](https://blood-lang.org); the split of a Blood WASM simulation core beside a thin WebGL host follows the path shown by [mandelblood](https://github.com/fbehrens/mandelblood).

**CORPUSCLE: SWARM** v1 was built by a swarm: `blood-core` (simulation + 13 Blood tests + wasm), `renderer` (custom WebGL2 3D, HDR bloom, tube/impostors), `game-shell` (HUD, reticle, input, audio, lifecycle), `swarm-qa` (headless end-to-end + visual proof), under `swarm/ABI.md`. v2 — *THE LAST CLOT* story and next-level graphics — was built by `story-shell` (narrative cards, vitals, radio, epilogues, story holds) and `renderer-v2` (true-3D cells, glassy capillary refraction, 3D fibrin/leak masses, DOF, ACES, anamorphic bloom) under `swarm/V2_BRIEF.md`.
