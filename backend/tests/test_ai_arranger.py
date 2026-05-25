import asyncio
import os
import json
from pathlib import Path

from backend.audio.ai_arranger import _normalize_candidates, analyze_mp3_bytes, generate_synth_candidates


def test_analysis_fallback_shape_when_librosa_unavailable(monkeypatch):
    # Force fallback path deterministically.
    import backend.audio.ai_arranger as arranger

    monkeypatch.setattr(arranger, "librosa", None)
    payload = analyze_mp3_bytes(b"not-real-mp3-data")
    assert "bpm" in payload
    assert "key" in payload
    assert "timeSignature" in payload
    assert "beatTimesSec" in payload
    assert "downbeatTimesSec" in payload
    assert "sections" in payload
    assert "chords" in payload


def test_normalize_candidates_adds_quality_score():
    context = {
        "bpm": 120.0,
        "key": "C minor",
        "durationSec": 16.0,
        "beatTimesSec": [i * 0.5 for i in range(32)],
        "downbeatTimesSec": [i * 2.0 for i in range(8)],
        "chords": [{"startSec": 0.0, "endSec": 2.0, "symbol": "C:min", "confidence": 0.8}],
        "sections": [{"label": "verse", "startSec": 0.0, "endSec": 16.0, "energy": 0.5}],
    }
    raw = {
        "candidates": [
            {
                "name": "x",
                "tracks": [
                    {"role": "bass", "waveforms": ["saw"], "events": [{"startMs": 0, "lengthMs": 220, "note": 30, "velocity": 0.8}]},
                    {"role": "pad", "waveforms": ["triangle"], "events": [{"startMs": 500, "lengthMs": 900, "note": 60, "velocity": 0.6}]},
                    {"role": "lead", "waveforms": ["pulse"], "events": [{"startMs": 250, "lengthMs": 300, "note": 72, "velocity": 0.7}]},
                ],
            }
        ]
    }
    out = _normalize_candidates(raw, context)
    assert len(out["candidates"]) == 1
    cand = out["candidates"][0]
    assert "qualityScore" in cand
    assert cand["tracks"][0]["validation"]["overall"] >= 0.0


def test_generate_candidates_heuristic_when_key_missing(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)

    context = {
        "bpm": 120.0,
        "key": "C minor",
        "durationSec": 12.0,
        "beatTimesSec": [i * 0.5 for i in range(24)],
        "downbeatTimesSec": [i * 2.0 for i in range(6)],
        "sections": [{"label": "full", "startSec": 0.0, "endSec": 12.0, "energy": 0.5}],
        "chords": [{"startSec": 0.0, "endSec": 2.0, "symbol": "C:min", "confidence": 0.9}],
    }
    result = asyncio.run(generate_synth_candidates(context, "test"))
    assert result["generator"] == "heuristic"
    assert isinstance(result["candidates"], list)
    assert len(result["candidates"]) == 3


def test_golden_fixture_candidate_is_full_length_and_ranked():
    fixture_path = Path(__file__).parent / "fixtures" / "analysis_context_fixture.json"
    context = json.loads(fixture_path.read_text(encoding="utf-8"))

    raw = {
        "candidates": [
            {
                "name": "golden",
                "tracks": [
                    {"role": "bass", "waveforms": ["saw"], "events": [{"startMs": 0, "lengthMs": 180, "note": 33, "velocity": 0.8}]},
                    {"role": "pad", "waveforms": ["triangle"], "events": [{"startMs": 300, "lengthMs": 640, "note": 60, "velocity": 0.62}]},
                    {"role": "lead", "waveforms": ["pulse"], "events": [{"startMs": 200, "lengthMs": 220, "note": 76, "velocity": 0.74}]},
                ],
            }
        ]
    }
    out = _normalize_candidates(raw, context)
    cand = out["candidates"][0]
    assert "qualityScore" in cand
    assert cand["qualityScore"] >= 0
    for track in cand["tracks"]:
        events = track["events"]
        assert len(events) > 0
        last_end = max(e["startMs"] + e["lengthMs"] for e in events)
        assert last_end >= int(context["durationSec"] * 1000 * 0.9)
        assert 0 <= track["validation"]["timing"] <= 1
        assert 0 <= track["validation"]["harmony"] <= 1
        assert 0 <= track["validation"]["coverage"] <= 1


def test_normalize_candidates_transport_stress_shape():
    # Simulate dense candidate output and ensure normalized ordering/ranges are stable.
    context = {
        "bpm": 140.0,
        "key": "E minor",
        "durationSec": 45.0,
        "beatTimesSec": [i * (60.0 / 140.0) for i in range(160)],
        "downbeatTimesSec": [i * (60.0 / 140.0) * 4 for i in range(40)],
        "sections": [{"label": "full", "startSec": 0.0, "endSec": 45.0, "energy": 0.6}],
        "chords": [{"startSec": 0.0, "endSec": 2.0, "symbol": "E:min", "confidence": 0.9}],
    }
    dense_events = []
    for i in range(600):
        dense_events.append({"startMs": i * 65, "lengthMs": 90 + (i % 3) * 20, "note": 40 + (i % 24), "velocity": 0.4 + (i % 6) * 0.08})
    raw = {
        "candidates": [
            {"name": "stress", "tracks": [{"role": "lead", "waveforms": ["saw"], "events": dense_events}]}
        ]
    }
    out = _normalize_candidates(raw, context)
    events = out["candidates"][0]["tracks"][0]["events"]
    assert len(events) >= 500
    starts = [e["startMs"] for e in events]
    assert starts == sorted(starts)
    assert all(24 <= e["note"] <= 96 for e in events)
    assert all(0.05 <= e["velocity"] <= 1 for e in events)
