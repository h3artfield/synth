from __future__ import annotations

import json
from fastapi import WebSocket, WebSocketDisconnect
from pyo import Server

from backend.audio.utils import midi_to_hz


def _state_payload(rt) -> dict:
    voices = []
    for v in rt.vm.voices:
        voices.append(
            {
                "active": v.active,
                "note": v.note,
                "pitch_hz": midi_to_hz(v.note) if v.note is not None else None,
            }
        )
    return {"type": "state", "data": {"voices": voices}}


def _apply_param(rt, path: str, value: float):
    # normalize path aliases from old/new UI variants.
    if path in {"filterA.cutoff", "cutoff"}:
        rt.engine.set_param("cutoff", value)
        rt.vm.set_param(0, "cutoff", value)
    elif path in {"filterA.resonance", "resonance"}:
        rt.engine.set_param("resonance", value)
        rt.vm.set_param(0, "resonance", value)
    elif path in {"filterA.drive", "drive"}:
        rt.engine.set_param("drive", value)
        rt.vm.set_param(0, "drive", value)
    elif path in {"tone.warmth", "warmth"}:
        rt.engine.set_param("warmth", float(value))
        rt.vm.set_param(0, "warmth", float(value))
    elif path in {"tone.width", "width"}:
        rt.engine.set_param("width", float(value))
        rt.vm.set_param(0, "width", float(value))
    elif path in {"tone.motion", "motion"}:
        rt.engine.set_param("motion", float(value))
        rt.vm.set_param(0, "motion", float(value))
    elif path in {"tone.grit", "grit"}:
        rt.engine.set_param("grit", float(value))
        rt.vm.set_param(0, "grit", float(value))
    elif path in {"osc1.waveform", "osc1.waveforms", "waveform"}:
        rt.engine.set_waveform(str(value))
    elif path in {"master.volume", "volume"}:
        rt.vm.set_volume(0, float(value))


async def handle(ws: WebSocket, get_core):
    rt = get_core()
    # Defensive boot in case startup/server lifecycle raced or restarted.
    if getattr(rt, "server", None) is None:
        rt.server = Server(duplex=0)
    if not rt.server.getIsBooted():
        rt.server.boot()
    if not rt.server.getIsStarted():
        rt.server.start()

    await ws.send_json({"type": "hello", "status": "ok"})
    await ws.send_json(_state_payload(rt))

    try:
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                continue

            msg_type = msg.get("type")
            data = msg.get("data", {})
            try:
                if msg_type == "note_on":
                    note = int(data.get("note", 60))
                    velocity = float(data.get("velocity", 1.0))
                    velocity_127 = max(0.0, min(127.0, velocity * 127.0))
                    factory = rt.engine.voice_factory(midi_to_hz(note))
                    rt.vm.note_on(
                        part=int(data.get("part", 0)),
                        note=note,
                        velocity=velocity_127,
                        channel=int(data.get("channel", 0)),
                        handle_factory=factory,
                    )
                    await ws.send_json(_state_payload(rt))
                elif msg_type == "note_off":
                    rt.vm.note_off(
                        part=int(data.get("part", 0)),
                        note=int(data.get("note", 60)),
                        channel=int(data.get("channel", 0)),
                        rel=0.18,
                    )
                    await ws.send_json(_state_payload(rt))
                elif msg_type == "param_change":
                    path = data.get("path")
                    value = data.get("value")
                    if path is not None and value is not None:
                        _apply_param(rt, str(path), value)
                elif msg_type == "ping":
                    await ws.send_json({"type": "pong", "data": {"nonce": data.get("nonce", 0)}})
            except Exception as ex:
                print(f"[WS] message handling error ({msg_type}): {ex}")
    except WebSocketDisconnect:
        return
