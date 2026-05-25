"""automation.py
-----------------
Parameter‑automation engine – records and re‑plays knob or pad moves in sync
with the global tempo.

Scope (MVP)
===========
* **AutomationTrack** – holds time‑stamped break‑points `(beat, value)`.
* **AutomationPool** – manages multiple tracks and advances them on every
  sequencer tick.
* **Integration point** – any `SigTo` (or `ModTarget.base SigTo`) can be
  automated; pool mutates its `.setValue()` in real‑time.

The pool subscribes to the global `Sequencer` by receiving its `_tick()`
callback (dependency injection). That way automation is sample‑aligned with
MIDI events.

Public API
==========
```
auto = AutomationPool(steps_per_bar=16)
track = auto.create_track(target_sigto)  # returns AutomationTrack
track.add_point(0, 0.2)                  # at beat 0 ⇒ value 0.2
track.add_point(8, 1.0)                  # at beat 8 ⇒ value 1.0

# connect to sequencer clock
seq.register_tick(auto.on_tick)
```
"""
from __future__ import annotations

from typing import List, Dict, Callable, Optional
from dataclasses import dataclass, field

# -----------------------------------------------------------------------------
# Data structures
# -----------------------------------------------------------------------------

@dataclass
class AutomationPoint:
    beat: int       # integer step index (16th‑note resolution by default)
    value: float

@dataclass
class AutomationTrack:
    param: "pyo.SigTo"   # target to automate
    length: int = 16      # default 1 bar (16 steps)
    points: List[AutomationPoint] = field(default_factory=list)
    enabled: bool = True

    def add_point(self, beat: int, value: float):
        if beat < 0 or beat >= self.length:
            raise ValueError("beat out of range for track length")
        # keep sorted
        self.points.append(AutomationPoint(beat, value))
        self.points.sort(key=lambda p: p.beat)

    def clear(self):
        self.points.clear()

# -----------------------------------------------------------------------------
# Automation pool that steps through every tick from Sequencer
# -----------------------------------------------------------------------------

class AutomationPool:
    def __init__(self, steps_per_bar: int = 16):
        self.steps_per_bar = steps_per_bar
        self.tracks: List[AutomationTrack] = []
        self._current_step = 0

    # --------------------------- public API ----------------------------------

    def create_track(self, sigto: "pyo.SigTo", length: int | None = None) -> AutomationTrack:
        track = AutomationTrack(param=sigto, length=length or self.steps_per_bar)
        self.tracks.append(track)
        return track

    def remove_track(self, track: AutomationTrack):
        self.tracks.remove(track)

    def clear(self):
        self.tracks.clear()

    # ---------------- called by sequencer every tick -------------------------

    def on_tick(self):
        for tr in self.tracks:
            if not tr.enabled or not tr.points:
                continue
            # find all points that match this step
            for pt in tr.points:
                if pt.beat == self._current_step:
                    tr.param.setValue(pt.value)
        # advance step pointer
        self._current_step = (self._current_step + 1) % self.steps_per_bar

# -----------------------------------------------------------------------------
# Simple demo when run standalone
# -----------------------------------------------------------------------------

if __name__ == "__main__":
    from pyo import Server, SigTo, Sine, Fader
    import time

    s = Server().boot().start()

    freq = SigTo(value=220, time=0.05)
    src = Sine(freq=freq, mul=0.25).out()

    pool = AutomationPool(steps_per_bar=16)
    tr = pool.create_track(freq)
    tr.add_point(0, 220)
    tr.add_point(4, 440)
    tr.add_point(8, 660)
    tr.add_point(12, 330)

    # mock 16th‑note clock at 120 BPM for demo
    step_dur = 0.125  # seconds
    print("Automation demo – pitch arpeggio, Ctrl+C to quit")
    try:
        while True:
            pool.on_tick()
            time.sleep(step_dur)
    except KeyboardInterrupt:
        pass
