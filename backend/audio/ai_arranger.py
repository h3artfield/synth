from __future__ import annotations

import bisect
import json
import os
import tempfile
from dataclasses import dataclass
from typing import Any, Dict, List, Sequence, Tuple

import httpx
import numpy as np

try:
    import librosa  # type: ignore
except Exception:  # pragma: no cover
    librosa = None


NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
ENHARMONIC_TO_PC = {
    "C": 0,
    "B#": 0,
    "C#": 1,
    "Db": 1,
    "D": 2,
    "D#": 3,
    "Eb": 3,
    "E": 4,
    "Fb": 4,
    "F": 5,
    "E#": 5,
    "F#": 6,
    "Gb": 6,
    "G": 7,
    "G#": 8,
    "Ab": 8,
    "A": 9,
    "A#": 10,
    "Bb": 10,
    "B": 11,
    "Cb": 11,
}
CHORD_QUALITY_INTERVALS = {
    "maj": [0, 4, 7],
    "min": [0, 3, 7],
    "sus2": [0, 2, 7],
    "sus4": [0, 5, 7],
    "maj7": [0, 4, 7, 11],
    "min7": [0, 3, 7, 10],
}
ROLE_CONFIG = {
    "bass": {"base_oct": 2, "density": 2, "waves": ["saw", "triangle"]},
    "pad": {"base_oct": 4, "density": 1, "waves": ["triangle", "sine"]},
    "lead": {"base_oct": 5, "density": 3, "waves": ["pulse", "saw"]},
}


@dataclass
class AnalysisResult:
    bpm: float
    key: str
    time_signature: str
    duration_sec: float
    beat_times_sec: List[float]
    downbeat_times_sec: List[float]
    tempo_curve: List[float]
    energy_curve: List[float]
    sections: List[Dict[str, Any]]
    note_density: List[float]
    chords: List[Dict[str, Any]]

    def to_dict(self) -> Dict[str, Any]:
        return {
            "bpm": self.bpm,
            "key": self.key,
            "timeSignature": self.time_signature,
            "durationSec": self.duration_sec,
            "beatTimesSec": self.beat_times_sec,
            "downbeatTimesSec": self.downbeat_times_sec,
            "tempoCurve": self.tempo_curve,
            "energyCurve": self.energy_curve,
            "sections": self.sections,
            "noteDensity": self.note_density,
            "chords": self.chords,
        }


def _estimate_key(chroma_mean: np.ndarray) -> str:
    major_template = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
    minor_template = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])
    best_name = "C major"
    best_score = -1e9
    for shift in range(12):
        major_score = float(np.dot(np.roll(chroma_mean, shift), major_template))
        minor_score = float(np.dot(np.roll(chroma_mean, shift), minor_template))
        if major_score > best_score:
            best_score = major_score
            best_name = f"{NOTE_NAMES[shift]} major"
        if minor_score > best_score:
            best_score = minor_score
            best_name = f"{NOTE_NAMES[shift]} minor"
    return best_name


def _parse_tonic_pc(key_name: str) -> int:
    tonic = key_name.split(" ")[0].strip()
    return ENHARMONIC_TO_PC.get(tonic, 0)


def _scale_for_key(key_name: str) -> List[int]:
    tonic = _parse_tonic_pc(key_name)
    mode = "minor" if "minor" in key_name.lower() else "major"
    basis = [0, 2, 3, 5, 7, 8, 10] if mode == "minor" else [0, 2, 4, 5, 7, 9, 11]
    return [((tonic + n) % 12) for n in basis]


def _estimate_time_signature(onset_env: np.ndarray, beat_frames: np.ndarray) -> Tuple[str, int]:
    if len(beat_frames) < 12:
        return "4/4", 4
    strengths = []
    max_idx = max(0, len(onset_env) - 1)
    for frame in beat_frames:
        strengths.append(float(onset_env[int(max(0, min(max_idx, frame)))]))
    arr = np.array(strengths) if strengths else np.array([0.0])

    def accent(group: int) -> float:
        starts = arr[np.arange(0, len(arr), group)]
        others = arr[[i for i in range(len(arr)) if i % group != 0]] if len(arr) > group else np.array([0.0])
        return float(np.mean(starts) - np.mean(others))

    score4 = accent(4)
    score3 = accent(3)
    if score3 > score4 + 0.02:
        return "3/4", 3
    return "4/4", 4


