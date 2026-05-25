"""api/schemas.py
-----------------
Shared Pydantic models for REST and WebSocket payloads.
The WebSocket protocol is simple JSON messages with a top‑level `type`
field and a `data` field matching one of these models.

Message types
=============
| type              | model               | direction |
|-------------------|---------------------|-----------|
| `note_on`         | `NoteOn`            | client→srv|
| `note_off`        | `NoteOff`           | client→srv|
| `param_change`    | `ParamChange`       | client→srv|
| `route_add`       | `RouteAdd`          | client→srv|
| `route_remove`    | `RouteRemove`       | client→srv|
| `automation_add`  | `AutomationAdd`     | client→srv|
| `ping`            | `Ping`              | c↔s       |
| `pong`            | `Pong`              | srv→c     |
| `state`           | `SynthState`        | srv→c     |

These keep the front‑end strongly typed in TypeScript.
"""
from __future__ import annotations

from typing import Literal, Union, List, Optional
from pydantic import BaseModel, Field

# -----------------------------------------------------------------------------
# Basic note messages
# -----------------------------------------------------------------------------

class NoteOn(BaseModel):
    part: int = 0
    note: int = Field(..., ge=0, le=127)
    velocity: float = Field(1.0, ge=0.0, le=1.0)
    channel: int = 0

class NoteOff(BaseModel):
    part: int = 0
    note: int
    channel: int = 0

# -----------------------------------------------------------------------------
# Parameter change (knob move, slider, etc.)
# -----------------------------------------------------------------------------

class ParamChange(BaseModel):
    path: str                 # e.g., "voice0.pitch" or "filterA.cutoff"
    value: float
    glide_ms: Optional[int] = None

# -----------------------------------------------------------------------------
# Mod‑matrix routing
# -----------------------------------------------------------------------------

class RouteAdd(BaseModel):
    src: str                  # id string of source, e.g., "lfo1"
    dest: str                 # id string of ModTarget
    depth: float = 1.0

class RouteRemove(BaseModel):
    src: str
    dest: str

# -----------------------------------------------------------------------------
# Automation
# -----------------------------------------------------------------------------

class AutomationAdd(BaseModel):
    target: str
    beat: int
    value: float

# -----------------------------------------------------------------------------
# Ping/pong
# -----------------------------------------------------------------------------

class Ping(BaseModel):
    nonce: int

class Pong(BaseModel):
    nonce: int

# -----------------------------------------------------------------------------
# Synth state snapshot
# -----------------------------------------------------------------------------

class DrawbarState(BaseModel):
    levels: List[float]  # nine drawbars 0‑1

class VoiceState(BaseModel):
    active: bool
    note: Optional[int]
    pitch_hz: Optional[float]

class SynthState(BaseModel):
    voices: List[VoiceState]
    drawbars: Optional[DrawbarState] = None

# -----------------------------------------------------------------------------
# Union type for incoming messages (client → server)
# -----------------------------------------------------------------------------

Incoming = Union[
    NoteOn, NoteOff, ParamChange, RouteAdd, RouteRemove, AutomationAdd, Ping
]

# Helper to tag with `type`

def wrap_msg(msg: BaseModel) -> dict:
    return {"type": msg.__class__.__name__.lower(), "data": msg.dict()}
