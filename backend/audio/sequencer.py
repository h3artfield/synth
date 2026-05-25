"""sequencer.py
----------------
16-pad clip launcher + TR-REC step sequencer (minimal MVP).

Goals
=====
• **Clip mode** – each of 16 pads triggers its own pattern buffer that loops
  until stopped.
• **TR-REC mode** – classic drum machine grid (16 steps × n rows) editable at
  runtime via API/UI – but internally represented the same way as a clip.
• **Transport** – tempo-locked clock driven by a pyo `Pattern` so we stay in
  the same signal domain as the synth (sample-accurate enough for our use).
• **MIDI out** – schedule note-on / note-off over `python-rtmidi` virtual port
  so any internal engine or external DAW can listen.

Public API
==========
    seq = Sequencer(bpm=120)
    seq.set_clip(0, [(0,60,1.0,4), (4,62,1.0,4)])   # pad 0 : simple 1-bar riff
    seq.play_pad(0)
    ...
    seq.stop_all()

Data model
----------
`MidiEvent`   – (step, note, velocity, length_steps, channel=0)
`Clip`        – length in steps, list[ MidiEvent ]

All clips are quantised to **16th-note resolution** by default (4/4 bar = 16
steps). `steps_per_bar` can be changed.
"""
from __future__ import annotations

import time
from typing import List, Dict, Tuple, Optional
from dataclasses import dataclass, field

import mido  # python-rtmidi backend by default
from pyo import Pattern, Server

# -----------------------------------------------------------------------------
# Data structures
# -----------------------------------------------------------------------------

@dataclass
class MidiEvent:
    step: int
    note: int
    velocity: float = 1.0
    length: int = 4          # in steps
    channel: int = 0

@dataclass
class Clip:
    length: int                     # total steps (e.g., 16 or 32)
    events: List[MidiEvent] = field(default_factory=list)
    playing: bool = False
    position: int = 0               # current playhead step

# -----------------------------------------------------------------------------
# Sequencer engine
# -----------------------------------------------------------------------------

class Sequencer:
    """16-pad clip player + TR-REC grid."""

    def __init__(self, bpm: float = 120.0, steps_per_bar: int = 16, swing: float = 0.0):
        self.bpm = bpm
        self.steps_per_bar = steps_per_bar
        self.swing = swing

        self.clips: Dict[int, Clip] = {i: Clip(length=steps_per_bar) for i in range(16)}

        # MIDI out port
        import sys
        import mido

        try:
            # Works on macOS/Linux
            self.port = mido.open_output("PythonSynth-Seq", virtual=True)
        except (NotImplementedError, IOError):
            # Windows or “no virtual ports” backend
            print("[Sequencer] Virtual MIDI not available – falling back to first real or dummy port.")
            out_names = mido.get_output_names()

            if out_names:  # at least one real MIDI out device
                self.port = mido.open_output(out_names[0], virtual=False)
            else:  # nothing at all → use the dummy backend
                from mido import Backend
                self.port = Backend('mido.backends.dummy').open_output()

        # pyo clock pattern
        # pyo clock pattern -------------------------------------------------
        from pyo import Server
        srv = Server()
        if not srv.getIsBooted():
            srv.boot().start()



        step_time = 60.0 / bpm / (steps_per_bar / 4)  # 16th note duration
        self._pat = Pattern(self._tick, time=step_time).play()

    # ------------------------------------------------------------------ public

    def set_clip(self, pad: int, events: List[Tuple[int,int,float,int,int]]):
        """Assign list of (step,note,vel,len,chan) to pad."""
        clip = Clip(length=self.steps_per_bar)
        for e in events:
            clip.events.append(MidiEvent(*e))
        self.clips[pad] = clip

    def clear_clip(self, pad: int):
        self.clips[pad] = Clip(length=self.steps_per_bar)

    def play_pad(self, pad: int):
        self.clips[pad].playing = True
        self.clips[pad].position = 0

    def stop_pad(self, pad: int):
        self.clips[pad].playing = False

    def stop_all(self):
        for c in self.clips.values():
            c.playing = False

    # Transport controls ----------------------------------------------
    def set_tempo(self, bpm: float):
        self.bpm = bpm
        step_time = 60.0 / bpm / (self.steps_per_bar / 4)
        self._pat.time = step_time

    # ------------------------------------------------------------------ internals

    def _tick(self):
        """Called every 16th (default) to dispatch MIDI events."""
        for pad, clip in self.clips.items():
            if not clip.playing:
                continue
            # dispatch events at this step
            for ev in clip.events:
                if ev.step == clip.position:
                    note_on = mido.Message('note_on', note=ev.note, velocity=int(ev.velocity*127), channel=ev.channel)
                    self.port.send(note_on)
                    # schedule note-off via mido second thread after length
                    off_delay = ev.length * self._pat.time
                    Server().callLater(off_delay, self._note_off, ev)

            # advance playhead
            clip.position = (clip.position + 1) % clip.length

    def _note_off(self, ev: MidiEvent):
        self.port.send(mido.Message('note_off', note=ev.note, velocity=0, channel=ev.channel))

# -----------------------------------------------------------------------------
# Stand-alone test
# -----------------------------------------------------------------------------

if __name__ == "__main__":
    from pyo import Server

    s = Server().boot().start()

    seq = Sequencer(bpm=120)
    # simple kick on 1,5,9,13
    seq.set_clip(0, [(0,36,1.0,4,0), (4,36,1.0,4,0), (8,36,1.0,4,0), (12,36,1.0,4,0)])
    seq.play_pad(0)

    print("Sequencer running – press Ctrl+C to stop")
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        seq.stop_all()