def _pick_downbeat_offset(strengths: Sequence[float], beats_per_bar: int) -> int:
    if not strengths:
        return 0
    best_idx = 0
    best_score = -1e9
    for offset in range(beats_per_bar):
        idx = np.arange(offset, len(strengths), beats_per_bar)
        starts = np.array([strengths[i] for i in idx], dtype=np.float64)
        others = np.array([strengths[i] for i in range(len(strengths)) if i % beats_per_bar != offset], dtype=np.float64)
        score = float(np.mean(starts) - np.mean(others) if len(others) else np.mean(starts))
        if score > best_score:
            best_score = score
            best_idx = offset
    return best_idx


def _derive_sections(duration: float, beat_times: List[float], beat_energy: List[float]) -> List[Dict[str, Any]]:
    if duration <= 0:
        return []
    if len(beat_times) < 8:
        return [{"label": "full", "startSec": 0.0, "endSec": round(duration, 3), "energy": 0.5}]

    bars = max(1, len(beat_times) // 4)
    bar_energy = []
    for bar_idx in range(bars):
        start = bar_idx * 4
        end = min(len(beat_energy), start + 4)
        if end <= start:
            continue
        bar_energy.append(float(np.mean(beat_energy[start:end])))
    arr = np.array(bar_energy if bar_energy else [0.5], dtype=np.float64)
    smooth = np.convolve(arr, np.array([0.2, 0.6, 0.2]), mode="same")
    diff = np.abs(np.diff(smooth, prepend=smooth[0]))
    threshold = float(np.quantile(diff, 0.72))
    boundary_bars = [0]
    for i, v in enumerate(diff):
        if i > 0 and v >= threshold:
            boundary_bars.append(i)
    boundary_bars.append(len(smooth))
    boundary_bars = sorted(set(max(0, min(len(smooth), b)) for b in boundary_bars))
    if len(boundary_bars) < 2:
        boundary_bars = [0, len(smooth)]

    labels = ["intro", "verse", "pre", "chorus", "verse2", "bridge", "outro"]
    sections = []
    for i in range(len(boundary_bars) - 1):
        b0 = boundary_bars[i]
        b1 = boundary_bars[i + 1]
        if b1 <= b0:
            continue
        beat_i0 = min(len(beat_times) - 1, b0 * 4)
        beat_i1 = min(len(beat_times) - 1, b1 * 4)
        start_sec = beat_times[beat_i0]
        end_sec = duration if i == len(boundary_bars) - 2 else beat_times[beat_i1]
        sec_energy = float(np.mean(smooth[b0:b1])) if b1 > b0 else 0.5
        sections.append(
            {
                "label": labels[i % len(labels)],
                "startSec": round(float(start_sec), 3),
                "endSec": round(float(max(start_sec + 0.1, end_sec)), 3),
                "energy": round(sec_energy, 4),
            }
        )
    return sections


def _chord_score(chroma_vec: np.ndarray, root_pc: int, intervals: Sequence[int]) -> float:
    chord_bins = np.array([(root_pc + x) % 12 for x in intervals], dtype=np.int32)
    in_chord = float(np.mean(chroma_vec[chord_bins]))
    out_chord_idx = np.array([i for i in range(12) if i not in chord_bins], dtype=np.int32)
    out_chord = float(np.mean(chroma_vec[out_chord_idx])) if len(out_chord_idx) else 0.0
    return in_chord - out_chord * 0.75


def _estimate_chords(chroma: np.ndarray, beat_frames: np.ndarray, beat_times: List[float], sr: int) -> List[Dict[str, Any]]:
    if chroma.shape[1] == 0 or len(beat_frames) < 2:
        return []
    chords: List[Dict[str, Any]] = []
    for i in range(len(beat_frames) - 1):
        f0 = int(beat_frames[i])
        f1 = int(beat_frames[i + 1])
        if f1 <= f0:
            continue
        vec = np.mean(chroma[:, f0:f1], axis=1)
        vec = vec / (np.sum(vec) + 1e-9)
        best_symbol = "C:maj"
        best_score = -1e9
        for root in range(12):
            for qual, intervals in CHORD_QUALITY_INTERVALS.items():
                score = _chord_score(vec, root, intervals)
                if score > best_score:
                    best_score = score
                    best_symbol = f"{NOTE_NAMES[root]}:{qual}"
        chords.append(
            {
                "startSec": round(float(beat_times[i]), 3),
                "endSec": round(float(beat_times[i + 1]), 3),
                "symbol": best_symbol,
                "confidence": round(float(max(0.0, min(1.0, (best_score + 0.5) / 1.5))), 3),
            }
        )
    return chords


def analyze_mp3_bytes(data: bytes) -> Dict[str, Any]:
    if librosa is None:
        fallback = AnalysisResult(
            bpm=120.0,
            key="C minor",
            time_signature="4/4",
            duration_sec=30.0,
            beat_times_sec=[i * 0.5 for i in range(60)],
            downbeat_times_sec=[i * 2.0 for i in range(15)],
            tempo_curve=[120.0 for _ in range(60)],
            energy_curve=[0.45 + 0.2 * np.sin(i / 12) for i in range(120)],
            sections=[{"label": "full", "startSec": 0.0, "endSec": 30.0, "energy": 0.5}],
            note_density=[0.3 + 0.1 * np.sin(i / 8) for i in range(64)],
            chords=[{"startSec": 0.0, "endSec": 2.0, "symbol": "C:min", "confidence": 0.5}],
        )
        return fallback.to_dict()

    with tempfile.NamedTemporaryFile(suffix=".mp3", delete=False) as tmp:
        tmp.write(data)
        tmp_path = tmp.name

    try:
        y, sr = librosa.load(tmp_path, sr=22050, mono=True)
        duration = float(librosa.get_duration(y=y, sr=sr))
        tempo, beat_frames = librosa.beat.beat_track(y=y, sr=sr, units="frames")
        beats_sec = librosa.frames_to_time(beat_frames, sr=sr).tolist()
        if len(beats_sec) < 2:
            beats_sec = [i * 0.5 for i in range(int(max(8, duration / 0.5)))]
            beat_frames = librosa.time_to_frames(beats_sec, sr=sr)
            tempo = 120.0

        chroma = librosa.feature.chroma_cqt(y=y, sr=sr)
        key = _estimate_key(np.mean(chroma, axis=1))
        rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=512)[0]
        energy_norm = (rms - np.min(rms)) / (np.max(rms) - np.min(rms) + 1e-9)
        energy_curve = energy_norm.tolist()
        onset_env = librosa.onset.onset_strength(y=y, sr=sr)
        time_sig, beats_per_bar = _estimate_time_signature(onset_env, beat_frames)
        strengths = []
        for bf in beat_frames:
            idx = int(max(0, min(len(onset_env) - 1, bf)))
            strengths.append(float(onset_env[idx]) if len(onset_env) else 0.0)
        downbeat_offset = _pick_downbeat_offset(strengths, beats_per_bar)
        downbeats_sec = [beats_sec[i] for i in range(downbeat_offset, len(beats_sec), beats_per_bar)]

        if len(onset_env) > 0:
            bins = 64
            chunk = max(1, int(len(onset_env) / bins))
            density = [float(np.mean(onset_env[i * chunk : min(len(onset_env), (i + 1) * chunk)])) for i in range(bins)]
            arr = np.array(density)
            note_density = ((arr - arr.min()) / (arr.max() - arr.min() + 1e-9)).tolist()
        else:
            note_density = [0.0] * 64

        beat_energy = []
        for i in range(len(beat_frames) - 1):
            f0 = int(beat_frames[i])
            f1 = int(beat_frames[i + 1])
            if f1 <= f0:
                beat_energy.append(0.5)
                continue
            seg = np.mean(chroma[:, f0:f1], axis=0) if f1 > f0 else np.array([0.5])
            beat_energy.append(float(np.mean(seg)))

        sections = _derive_sections(duration, [float(x) for x in beats_sec], beat_energy)
        chords = _estimate_chords(chroma, beat_frames, [float(x) for x in beats_sec], sr=sr)

        tempo_curve = []
        for i in range(len(beats_sec)):
            if i == 0 or i >= len(beats_sec) - 1:
                tempo_curve.append(float(tempo if np.isfinite(tempo) else 120.0))
            else:
                dt = max(1e-3, beats_sec[i + 1] - beats_sec[i])
                tempo_curve.append(float(60.0 / dt))

        return AnalysisResult(
            bpm=float(tempo if np.isfinite(tempo) else 120.0),
            key=key,
            time_signature=time_sig,
            duration_sec=duration,
            beat_times_sec=[float(x) for x in beats_sec],
            downbeat_times_sec=[float(x) for x in downbeats_sec],
            tempo_curve=[float(x) for x in tempo_curve],
            energy_curve=[float(x) for x in energy_curve],
            sections=sections,
            note_density=[float(x) for x in note_density],
            chords=chords,
        ).to_dict()
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass


