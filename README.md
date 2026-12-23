# Corpuscle

**A living drop of blood in your browser. Poke a capillary wall, platelets pile up, a clot forms, flow chokes. Written in Blood.**

**Poke it live:** [decrux9812.github.io/corpuscle](https://decrux9812.github.io/corpuscle/)  
**Repo:** [github.com/DECRUX9812/corpuscle](https://github.com/DECRUX9812/corpuscle)

Open **[`corpuscle.html`](corpuscle.html)**. It is one self-contained, offline HTML file — no server, no CDN, no accounts.

[![Corpuscle live](docs/screenshot-live.jpg)](https://decrux9812.github.io/corpuscle/)

**Videos:** [25 s launch clip](clip/corpuscle-launch.mp4) · [13.9 s punchy Discord cut — 8.1 MB, captions + score](clip/corpuscle-short.mp4)

> Corpuscle is a simplified, scientifically inspired toy. It is **not** a medical device and **not** medical advice.

![Corpuscle, live capillary](docs/screenshot-live.jpg)
![Corpuscle, sealed](docs/screenshot-sealed.jpg)

## Try it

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
corpuscle.html          ← single offline build (open this)
sim.wasm                 ← Blood build artifact (31 KB), inlined into the HTML as base64
sim.blood                ← simulation, chemistry, collision hash, exports
sim_tests.blood          ← Blood unit/integration tests
package.blood            ← Blood package manifest
build.py                 ← builds wasm, inlines CSS + JS + wasm into corpuscle.html
web/index.html|style.css|main.js   ← source of the host and HUD
tests/browser_test.mjs   ← headless Chrome end-to-end + perf checks
clip/record.mjs          ← launch-clip recorder (real page, 60 fps deterministic frame stepping)
clip/corpuscle-launch.mp4← 25 s launch clip, 1920 × 1080, 60 fps H.264
clip/make_short.sh       ← builds the punchy 13.9 s Discord cut from the master
clip/short/              ← caption sheet (ASS) and original synth score (score.py)
clip/corpuscle-short.mp4 ← 13.9 s Discord cut, 1080p60, 8.1 MB (under Discord's 10 MB limit)
docs/                    ← screenshots
index.html               ← redirect so GitHub Pages serves corpuscle.html at the repo root
```

## Build

Prerequisites: **Blood 0.0.19+**, **Clang 16+**, **wasm-ld**, Python 3. (On this workstation Blood is at `~/.local/blood` and a relocatable LLVM 21 is at `~/.local/llvmroot`; `build.py` finds both automatically.)

```sh
export PATH="$HOME/.local/blood:$PATH"     # if blood is not on PATH
python3 build.py                           # rebuilds sim.wasm and corpuscle.html
```

If tools are elsewhere, set `BLOOD=/path/to/blood`, `BLOOD_CC=/path/to/clang`, `BLOOD_WASM_LD=/path/to/wasm-ld`. `python3 build.py --skip-wasm` re-inlines the host around the existing `sim.wasm`. The build is byte-for-byte reproducible with the same toolchain.

## Tests

```sh
blood test              # 8 native Blood tests (also: blood check, blood lint)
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

Measured with Chrome 159 headless (`--use-angle=vulkan --enable-gpu`, ANGLE Vulkan 1.4, **AMD Radeon Pro W6400 / RADV**), 1920 × 1080, DPR 1:

| Measurement | Result |
|---|---|
| Single offline HTML, uncompressed | **121,976 bytes** (119.1 KiB) |
| Blood WebAssembly module | **31,103 bytes** (30.4 KiB) |
| Live render rate at 1080p | **60.00 fps** (rAF, 152 frames over 2.52 s) — 60 Hz display rate, one tick/frame headroom |
| Blood tick, worst pool + grid | **0.381 ms/tick** average over 360 ticks in-browser (budget < 8 ms) |
| Default click → `SEALED` | ≈ 5.7 s of simulated time; test allows 3–13 s |
| Drag wound (target ≈5× a single click) | seals within 40 s of simulated time |
| Launch clip | 25.000 s, 1,500 frames, 1920 × 1080, 60 fps H.264 High, yuv420p / BT.709, **44.9 MB** (44,930,971 bytes) |
| Punchy Discord cut | 13.900 s, 834 frames, 1920 × 1080, 60 fps, AAC stereo 128k, captions + original score, **8.08 MB** (8,078,709 bytes; 7.7 MiB — fits Discord's default 10 MB upload cap) |

Frame rate is hardware- and driver-dependent; this is one measured machine, not a universal promise. The clip's title card and `SEALED` hold are visible evidence of that machine's run, not a mockup.

## Design notes / limits

- A two-dimensional toy, not a full circulatory model. Red-cell collisions are a single soft relaxation pass, platelets do not collide with red cells while activated, and platelet activation assumes well-mixed local ADP rather than receptor kinetics.
- Clot targets are deliberately generous so a single poke visibly chokes the lumen like a sealing plug; real haemostasis is far more local and regulated.
- White-cell sticking is a deterministic nearest-responder rule, not rolling adhesion chemistry.
- No accounts, leaderboards, multiplayer, persistence, analytics or network code. Heparin is a slider that changes rate constants.
- The built-in title card and cursor ring are production hooks used by the clip recorder; normal visitors never see them.

## License

MIT — see [LICENSE](LICENSE).

With thanks to the [Blood](https://github.com/anomalyco/blood) language and [blood-lang.org](https://blood-lang.org); the split of a Blood WASM simulation core beside a thin WebGL host follows the path shown by [mandelblood](https://github.com/fbehrens/mandelblood).
