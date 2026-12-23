#!/usr/bin/env python3
"""Tiny original score + sound design for the 13.9 s Corpuscle Discord cut.
Pure numpy synthesis: heartbeat, click, riser, seal chime, title sub-drop. No samples, no IP."""
import math, wave, sys
from pathlib import Path
import numpy as np

SR = 48000
DUR = 13.9
N = int(round(SR * DUR))
t = np.arange(N) / SR
rng = np.random.default_rng(0xC0A95C1E)
L = np.zeros(N)
R = np.zeros(N)

def place(sig, at, pan=0.5, gain=1.0):
    """sig mono; pan 0..1 or stereo tuple."""
    i0 = int(round(at * SR))
    if i0 >= N: return
    sig = np.asarray(sig, dtype=np.float64)
    if i0 < 0:
        sig = sig[-i0:]; i0 = 0
    m = min(len(sig), N - i0)
    if m <= 0: return
    if isinstance(pan, tuple):
        gl, gr = pan
    else:
        gl, gr = math.cos(pan * math.pi / 2), math.sin(pan * math.pi / 2)
    L[i0:i0+m] += sig[:m] * gl * gain
    R[i0:i0+m] += sig[:m] * gr * gain

def env_exp(n, a=0.004, d=0.2, curve=1.0):
    x = np.arange(n) / SR
    return (1.0 - np.exp(-x / max(a, 1e-5))) * np.exp(-(x / d) ** curve)

def pulse(f_hi=72.0, f_lo=42.0, dur=0.34, decay=0.11, amp=0.4, drop_tau=0.035):
    n = int(dur * SR); x = np.arange(n) / SR
    f = f_lo + (f_hi - f_lo) * np.exp(-x / drop_tau)
    ph = 2 * np.pi * np.cumsum(f) / SR
    e = env_exp(n, 0.006, decay)
    s = (np.sin(ph) + 0.25 * np.sin(2 * ph) + 0.10 * np.sin(3 * ph)) * e
    return s * amp

def bell(f, dur=2.4, decay=0.55, amp=0.2, detune=1.0):
    n = int(dur * SR); x = np.arange(n) / SR
    ph = 2 * np.pi * f * detune * x
    e = (1 - np.exp(-x / 0.004)) * np.exp(-x / decay)
    s = np.sin(ph) + 0.32 * np.sin(2.004 * ph) * np.exp(-x / (decay * 0.6)) + 0.14 * np.sin(3.01 * ph) * np.exp(-x / (decay * 0.35))
    return s * e * amp

def noise(n, smooth=1):
    z = rng.normal(0, 1, n)
    if smooth > 1:
        z = np.convolve(z, np.ones(smooth) / smooth, mode='same')
    return z

def whoosh(at, dur, amp=0.12, rise=1.0, color=0.55):
    n = int(dur * SR); x = np.arange(n) / SR
    e = (x / dur) ** (2.2 * rise) * (1 - x / dur) ** 0.55
    # multiply two smoothed noises: airy band-ish without scipy
    z = noise(n, 18) * 0.7 + noise(n, 55) * 0.5
    tone = np.sin(2 * np.pi * (110 + 190 * (x / dur) ** 1.7) * x) * color
    s = (z + 0.35 * tone) * e * amp
    place(s, at, pan=(0.56, 0.44))

# Low continuous bed (D minor: D2 A2 D3 F3). Detuned left/right for width.
def pad(freqs, at, dur, attack=1.0, release=1.0, amp=0.14, bright=0.0, seed=0):
    n = int(dur * SR); x = np.arange(n) / SR
    e = np.minimum(1.0, x / attack) * np.minimum(1.0, (dur - x) / release)
    e = np.clip(e, 0, 1)
    l = np.zeros(n); r = np.zeros(n)
    r2 = np.random.default_rng(seed)
    for i, f in enumerate(freqs):
        sl = 0.16 + 0.045 * i; a = 0.9 / (1 + i * 0.45)
        ph = r2.uniform(0, 2 * np.pi)
        l += a * (np.sin(2 * np.pi * (f * (1 - 0.002)) * x + ph) + bright * 0.35 * np.sin(2 * np.pi * 2 * f * x + ph * 0.7))
        r += a * (np.sin(2 * np.pi * (f * (1 + 0.002)) * x + ph * 1.07) + bright * 0.35 * np.sin(2 * np.pi * 2 * f * x + ph * 0.9))
    s = np.stack([l, r], axis=1) * (e * amp)[:, None]
    i0 = int(at * SR); m = min(n, N - i0)
    if m > 0:
        L[i0:i0+m] += s[:m, 0]; R[i0:i0+m] += s[:m, 1]

# 1) Intro bed + heartbeat before the poke.
pad([73.42, 110.0, 146.83, 174.61], 0.0, 7.5, attack=0.6, release=1.4, amp=0.105, bright=0.1, seed=1)
place(pulse(66, 43, 0.36, 0.12, 0.34), 0.08)
place(pulse(62, 41, 0.30, 0.10, 0.22), 0.31)
place(pulse(66, 43, 0.36, 0.12, 0.40), 0.80)
place(pulse(62, 41, 0.30, 0.10, 0.27), 1.03)