def _downsample(vals: Sequence[float], max_points: int = 64) -> List[float]:
    vals = [float(x) for x in vals]
    if len(vals) <= max_points:
        return vals
    idx = np.linspace(0, len(vals) - 1, num=max_points, dtype=np.int32)
    return [vals[int(i)] for i in idx]


def _build_grid_ms(context: Dict[str, Any], duration_ms: int, subdivisions_per_beat: int = 4) -> List[int]:
    beats = context.get("beatTimesSec", [])
    if isinstance(beats, list) and len(beats) >= 2:
        b = [int(float(x) * 1000) for x in beats if isinstance(x, (int, float))]
        b = sorted(set([x for x in b if 0 <= x <= duration_ms]))
        grid: List[int] = []
        for i in range(len(b) - 1):
            a = b[i]
            c = b[i + 1]
            span = max(1, c - a)
            for s in range(subdivisions_per_beat):
                grid.append(a + int((s / subdivisions_per_beat) * span))
        if b:
            grid.append(b[-1])
        return sorted(set([max(0, min(duration_ms, g)) for g in grid]))

    bpm = max(40.0, float(context.get("bpm", 120.0)))
    step = max(30, int(round((60000.0 / bpm) / subdivisions_per_beat)))
    return list(range(0, duration_ms + step, step))


