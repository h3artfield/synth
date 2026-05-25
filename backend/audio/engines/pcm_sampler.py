"""pcm_sampler.py
-----------------
Simple velocity‑layered PCM sampler – covers the Roland FANTOM EX “ZEN‑Core
PCM” portion.  Supports up to 8 key zones × 4 velocity layers per program.

Features
========
* Loads SFZ‑style definition passed as Python dict for now (key/vel ranges → WAV path).
* Uses pyo `SfPlayer` for streaming from disk (RAM‑friendly).  Buffered mode
  falls back to `DataTable` if you want everything in memory.
* Per‑voice pitch (transposition) exposed as `ModTarget` so LFO vibrato, etc.,
  works uniformly with other engines.

Data model
----------
```python
zone = {
    'key_lo':60,'key_hi':72,
    'vel_lo':0,'vel_hi':127,
    'path':'Samples/piano_C4.wav',
    'root_key':60,
}
program = [zone, zone2, ...]
```

Public usage
------------
```python
sampler = PCMSampler(program, sr=48_000, stream=True)
voice_factory = sampler.voice_factory(midi_note)
vm.note_on(0, 64, 1.0, handle_factory=voice_factory)
```
"""
from __future__ import annotations

from typing import List, Dict, Callable
import os, numpy as np
from dataclasses import dataclass

from pyo import SfPlayer, DataTable, TableRead, SigTo, Fader, Mix

from modulation import ModTarget
from ..voice_manager import VoiceHandle
from utils import midi_to_hz, cents_to_ratio

# -----------------------------------------------------------------------------
# Zone definition
# -----------------------------------------------------------------------------

@dataclass
class Zone:
    key_lo: int
    key_hi: int
    vel_lo: int
    vel_hi: int
    path: str
    root_key: int
    gain_db: float = 0.0

    # runtime cache for sample table or lazy stream path
    _table: DataTable|None = None

# -----------------------------------------------------------------------------
# Main Sampler Program (collection of zones)
# -----------------------------------------------------------------------------

class PCMSampler:
    def __init__(self, zones: List[Dict], sr: int = 48_000, stream: bool = True):
        self.sr = sr
        self.stream = stream
        self.zones: List[Zone] = [Zone(**z) for z in zones]

        if not stream:
            self._preload_tables()

    # --------------------------- public factory ---------------------
    def voice_factory(self, midi_note: int) -> Callable[[float], VoiceHandle]:
        zone = self._select_zone(midi_note, vel=100)  # vel placeholder; real vel passed later
        if zone is None:
            raise ValueError("No zone for note")

        def _factory(detune_cents: float):
            v = PCMSampleVoice(zone, midi_note, detune_cents, self.sr, self.stream)
            return VoiceHandle(v._start, v._stop, v._set_pitch)
        return _factory

    # ----------------------------------------------------------------
    def _select_zone(self, note: int, vel: int) -> Zone|None:
        for z in self.zones:
            if z.key_lo<=note<=z.key_hi and z.vel_lo<=vel<=z.vel_hi:
                return z
        return None

    def _preload_tables(self):
        import soundfile as sf
        for z in self.zones:
            data, sr_file = sf.read(z.path, dtype="float32")
            if data.ndim>1:
                data = np.mean(data,axis=1)
            if sr_file!=self.sr:
                from utils import load_wav_mono
                data = load_wav_mono(z.path, self.sr)
            tab = DataTable(size=len(data))
            tab.view()[:] = data
            z._table = tab

# -----------------------------------------------------------------------------
# Per‑voice playback
# -----------------------------------------------------------------------------

class PCMSampleVoice:
    def __init__(self, zone: Zone, midi_note: int, detune_cents: float, sr:int, stream: bool):
        self.zone=zone
        ratio = cents_to_ratio(detune_cents) * (2**((midi_note-zone.root_key)/12))
        self._ratio_sig = SigTo(value=ratio,time=0.01)
        self.pitch = ModTarget(self._ratio_sig)

        if stream:
            # SfPlayer speed param = ratio
            self.player = SfPlayer(path=zone.path, speed=self.pitch(), loop=False, mul=10**(zone.gain_db/20))
        else:
            osc = TableRead(zone._table, freq=self.pitch()*sr/len(zone._table), loop=False,
                            mul=10**(zone.gain_db/20))
            self.player = osc

        self._fader = Fader(fadein=0.005,fadeout=0.2,mul=1.0)
        self.audio = self.player*self._fader
        self._done=False

    # hooks -----------------------------------------------------------
    def _start(self):
        if self._done:
            return
        self.player.play()
        self._fader.play()
        self._done=False

    def _stop(self, rel:float=0.2):
        self._fader.setFadeOut(rel)
        self._fader.stop()
        self._done=True

    def _set_pitch(self,hz:float):
        # convert back to speed ratio relative to root_key
        base= midi_to_hz(self.zone.root_key)
        ratio = hz/base
        self._ratio_sig.setValue(ratio)

# -----------------------------------------------------------------------------
# Smoke‑test
# -----------------------------------------------------------------------------

if __name__=="__main__":
    from pyo import Server
    import time, soundfile as sf

    # find any short wav inside pyo tests for demo
    wav = sf.__file__.replace("__init__.py", "tests/44100_mono.wav")
    program=[dict(key_lo=0,key_hi=127,vel_lo=0,vel_hi=127,path=wav,root_key=60)]

    s=Server().boot().start()
    sampler=PCMSampler(program,stream=True)
    factory=sampler.voice_factory(60)
    vh=factory(0)
    vh.start_fn()
    time.sleep(1.5)
