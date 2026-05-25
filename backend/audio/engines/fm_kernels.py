"""fm_kernels.py
----------------
Lightweight 6‑operator FM engine inspired by Waldorf Iridium’s *Kernels* mode.
We aim for **breadth over depth**: a handful of classic DX‑style algorithms,
operator‑level envelopes, and full pitch modulation via `ModTarget`.

Design
======
* Each `FMKernelVoice` owns up to **6 operators** (sine oscillators).
* A tiny `Algorithm` class describes the routing graph as pairs
  `(carrier_idx, [modulator indices])`.
* Operator output level and frequency ratio are modulatable in real‑time.
* For MVP we ship 4 algorithms; user can extend with custom JSON later.

Public helpers
==============
```
fm = FMKernelEngine(sample_rate=48_000)
voice_factory = fm.voice_factory(base_freq_hz=110)
vm.note_on(part=0, note=45, velocity=1.0, channel=1, handle_factory=voice_factory)
```
"""
from __future__ import annotations

from typing import List, Dict, Callable
from dataclasses import dataclass

from pyo import SineLoop, SigTo, Sig, Mix

from modulation import ModTarget
from ..voice_manager import VoiceHandle
from utils import midi_to_hz, cents_to_ratio

# -----------------------------------------------------------------------------
# Algorithm description
# -----------------------------------------------------------------------------

@dataclass
class Algorithm:
    carriers: List[int]                   # operator indices that go to audio out
    routes: Dict[int, List[int]]          # key = modulator -> list[carrier]

# A handful of classic algorithms (Yamaha DX7 numbering‑ish)
ALGOS: Dict[int, Algorithm] = {
    1: Algorithm(carriers=[6], routes={5:[6],4:[5],3:[4],2:[3],1:[2]}),      # 6→5→4→3→2→1 serial
    5: Algorithm(carriers=[3,6], routes={2:[3],1:[2,6],4:[6],5:[6]}),        # 2‑1 into 3  & 4‑5 into 6
    7: Algorithm(carriers=[5,6], routes={1:[2],2:[3],3:[4],4:[5],5:[],6:[]}),# two towers
    11:Algorithm(carriers=[1,3,5], routes={2:[1],4:[3],6:[5]}),              # three parallel 2‑op stacks
}

# -----------------------------------------------------------------------------
# Operator container
# -----------------------------------------------------------------------------

class Operator:
    def __init__(self, idx:int, ratio:float=1.0, level_db:float=-6.0, feedback:float=0.0):
        self.idx = idx
        self._ratio_sig = SigTo(value=ratio, time=0.02)
        self.ratio = ModTarget(self._ratio_sig)

        self._level_sig = SigTo(value=10**(level_db/20), time=0.02)
        self.level = ModTarget(self._level_sig)

        self.feedback = feedback
        self.osc: SineLoop|None = None  # filled later

# -----------------------------------------------------------------------------
# Per‑voice FM graph
# -----------------------------------------------------------------------------

class FMKernelVoice:
    def __init__(self, base_freq_hz:float, detune_cents:float, algo_id:int=1, sample_rate:int=48_000):
        self.base = SigTo(base_freq_hz, time=0.005)
        self.pitch = ModTarget(self.base)          # ← exposed for vibrato etc.
        self.detune_ratio = cents_to_ratio(detune_cents)

        algo = ALGOS.get(algo_id, ALGOS[1])
        self.ops: Dict[int,Operator] = {i:Operator(i) for i in range(1,7)}

        # Build oscillators topologically (modulators first)
        def _op_output(i):
            op = self.ops[i]
            freq = self.pitch()*op.ratio()*self.detune_ratio
            op.osc = SineLoop(freq=freq, feedback=op.feedback, mul=op.level())
            return op.osc

        # create graph recur
        built: Dict[int,SineLoop] = {}
        def build(idx):
            if idx in built:
                return built[idx]
            out = _op_output(idx)
            # sum modulators outputs if any
            for mod_idx, carr_list in algo.routes.items():
                if idx in carr_list:
                    mod_sig = build(mod_idx)
                    out.addInput(mod_sig)
            built[idx] = out
            return out

        # carriers to audio sum
        self.audio = Mix([build(c) for c in algo.carriers], voices=1).out()

        # minimal env trigger (click‑free)
        self._started = False

    # -------------- hooks for VoiceManager via VoiceHandle ------------------
    def _start(self):
        if not self._started:
            self.audio.play()
            self._started=True

    def _stop(self, rel:float=0.3):
        for op in self.ops.values():
            op.osc.stop()
        self._started=False

    def _set_pitch(self,hz:float):
        self.base.setValue(hz)

# -----------------------------------------------------------------------------
# Engine wrapper – shares nothing between voices except constructor params
# -----------------------------------------------------------------------------

class FMKernelEngine:
    def __init__(self,sample_rate:int=48_000):
        self.sr = sample_rate

    def voice_factory(self,base_freq_hz:float,algo:int=1)->Callable[[float],VoiceHandle]:
        def _factory(det_cents:float):
            v = FMKernelVoice(base_freq_hz,det_cents,algo,self.sr)
            return VoiceHandle(v._start,v._stop,v._set_pitch)
        return _factory

# -----------------------------------------------------------------------------
# Quick stand‑alone sanity test
# -----------------------------------------------------------------------------

if __name__=="__main__":
    from pyo import Server
    import time

    s=Server().boot().start()

    fm=FMKernelEngine()
    factory=fm.voice_factory(110,algo=5)
    vh=factory(0)
    vh.start_fn()
    time.sleep(2)
    vh.stop_fn(0.2)
    time.sleep(1)