def _snap_to_grid(ms: int, grid: List[int]) -> int:
    if not grid:
        return ms
    i = bisect.bisect_left(grid, ms)
    if i <= 0:
        return grid[0]
    if i >= len(grid):
        return grid[-1]
    return grid[i - 1] if abs(ms - grid[i - 1]) <= abs(ms - grid[i]) else grid[i]


def _chord_tones(symbol: str, scale_pcs: Sequence[int]) -> List[int]:
    if ":" not in symbol:
        return list(scale_pcs)
    root_name, quality = symbol.split(":", 1)
    root = ENHARMONIC_TO_PC.get(root_name.strip(), 0)
    intervals = CHORD_QUALITY_INTERVALS.get(quality.strip(), CHORD_QUALITY_INTERVALS["maj"])
    return [((root + iv) % 12) for iv in intervals]


def _nearest_pc_midi(note: int, pcs: Sequence[int], low: int = 24, high: int = 96) -> int:
    if not pcs:
        return int(max(low, min(high, note)))
    note = int(max(low, min(high, note)))
    octave = note // 12
    candidates = []
    for oct_delta in (-1, 0, 1):
        for pc in pcs:
            candidates.append((octave + oct_delta) * 12 + int(pc))
    best = min(candidates, key=lambda x: abs(x - note))
    return int(max(low, min(high, best)))


