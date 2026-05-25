"""granular.py
----------------
Granular synth voice – comparable to Waldorf Iridium’s *Particle* mode (sample + granular).

Features (MVP)
==============
• Mono sample buffer (NumPy) shared across voices.
• Per‑voice parameters exposed as `ModTarget`s:
    * `pitch`      – playback transposition (ratio)
    * `pos`        – scatter center (0‑1) within sample
    * `spray`      – random deviation (0‑1)
    * `grain_size` – milliseconds
    * `density`    – grains per second
• Uses pyo `Cloud` object (granular cloud) internally.
• Optional Hann window from `gpu_accel.granular_window()` when GPU present.

Usage
-----
```python
from granular import GranularEngine
from utils import load_wav_mono

sample = load_wav_mono('piano_C3.wav')
engine = GranularEngine(sample, sr=48_000)
voice_factory = engine.voice_factory(base_pitch=1.0)  # 1.0 = original pitch

vm.note_on(0, 60, 1.0, handle_factory=voice_factory)
```
"""
from __future__ import annotations

from typing import Callable, Dict

import numpy as np
from pyo import Cloud, SigTo, Sig

from modulation import ModTarget
from ..voice_manager import VoiceHandle
from gpu_accel import GPU_OK, granular_window
from utils import cents_to_ratio

# -----------------------------------------------------------------------------
# Per‑voice granular player
# -----------------------------------------------------------------------------

class GranularVoice:
    def __init__(self, sample_tab, base_ratio: float, detune_cents: float = 0.0,
                 win_size: int = 2048):
        # Base transposition ratio (1.0 = original speed)
        self._pitch_base = SigTo(value=base_ratio, time=0.01)
        self.pitch = ModTarget(self._pitch_base)      # ← for vibrato etc.
        self._det_ratio = cents_to_ratio(detune_cents)

        # Grain parameters
        self._pos_base = SigTo(value=0.5, time=0.05)
        self.position = ModTarget(self._pos_base)

        self._spray_base = SigTo(value=0.1, time=0.05)
        self.spray = ModTarget(self._spray_base)

        self._size_base = SigTo(value=80, time=0.05)   # ms
        self.grain_size = ModTarget(self._size_base)

        self._dens_base = SigTo(value=20, time=0.05)   # grains/sec
        self.density = ModTarget(self._dens_base)

        window = granular_window(win_size, gpu=None)   # numpy or cupy OK

        self.cloud = Cloud(table=sample_tab,
                           env=window,
                           dens=self.density(),
                           pos=self.position(),
                           spr=self.spray(),
                           size=self.grain_size(),
                           trans=self.pitch()*self._det_ratio,
                           mul=0.8)
        self.audio = self.cloud
        self._started=False

    # VoiceHandle hooks ------------------------------------------------
    def _start(self):
        if not self._started:
            self.cloud.play()
            self._started=True

    def _stop(self, rel: float = 0.2):
        self.cloud.stop()
        self._started=False

    def _set_pitch(self, hz: float):
        # Granular engine expects ratio, not hz; convert relative to base sample.
        # Here we assume base sample was recorded at MIDI 60 => 261.63 Hz.
        from utils import midi_to_hz
        base_hz = 261.63
        ratio = hz / base_hz
        self._pitch_base.setValue(ratio)

# -----------------------------------------------------------------------------
# Engine wrapper (shared sample buffer)
# -----------------------------------------------------------------------------

class GranularEngine:
    def __init__(self, sample_np: np.ndarray, sr: int = 48_000):
        from pyo import DataTable
        self.sr = sr
        self.table = DataTable(size=len(sample_np))
        self.table.view()[:] = sample_np.astype(np.float32)

    def voice_factory(self, base_pitch: float = 1.0) -> Callable[[float], VoiceHandle]:
        def _factory(det_cents: float):
            v = GranularVoice(self.table, base_pitch, det_cents)
            return VoiceHandle(v._start, v._stop, v._set_pitch)
        return _factory

# -----------------------------------------------------------------------------
# Stand‑alone smoke test
# -----------------------------------------------------------------------------

if __name__ == "__main__":
    import soundfile as sf, time
    from pyo import Server, Fader

    audio, sr = sf.read(sf.__file__.replace("__init__.py", "tests/44100_mono.wav"))
    audio = audio.astype(np.float32)

    s = Server(sr=sr).boot().start()

    engine = GranularEngine(audio, sr=sr)
    factory = engine.voice_factory(1.0)
    vh = factory(0)
    vh.start_fn()
    Fader(dur=4).play()
    time.sleep(4)
    vh.stop_fn(0.2)
    time.sleep(1)
