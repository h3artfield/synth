"""gpu_accel.py
----------------
Utility helpers that off‑load heavy DSP chores to an NVIDIA GPU via
CuPy/cuSignal when available.  All routines fall back to NumPy/Scipy so the
rest of the synth can run on a CPU‑only system (albeit more slowly).

**Detect once – reuse everywhere**
>>> from gpu_accel import GPU_OK, cp, fft_convolve

Main helpers
============
* `GPU_OK`  – global flag saying whether `cupy` & `cusignal` loaded.
* `cp`      – alias to `cupy` when available, otherwise NumPy (API‑compatible
              subset), so callers can `import cp` for array math.
* `fft_convolve(x, ir)` – fast overlap‑add block convolution (mono/stereo).
* `bandlimit_table(wave, max_h)` – returns band‑limited single‑cycle wavetable
              in **NumPy** (caller uploads to pyo Table).  If GPU present the
              harmonic sum happens on CUDA.
* `granular_window(size, gpu=True)` – pre‑compute Hann window as `cp` or `np`
              array for the granular engine.

Designed for small, reusable GPU kernels rather than creating a monolithic
CUDA graph – easier to debug and to fall back when needed.
"""
from __future__ import annotations

import numpy as _np
from math import pi

try:
    import cupy as _cupy
    from cusignal import fftconvolve as _cu_fftconv  # type: ignore
    GPU_OK = True
    cp = _cupy  # public alias
except ModuleNotFoundError:
    GPU_OK = False
    import numpy as _np
    cp = _np  # type: ignore

# -----------------------------------------------------------------------------
# FFT convolution helper
# -----------------------------------------------------------------------------

def fft_convolve(x, ir):
    """Fast FFT convolution (1‑D or 2‑D) with GPU fallback.

    Parameters
    ----------
    x  : numpy/cupy ndarray, shape (n,) or (2,n)
        Input audio block (mono or stereo).
    ir : ndarray, shape (m,)
        Impulse response (mono).  Stereo IR is not yet supported.
    """
    if GPU_OK:
        return _cu_fftconv(cp.asarray(x), cp.asarray(ir), mode="same")
    else:
        from scipy.signal import fftconvolve as _np_fftconv  # lazy‑import
        return _np_fftconv(x, ir, mode="same")

# -----------------------------------------------------------------------------
# Wavetable band‑limiting helper
# -----------------------------------------------------------------------------

def bandlimit_table(base_wave: _np.ndarray, max_harm: int) -> _np.ndarray:
    """Return a band‑limited single‑cycle waveform using harmonic truncation.

    *base_wave* is assumed to be a sine phase ramp (0..2π) sampled at equal
    spacing; we treat it as a harmonic spectrum and zero‑out bins above
    *max_harm*.
    """
    N = len(base_wave)
    if GPU_OK:
        spec = cp.fft.rfft(cp.asarray(base_wave))
        spec[max_harm+1:] = 0
        limited = cp.fft.irfft(spec, n=N)
        return cp.asnumpy(limited).astype(_np.float32)
    else:
        spec = _np.fft.rfft(base_wave)
        spec[max_harm+1:] = 0
        return _np.fft.irfft(spec, n=N).astype(_np.float32)

# -----------------------------------------------------------------------------
# Granular window helper
# -----------------------------------------------------------------------------

def granular_window(size: int, gpu: bool | None = None):
    gpu = GPU_OK if gpu is None else gpu
    if gpu and GPU_OK:
        t = cp.linspace(0, 1, size, dtype=cp.float32)
        return 0.5 * (1 - cp.cos(2*pi*t))  # Hann
    else:
        t = _np.linspace(0, 1, size, dtype=_np.float32)
        return 0.5 * (1 - _np.cos(2*pi*t))

# -----------------------------------------------------------------------------
# Quick sanity check
# -----------------------------------------------------------------------------

if __name__ == "__main__":
    import numpy as np
    print("GPU available:", GPU_OK)
    x = np.random.randn(48000).astype(np.float32)
    ir = np.exp(-np.linspace(0, 1, 4096).astype(np.float32))
    y = fft_convolve(x, ir)
    print("Convolved length", y.shape)
