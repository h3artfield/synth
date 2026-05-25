# ──────────────────────────────────────────
# backend/api/main.py
# ──────────────────────────────────────────
from __future__ import annotations
import os, platform
from fastapi import FastAPI, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from fastapi import Depends, HTTPException, UploadFile, File
from typing import Any

# =========== pyo setup ===========
os.environ.setdefault(
    "PYO_SERVER_AUDIO",
    "wasapi" if platform.system() == "Windows" else "portaudio",
)

# =========== FastAPI app =========
app = FastAPI(title="PythonSynth API", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[                # tighten later if you want
        "http://127.0.0.1:5173",   # Vite / React dev-server
        "http://localhost:5173",
    ],
    allow_methods=["*"],
    allow_headers=["*"],
)

# =========== runtime / audio =====
from backend.audio import Sequencer, VoiceManager
from backend.audio.engines.waveform_va import WaveformVAEngine
from backend.audio.ai_arranger import analyze_mp3_bytes, generate_synth_candidates
from pyo import Server

class Runtime:
    sequencer: Sequencer | None = None
    vm:        VoiceManager | None = None
    engine:    WaveformVAEngine | None = None
    server:    Server | None = None

rt = Runtime()


def get_core() -> Runtime:
    return rt

class ParamMsg(BaseModel):
    path: str | None = None
    part: int = 0
    name: str | None = None      # e.g. "volume", "cutoff"
    value: float | str


class GenerateCandidatesMsg(BaseModel):
    analysis: dict[str, Any]
    stylePrompt: str | None = None


@app.get("/ai_status")
async def ai_status():
    key = os.getenv("OPENAI_API_KEY")
    return {
        "status": "ok",
        "openaiKeyPresent": bool(key),
        "openaiModel": os.getenv("OPENAI_MODEL", "gpt-4.1"),
    }

@app.post("/param_change")
async def param_change(msg: ParamMsg, rt: Runtime = Depends(get_core)):
    """Receives UI knob/slider moves."""
    # backwards-compatible normalizer for both {path,value} and {part,name,value}
    path = msg.path or msg.name
    if path is None:
        raise HTTPException(status_code=422, detail="Either `path` or `name` is required.")

    if path in {"master.volume", "volume"}:
        rt.vm.set_volume(msg.part, msg.value)
    elif path in {"filterA.cutoff", "cutoff"}:
        rt.engine.set_param("cutoff", msg.value)
        rt.vm.set_param(msg.part, "cutoff", msg.value)
    elif path in {"filterA.resonance", "resonance"}:
        rt.engine.set_param("resonance", msg.value)
        rt.vm.set_param(msg.part, "resonance", msg.value)
    elif path in {"filterA.drive", "drive"}:
        rt.engine.set_param("drive", msg.value)
        rt.vm.set_param(msg.part, "drive", msg.value)
    elif path in {"tone.warmth", "warmth"}:
        rt.engine.set_param("warmth", float(msg.value))
        rt.vm.set_param(msg.part, "warmth", float(msg.value))
    elif path in {"tone.width", "width"}:
        rt.engine.set_param("width", float(msg.value))
        rt.vm.set_param(msg.part, "width", float(msg.value))
    elif path in {"tone.motion", "motion"}:
        rt.engine.set_param("motion", float(msg.value))
        rt.vm.set_param(msg.part, "motion", float(msg.value))
    elif path in {"tone.grit", "grit"}:
        rt.engine.set_param("grit", float(msg.value))
        rt.vm.set_param(msg.part, "grit", float(msg.value))
    elif path in {"osc1.waveform", "osc1.waveforms", "waveform"}:
        rt.engine.set_waveform(str(msg.value))
    else:
        rt.vm.set_param(msg.part, path, msg.value)
    return {"status": "ok"}


@app.post("/analyze_mp3")
async def analyze_mp3(file: UploadFile = File(...)):
    data = await file.read()
    if not data:
        raise HTTPException(status_code=400, detail="Empty upload")
    analysis = analyze_mp3_bytes(data)
    return {"status": "ok", "analysis": analysis}


@app.post("/generate_synth_candidates")
async def generate_candidates(msg: GenerateCandidatesMsg):
    candidates = await generate_synth_candidates(msg.analysis, msg.stylePrompt or "")
    return {
        "status": "ok",
        "generator": candidates.get("generator", "unknown"),
        "model": candidates.get("model", "unknown"),
        "fallbackReason": candidates.get("fallbackReason"),
        "candidates": candidates.get("candidates", []),
    }

@app.on_event("startup")
async def _boot_audio() -> None:
    s = Server(duplex=0)
    if not s.getIsBooted():
        s.boot()
    if not s.getIsStarted():
        s.start()

    rt.server    = s
    rt.vm        = VoiceManager(voices=16, parts=4, unison=2, unison_spread_cents=7.0, drift_cents=4.5)
    rt.engine    = WaveformVAEngine(waveform="saw")
    rt.sequencer = Sequencer(bpm=120)
    print("[Audio] pyo server started – VoiceManager + Sequencer ready")

# =========== WebSocket ===========
from backend.api.websocket import handle as _raw_ws_handler

async def _ws_entrypoint(ws: WebSocket) -> None:
    # very light-weight origin check
    if ws.headers.get("origin") not in {
        "http://127.0.0.1:5173",
        "http://localhost:5173",
    }:
        await ws.close(code=1008)
        return

    await ws.accept()                    # accept once, here
    await _raw_ws_handler(ws, get_core)  # and hand off

# **THIS** registers the route – keep it exactly like this
app.add_api_websocket_route("/ws", _ws_entrypoint, name="ws")

# optional: dump the table when run as a script
if __name__ == "__main__":
    for r in app.router.routes:
        if r.__class__.__name__ == "WebSocketRoute":
            print("WS route:", r.path)
