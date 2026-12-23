#!/usr/bin/env python3
"""Build Corpuscle + CORPUSCLE: SWARM: Blood -> WebAssembly, then inline into offline HTML files.

Usage:
    python3 build.py                 # builds sim.wasm/swarm.wasm, writes corpuscle.html + swarm.html
    python3 build.py --skip-wasm     # reuse existing wasm builds
    python3 build.py --only swarm    # rebuild just the 3D game
    python3 build.py --out FILE

Requires the `blood` compiler (0.0.19+), Clang 16+ and wasm-ld. Set BLOOD_CC and
BLOOD_WASM_LD if they are not on PATH (see README.md).
"""
from __future__ import annotations

import argparse
import base64
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def find_blood() -> str:
    env = os.environ.get("BLOOD")
    if env:
        return env
    for cand in (shutil.which("blood"), str(Path.home() / ".blood" / "bin" / "blood"), str(Path.home() / ".local" / "blood" / "blood")):
        if cand and Path(cand).exists():
            return cand
    raise SystemExit("blood compiler not found. Install it from https://github.com/anomalyco/blood and set BLOOD=/path/to/blood if needed.")


def local_llvm() -> Path | None:
    """This workstation keeps a relocatable LLVM under ~/.local/llvmroot."""
    root = Path.home() / ".local" / "llvmroot" / "usr" / "lib" / "llvm-21" / "bin"
    return root if (root / "clang").exists() else None


def ensure_tools(env: dict[str, str]) -> None:
    llvm = local_llvm()
    if llvm:
        # A tiny wrapper makes clang use lld (GNU ld.bfd trips over Blood's runtime TLS).
        wrapper_dir = Path(tempfile.mkdtemp(prefix="corpuscle-cc-"))
        wrapper = wrapper_dir / "clang"
        wrapper.write_text(
            "#!/bin/sh\n"
            f'export PATH="{llvm}:$PATH"\n'
            f'exec "{llvm / "clang"}" -fuse-ld=lld "$@"\n'
        )
        wrapper.chmod(0o755)
        env.setdefault("BLOOD_CC", str(wrapper))
        env["PATH"] = f"{wrapper_dir}:{llvm}:{env.get('PATH', '')}"
        if not env.get("BLOOD_WASM_LD"):
            wl = llvm / "wasm-ld"
            if wl.exists():
                env["BLOOD_WASM_LD"] = str(wl)
    if "BLOOD_WASM_LD" not in env and not shutil.which("wasm-ld"):
        for p in (Path.home() / ".rustup").glob("toolchains/*/lib/rustlib/*/bin/gcc-ld/wasm-ld"):
            env["BLOOD_WASM_LD"] = str(p)
            break
    if "BLOOD_CC" not in env and not shutil.which("clang"):
        raise SystemExit("clang not found. Install Clang 16+ or set BLOOD_CC=/path/to/clang.")
    if "BLOOD_WASM_LD" not in env and not shutil.which("wasm-ld"):
        raise SystemExit("wasm-ld not found. Install LLVM or set BLOOD_WASM_LD=/path/to/wasm-ld.")


def build_wasm(out: Path, pkg: Path = ROOT) -> None:
    env = os.environ.copy()
    ensure_tools(env)
    cmd = [find_blood(), "build", ".", "--target", "wasm32-unknown-unknown", "--emit", "cdylib", "--opt", "3", "-o", str(out)]
    print("$", " ".join(cmd), "(cwd %s)" % pkg, flush=True)
    proc = subprocess.run(cmd, cwd=pkg, env=env)
    if proc.returncode != 0:
        raise SystemExit(proc.returncode)


def inline(html_path: Path, replacements: dict[str, str], out_path: Path) -> tuple[int, int]:
    html = html_path.read_text(encoding="utf-8")
    for marker, value in replacements.items():
        if marker not in html:
            raise SystemExit(f"placeholder {marker} missing from {html_path}")
        html = html.replace(marker, value)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(html, encoding="utf-8")
    return out_path.stat().st_size, html.count("__")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--skip-wasm", action="store_true", help="reuse existing sim.wasm and swarm.wasm")
    ap.add_argument("--out", default=str(ROOT / "corpuscle.html"), help="output HTML for the 2D Corpuscle toy")
    ap.add_argument("--swarm-out", default=str(ROOT / "swarm.html"), help="output HTML for CORPUSCLE: SWARM (3D game)")
    ap.add_argument("--only", choices=["corpuscle", "swarm"], default=None, help="build just one HTML (wasms both build unless --skip-wasm)")
    args = ap.parse_args()

    sim_wasm = ROOT / "sim.wasm"
    swarm_wasm = ROOT / "swarm.wasm"
    if not args.skip_wasm:
        if args.only in (None, "corpuscle"):
            build_wasm(sim_wasm)
        if args.only in (None, "swarm"):
            build_wasm(swarm_wasm, ROOT / "swarm")
    for w in (sim_wasm, swarm_wasm):
        if not w.exists():
            raise SystemExit(f"{w} not found; run without --skip-wasm first.")

    if args.only in (None, "corpuscle"):
        b64 = base64.b64encode(sim_wasm.read_bytes()).decode("ascii")
        js = (ROOT / "web" / "main.js").read_text(encoding="utf-8")
        if "</script" in js.lower():
            raise SystemExit("web/main.js contains a literal closing script tag")
        out = inline(ROOT / "web" / "index.html", {
            "__CSS__": (ROOT / "web" / "style.css").read_text(encoding="utf-8"),
            "__WASM_BASE64__": b64,
            "__JS__": js,
        }, Path(args.out))
        print(f"corpuscle: wasm {sim_wasm.stat().st_size:,} B -> {Path(args.out)} ({out[0]:,} B)")

    if args.only in (None, "swarm"):
        # The 3D game has its own Blood package and its own host bundle:
        # swarm.html = shell CSS + shell DOM + wasm(base64) + renderer JS + shell JS.
        sb64 = base64.b64encode(swarm_wasm.read_bytes()).decode("ascii")
        renderer_js = (ROOT / "web" / "swarm-render.js").read_text(encoding="utf-8")
        main_js = (ROOT / "web" / "swarm-main.js").read_text(encoding="utf-8")
        for name, js in (("swarm-render.js", renderer_js), ("swarm-main.js", main_js)):
            if "</script" in js.lower():
                raise SystemExit(f"web/{name} contains a literal closing script tag")
        out = inline(ROOT / "web" / "swarm.html", {
            "__SWARM_CSS__": (ROOT / "web" / "swarm.css").read_text(encoding="utf-8"),
            "__SWARM_WASM_BASE64__": sb64,
            "__SWARM_RENDERER_JS__": renderer_js,
            "__SWARM_MAIN_JS__": main_js,
        }, Path(args.swarm_out))
        print(f"swarm    : wasm {swarm_wasm.stat().st_size:,} B -> {Path(args.swarm_out)} ({out[0]:,} B)")

    return 0


if __name__ == "__main__":
    sys.exit(main())