def _chord_for_time(context: Dict[str, Any], ms: int) -> str:
    chords = context.get("chords", [])
    if not isinstance(chords, list) or not chords:
        return f"{context.get('key', 'C major').split(' ')[0]}:maj"
    sec = ms / 1000.0
    for chord in chords:
        try:
            s = float(chord.get("startSec", 0))
            e = float(chord.get("endSec", s + 1.0))
            if s <= sec < e:
                return str(chord.get("symbol", "C:maj"))
        except Exception:
            continue
    return str(chords[-1].get("symbol", "C:maj"))


def _bar_boundaries_ms(context: Dict[str, Any], duration_ms: int) -> List[Tuple[int, int]]:
    downbeats = context.get("downbeatTimesSec", [])
    if isinstance(downbeats, list) and len(downbeats) >= 2:
        db = [int(float(x) * 1000) for x in downbeats if isinstance(x, (int, float))]
        db = sorted(set(x for x in db if 0 <= x <= duration_ms))
        bars = []
        for i in range(len(db) - 1):
            bars.append((db[i], db[i + 1]))
        if bars and bars[-1][1] < duration_ms:
            bars.append((bars[-1][1], duration_ms))
        return bars
    grid = _build_grid_ms(context, duration_ms, subdivisions_per_beat=4)
    beat = max(120, int(60000.0 / max(40.0, float(context.get("bpm", 120.0)))))
    bar = beat * 4
    return [(s, min(duration_ms, s + bar)) for s in range(0, duration_ms, bar)]