# 2) Poke click at 1.20 s, plus a soft chemical bloom.
click = env_exp(int(0.09 * SR), 0.001, 0.018) * (noise(int(0.09 * SR), 6) * 0.9 + np.sin(2 * np.pi * 720 * np.arange(int(0.09 * SR)) / SR) * 0.55)
place(click, 1.20, pan=0.5, gain=0.42)
whoosh(1.20, 1.15, amp=0.11, rise=0.8)

# 3) Accelerating heartbeat while the plug grows (1.55 → ~6.8 s).
tt = 1.58
interval = 0.44
beat = 0
while tt < 6.78:
    place(pulse(70, 44, 0.26, 0.085, 0.27 + 0.07 * min(beat / 20, 1)), tt)
    place(pulse(64, 41, 0.22, 0.075, 0.16 + 0.05 * min(beat / 20, 1)), tt + interval * 0.26)
    tt += interval
    interval = max(0.155, interval * 0.935)
    beat += 1

# 4) Riser under the clot growth, then brass-like swell into the seal.
n_r = int((6.88 - 2.55) * SR); xr = np.arange(n_r) / SR; u = xr / (n_r / SR)
e_r = u ** 2.4 * (1 - np.clip((u - 0.93) / 0.07, 0, 1))
fr = 164.81 + 184.0 * u ** 1.85  # E3 → ~F4-ish, sweeps through D minor
phr = 2 * np.pi * np.cumsum(fr) / SR
riser = (np.sin(phr) + 0.35 * np.sin(2 * phr) + 0.15 * np.sin(3 * phr)) * e_r * 0.12
riser += (noise(n_r, 26) * 0.8 + noise(n_r, 70) * 0.55) * e_r * 0.085
place(riser, 2.55, pan=(0.50, 0.50))

# 5) SEAL at 6.88 s: low impact + warm D-major bell cluster.
SEAL = 6.88
impact = pulse(92, 36, 0.9, 0.35, 0.62, drop_tau=0.055)
place(impact, SEAL, pan=0.5)
place(noise(int(0.45 * SR), 34) * env_exp(int(0.45 * SR), 0.003, 0.10) * 0.11, SEAL)
for i, (f, p) in enumerate([(587.33, 0.42), (739.99, 0.58), (880.0, 0.36), (1174.66, 0.62), (146.83, 0.5)]):
    at = SEAL + (0.0 if i == 4 else 0.055 + i * 0.065)
    place(bell(f, 2.7, 0.62 + (0.12 if i == 4 else 0.0), 0.175 if i < 4 else 0.10), at, pan=p)

# D-major resolution pad from seal to the title cut (with a soft cut at 10.4).
pad([73.42, 110.0, 146.83, 185.0, 220.0, 293.66], SEAL - 0.05, 3.62, attack=0.10, release=0.55, amp=0.15, bright=0.22, seed=2)

# 9) Title cut at 10.40 s: sub drop + soft hit + long warm D-major pad tail.
TITLE = 10.40
place(pulse(76, 31, 1.2, 0.52, 0.55, drop_tau=0.068), TITLE, pan=0.5)
place(noise(int(0.75 * SR), 48) * env_exp(int(0.75 * SR), 0.006, 0.22) * 0.085, TITLE)
place(bell(587.33, 3.3, 0.9, 0.15), TITLE + 0.02, pan=0.43)
place(bell(880.0, 3.2, 0.95, 0.13), TITLE + 0.11, pan=0.58)
place(bell(1174.66, 3.1, 0.85, 0.085), TITLE + 0.20, pan=0.50)
pad([73.42, 110.0, 146.83, 185.0, 293.66, 440.0], TITLE + 0.02, DUR - TITLE - 0.05, attack=0.35, release=1.15, amp=0.14, bright=0.2, seed=3)

# Gentle sub roll-off / glue: tiny one-pole highpass at ~24 Hz and tanh limiter, then fades.
mix = np.stack([L, R], axis=1)
# one-pole highpass (remove DC / sub rumble below ~24 Hz): y[n] = x[n] - x[n-1] + a*y[n-1]
a = math.exp(-2 * math.pi * 24 / SR)
hp = np.empty_like(mix)
for ch in range(2):
    y = 0.0; prev = 0.0
    xch = mix[:, ch]
    for i in range(N):
        cur = xch[i]; y = cur - prev + a * y; prev = cur; hp[i, ch] = y
mix = hp
# gentle bus compression-ish + saturation, preserve dynamics
peak = np.max(np.abs(mix))
mix = np.tanh(mix / max(peak, 1e-6) * 1.35) / math.tanh(1.35)
mix *= 0.86
fade_in = int(0.12 * SR); fade_out = int(0.45 * SR)
mix[:fade_in] *= np.linspace(0, 1, fade_in)[:, None] ** 1.5
mix[-fade_out:] *= np.linspace(1, 0, fade_out)[:, None] ** 1.5
out = Path(sys.argv[1] if len(sys.argv) > 1 else 'score.wav')
pcm = np.clip(mix * 32767.0, -32768, 32767).astype('<i2')
with wave.open(str(out), 'wb') as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm.tobytes())
rms = float(np.sqrt(np.mean(mix ** 2)))
print(f'wrote {out}: {DUR:.2f}s stereo {SR} Hz, peak {np.max(np.abs(mix)):.3f}, rms {20*math.log10(max(rms,1e-9)):.1f} dBFS')
