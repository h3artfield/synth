"""utils.py
-------------
Small, pure‑Python helpers shared across synth modules.  No external
dependencies beyond NumPy (and `soundfile` for optional WAV loading).

Functions
=========
General math
------------
* `clamp(x, lo, hi)` – constrain value.
* `lerp(a, b, t)` – linear interpolation.

Audio conversion
----------------
* `midi_to_hz(n, a4=440)` – MIDI note → frequency (float OK).
* `hz_to_midi(f, a4=440)` – frequency → MIDI (float).
* `cents_to_ratio(c)` / `ratio_to_cents(r)` – detune conversions.
* `db_to_amp(db)` / `amp_to_db(a)` – decibels ↔ linear gain.

File helpers (optional)
-----------------------
* `load_wav_mono(path, sr=None)` – returns NumPy float32 mono array; resamples
  to *sr* if given (uses `soundfile`).
"""
from __future__ import annotations

import math
from typing import Union
import numpy as np

# -----------------------------------------------------------------------------
# Generic math helpers
# -----------------------------------------------------------------------------

def clamp(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t

# -----------------------------------------------------------------------------
# Audio / music conversions
# -----------------------------------------------------------------------------

_MLOG2 = math.log(2.0)


def midi_to_hz(n: Union[int, float], a4: float = 440.0) -> float:
    """Convert MIDI note (can be float for micro‑steps) to frequency."""
    return a4 * (2.0 ** ((n - 69) / 12))


def hz_to_midi(f: float, a4: float = 440.0) -> float:
    return 69 + 12 * math.log(f / a4, 2.0)


def cents_to_ratio(c: float) -> float:
    return 2.0 ** (c / 1200.0)


def ratio_to_cents(r: float) -> float:
    return math.log(r, 2.0) * 1200.0


def db_to_amp(db: float) -> float:
    return 10 ** (db / 20)


def amp_to_db(a: float) -> float:
    return 20 * math.log10(max(a, 1e-9))

# -----------------------------------------------------------------------------
# WAV helper (optional)
# -----------------------------------------------------------------------------

def load_wav_mono(path: str, sr: int | None = None) -> np.ndarray:
    """Load a WAV/AIFF/FLAC file as mono float32.

    If *sr* is given and differs from file rate, resample via NumPy sinc.
    Very small helper – for large sample libs use librosa or soundfile.
    """
    import soundfile as sf
    data, file_sr = sf.read(path, dtype="float32")
    if data.ndim > 1:
        data = np.mean(data, axis=1)
    if sr and sr != file_sr:
        # naive sinc resample – good enough for offline sample import
        ratio = sr / file_sr
        idx = np.arange(0, len(data), 1/ratio)
        data = np.interp(idx, np.arange(len(data)), data).astype(np.float32)
    return data

# -----------------------------------------------------------------------------
# Basic self‑test
# -----------------------------------------------------------------------------

if __name__ == "__main__":
    print("A4 =", midi_to_hz(69))
    print("440 Hz MIDI =", hz_to_midi(440))
    print("+7 cents ratio =", cents_to_ratio(7))
    print("ratio -> cents =", ratio_to_cents(1.0))