def _phrase_template(role: str, section_label: str, chord_tones: Sequence[int], scale: Sequence[int], bar_start: int, bar_end: int) -> List[Dict[str, Any]]:
    length = max(120, bar_end - bar_start)
    role_cfg = ROLE_CONFIG.get(role, ROLE_CONFIG["lead"])
    density = role_cfg["density"] + (1 if "chorus" in section_label else 0)
    step = max(1, int(4 / max(1, density)))
    events = []
    for slot in range(0, 16, step):
        start = bar_start + int((slot / 16.0) * length)
        sustain = int(length / (2.6 if role == "lead" else 1.8 if role == "pad" else 3.2))
        if role == "bass":
            src = chord_tones if slot % 4 == 0 else scale
            note = _nearest_pc_midi(36 + (slot % 5), src, low=24, high=60)
            vel = 0.78 if slot % 8 == 0 else 0.68
        elif role == "pad":
            src = chord_tones if chord_tones else scale
            note = _nearest_pc_midi(60 + (slot % 3), src, low=48, high=84)
            vel = 0.6
            if slot % 8 != 0:
                continue
            sustain = int(length * 0.9)
        else:
            src = chord_tones + list(scale)
            note = _nearest_pc_midi(72 + ((slot // step) % 7), src, low=60, high=96)
            vel = 0.7 if slot % 4 else 0.86
        events.append({"startMs": start, "lengthMs": max(90, sustain), "note": note, "velocity": vel})
    return events


def _heuristic_candidates(context: Dict[str, Any]) -> Dict[str, Any]:
    duration_ms = max(8000, int(float(context.get("durationSec", 30.0)) * 1000))
    bars = _bar_boundaries_ms(context, duration_ms)
    sections = context.get("sections", [])
    if not isinstance(sections, list):
        sections = [{"label": "full", "startSec": 0, "endSec": duration_ms / 1000.0, "energy": 0.5}]
    scale = _scale_for_key(str(context.get("key", "C minor")))

    def section_at_ms(ms: int) -> str:
        sec = ms / 1000.0
        for s in sections:
            try:
                if float(s.get("startSec", 0)) <= sec < float(s.get("endSec", 0)):
                    return str(s.get("label", "section"))
            except Exception:
                continue
        return "section"

    def build_role(role: str, variant_shift: int = 0) -> Dict[str, Any]:
        events: List[Dict[str, Any]] = []
        for i, (bar_start, bar_end) in enumerate(bars):
            chord_symbol = _chord_for_time(context, bar_start)
            chord_tones = _chord_tones(chord_symbol, scale)
            label = section_at_ms(bar_start)
            bar_events = _phrase_template(role, label, chord_tones, scale, bar_start, bar_end)
            for e in bar_events:
                e["note"] = _nearest_pc_midi(int(e["note"]) + (variant_shift if role == "lead" else 0), chord_tones + scale)
            events.extend(bar_events)
        cfg = ROLE_CONFIG.get(role, ROLE_CONFIG["lead"])
        return {"role": role, "waveforms": cfg["waves"], "events": events}

    cands = []
    names = [("A_supportive", 0), ("B_hook", 2), ("C_experimental", -2)]
    for name, shift in names:
        cands.append(
            {
                "name": name,
                "tracks": [build_role("bass", shift // 2), build_role("pad", 0), build_role("lead", shift)],
            }
        )
    return {"generator": "heuristic", "model": "local-rules", "fallbackReason": None, "candidates": cands}


def _compact_context(context: Dict[str, Any]) -> Dict[str, Any]:
    beats = context.get("beatTimesSec", [])
    beat_preview = beats[:96] if isinstance(beats, list) else []
    return {
        "bpm": float(context.get("bpm", 120.0)),
        "key": str(context.get("key", "C minor")),
        "timeSignature": str(context.get("timeSignature", "4/4")),
        "durationSec": float(context.get("durationSec", 30.0)),
        "beatPreviewSec": beat_preview,
        "downbeatPreviewSec": context.get("downbeatTimesSec", [])[:48] if isinstance(context.get("downbeatTimesSec", []), list) else [],
        "tempoCurve64": _downsample(context.get("tempoCurve", []) if isinstance(context.get("tempoCurve", []), list) else [], 64),
        "sections": context.get("sections", []) if isinstance(context.get("sections", []), list) else [],
        "chordPreview": context.get("chords", [])[:96] if isinstance(context.get("chords", []), list) else [],
        "energyCurve64": _downsample(context.get("energyCurve", []) if isinstance(context.get("energyCurve", []), list) else [], 64),
        "noteDensity64": _downsample(context.get("noteDensity", []) if isinstance(context.get("noteDensity", []), list) else [], 64),
    }


def _score_track(events: List[Dict[str, Any]], duration_ms: int, grid: List[int], context: Dict[str, Any]) -> Dict[str, float]:
    if not events:
        return {"timing": 0.0, "harmony": 0.0, "coverage": 0.0, "overall": 0.0}
    off_grid_err = 0.0
    harmony_ok = 0
    for ev in events:
        start = int(ev["startMs"])
        snap = _snap_to_grid(start, grid) if grid else start
        off_grid_err += abs(start - snap)
        chord = _chord_for_time(context, start)
        tones = _chord_tones(chord, _scale_for_key(str(context.get("key", "C major"))))
        if int(ev["note"]) % 12 in tones:
            harmony_ok += 1
    timing = max(0.0, 1.0 - off_grid_err / (len(events) * max(30, (grid[1] - grid[0]) if len(grid) > 1 else 120)))
    harmony = harmony_ok / max(1, len(events))
    last_end = max(int(ev["startMs"]) + int(ev["lengthMs"]) for ev in events)
    coverage = max(0.0, min(1.0, last_end / max(1, int(duration_ms * 0.95))))
    overall = 0.42 * timing + 0.38 * harmony + 0.20 * coverage
    return {"timing": round(timing, 4), "harmony": round(harmony, 4), "coverage": round(coverage, 4), "overall": round(overall, 4)}


def _normalize_candidates(payload: Dict[str, Any], context: Dict[str, Any]) -> Dict[str, Any]:
    duration_ms = max(8000, int(float(context.get("durationSec", 30.0)) * 1000))
    bpm = max(40.0, float(context.get("bpm", 120.0)))
    grid = _build_grid_ms(context, duration_ms, subdivisions_per_beat=4)
    step_ms = max(30, int(round((60000.0 / bpm) / 4)))
    scale = _scale_for_key(str(context.get("key", "C minor")))
    bars = _bar_boundaries_ms(context, duration_ms)

    def sanitize(ev: Dict[str, Any], role: str) -> Dict[str, Any] | None:
        try:
            start = max(0, int(float(ev.get("startMs", 0))))
            length = max(80, int(float(ev.get("lengthMs", 240))))
            note = int(float(ev.get("note", 60)))
            vel = float(ev.get("velocity", 0.75))
        except Exception:
            return None
        start = _snap_to_grid(start, grid) if grid else int(round(start / step_ms) * step_ms)
        end = _snap_to_grid(start + length, grid) if grid else int(round((start + length) / step_ms) * step_ms)
        length = max(step_ms, end - start)
        chord = _chord_for_time(context, start)
        tones = _chord_tones(chord, scale)
        tgt = tones if role in {"bass", "pad"} else tones + list(scale)
        low, high = (24, 60) if role == "bass" else (48, 84) if role == "pad" else (60, 96)
        note = _nearest_pc_midi(note, tgt, low=low, high=high)
        vel = max(0.05, min(1.0, vel))
        return {"startMs": start, "lengthMs": length, "note": note, "velocity": vel}

    candidates = payload.get("candidates", [])
    if not isinstance(candidates, list):
        payload["candidates"] = []
        return payload

    repaired = []
    for cidx, cand in enumerate(candidates[:3]):
        tracks = cand.get("tracks", [])
        if not isinstance(tracks, list):
            tracks = []
        fixed_tracks = []
        cand_scores = []
        for tidx, tr in enumerate(tracks[:4]):
            role = str(tr.get("role", "lead"))
            waves = tr.get("waveforms", ["saw"])
            if not isinstance(waves, list) or not waves:
                waves = ["saw"]
            raw_events = tr.get("events", [])
            events = []
            if isinstance(raw_events, list):
                for ev in raw_events:
                    if isinstance(ev, dict):
                        sev = sanitize(ev, role=role)
                        if sev:
                            events.append(sev)
            events = sorted(events, key=lambda x: x["startMs"])

            # Bar-aware fill: add phrase template only in bars with no events.
            if bars:
                by_bar: List[List[Dict[str, Any]]] = [[] for _ in bars]
                for ev in events:
                    for bi, (bs, be) in enumerate(bars):
                        if bs <= int(ev["startMs"]) < be:
                            by_bar[bi].append(ev)
                            break
                expanded = []
                for bi, (bs, be) in enumerate(bars):
                    if by_bar[bi]:
                        expanded.extend(by_bar[bi])
                    else:
                        sec_label = "section"
                        for s in context.get("sections", []):
                            try:
                                if float(s.get("startSec", 0)) <= bs / 1000.0 < float(s.get("endSec", 0)):
                                    sec_label = str(s.get("label", "section"))
                                    break
                            except Exception:
                                continue
                        chord = _chord_for_time(context, bs)
                        tones = _chord_tones(chord, scale)
                        expanded.extend(_phrase_template(role, sec_label, tones, scale, bs, be))
                events = sorted(expanded, key=lambda x: x["startMs"])

            # Voice-leading pass.
            prev_note = None
            for ev in events:
                if prev_note is not None and abs(int(ev["note"]) - prev_note) > 9:
                    direction = 1 if int(ev["note"]) > prev_note else -1
                    ev["note"] = _nearest_pc_midi(prev_note + direction * 7, scale if role == "lead" else _chord_tones(_chord_for_time(context, int(ev["startMs"])), scale))
                prev_note = int(ev["note"])

            score = _score_track(events, duration_ms, grid, context)
            cand_scores.append(score["overall"])
            fixed_tracks.append({"role": role, "waveforms": waves, "events": events, "validation": score})

        candidate_score = float(np.mean(cand_scores)) if cand_scores else 0.0
        repaired.append(
            {
                "name": str(cand.get("name", f"candidate_{cidx+1}")),
                "tracks": fixed_tracks,
                "qualityScore": round(candidate_score, 4),
            }
        )
    repaired = sorted(repaired, key=lambda x: x.get("qualityScore", 0.0), reverse=True)
    payload["candidates"] = repaired
    return payload


async def generate_synth_candidates(context: Dict[str, Any], style_prompt: str = "") -> Dict[str, Any]:
    api_key = os.getenv("OPENAI_API_KEY")
    if not api_key:
        fallback = _heuristic_candidates(context)
        fallback["fallbackReason"] = "OPENAI_API_KEY missing in backend process environment"
        normalized = _normalize_candidates({"candidates": fallback["candidates"]}, context)
        fallback["candidates"] = normalized["candidates"]
        return fallback

    compact = _compact_context(context)
    prompt = (
        "You are an elite arranger writing harmonic-correct synth parts.\n"
        "Return strict JSON only with schema:\n"
        "{candidates:[{name:string,tracks:[{role:string,waveforms:string[],events:[{startMs:number,lengthMs:number,note:number,velocity:number}]}]}]}.\n"
        "Generate exactly 3 candidates. Each candidate must contain bass,pad,lead tracks.\n"
        "Use chord timeline, sections, and voice-leading. Keep notes in MIDI 24..96.\n"
        "Events should cover the full song timeline with section-aware variation.\n"
        f"Style intent: {style_prompt or 'warm modern analog hip-hop'}\n"
        f"Context JSON:\n{json.dumps(compact)}"
    )

    timeout = httpx.Timeout(120.0, connect=20.0)
    async with httpx.AsyncClient(timeout=timeout) as client:
        try:
            resp = None
            last_timeout: Exception | None = None
            for _ in range(2):
                try:
                    resp = await client.post(
                        "https://api.openai.com/v1/chat/completions",
                        headers={"Authorization": f"Bearer {api_key}"},
                        json={
                            "model": os.getenv("OPENAI_MODEL", "gpt-4.1"),
                            "messages": [
                                {"role": "system", "content": "Output strict JSON only. No markdown."},
                                {"role": "user", "content": prompt},
                            ],
                            "temperature": 0.55,
                            "response_format": {"type": "json_object"},
                        },
                    )
                    last_timeout = None
                    break
                except httpx.ReadTimeout as ex:
                    last_timeout = ex
            if resp is None:
                raise last_timeout or httpx.ReadTimeout("LLM call timed out")
            resp.raise_for_status()
            body = resp.json()
            text = body["choices"][0]["message"]["content"]
            parsed = json.loads(text)
            if "candidates" not in parsed or not isinstance(parsed["candidates"], list):
                raise ValueError("LLM returned invalid candidate payload")
            normalized = _normalize_candidates(parsed, context)
            return {
                "generator": "gpt",
                "model": os.getenv("OPENAI_MODEL", "gpt-4.1"),
                "fallbackReason": None,
                "candidates": normalized["candidates"],
            }
        except httpx.HTTPStatusError as ex:
            try:
                detail = ex.response.text[:400]
            except Exception:
                detail = "<no response body>"
            reason = f"HTTP {ex.response.status_code} from OpenAI: {detail}"
            print(f"[AI] GPT generation failed, using heuristic fallback: {reason}")
            fallback = _heuristic_candidates(context)
            normalized = _normalize_candidates({"candidates": fallback["candidates"]}, context)
            return {
                "generator": "heuristic",
                "model": "local-rules (fallback)",
                "fallbackReason": reason,
                "candidates": normalized["candidates"],
            }
        except Exception as ex:
            reason = repr(ex)
            print(f"[AI] GPT generation failed, using heuristic fallback: {reason}")
            fallback = _heuristic_candidates(context)
            normalized = _normalize_candidates({"candidates": fallback["candidates"]}, context)
            return {
                "generator": "heuristic",
                "model": "local-rules (fallback)",
                "fallbackReason": reason,
                "candidates": normalized["candidates"],
            }
