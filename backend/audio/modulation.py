"""modulation.py
----------------
Poly‑friendly modulation toolkit with a 40‑slot routing matrix.

Design goals
============
* **Voice‑agnostic** master sources (LFOs, step LFO, macro knobs).
* **Per‑voice** envelopes generated inside each oscillator/filter module
  (VoiceManager handles those; they feed back here **optionally**).
* Lightweight – every mod signal is a `pyo.PyoObject` that can be summed
  directly with a destination `Sig`.

Core classes
============
* `LFO` – versatile low‑frequency oscillator (sine/tri/rect/saw/S+H).
* `Macro` – UI‑exposed continuous controller (0–1) wrapped in `SigTo`.
* `ModTarget` – holds base value `SigTo` + dynamic sum of mod inputs.
* `ModMatrix` – up to 40 slots of `source → target` with depth.

Typical flow
------------
```python
cut_base = SigTo(value=1000, time=0.02)
cut_target = ModTarget(cut_base)

lfo = LFO(freq=0.3, waveform="sine", depth=1.0)
mm = ModMatrix(max_slots=40)
mm.add_route(lfo, cut_target, depth=500)  # 500 Hz peak‑to‑peak

filter = SVF(mode="lp")
flt_out = filter(sig, cutoff=cut_target())
```
The `cut_target()` call returns the live `pyo.PyoObject` representing
_base + Σ(mod)_ in real time.
"""
from __future__ import annotations

from typing import List, Dict, Optional, Callable
from dataclasses import dataclass, field

from pyo import Sig, SigTo, Sine, LFO as _pyoLFO, Phasor, Randh
try:
    from pyo import SLFO as _SlowLFO
except ImportError:
    _SlowLFO = _pyoLFO

# -----------------------------------------------------------------------------
# Low‑frequency oscillator wrappers
# -----------------------------------------------------------------------------

class LFO:
    """Versatile LFO wrapper with bipolar/unipolar output."""

    def __init__(
        self,
        freq: float = 1.0,
        waveform: str = "sine",
        depth: float = 1.0,
        phase: float = 0.0,
        bipolar: bool = True,
    ) -> None:
        self.freq_sig = Sig(freq)
        self.depth_sig = Sig(depth)
        self._bipolar = bipolar

        wf_map = {
            "sine": 0, "triangle": 1, "square": 2, "saw": 3,
            "s+h": 6, "samplehold": 6,
        }
        if waveform not in wf_map:
            raise ValueError("Unsupported LFO waveform")
        self._lfo = _pyoLFO(freq=self.freq_sig, type=wf_map[waveform], mul=1.0)
        self._lfo.phase = phase

    def set_freq(self, hz: float):
        self.freq_sig.value = hz

    def set_depth(self, depth: float):
        self.depth_sig.value = depth

    def signal(self):
        if self._bipolar:
            return self._lfo * self.depth_sig  # range ±depth
        else:
            return (self._lfo * 0.5 + 0.5) * self.depth_sig  # 0‑depth

    # Allow implicit use as PyoObject
    def __call__(self):
        return self.signal()

# -----------------------------------------------------------------------------
# Macro knob – UI‑controlled continuous source
# -----------------------------------------------------------------------------

class Macro:
    def __init__(self, value: float = 0.0, glide: float = 0.05):
        self.sig = SigTo(value=value, time=glide)

    def set_value(self, v: float, glide: Optional[float] = None):
        if glide is not None:
            self.sig.setRiseFall(glide, glide)
        self.sig.setValue(v)

    def __call__(self):
        return self.sig

# -----------------------------------------------------------------------------
# Destination wrapper – holds base SigTo plus additive mod list
# -----------------------------------------------------------------------------

class ModTarget:
    def __init__(self, base: SigTo):
        self.base = base
        self._mods: List[tuple["pyo.PyoObject", float]] = []  # (src, depth)
        self._sum = None  # lazy init

    def add_mod(self, src, depth: float):
        self._mods.append((src, depth))
        self._sum = None  # force rebuild

    def remove_mod(self, src):
        self._mods = [m for m in self._mods if m[0] is not src]
        self._sum = None

    def signal(self):
        if self._sum is None:
            if not self._mods:
                self._sum = self.base
            else:
                # Σ(src * depth) + base
                mod_sig = sum((s * depth for s, depth in self._mods))
                self._sum = self.base + mod_sig
        return self._sum

    def __call__(self):
        return self.signal()

# -----------------------------------------------------------------------------
# Modulation Matrix – 40 patch cables
# -----------------------------------------------------------------------------

@dataclass
class ModRoute:
    src: object              # any callable → PyoObject
    tgt: ModTarget
    depth: float

class ModMatrix:
    def __init__(self, max_slots: int = 40):
        self.max_slots = max_slots
        self.routes: List[ModRoute] = []

    def add_route(self, src, tgt: ModTarget, depth: float = 1.0):
        if len(self.routes) >= self.max_slots:
            raise ValueError("ModMatrix full – delete a route first")
        route = ModRoute(src, tgt, depth)
        self.routes.append(route)
        tgt.add_mod(src(), depth)
        return route

    def remove_route(self, route: ModRoute):
        if route in self.routes:
            self.routes.remove(route)
            route.tgt.remove_mod(route.src())

    def clear(self):
        for r in list(self.routes):
            self.remove_route(r)

# -----------------------------------------------------------------------------
# Quick demo block
# -----------------------------------------------------------------------------

if __name__ == "__main__":
    from pyo import Server, Sine, Fader

    s = Server().boot().start()
    src = Sine(freq=220, mul=0.2)

    base_cut = SigTo(value=500, time=0.02)
    cut_tgt = ModTarget(base_cut)

    lfo = LFO(freq=0.5, depth=400, waveform="sine")

    mm = ModMatrix()
    mm.add_route(lfo, cut_tgt, depth=1.0)

    from filters import SVF
    flt = SVF(mode="lp")
    out = flt(src)(cutoff=cut_tgt()).out()

    Fader(dur=5).play()
    import time; time.sleep(5)
