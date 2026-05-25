from __future__ import annotations
import time, random
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Callable


# ────────────────────────────────────────────────────────────────
#  Data containers
# ────────────────────────────────────────────────────────────────
@dataclass
class VoiceHandle:
    """Opaque handle returned by the synth engine for a single note."""

    start_fn:        Callable[[], None]
    stop_fn:         Callable[[float], None]
    set_pitch_fn:    Callable[[float], None]
    # We *abuse* the MPE‑style terminology here: the pressure setter is
    # used as our *amplitude* setter (0‑1 linear).
    set_pressure_fn: Optional[Callable[[float], None]] = None
    set_param_fn: Optional[Callable[[str, float], None]] = None


@dataclass
class Voice:
    """Internal book‑keeping for each active voice slot."""

    idx: int
    # runtime state -----------------------------------------------------------
    part:           int   = 0
    note: Optional[int]   = None
    velocity:       float = 0.0
    channel:        int   = 0          # MIDI / MPE channel
    on_time:        float = 0.0
    active:         bool  = False
    handle:   Optional[VoiceHandle] = None
    detune_cents:   float = 0.0
    mpe_data: Dict[str, float] = field(default_factory=dict)


# ────────────────────────────────────────────────────────────────
#  The manager itself
# ────────────────────────────────────────────────────────────────
class VoiceManager:
    """Poly‑ and multi‑timbral voice allocator with simple per‑part mixer."""

    # ------------------------------------------------------------------ life‑cycle
    def __init__(
        self,
        voices: int = 16,
        parts: int = 2,
        unison: int = 1,
        unison_spread_cents: float = 5.0,
        drift_cents: float = 3.0,
    ) -> None:
        self.voices: List[Voice] = [Voice(idx=i) for i in range(voices)]
        self.parts  = parts
        self.unison = max(1, unison)
        self.unison_spread = unison_spread_cents
        self.drift_cents   = drift_cents

        # simple mixer --------------------------------------------------------
        self._part_volumes: List[float] = [1.0] * parts  # 0‑1 linear gain

    # ------------------------------------------------------------------ helpers
    def _current_amp(self, part: int, velocity: float) -> float:
        """Convert MIDI velocity + part gain ⇒ linear amplitude (0‑1)."""
        return max(0.001, (velocity / 127.0) * self._part_volumes[part])

    # ------------------------------------------------------------------ public API
    def set_volume(self, part: int, value: float) -> None:
        """UI callback for the mixer slider."""
        if not (0 <= part < self.parts):
            raise ValueError(f"Invalid part index {part}")

        self._part_volumes[part] = max(0.0, min(1.0, value))
        print(f"[VM] part{part} volume → {value}")

        # live‑update currently sounding voices for that part
        for v in self.voices:
            if v.active and v.part == part and v.handle and v.handle.set_pressure_fn:
                new_amp = self._current_amp(part, v.velocity)
                v.handle.set_pressure_fn(new_amp)

    def set_param(self, part: int, name: str, value: float) -> None:
        """Generic parameter setter (cutoff, resonance, osc‑mix …)."""
        if not (0 <= part < self.parts):
            raise ValueError(f"Invalid part index {part}")

        if not hasattr(self, "_part_params"):
            self._part_params: List[dict[str, float]] = [{} for _ in range(self.parts)]

        self._part_params[part][name] = value
        print(f"[VM] part{part} param {name} → {value}")

        # propagate live parameter updates to currently active voices
        for v in self.voices:
            if (
                v.active
                and v.part == part
                and v.handle is not None
                and v.handle.set_param_fn is not None
            ):
                v.handle.set_param_fn(name, value)

    # ------------------------------------------------------------------ NOTE ON / OFF
    def note_on(
        self,
        part: int,
        note: int,
        velocity: float,
        channel: int,
        handle_factory: Callable[[float], VoiceHandle],
    ) -> None:
        """Allocate a voice, create the engine handle, start it, set amplitude."""
        now = time.monotonic()
        v = self._find_voice(part, note, channel) or self._steal_voice()
        detune = self._detune_value(v.idx)
        v.part, v.note, v.velocity, v.channel = part, note, velocity, channel
        v.on_time, v.detune_cents = now, detune
        v.active = False
        v.handle = None

        try:
            handle = handle_factory(detune)
            handle.start_fn()
            v.handle = handle
            v.active = True

            # initial amplitude ---------------------------------------------------
            amp = self._current_amp(part, velocity)
            if handle.set_pressure_fn is not None:
                handle.set_pressure_fn(amp)
        except Exception as ex:
            # keep voice state consistent if engine instantiation fails
            v.active = False
            v.note = None
            v.handle = None
            print(f"[VM] note_on failed: {ex}")

    def note_off(self, part: int, note: int, channel: int, rel: float = 0.2) -> None:
        for v in self.voices:
            if v.active and (v.part, v.note, v.channel) == (part, note, channel):
                if v.handle is not None:
                    v.handle.stop_fn(rel)
                v.active, v.note = False, None

    # ------------------------------------------------------------------ internals
    def _find_voice(self, part: int, note: int, channel: int) -> Optional[Voice]:
        """Return a free voice if any, else *None*."""
        for v in self.voices:
            if v.active is False:
                return v
        return None  # none free

    def _steal_voice(self) -> Voice:
        """Steal the oldest active voice (simple voice stealing)."""
        victim = min(self.voices, key=lambda v: v.on_time)
        if victim.active and victim.handle:
            victim.handle.stop_fn(0.05)
        victim.active = False
        return victim

    def _detune_value(self, idx: int) -> float:
        if self.unison == 1:
            base = 0.0
        else:
            step = self.unison_spread / (self.unison - 1)
            pos  = idx % self.unison
            base = (pos * step) - self.unison_spread / 2
        drift = random.uniform(-self.drift_cents, self.drift_cents) * 0.1
        return base + drift
