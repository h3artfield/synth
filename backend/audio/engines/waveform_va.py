"""waveform_va.py
------------------
Warm virtual analog voice with subtle drift, drive, and ladder-style filtering.
"""
from __future__ import annotations

from typing import Callable

from pyo import Blit, Disto, Fader, MoogLP, Noise, SigTo, Sine

from ..utils import cents_to_ratio
from ..voice_manager import VoiceHandle
from ..modulation import ModTarget


class WaveformVAVoice:
    def __init__(
        self,
        waveform: str,
        base_freq: float,
        detune_cents: float = 0.0,
        cutoff_hz: float = 2200.0,
        resonance: float = 0.35,
        drive: float = 0.22,
        warmth: float = 0.5,
        width: float = 0.4,
        motion: float = 0.3,
        grit: float = 0.25,
    ):
        self.waveforms = [
            w.strip().lower()
            for w in (waveform.split(",") if isinstance(waveform, str) else [str(waveform)])
            if w.strip()
        ] or ["saw"]
        self._base_sig = SigTo(value=base_freq, time=0.003)
        self.pitch = ModTarget(self._base_sig)
        spread_cents = detune_cents * (0.7 + width * 0.8)
        self._det_ratio = cents_to_ratio(spread_cents)
        raw_freq = self.pitch() * self._det_ratio

        # tiny wow/flutter for a less static digital tone
        self._wow = Sine(freq=0.12, mul=0.002 + motion * 0.0035, add=1.0)
        self._flutter = Sine(freq=6.4 + motion * 4.0, mul=0.0008 + motion * 0.0016, add=0.0)
        freq_sig = raw_freq * (self._wow + self._flutter)

        cores = [self._build_core(w, freq_sig) for w in self.waveforms]
        core = cores[0]
        for c in cores[1:]:
            core = core + c
        core = core * (1.0 / max(1, len(cores)))

        # warm low-end body and analog noise floor
        self._sub = Blit(freq=freq_sig * 0.5, harms=5, mul=0.1 + warmth * 0.08)
        self._air = Noise(mul=0.006)
        self._osc = core + self._sub + self._air

        cutoff_shaped = max(40.0, min(16000.0, cutoff_hz - 900.0 * warmth))
        self._cutoff = SigTo(value=cutoff_shaped, time=0.03)
        self._res = SigTo(value=max(0.05, min(0.98, resonance + 0.15 * warmth)), time=0.03)
        self._drive = SigTo(value=max(0.0, min(0.9, drive + 0.35 * grit)), time=0.03)
        self._sat = Disto(self._osc, drive=self._drive, slope=0.85, mul=0.36)
        self._pre = self._osc + self._sat
        self._filter = MoogLP(self._pre, freq=self._cutoff, res=self._res)

        self._env = Fader(fadein=0.003, fadeout=0.2, dur=10.0, mul=1.0)
        self._level = SigTo(value=1.0, time=0.01)
        self.audio = self._filter * self._env * self._level
        self._started = False

    def _build_core(self, waveform: str, freq_sig):
        if waveform == "sine":
            return Sine(freq=freq_sig, mul=0.72)
        if waveform in ("triangle", "tri"):
            s1 = Blit(freq=freq_sig, harms=31, mul=0.65)
            s2 = Blit(freq=freq_sig * 3, harms=21, mul=0.65 / 9)
            s3 = Blit(freq=freq_sig * 5, harms=15, mul=0.65 / 25)
            return s1 - s2 + s3
        if waveform in ("saw", "sawtooth"):
            return Blit(freq=freq_sig, harms=46, mul=0.78)
        if waveform == "square":
            osc1 = Blit(freq=freq_sig, harms=40, mul=1.0)
            osc2 = Blit(freq=freq_sig, harms=40, phase=0.5, mul=1.0)
            return (osc1 - osc2) * 0.4
        if waveform == "pulse":
            osc1 = Blit(freq=freq_sig, harms=38, mul=1.0)
            osc2 = Blit(freq=freq_sig, harms=38, phase=0.25, mul=1.0)
            return (osc1 - osc2) * 0.4
        if waveform == "noise":
            return Noise(mul=0.45)
        return Blit(freq=freq_sig, harms=46, mul=0.78)

    def _start(self):
        if not self._started:
            self.audio.out()
            self._env.play()
            self._started = True

    def _stop(self, rel: float = 0.2):
        self._env.setFadeOut(rel)
        self._env.stop()
        self.audio.stop()
        self._started = False

    def _set_pitch(self, hz: float):
        self._base_sig.setValue(hz)

    def _set_level(self, amp: float):
        self._level.setValue(max(0.0, min(1.0, amp)))

    def _set_param(self, name: str, value: float):
        if name == "cutoff":
            self._cutoff.setValue(max(40.0, min(16000.0, value)))
        elif name == "resonance":
            self._res.setValue(max(0.05, min(0.98, value)))
        elif name == "drive":
            self._drive.setValue(max(0.0, min(0.9, value)))


class WaveformVAEngine:
    def __init__(self, waveform: str = "saw"):
        self.waveform = waveform
        self.cutoff_hz = 2200.0
        self.resonance = 0.35
        self.drive = 0.22
        self.warmth = 0.5
        self.width = 0.4
        self.motion = 0.3
        self.grit = 0.25

    def set_waveform(self, waveform: str):
        self.waveform = waveform

    def set_param(self, name: str, value: float):
        if name == "cutoff":
            self.cutoff_hz = max(40.0, min(16000.0, value))
        elif name == "resonance":
            self.resonance = max(0.05, min(0.98, value))
        elif name == "drive":
            self.drive = max(0.0, min(0.9, value))
        elif name == "warmth":
            self.warmth = max(0.0, min(1.0, value))
        elif name == "width":
            self.width = max(0.0, min(1.0, value))
        elif name == "motion":
            self.motion = max(0.0, min(1.0, value))
        elif name == "grit":
            self.grit = max(0.0, min(1.0, value))

    def voice_factory(self, base_freq_hz: float) -> Callable[[float], VoiceHandle]:
        def _factory(det_cents: float):
            v = WaveformVAVoice(
                waveform=self.waveform,
                base_freq=base_freq_hz,
                detune_cents=det_cents,
                cutoff_hz=self.cutoff_hz,
                resonance=self.resonance,
                drive=self.drive,
                warmth=self.warmth,
                width=self.width,
                motion=self.motion,
                grit=self.grit,
            )
            return VoiceHandle(
                start_fn=v._start,
                stop_fn=v._stop,
                set_pitch_fn=v._set_pitch,
                set_pressure_fn=v._set_level,
                set_param_fn=v._set_param,
            )

        return _factory
