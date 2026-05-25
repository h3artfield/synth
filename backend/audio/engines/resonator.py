"""resonator.py
----------------
Physical‑model style resonator voice – loosely inspired by Waldorf Iridium’s
**Resonator** engine.  It excites a bank of three band‑pass “modes” with an
impulsive noise burst for each note‑on.

Highlights
==========
* **Three modes** per voice, each with its own frequency ratio and level.
* Parameters exposed as `ModTarget`s so the mod‑matrix can sweep them.
* Very light CPU footprint: a handful of pyo `Reson` filters per voice.

Parameter list (per voice)
--------------------------
* `pitch`      – base frequency that modes inherit (ratio offsets apply).
* `decay`      – global decay time (seconds) of the resonator tail.
* `brightness` – tilt EQ applied to excitation noise.

Usage sketch
------------
```python
from resonator import ResonatorEngine

engine = ResonatorEngine()
voice_factory = engine.voice_factory(base_hz=220)
vm.note_on(0, 57, 1.0, channel=1, handle_factory=voice_factory)
```
"""
from __future__ import annotations

from typing import Callable, List
from dataclasses import dataclass
import random

import numpy as np
from pyo import Noise, Reson, Fader, SigTo, Mix, ButLP, ButHP, Pan

from modulation import ModTarget
from ..voice_manager import VoiceHandle
from utils import midi_to_hz, cents_to_ratio

# -----------------------------------------------------------------------------
# Per‑voice resonator graph
# -----------------------------------------------------------------------------

@dataclass
class Mode:
    ratio: float
    gain: float
    res_filter: Reson | None = None

class ResonatorVoice:
    def __init__(self, base_freq: float, detune_cents: float = 0.0):
        self._pitch_base = SigTo(value=base_freq, time=0.01)
        self.pitch = ModTarget(self._pitch_base)
        self._det_ratio = cents_to_ratio(detune_cents)

        self._decay_base = SigTo(value=1.0, time=0.05)   # seconds
        self.decay = ModTarget(self._decay_base)

        self._bright_base = SigTo(value=0.5, time=0.05)  # 0‑1
        self.brightness = ModTarget(self._bright_base)

        # excitation source (burst noise enveloped by Fader)
        self._noise = Noise()
        self._env = Fader(fadein=0.005, fadeout=0.6, dur=1.0)
        self._input = self._noise * self._env

        # Three resonant modes
        self.modes: List[Mode] = [Mode(1.0, 1.0), Mode(1.5, 0.6), Mode(2.2, 0.4)]
        outs = []
        for m in self.modes:
            freq_sig = self.pitch()*self._det_ratio*m.ratio
            res = Reson(self._input, freq=freq_sig, mul=m.gain)
            m.res_filter = res
            outs.append(res)

        # Simple brightness tilt: high‑pass scaled by brightness + low‑pass complement
        hp = ButHP(Mix(outs), freq=self.pitch()*4) * self.brightness()
        lp = ButLP(Mix(outs), freq=self.pitch()*4) * (1‑self.brightness())
        self.audio = hp + lp
        self._started = False

    # ---------------- hooks for VoiceManager -------------------------
    def _trigger(self):
        # randomise noise burst start to avoid robotic repetition
        self._noise.freq = random.uniform(1000, 8000)
        self._env.play()

    def _start(self):
        if not self._started:
            self._trigger()
            self._started = True
        else:
            self._trigger()

    def _stop(self, rel: float = 0.4):
        self._env.stop()
        self._started = False

    def _set_pitch(self, hz: float):
        self._pitch_base.setValue(hz)

# -----------------------------------------------------------------------------
# Engine wrapper
# -----------------------------------------------------------------------------

class ResonatorEngine:
    def voice_factory(self, base_hz: float) -> Callable[[float], VoiceHandle]:
        def _factory(det_cents: float):
            v = ResonatorVoice(base_hz, det_cents)
            return VoiceHandle(v._start, v._stop, v._set_pitch)
        return _factory

# -----------------------------------------------------------------------------
# Quick smoke test
# -----------------------------------------------------------------------------

if __name__ == "__main__":
    from pyo import Server, Pan
    import time

    s = Server().boot().start()

    engine = ResonatorEngine()
    factory = engine.voice_factory(220)
    vh = factory(0)
    pan = Pan(vh.start_fn, outs=2).out()  # just to show channels

    # Trigger 4 notes
    for _ in range(4):
        vh.start_fn()
        time.sleep(0.5)
    vh.stop_fn(0.4)
    time.sleep(1)
