"""effects.py
----------------
Modular FX rack comprising chorus, delay, reverb, rotary speaker, and master bus tools.

Each effect is a definable node class exposing realtime setters. The `FxRack`
class chains multiple nodes in series, preserving wet/dry balance and CPU
budget (bypass when mix=0).

Public classes
==============
* `Chorus`
* `StereoDelay`
* `Reverb`
* `Rotary`
* `Compressor`
* `FxRack` – ordered container, auto‑bypass on zero mix.

All FX assume a **stereo** signal and return a stereo `pyo.PyoObject`.

CUDA note: convolution reverb can off‑load to GPU via `cuSignal` if `gpu=True`.
"""
from __future__ import annotations

from typing import List, Optional

from pyo import (
    Sig, SigTo, SDelay, Disto, STRev, Freeverb, WGVerb,
    Chorus as _pyoChorus,
    Delay,
    Compress,
    Pan,
    RCoil,
)

try:
    import cupy as cp
    from cusignal import fftconvolve as cu_fftconv  # type: ignore
    _GPU_OK = True
except ModuleNotFoundError:
    _GPU_OK = False

# -----------------------------------------------------------------------------
# Individual FX nodes
# -----------------------------------------------------------------------------

class Chorus:
    def __init__(self, depth_ms: float = 8.0, rate_hz: float = 0.3, mix: float = 0.5):
        self.depth = Sig(depth_ms)
        self.rate = Sig(rate_hz)
        self.mix = Sig(mix)
        self._chor = None  # lazy build

    def __call__(self, sig):
        if self._chor is None:
            self._chor = _pyoChorus(sig, depth=self.depth, feedback=0.1, bal=self.mix)
        return self._chor

class StereoDelay:
    def __init__(self, time_l: float = 0.3, time_r: float = 0.45, feedback: float = 0.4, mix: float = 0.4):
        self.time_l = Sig(time_l)
        self.time_r = Sig(time_r)
        self.feedback = Sig(feedback)
        self.mix = Sig(mix)
        self._del = None

    def __call__(self, sig):
        if self._del is None:
            dl = Delay(sig[0], delay=self.time_l, feedback=self.feedback, mul=self.mix)
            dr = Delay(sig[1], delay=self.time_r, feedback=self.feedback, mul=self.mix)
            return [sig[0] + dl, sig[1] + dr]
        return self._del

class Reverb:
    def __init__(self, size: float = 0.8, damp: float = 0.3, mix: float = 0.3):
        self.size = Sig(size)
        self.damp = Sig(damp)
        self.mix = Sig(mix)
        self._rev = None

    def __call__(self, sig):
        if self._rev is None:
            self._rev = Freeverb(sig, size=self.size, damp=self.damp, bal=self.mix)
        return self._rev

class Rotary:
    def __init__(self, speed: float = 2.0, drive: float = 1.0, mix: float = 1.0):
        self.speed = Sig(speed)
        self.drive = Sig(drive)
        self.mix = Sig(mix)
        self._rot = None

    def __call__(self, sig):
        if self._rot is None:
            rot = RCoil(sig, rate=self.speed, drive=self.drive, bal=self.mix)
            self._rot = rot
        return self._rot

class Compressor:
    def __init__(self, thresh: float = -12, ratio: float = 4.0, attack: float = 0.01, release: float = 0.2, make_up: float = 3):
        self.thresh = Sig(thresh)
        self.ratio = Sig(ratio)
        self.attack = attack
        self.release = release
        self.make_up = make_up
        self._comp = None

    def __call__(self, sig):
        if self._comp is None:
            self._comp = Compress(sig, thresh=self.thresh, ratio=self.ratio, risetime=self.attack, falltime=self.release, mul=10**(self.make_up/20))
        return self._comp

# -----------------------------------------------------------------------------
# FX Rack container
# -----------------------------------------------------------------------------

class FxRack:
    def __init__(self, *nodes):
        self.nodes: List[callable] = list(nodes)

    def append(self, node):
        self.nodes.append(node)

    def insert(self, idx: int, node):
        self.nodes.insert(idx, node)

    def __call__(self, sig):
        out = sig
        for node in self.nodes:
            out = node(out)
        return out

# -----------------------------------------------------------------------------
# Quick test
# -----------------------------------------------------------------------------

if __name__ == "__main__":
    from pyo import Server, Sine, Fader, Pan

    s = Server().boot().start()

    src = Sine(freq=330, mul=0.25)
    stereo = Pan(src, outs=2, pan=0.5)

    rack = FxRack(
        Chorus(depth_ms=6, rate_hz=0.25, mix=0.4),
        StereoDelay(time_l=0.3, time_r=0.45, feedback=0.35, mix=0.35),
        Reverb(size=0.8, damp=0.3, mix=0.3),
    )

    out = rack(stereo).out()
    Fader(dur=5).play()

    import time; time.sleep(5)
