"""tonewheel.py
----------------
Drawbar tone-wheel organ engine (Hammond-style) with optional rotary speaker.
This covers the Roland FANTOM EX *Virtual ToneWheel* model.

Design highlights
=================
* **9 drawbars** (Hammond 9-contact set) mapped to harmonic factors
  `[1, 3/2, 2, 3, 4, 5, 6, 8, 10]` – amplitudes 0-1.
* Per-voice constant-gain oscillators (`SineLoop`) – no envelopes; key-off
  performs gentle fade so notes don’t click.
* Parameters exposed as `ModTarget`s so the mod-matrix can pull drawbars.
* Optional rotary speaker effect from `effects.Rotary` (inserted externally).

Public usage
------------
```python
from tonewheel import TonewheelEngine
eng = TonewheelEngine()
voice_factory = eng.voice_factory(base_freq_hz=261.63)  # C4 8′ drawbar
vm.note_on(0, 60, 1.0, handle_factory=voice_factory)
```
"""
from __future__ import annotations

from typing import List, Callable

from pyo import SineLoop, SigTo, Mix, Fader

from modulation import ModTarget
from ..voice_manager import VoiceHandle
from utils import midi_to_hz, cents_to_ratio

# -----------------------------------------------------------------------------
# Drawbar configuration
# -----------------------------------------------------------------------------

HARMONICS = [1.0, 1.5, 2.0, 3.0, 4.0, 5.0, 6.0, 8.0, 10.0]
START_DB  = [-6, -6, -9, -12, -12, -15, -18, -18, -24]   # mellow preset

# -----------------------------------------------------------------------------
# Tonewheel voice
# -----------------------------------------------------------------------------

class TonewheelVoice:
    def __init__(self, base_freq: float, detune_cents: float = 0.0):
        self.base_sig = SigTo(value=base_freq, time=0.002)
        self.pitch = ModTarget(self.base_sig)      # vibrato capable
        self.det_ratio = cents_to_ratio(detune_cents)

        self.drawbars: List[ModTarget] = []        # 9 amplitude controls
        partials = []
        for i, harm in enumerate(HARMONICS):
            amp = 10 ** (START_DB[i]/20)
            db_base = SigTo(value=amp, time=0.05)
            mb = ModTarget(db_base)
            self.drawbars.append(mb)
            osc = SineLoop(freq=self.pitch()*self.det_ratio*harm, feedback=0.0, mul=mb())
            partials.append(osc)

        self.audio = Mix(partials, voices=1)
        self._fader = Fader(fadein=0.005, fadeout=0.1, mul=0.9)
        self.out_sig = self.audio * self._fader
        self._started = False

    # VoiceHandle hooks ------------------------------------------------
    def _start(self):
        if not self._started:
            self._fader.play()
            self._started = True

    def _stop(self, rel: float = 0.1):
        self._fader.setFadeOut(rel)
        self._fader.stop()
        self._started = False

    def _set_pitch(self, hz: float):
        self.base_sig.setValue(hz)

# -----------------------------------------------------------------------------
# Engine wrapper
# -----------------------------------------------------------------------------

class TonewheelEngine:
    def voice_factory(self, base_freq_hz: float) -> Callable[[float], VoiceHandle]:
        def _factory(det_cents: float):
            v = TonewheelVoice(base_freq_hz, detune_cents=det_cents)
            return VoiceHandle(v._start, v._stop, v._set_pitch)
        return _factory

# -----------------------------------------------------------------------------
# Simple test
# -----------------------------------------------------------------------------

if __name__ == "__main__":
    from pyo import Server, Pan
    import time

    s = Server().boot().start()

    eng = TonewheelEngine()
    factory = eng.voice_factory(261.63)  # Middle-C 8′
    vh = factory(0)
    sig = Pan(vh.start_fn, outs=2).out()

    print("Holding organ note for 3 seconds…")
    vh.start_fn()
    time.sleep(3)
    vh.stop_fn(0.2)
    time.sleep(1)