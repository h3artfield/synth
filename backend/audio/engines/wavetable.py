"""wavetable.py
----------------
CPU‑/GPU‑ready single‑cycle wavetable oscillator for the Python synth.

• Requires `pyo` for real‑time output.
• Optional CUDA acceleration: if CuPy is present and a GPU is detected
  we pre‑compute oversampled tables and band‑limited variants on the 3090
  in background threads.

Public API
==========
    class WavetableOsc:
        def __init__(self, table: np.ndarray, sr: int, gpu: bool = False): ...
        def voice(self, freq_hz: float, detune_cents: float = 0.0) -> PyoObject

`voice()` returns a ready‑to‑start `pyo.TableRead` object already routed
through a tiny per‑voice envelope (so VoiceManager can just call `.play()`).
"""
from __future__ import annotations

import threading
import numpy as np
from typing import Optional

try:
    import cupy as cp
    _GPU_OK = True
except ModuleNotFoundError:
    _GPU_OK = False

from pyo import Table, TableRead, HannTable, TrigEnv, TrigAttack, Sig, SqrTable

_OVERSAMPLE = 8               # For BLEP‑style anti‑alias, oversampling factor

# -----------------------------------------------------------------------------
# Helpers
# -----------------------------------------------------------------------------

_def_hann = HannTable()


def _midi_cents_to_ratio(cents: float) -> float:
    return 2.0 ** (cents / 1200.0)


# -----------------------------------------------------------------------------
# Main oscillator class
# -----------------------------------------------------------------------------

class WavetableOsc:
    """Wavetable oscillator factory producing independent pyo voices."""

    def __init__(self, table: np.ndarray, sr: int = 48_000, gpu: bool = False):
        self.sr = sr
        self.gpu = gpu and _GPU_OK

        self._base_tab = self._prep_table(table)
        self._blep_tabs: dict[int, Table] = {}
        self._lock = threading.Lock()

    # ----------------------------------------------------------------- public

    def voice(self, freq_hz: float, detune_cents: float = 0.0, env_ms: int = 5):
        """Return a pyo object ready for VoiceManager."""
        ratio = _midi_cents_to_ratio(detune_cents)
        freq = freq_hz * ratio

        tab = self._get_blep_table(freq)
        osc = TableRead(tab, freq=freq, loop=True, mul=1.0)

        # Quick per‑voice click‑killer attack envelope
        trig = TrigAttack(0.001)
        env = TrigEnv(trig, table=_def_hann, dur=env_ms/1000, mul=1.0)
        sig = osc * env
        return sig, trig  # trig to be fired by VoiceHandle.start_fn

    # ---------------------------------------------------------------- internals

    def _prep_table(self, data: np.ndarray) -> Table:
        # Normalise −1..1 and upload to pyo Table.
        data = data.astype(np.float32)
        data /= np.max(np.abs(data)) + 1e-9
        ptab = Table(size=len(data))
        ptab.view()[:] = data  # copy into shared memory
        return ptab

    def _get_blep_table(self, freq: float) -> Table:
        key = int(freq)
        with self._lock:
            if key in self._blep_tabs:
                return self._blep_tabs[key]

        # cut‑off harmonic: sr/2 / fundamental
        max_h = (self.sr / 2) / freq
        size = int(2048 * _OVERSAMPLE)

        if self.gpu:
            data = self._gen_blep_gpu(size, max_h)
        else:
            data = self._gen_blep_cpu(size, max_h)

        tab = Table(size=size)
        tab.view()[:] = data
        with self._lock:
            self._blep_tabs[key] = tab
        return tab

    # ---------------------------- GPU / CPU generation -----------------------

    def _gen_blep_gpu(self, size: int, max_h: float):
        x = cp.linspace(0, 1, size, dtype=cp.float32)
        y = cp.sin(2*cp.pi * (cp.arange(1, max_h)[:, None]) * x)
        wav = cp.sum(y / cp.arange(1, max_h)[:, None], axis=0)
        wav = cp.asnumpy(wav)
        wav /= np.max(np.abs(wav)) + 1e-9
        return wav

    def _gen_blep_cpu(self, size: int, max_h: float):
        x = np.linspace(0, 1, size, dtype=np.float32)
        y = np.sin(2*np.pi * (np.arange(1, max_h)[:, None]) * x)
        wav = np.sum(y / np.arange(1, max_h)[:, None], axis=0)
        wav /= np.max(np.abs(wav)) + 1e-9
        return wav
