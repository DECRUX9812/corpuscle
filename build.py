#!/usr/bin/env python3
"""Build Corpuscle: Blood -> WebAssembly, then inline everything into one offline HTML file.

Usage:
    python3 build.py                 # build sim.wasm, write corpuscle.html
    python3 build.py --skip-wasm     # reuse existing sim.wasm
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


def build_wasm(out: Path) -> None:
    env = os.environ.copy()
    ensure_tools(env)
    cmd = [find_blood(), "build", ".", "--target", "wasm32-unknown-unknown", "--emit", "cdylib", "--opt", "3", "-o", str(out)]
    print("$", " ".join(cmd), flush=True)
    proc = subprocess.run(cmd, cwd=ROOT, env=env)
    if proc.returncode != 0:
        raise SystemExit(proc.returncode)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--skip-wasm", action="store_true", help="reuse an existing sim.wasm")
    ap.add_argument("--out", default=str(ROOT / "corpuscle.html"), help="output HTML file")
    args = ap.parse_args()

    wasm = ROOT / "sim.wasm"
    if not args.skip_wasm:
        build_wasm(wasm)
    if not wasm.exists():
        raise SystemExit(f"{wasm} not found; run without --skip-wasm first.")

    html = (ROOT / "web" / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "web" / "style.css").read_text(encoding="utf-8")
    js = (ROOT / "web" / "main.js").read_text(encoding="utf-8")
    b64 = base64.b64encode(wasm.read_bytes()).decode("ascii")
    for marker in ("__CSS__", "__WASM_BASE64__", "__JS__"):
        if marker not in html:
            raise SystemExit(f"placeholder {marker} missing from web/index.html")
    if "</script" in js.lower():
        raise SystemExit("web/main.js contains a literal closing script tag")
    out_html = html.replace("__CSS__", css).replace("__WASM_BASE64__", b64).replace("__JS__", js)
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(out_html, encoding="utf-8")

    wb = wasm.stat().st_size
    hb = out_path.stat().st_size
    print(f"wasm : {wb:,} bytes ({wb/1024:.1f} KiB)")
    print(f"html : {hb:,} bytes ({hb/1024:.1f} KiB)")
    print(f"wrote: {out_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
