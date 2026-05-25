import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import lamejs from "lamejs";
import { useSynth } from "../context/SynthContext";
import { TransportEngine, type TransportEvent, type TransportRange } from "../audio/TransportEngine";
import { buildVoicedChord, type ChordType, NOTE_NAMES } from "../audio/chordEngine";

type RecordedEvent = {
  timeMs: number;
  type: "on" | "off";
  note: number;
  velocity?: number;
};

type TrackData = {
  id: number;
  name: string;
  events: RecordedEvent[];
  vocalBuffer: AudioBuffer | null;
  vocalPeaks: number[];
  vocalDurationMs: number;
  vocalGain: number;
  vocalPan: number;
  vocalMuted: boolean;
};

type AiTrackEvent = {
  startMs: number;
  lengthMs: number;
  note: number;
  velocity: number;
};

type AiSynthTrack = {
  role: string;
  waveforms: string[];
  events: AiTrackEvent[];
};

type AiCandidate = {
  name: string;
  tracks: AiSynthTrack[];
};

type Range = { startMs: number; endMs: number };
type LaneId = "mp3" | `track-${number}`;
type Selection = { lane: LaneId; startMs: number; endMs: number };
type OverlayLabel = { timeMs: number; label: string; kind: "beat" | "bar" | "section" | "chord" };
type TrackFeel = { quantize: number; humanizeMs: number; variation: number };
type SafeLevelMode = "headroom" | "balanced" | "loud";
type ProgressionStep = {
  id: string;
  startMs: number;
  lengthMs: number;
  rootPc: number;
  chordType: ChordType;
  velocity: number;
};

const EMPTY_TRACKS: TrackData[] = Array.from({ length: 4 }, (_, i) => ({
  id: i,
  name: `Track ${i + 1}`,
  events: [],
  vocalBuffer: null,
  vocalPeaks: [],
  vocalDurationMs: 0,
  vocalGain: 0.7,
  vocalPan: 0,
  vocalMuted: false,
}));

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const sortedRange = (a: number, b: number): Range => ({
  startMs: Math.min(a, b),
  endMs: Math.max(a, b),
});

const inRange = (t: number, r: Range) => t >= r.startMs && t <= r.endMs;
const midiToHz = (note: number) => 440 * Math.pow(2, (note - 69) / 12);
const levelToDb = (v: number) => 20 * Math.log10(Math.max(1e-5, v));
const levelToMeterPercent = (v: number) => clamp(v * 100, 0, 100);
const dbToMeterPercent = (db: number) => {
  const clamped = clamp(db, -60, 0);
  return ((clamped + 60) / 60) * 100;
};
const meterColorClass = (db: number, clip: boolean) => {
  if (clip || db > -3) return "bg-red-500";
  if (db > -12) return "bg-amber-400";
  return "bg-emerald-400";
};
const KEY_PC: Record<string, number> = {
  C: 0,
  "C#": 1,
  Db: 1,
  D: 2,
  "D#": 3,
  Eb: 3,
  E: 4,
  F: 5,
  "F#": 6,
  Gb: 6,
  G: 7,
  "G#": 8,
  Ab: 8,
  A: 9,
  "A#": 10,
  Bb: 10,
  B: 11,
};
const CHORD_TYPE_OPTIONS: ChordType[] = [
  "major",
  "minor",
  "dim",
  "aug",
  "sus2",
  "sus4",
  "m7",
  "dom7",
  "maj7",
  "add9",
  "nine",
];
const makeDriveCurve = (amount: number, samples = 1024) => {
  const curve = new Float32Array(samples);
  const k = clamp(amount, 0.001, 2.5) * 40;
  for (let i = 0; i < samples; i++) {
    const x = (i / (samples - 1)) * 2 - 1;
    curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  return curve;
};

const buildAudioPeaks = (buffer: AudioBuffer, samples = 1600): number[] => {
  const channels = Math.max(1, buffer.numberOfChannels);
  const channelData = Array.from({ length: channels }, (_, i) => buffer.getChannelData(i));
  const sampleLength = channelData[0]?.length ?? 0;
  const bucket = Math.max(1, Math.floor(sampleLength / samples));
  const peaks: number[] = [];
  for (let i = 0; i < samples; i++) {
    const s = i * bucket;
    const e = Math.min(sampleLength, s + bucket);
    let max = 0;
    for (let j = s; j < e; j++) {
      let mono = 0;
      for (let c = 0; c < channels; c++) {
        mono += channelData[c]?.[j] ?? 0;
      }
      const v = Math.abs(mono / channels);
      if (v > max) max = v;
    }
    peaks.push(max);
  }
  return peaks;
};

const buildTrackPeaks = (events: RecordedEvent[], durationMs: number, samples = 1600): number[] => {
  const peaks = Array.from({ length: samples }, () => 0);
  if (durationMs <= 0) return peaks;
  const sorted = [...events].sort((a, b) => a.timeMs - b.timeMs);
  const active = new Map<number, { start: number; vel: number }>();
  const fillEnv = (start: number, end: number, amp: number) => {
    const s = clamp(Math.floor((start / durationMs) * samples), 0, samples - 1);
    const e = clamp(Math.ceil((end / durationMs) * samples), 0, samples - 1);
    const len = Math.max(1, e - s);
    for (let i = s; i <= e; i++) {
      const n = (i - s) / len;
      // lightweight ADSR-ish visualization for clearer note shapes.
      const attack = 0.08;
      const decay = 0.24;
      const sustain = 0.72;
      let env = sustain;
      if (n < attack) env = n / attack;
      else if (n < decay) env = 1 - ((n - attack) / (decay - attack)) * (1 - sustain);
      else if (n > 0.88) env = sustain * (1 - (n - 0.88) / 0.12);
      peaks[i] = Math.max(peaks[i], amp * clamp(env, 0, 1));
    }
  };
  sorted.forEach((ev) => {
    if (ev.type === "on") {
      active.set(ev.note, { start: ev.timeMs, vel: ev.velocity ?? 1 });
    } else {
      const st = active.get(ev.note);
      if (st) {
        fillEnv(st.start, ev.timeMs, clamp(st.vel, 0, 1));
        active.delete(ev.note);
      }
    }
  });
  // If note-off is missed, still draw a finite tail instead of a flat line.
  active.forEach((st) => fillEnv(st.start, Math.min(durationMs, st.start + 320), clamp(st.vel, 0, 1)));
  return peaks;
};

const mergePeaks = (a: number[], b: number[]) => {
  const len = Math.max(a.length, b.length);
  const out = Array.from({ length: len }, () => 0);
  for (let i = 0; i < len; i++) {
    out[i] = Math.max(a[i] ?? 0, b[i] ?? 0);
  }
  return out;
};

const applyTrackFade = (events: RecordedEvent[], range: Range, mode: "in" | "out") =>
  events.map((ev) => {
    if (ev.type !== "on" || !inRange(ev.timeMs, range)) return ev;
    const n = clamp((ev.timeMs - range.startMs) / Math.max(1, range.endMs - range.startMs), 0, 1);
    const scale = mode === "in" ? n : 1 - n;
    return { ...ev, velocity: clamp((ev.velocity ?? 1) * scale, 0.01, 1) };
  });

const buildNoteIntervals = (events: RecordedEvent[], maxMs: number) => {
  const sorted = [...events].sort((a, b) => a.timeMs - b.timeMs || (a.type === "off" ? 1 : -1));
  const active = new Map<number, { startMs: number; velocity: number }>();
  const out: Array<{ note: number; startMs: number; endMs: number; velocity: number }> = [];
  sorted.forEach((ev) => {
    if (ev.type === "on") {
      active.set(ev.note, { startMs: ev.timeMs, velocity: clamp(ev.velocity ?? 1, 0, 1) });
    } else {
      const st = active.get(ev.note);
      if (!st) return;
      out.push({
        note: ev.note,
        startMs: st.startMs,
        endMs: Math.max(st.startMs + 20, ev.timeMs),
        velocity: st.velocity,
      });
      active.delete(ev.note);
    }
  });
  active.forEach((st, note) => {
    out.push({
      note,
      startMs: st.startMs,
      endMs: Math.max(st.startMs + 180, Math.min(maxMs, st.startMs + 900)),
      velocity: st.velocity,
    });
  });
  return out;
};

const inferRootMidi = (keyName: string | null | undefined) => {
  if (!keyName) return 48;
  const rootToken = keyName.trim().split(/\s+/)[0];
  const pc = KEY_PC[rootToken];
  if (pc === undefined) return 48;
  const base = 48; // C3 region for warm bass/mid pulse
  return base + pc;
};

const estimateLocalBeatGrid = (peaks: number[], durationMs: number) => {
  if (peaks.length < 32 || durationMs < 1200) return null;
  const dtMs = durationMs / peaks.length;
  const minLag = Math.max(2, Math.round(300 / dtMs)); // ~200 BPM upper bound
  const maxLag = Math.max(minLag + 1, Math.round(900 / dtMs)); // ~67 BPM lower bound
  if (maxLag >= peaks.length - 4) return null;

  let bestLag = minLag;
  let bestScore = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let score = 0;
    for (let i = 0; i < peaks.length - lag; i += 1) {
      score += peaks[i] * peaks[i + lag];
    }
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  const beatMs = clamp(bestLag * dtMs, 320, 950);
  const bpm = 60000 / beatMs;
  const window = Math.max(2, Math.round(bestLag));
  let firstIdx = 0;
  let firstMag = -Infinity;
  for (let i = 0; i < window && i < peaks.length; i += 1) {
    if (peaks[i] > firstMag) {
      firstMag = peaks[i];
      firstIdx = i;
    }
  }
  const firstMs = firstIdx * dtMs;
  const beats: number[] = [];
  for (let t = firstMs; t < durationMs; t += beatMs) {
    beats.push(Math.round(t));
  }
  return { beatMs, bpm, beatsMs: beats };
};

const encodeAudioBufferToMp3 = (buffer: AudioBuffer) => {
  const channel = buffer.getChannelData(0);
  const pcm16 = new Int16Array(channel.length);
  for (let i = 0; i < channel.length; i += 1) {
    pcm16[i] = Math.max(-32768, Math.min(32767, Math.round(channel[i] * 32767)));
  }
  const lame = lamejs as unknown as {
    Mp3Encoder?: new (channels: number, sampleRate: number, kbps: number) => {
      encodeBuffer: (samples: Int16Array) => Int8Array | Uint8Array | number[];
      flush: () => Int8Array | Uint8Array | number[];
    };
    default?: {
      Mp3Encoder?: new (channels: number, sampleRate: number, kbps: number) => {
        encodeBuffer: (samples: Int16Array) => Int8Array | Uint8Array | number[];
        flush: () => Int8Array | Uint8Array | number[];
      };
    };
  };
  const Mp3Encoder = lame.Mp3Encoder ?? lame.default?.Mp3Encoder;
  if (!Mp3Encoder) {
    throw new Error("Mp3Encoder unavailable in current runtime");
  }
  const encoder = new Mp3Encoder(1, buffer.sampleRate, 192);
  const blocks: Uint8Array[] = [];
  const blockSize = 1152;
  for (let i = 0; i < pcm16.length; i += blockSize) {
    const chunk = pcm16.subarray(i, i + blockSize);
    const mp3 = encoder.encodeBuffer(chunk);
    if (mp3.length > 0) blocks.push(new Uint8Array(mp3));
  }
  const tail = encoder.flush();
  if (tail.length > 0) blocks.push(new Uint8Array(tail));
  return new Blob(blocks, { type: "audio/mpeg" });
};

const encodeAudioBufferToWav = (buffer: AudioBuffer) => {
  const ch = buffer.getChannelData(0);
  const numChannels = 1;
  const sampleRate = buffer.sampleRate;
  const bitsPerSample = 16;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = ch.length * blockAlign;
  const out = new ArrayBuffer(44 + dataSize);
  const view = new DataView(out);
  let o = 0;
  const writeStr = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      view.setUint8(o + i, s.charCodeAt(i));
    }
    o += s.length;
  };
  writeStr("RIFF");
  view.setUint32(o, 36 + dataSize, true); o += 4;
  writeStr("WAVE");
  writeStr("fmt ");
  view.setUint32(o, 16, true); o += 4; // PCM chunk size
  view.setUint16(o, 1, true); o += 2; // PCM format
  view.setUint16(o, numChannels, true); o += 2;
  view.setUint32(o, sampleRate, true); o += 4;
  view.setUint32(o, byteRate, true); o += 4;
  view.setUint16(o, blockAlign, true); o += 2;
  view.setUint16(o, bitsPerSample, true); o += 2;
  writeStr("data");
  view.setUint32(o, dataSize, true); o += 4;
  for (let i = 0; i < ch.length; i++) {
    const s = Math.max(-1, Math.min(1, ch[i]));
    view.setInt16(o, s < 0 ? s * 32768 : s * 32767, true);
    o += 2;
  }
  return new Blob([out], { type: "audio/wav" });
};

const triggerBlobDownload = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
  a.click();
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
    if (a.parentNode) a.parentNode.removeChild(a);
  }, 30000);
};

const WaveLane: React.FC<{
  lane: LaneId;
  title: string;
  peaks: number[];
  durationMs: number;
  cursorMs: number;
  selection: Selection | null;
  markers: number[];
  overlays: OverlayLabel[];
  onSelect: (lane: LaneId, range: Range) => void;
  onSeek: (ms: number) => void;
  heightPx?: number;
}> = ({ lane, title, peaks, durationMs, cursorMs, selection, markers, overlays, onSelect, onSeek, heightPx = 120 }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragStartRef = useRef<number | null>(null);
  const dragModeRef = useRef<"select" | "scrub" | null>(null);
  const [dragPreview, setDragPreview] = useState<Range | null>(null);

  const laneSelection = selection?.lane === lane ? selection : null;
  const activeRange = dragPreview ?? (laneSelection ? sortedRange(laneSelection.startMs, laneSelection.endMs) : null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#090d14";
    ctx.fillRect(0, 0, w, h);

    // waveform
    const mid = h / 2;
    ctx.strokeStyle = "#f3b53f";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    peaks.forEach((p, i) => {
      const x = (i / Math.max(1, peaks.length - 1)) * w;
      const y = mid - p * (h * 0.45);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
    ctx.beginPath();
    peaks.forEach((p, i) => {
      const x = (i / Math.max(1, peaks.length - 1)) * w;
      const y = mid + p * (h * 0.45);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // selection
    if (activeRange && durationMs > 0) {
      const sx = (activeRange.startMs / durationMs) * w;
      const ex = (activeRange.endMs / durationMs) * w;
      ctx.fillStyle = "rgba(245, 158, 11, 0.18)";
      ctx.fillRect(sx, 0, ex - sx, h);
    }

    // markers
    ctx.strokeStyle = "rgba(248, 250, 252, 0.6)";
    ctx.lineWidth = 1;
    markers.forEach((m) => {
      const x = (m / Math.max(1, durationMs)) * w;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    });

    overlays.forEach((ov) => {
      const x = (ov.timeMs / Math.max(1, durationMs)) * w;
      ctx.strokeStyle =
        ov.kind === "section"
          ? "rgba(56, 189, 248, 0.8)"
          : ov.kind === "chord"
            ? "rgba(167, 139, 250, 0.72)"
            : ov.kind === "bar"
              ? "rgba(74, 222, 128, 0.7)"
              : "rgba(245, 158, 11, 0.6)";
      ctx.lineWidth = ov.kind === "section" ? 1.8 : 1;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
      if (ov.kind === "section" || ov.kind === "chord") {
        ctx.fillStyle = ov.kind === "section" ? "rgba(125,211,252,0.95)" : "rgba(196,181,253,0.95)";
        ctx.font = "10px sans-serif";
        ctx.fillText(ov.label, clamp(x + 3, 0, w - 120), 11);
      }
    });

    // cursor
    const cx = (cursorMs / Math.max(1, durationMs)) * w;
    ctx.strokeStyle = "#34d399";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, h);
    ctx.stroke();
  }, [activeRange, cursorMs, durationMs, markers, overlays, peaks]);

  const toMs = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = clamp(e.clientX - rect.left, 0, rect.width);
    return (x / Math.max(1, rect.width)) * durationMs;
  };

  return (
    <div className="rounded-xl border border-zinc-700 bg-zinc-900/70 p-2">
      <div className="flex items-center justify-between mb-1">
        <span className="te-label">{title}</span>
        {activeRange && laneSelection?.lane === lane && (
          <span className="te-value text-xs">
            {(activeRange.startMs / 1000).toFixed(2)}s - {(activeRange.endMs / 1000).toFixed(2)}s
          </span>
        )}
      </div>
      <canvas
        ref={canvasRef}
        width={1500}
        height={heightPx}
        style={{ height: `${Math.round(heightPx * 0.82)}px` }}
        className="w-full rounded-lg border border-zinc-800 cursor-ew-resize"
        onMouseDown={(e) => {
          const t = toMs(e);
          const selectMode = e.shiftKey || e.altKey;
          dragModeRef.current = selectMode ? "select" : "scrub";
          dragStartRef.current = t;
          if (selectMode) {
            setDragPreview({ startMs: t, endMs: t });
          } else {
            setDragPreview(null);
            onSeek(t);
          }
        }}
        onMouseMove={(e) => {
          if (dragStartRef.current === null) return;
          const t = toMs(e);
          if (dragModeRef.current === "select") {
            setDragPreview(sortedRange(dragStartRef.current, t));
          } else if (dragModeRef.current === "scrub") {
            onSeek(t);
          }
        }}
        onMouseUp={(e) => {
          if (dragStartRef.current === null) return;
          const t = toMs(e);
          const start = dragStartRef.current;
          const mode = dragModeRef.current;
          dragStartRef.current = null;
          dragModeRef.current = null;
          if (mode === "scrub") {
            setDragPreview(null);
            onSeek(t);
            return;
          }
          const r = sortedRange(start, t);
          setDragPreview(null);
          onSelect(lane, r);
        }}
        onMouseLeave={() => {
          dragStartRef.current = null;
          dragModeRef.current = null;
          setDragPreview(null);
        }}
        title="Click/drag to scrub timeline. Hold Shift (or Alt) and drag to select a range."
      />
    </div>
  );
};

const TimelineRuler: React.FC<{
  durationMs: number;
  cursorMs: number;
  bpm: number;
  onSeek: (ms: number) => void;
}> = ({ durationMs, cursorMs, bpm, onSeek }) => {
  const dragRef = useRef(false);
  const toMs = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = clamp(e.clientX - rect.left, 0, rect.width);
    return (x / Math.max(1, rect.width)) * durationMs;
  };

  const beatMs = 60000 / Math.max(40, bpm || 120);
  const barMs = beatMs * 4;
  const ticks = useMemo(() => {
    const out: Array<{ t: number; major: boolean; label: string }> = [];
    const step = beatMs;
    const maxTicks = 1200;
    let i = 0;
    for (let t = 0; t <= durationMs + 1 && i < maxTicks; t += step, i += 1) {
      const barIndex = Math.round(t / barMs);
      const isMajor = Math.abs(t - barIndex * barMs) < step * 0.25;
      out.push({ t, major: isMajor, label: isMajor ? `${barIndex + 1}` : "" });
    }
    return out;
  }, [barMs, beatMs, durationMs]);

  return (
    <div
      className="rounded-xl border border-zinc-700 bg-zinc-950/80 px-2 py-1 select-none"
      onMouseDown={(e) => {
        dragRef.current = true;
        onSeek(toMs(e));
      }}
      onMouseMove={(e) => {
        if (!dragRef.current) return;
        onSeek(toMs(e));
      }}
      onMouseUp={(e) => {
        dragRef.current = false;
        onSeek(toMs(e));
      }}
      onMouseLeave={() => {
        dragRef.current = false;
      }}
      title="Timeline ruler: click/drag to move playhead."
    >
      <div className="relative h-9 w-full overflow-hidden">
        {ticks.map((tick) => {
          const x = (tick.t / Math.max(1, durationMs)) * 100;
          return (
            <div
              key={`${tick.t}-${tick.major ? "m" : "s"}`}
              className="absolute top-0 h-full"
              style={{ left: `${x}%` }}
            >
              <div className={`w-px ${tick.major ? "h-6 bg-zinc-300/75" : "h-4 bg-zinc-500/60"}`} />
              {tick.major && (
                <div className="te-value text-[10px] mt-0.5 -translate-x-1/2">
                  {tick.label}
                </div>
              )}
            </div>
          );
        })}
        <div
          className="absolute top-0 h-full w-[2px] bg-emerald-400"
          style={{ left: `calc(${(cursorMs / Math.max(1, durationMs)) * 100}% - 1px)` }}
        />
      </div>
    </div>
  );
};

const TapeDeck: React.FC = () => {
  const {
    currentPart,
    setCurrentPart,
    subscribeNotes,
    scheduleNoteOnToPart,
    scheduleNoteOffToPart,
    sendParam,
    getAudioContext,
    setToneMacro,
    masterVolume,
    vocoderEnabled,
    vocoderStatus,
    getProcessedVocalRecordStream,
    vocoderInputDeviceId,
    fxFormant,
    fxDrive,
    fxEcho,
    fxColor,
    lyricClarity,
    robotFxEnabled,
    hardTuneEnabled,
    beatLockEnabled,
    setBeatLockEnabled,
    beatLockDivision,
    setBeatLockDivision,
    updateBeatLockClock,
  } = useSynth();

  const [tracks, setTracks] = useState<TrackData[]>(EMPTY_TRACKS);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [mp3Peaks, setMp3Peaks] = useState<number[]>([]);
  const [mp3DurationMs, setMp3DurationMs] = useState(0);
  const [mp3Buffer, setMp3Buffer] = useState<AudioBuffer | null>(null);
  const [recordArmedTrack, setRecordArmedTrack] = useState<number | null>(null);
  const [recordStartTimelineMs, setRecordStartTimelineMs] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [timelineMs, setTimelineMs] = useState(0);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [mp3Cuts, setMp3Cuts] = useState<Range[]>([]);
  const [mp3FadeIns, setMp3FadeIns] = useState<Range[]>([]);
  const [mp3FadeOuts, setMp3FadeOuts] = useState<Range[]>([]);
  const [mp3Markers, setMp3Markers] = useState<number[]>([]);
  const [trackMarkers, setTrackMarkers] = useState<Record<number, number[]>>({});
  const [recordActivity, setRecordActivity] = useState<Record<number, number>>({});
  const [vocalRecordLevel, setVocalRecordLevel] = useState<Record<number, number>>({});
  const [lastVocalTakeSec, setLastVocalTakeSec] = useState<Record<number, number>>({});
  const [trackMeterLevel, setTrackMeterLevel] = useState<Record<number, number>>({});
  const [trackMeterDb, setTrackMeterDb] = useState<Record<number, number>>({});
  const [trackMeterClip, setTrackMeterClip] = useState<Record<number, boolean>>({});
  const [trackMeterPeak, setTrackMeterPeak] = useState<Record<number, number>>({});
  const [analysis, setAnalysis] = useState<Record<string, unknown> | null>(null);
  const [aiCandidates, setAiCandidates] = useState<AiCandidate[]>([]);
  const [selectedCandidate, setSelectedCandidate] = useState(0);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiGenerator, setAiGenerator] = useState<"gpt" | "heuristic" | "unknown">("unknown");
  const [aiModel, setAiModel] = useState<string>("unknown");
  const [aiFallbackReason, setAiFallbackReason] = useState<string | null>(null);
  const [auditionTrack, setAuditionTrack] = useState<number | null>(null);
  const [exportingTrackId, setExportingTrackId] = useState<number | null>(null);
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [auditionCandidate, setAuditionCandidate] = useState<number | null>(null);
  const [trackFeel, setTrackFeel] = useState<Record<number, TrackFeel>>({
    0: { quantize: 1, humanizeMs: 0, variation: 0.15 },
    1: { quantize: 1, humanizeMs: 0, variation: 0.15 },
    2: { quantize: 1, humanizeMs: 0, variation: 0.15 },
    3: { quantize: 1, humanizeMs: 0, variation: 0.15 },
  });
  const [progression, setProgression] = useState<ProgressionStep[]>([]);
  const [selectedProgressionId, setSelectedProgressionId] = useState<string | null>(null);
  const [progressionChordType, setProgressionChordType] = useState<ChordType>("minor");
  const [progressionRootPc, setProgressionRootPc] = useState(0);
  const [progressionBars, setProgressionBars] = useState(1);
  const [safeLevelMode, setSafeLevelMode] = useState<SafeLevelMode>("balanced");
  const [toneMacros, setToneMacros] = useState({ warmth: 0.5, width: 0.4, motion: 0.3, grit: 0.25 });

  const timelineRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const transportRef = useRef<TransportEngine | null>(null);
  const recordArmedTrackRef = useRef<number | null>(null);
  const recordStartTimelineRef = useRef(0);
  const recordingHeldNotesRef = useRef<Map<number, number>>(new Map());
  const vocalStreamRef = useRef<MediaStream | null>(null);
  const vocalPcmChunksRef = useRef<Float32Array[]>([]);
  const vocalProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const vocalInputSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const vocalSilentGainRef = useRef<GainNode | null>(null);
  const vocalSampleRateRef = useRef<number>(44100);
  const vocalActiveTrackRef = useRef<number | null>(null);
  const vocalMeterTickRef = useRef(0);
  const micFinalizePromiseRef = useRef<Promise<void> | null>(null);
  const vocalUsingProcessedStreamRef = useRef(false);
  const vocalPlaybackSourcesRef = useRef<Map<number, AudioBufferSourceNode>>(new Map());
  const vocalPlaybackGainsRef = useRef<Map<number, GainNode>>(new Map());
  const vocalPlaybackPannersRef = useRef<Map<number, StereoPannerNode>>(new Map());
  const trackMeterAnalyserRef = useRef<Map<number, AnalyserNode>>(new Map());
  const trackMeterDataRef = useRef<Map<number, Float32Array>>(new Map());
  const trackMeterClipHoldUntilRef = useRef<Map<number, number>>(new Map());
  const trackMeterPeakLevelRef = useRef<Map<number, number>>(new Map());
  const trackMeterPeakHoldUntilRef = useRef<Map<number, number>>(new Map());
  const activeTransportNotesRef = useRef<Map<number, Set<number>>>(
    new Map([
      [0, new Set<number>()],
      [1, new Set<number>()],
      [2, new Set<number>()],
      [3, new Set<number>()],
    ])
  );
  const tracksRef = useRef<TrackData[]>(tracks);
  const auditionTrackRef = useRef<number | null>(auditionTrack);
  const isPlayingRef = useRef<boolean>(isPlaying);
  const mp3CutsRef = useRef<Range[]>(mp3Cuts);
  const mp3FadeInsRef = useRef<Range[]>(mp3FadeIns);
  const mp3FadeOutsRef = useRef<Range[]>(mp3FadeOuts);
  const durationMsRef = useRef<number>(8000);
  const seekInFlightRef = useRef(false);
  const pendingSeekMsRef = useRef<number | null>(null);

  const maxTrackTime = useMemo(
    () =>
      tracks.reduce((m, t) => {
        const trackMax = t.events.reduce((tm, e) => Math.max(tm, e.timeMs), 0);
        return Math.max(m, trackMax, t.vocalDurationMs);
      }, 0),
    [tracks]
  );

  const durationMs = useMemo(
    () => Math.max(mp3DurationMs, maxTrackTime + 1000, 8000),
    [maxTrackTime, mp3DurationMs]
  );

  const trackPeaks = useMemo(
    () =>
      tracks.reduce<Record<number, number[]>>((acc, t) => {
        const midiPeaks = buildTrackPeaks(t.events, durationMs);
        const vocalPeaks = t.vocalPeaks.length > 0 ? t.vocalPeaks : Array.from({ length: midiPeaks.length }, () => 0);
        acc[t.id] = mergePeaks(midiPeaks, vocalPeaks);
        return acc;
      }, {}),
    [durationMs, tracks]
  );

  const getTimelineMs = () => transportRef.current?.getTimelineMs() ?? timelineRef.current;

  const appendTrackEvent = (trackId: number, ev: RecordedEvent) => {
    setTracks((prev) =>
      prev.map((t) =>
        t.id === trackId
          ? {
              ...t,
              events: [...t.events, ev],
            }
          : t
      )
    );
  };

  const stopVocalPlayback = () => {
    vocalPlaybackSourcesRef.current.forEach((src) => {
      try {
        src.stop();
      } catch {
        // no-op
      }
      src.disconnect();
    });
    vocalPlaybackSourcesRef.current.clear();
    vocalPlaybackGainsRef.current.forEach((g) => g.disconnect());
    vocalPlaybackGainsRef.current.clear();
    vocalPlaybackPannersRef.current.forEach((p) => p.disconnect());
    vocalPlaybackPannersRef.current.clear();
    trackMeterAnalyserRef.current.forEach((a) => a.disconnect());
    trackMeterAnalyserRef.current.clear();
    trackMeterDataRef.current.clear();
  };

  const stopTrackNotesNow = useCallback(async (trackId: number) => {
    const notes = activeTransportNotesRef.current.get(trackId);
    if (!notes || notes.size === 0) return;
    const ctx = await getAudioContext();
    const now = (ctx?.currentTime ?? 0) + 0.001;
    notes.forEach((note) => scheduleNoteOffToPart(trackId, note, now, false));
    notes.clear();
  }, [getAudioContext, scheduleNoteOffToPart]);

  const stopAllTrackNotesNow = useCallback(async () => {
    await Promise.all(tracksRef.current.map(async (track) => stopTrackNotesNow(track.id)));
    activeTransportNotesRef.current.forEach((notes) => notes.clear());
  }, [stopTrackNotesNow]);

  const startVocalPlayback = async (startMs: number) => {
    stopVocalPlayback();
    const ctx = await getAudioContext();
    if (!ctx) return;
    tracksRef.current.forEach((track) => {
      if (auditionTrackRef.current !== null && track.id !== auditionTrackRef.current) return;
      if (!track.vocalBuffer) return;
      const src = ctx.createBufferSource();
      src.buffer = track.vocalBuffer;
      const mix = ctx.createGain();
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -12;
      limiter.knee.value = 10;
      limiter.ratio.value = 8;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.08;
      const level = ctx.createGain();
      level.gain.value = track.vocalMuted ? 0 : clamp(track.vocalGain, 0, 1.0) * clamp(masterVolume, 0, 1.5);
      const panner = ctx.createStereoPanner();
      panner.pan.value = clamp(track.vocalPan, -1, 1);
      const meter = ctx.createAnalyser();
      meter.fftSize = 512;
      meter.smoothingTimeConstant = 0.55;
      const meterData = new Float32Array(meter.fftSize);

      const dry = ctx.createGain();
      dry.gain.value = clamp(lyricClarity, 0.22, 1);

      const preDrive = ctx.createGain();
      preDrive.gain.value = 1 + fxDrive * 1.6;
      const shaper = ctx.createWaveShaper();
      shaper.curve = makeDriveCurve(0.12 + fxDrive * 0.45);
      shaper.oversample = "4x";
      const formant = ctx.createBiquadFilter();
      formant.type = "peaking";
      formant.frequency.value = 500 + fxFormant * 1900;
      formant.Q.value = 0.9 + fxFormant * 5.8;
      formant.gain.value = 2 + fxFormant * 8;
      const tone = ctx.createBiquadFilter();
      tone.type = "lowpass";
      tone.frequency.value = clamp((1200 + fxColor * 5200) * (hardTuneEnabled ? 1.12 : 1), 600, 10000);
      tone.Q.value = 0.7 + fxColor * 2.2;

      const wet = ctx.createGain();
      wet.gain.value = clamp(0.15 + fxDrive * 0.12 + (robotFxEnabled ? 0.08 : 0), 0.08, 0.45);
      const delay = ctx.createDelay(0.8);
      delay.delayTime.value = 0.08 + fxEcho * 0.26;
      const feedback = ctx.createGain();
      feedback.gain.value = clamp((robotFxEnabled ? 0.24 : 0.16) * (0.4 + fxEcho * 0.7), 0.03, 0.4);
      const delayWet = ctx.createGain();
      delayWet.gain.value = clamp((hardTuneEnabled ? 0.16 : 0.08) * (0.3 + fxEcho), 0.02, 0.28);

      src.connect(dry);
      dry.connect(mix);
      src.connect(preDrive);
      preDrive.connect(shaper);
      shaper.connect(formant);
      formant.connect(tone);
      tone.connect(wet);
      wet.connect(mix);
      tone.connect(delay);
      delay.connect(feedback);
      feedback.connect(delay);
      delay.connect(delayWet);
      delayWet.connect(mix);
      mix.connect(limiter);
      limiter.connect(level);
      level.connect(panner);
      panner.connect(meter);
      meter.connect(ctx.destination);
      const offsetSec = Math.max(0, Math.min(track.vocalBuffer.duration - 0.01, startMs / 1000));
      src.start(ctx.currentTime, offsetSec);
      src.onended = () => {
        src.disconnect();
        dry.disconnect();
        preDrive.disconnect();
        shaper.disconnect();
        formant.disconnect();
        tone.disconnect();
        wet.disconnect();
        delay.disconnect();
        feedback.disconnect();
        delayWet.disconnect();
        mix.disconnect();
        limiter.disconnect();
        level.disconnect();
        panner.disconnect();
        meter.disconnect();
        vocalPlaybackSourcesRef.current.delete(track.id);
        vocalPlaybackGainsRef.current.delete(track.id);
        vocalPlaybackPannersRef.current.delete(track.id);
        trackMeterAnalyserRef.current.delete(track.id);
        trackMeterDataRef.current.delete(track.id);
      };
      vocalPlaybackSourcesRef.current.set(track.id, src);
      vocalPlaybackGainsRef.current.set(track.id, level);
      vocalPlaybackPannersRef.current.set(track.id, panner);
      trackMeterAnalyserRef.current.set(track.id, meter);
      trackMeterDataRef.current.set(track.id, meterData);
    });
  };

  const stopMicTake = async (targetTrack: number | null) => {
    if (vocalProcessorRef.current) {
      vocalProcessorRef.current.onaudioprocess = null;
      vocalProcessorRef.current.disconnect();
      vocalProcessorRef.current = null;
    }
    if (vocalInputSourceRef.current) {
      vocalInputSourceRef.current.disconnect();
      vocalInputSourceRef.current = null;
    }
    if (vocalSilentGainRef.current) {
      vocalSilentGainRef.current.disconnect();
      vocalSilentGainRef.current = null;
    }
    if (targetTrack !== null && vocalPcmChunksRef.current.length > 0) {
      try {
        const ctx = await getAudioContext();
        if (ctx) {
          const total = vocalPcmChunksRef.current.reduce((n, c) => n + c.length, 0);
          if (total > 0) {
            const usingProcessedCapture = vocalUsingProcessedStreamRef.current;
            const out = new Float32Array(total);
            let offset = 0;
            vocalPcmChunksRef.current.forEach((chunk) => {
              out.set(chunk, offset);
              offset += chunk.length;
            });
            let maxAbs = 0;
            for (let i = 0; i < out.length; i++) {
              const v = Math.abs(out[i]);
              if (v > maxAbs) maxAbs = v;
            }
            if (maxAbs > 0 && maxAbs < 0.06 && !usingProcessedCapture) {
              // Dry mic takes can be quiet; gentle make-up gain is okay.
              const gain = Math.min(3.2, 0.35 / maxAbs);
              for (let i = 0; i < out.length; i++) {
                out[i] = clamp(out[i] * gain, -1, 1);
              }
            }
            if (maxAbs > 0 && maxAbs < 0.04 && usingProcessedCapture) {
              // Processed stream already has harmonics/noise floor; avoid aggressive lift.
              const gain = Math.min(1.35, 0.2 / maxAbs);
              for (let i = 0; i < out.length; i++) {
                out[i] = clamp(out[i] * gain, -1, 1);
              }
            }
            if (maxAbs > 0.86) {
              const gain = 0.78 / maxAbs;
              for (let i = 0; i < out.length; i++) {
                out[i] = clamp(out[i] * gain, -1, 1);
              }
            }
            // Tiny ramps avoid click/pop edges at capture boundaries.
            const fadeSamples = Math.min(Math.floor((vocalSampleRateRef.current || 44100) * 0.008), Math.floor(out.length / 4));
            for (let i = 0; i < fadeSamples; i++) {
              const g = i / Math.max(1, fadeSamples);
              out[i] *= g;
              const tailIdx = out.length - 1 - i;
              out[tailIdx] *= g;
            }
            const buffer = ctx.createBuffer(1, total, vocalSampleRateRef.current || ctx.sampleRate);
            buffer.copyToChannel(out, 0);
            const peaks = buildAudioPeaks(buffer);
            setTracks((prev) => {
              const next = prev.map((t) =>
                t.id === targetTrack
                  ? { ...t, vocalBuffer: buffer, vocalPeaks: peaks, vocalDurationMs: buffer.duration * 1000 }
                  : t
              );
              tracksRef.current = next;
              return next;
            });
            setLastVocalTakeSec((prev) => ({ ...prev, [targetTrack]: buffer.duration }));
          }
        }
      } catch (err) {
        console.warn("[recording] vocal capture finalize failed", err);
      }
    }
    if (targetTrack !== null) {
      setVocalRecordLevel((prev) => ({ ...prev, [targetTrack]: 0 }));
    }
    vocalPcmChunksRef.current = [];
    vocalActiveTrackRef.current = null;
    if (vocalStreamRef.current && !vocalUsingProcessedStreamRef.current) {
      vocalStreamRef.current.getTracks().forEach((t) => t.stop());
    }
    vocalStreamRef.current = null;
    vocalUsingProcessedStreamRef.current = false;
  };

  const startMicTake = async (targetTrack: number): Promise<boolean> => {
    await stopMicTake(null);
    if (!navigator.mediaDevices?.getUserMedia) return false;
    try {
      const baseAudio: MediaTrackConstraints = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      };
      let stream: MediaStream | null = null;
      let usingProcessed = false;
      if (vocoderEnabled && vocoderStatus.startsWith("ready")) {
        const processed = await getProcessedVocalRecordStream();
        const track = processed?.getAudioTracks()?.[0];
        if (processed && track) {
          stream = processed;
          usingProcessed = true;
        }
      }
      if (!stream) {
        usingProcessed = false;
        let openedStream: MediaStream;
        try {
          const selectedAudio: MediaTrackConstraints = vocoderInputDeviceId
            ? { ...baseAudio, deviceId: { exact: vocoderInputDeviceId } }
            : baseAudio;
          openedStream = await navigator.mediaDevices.getUserMedia({ audio: selectedAudio });
        } catch (err) {
          if (!vocoderInputDeviceId) throw err;
          console.warn("[recording] selected mic unavailable, falling back to default input", err);
          openedStream = await navigator.mediaDevices.getUserMedia({ audio: baseAudio });
        }
        stream = openedStream;
      }
      const ctx = await getAudioContext();
      if (!ctx) {
        if (!usingProcessed) {
          stream.getTracks().forEach((t) => t.stop());
        }
        return false;
      }
      await ctx.resume();
      const source = ctx.createMediaStreamSource(stream);
      if (typeof ctx.createScriptProcessor !== "function") {
        stream.getTracks().forEach((t) => t.stop());
        console.warn("[recording] ScriptProcessorNode unavailable in this browser");
        return false;
      }
      const proc = ctx.createScriptProcessor(usingProcessed ? 8192 : 4096, 1, 1);
      const silent = ctx.createGain();
      silent.gain.value = 0;
      vocalPcmChunksRef.current = [];
      vocalSampleRateRef.current = ctx.sampleRate;
      vocalActiveTrackRef.current = targetTrack;
      setVocalRecordLevel((prev) => ({ ...prev, [targetTrack]: 0 }));
      proc.onaudioprocess = (ev) => {
        const channels = Math.max(1, ev.inputBuffer.numberOfChannels);
        const frames = ev.inputBuffer.length;
        const copy = new Float32Array(frames);
        const captureTrim = usingProcessed ? 0.76 : 1;
        const softNorm = Math.tanh(1.12);
        for (let i = 0; i < frames; i++) {
          let mono = 0;
          for (let c = 0; c < channels; c++) {
            mono += ev.inputBuffer.getChannelData(c)[i] ?? 0;
          }
          let sample = (mono / channels) * captureTrim;
          if (usingProcessed) {
            // Gentle soft clip for post-FX capture avoids hard digital crackle on peaks.
            sample = Math.tanh(sample * 1.12) / softNorm;
          }
          copy[i] = clamp(sample, -1, 1);
        }
        vocalPcmChunksRef.current.push(copy);
        let sum = 0;
        for (let i = 0; i < copy.length; i++) sum += copy[i] * copy[i];
        const rms = Math.sqrt(sum / Math.max(1, copy.length));
        const now = performance.now();
        if (now - vocalMeterTickRef.current > 60) {
          vocalMeterTickRef.current = now;
          const activeTrack = vocalActiveTrackRef.current;
          if (activeTrack !== null) {
            setVocalRecordLevel((prev) => ({ ...prev, [activeTrack]: clamp(rms * 3.2, 0, 1) }));
          }
        }
      };
      source.connect(proc);
      proc.connect(silent);
      silent.connect(ctx.destination);
      vocalStreamRef.current = stream;
      vocalUsingProcessedStreamRef.current = usingProcessed;
      vocalInputSourceRef.current = source;
      vocalProcessorRef.current = proc;
      vocalSilentGainRef.current = silent;
      console.info(`[recording] vocal take started on track ${targetTrack + 1}${usingProcessed ? " (processed)" : " (dry)"}`);
      return true;
    } catch (err) {
      console.warn("[recording] vocal capture unavailable", err);
      return false;
    }
  };

  const normalizeAiEvents = (events: AiTrackEvent[]) => {
    if (!events || events.length === 0) return [] as AiTrackEvent[];
    const clean = events
      .map((e) => ({
        startMs: Number(e.startMs),
        lengthMs: Number(e.lengthMs),
        note: Number(e.note),
        velocity: Number(e.velocity),
      }))
      .filter((e) => Number.isFinite(e.startMs) && Number.isFinite(e.lengthMs) && Number.isFinite(e.note) && Number.isFinite(e.velocity));

    if (clean.length === 0) return [] as AiTrackEvent[];

    const durationSec = durationMs / 1000;
    const maxStart = Math.max(...clean.map((e) => e.startMs));
    const maxLen = Math.max(...clean.map((e) => e.lengthMs));
    const looksLikeSeconds = maxStart <= durationSec * 1.5 && maxLen <= 20;
    const scale = looksLikeSeconds ? 1000 : 1;

    const scaled = clean
      .map((e) => ({
        startMs: Math.max(0, Math.round(e.startMs * scale)),
        lengthMs: Math.max(80, Math.round(e.lengthMs * scale)),
        note: clamp(Math.round(e.note), 24, 96),
        velocity: clamp(e.velocity, 0.05, 1),
      }))
      .sort((a, b) => a.startMs - b.startMs);

    const lastEnd = Math.max(...scaled.map((e) => e.startMs + e.lengthMs));
    if (lastEnd >= durationMs * 0.9 && scaled.length >= 24) return scaled;

    const motif = scaled.slice(0, Math.max(1, Math.min(12, scaled.length)));
    const motifEnd = Math.max(...motif.map((e) => e.startMs + e.lengthMs));
    const motifSpan = Math.max(500, motifEnd);
    const out = [...scaled];
    let rep = 1;
    while (out.length < 1024) {
      const base = rep * motifSpan;
      if (base > durationMs) break;
      motif.forEach((m) => {
        const ns = m.startMs + base;
        if (ns >= durationMs) return;
        out.push({ ...m, startMs: ns });
      });
      rep += 1;
    }
    return out.sort((a, b) => a.startMs - b.startMs);
  };

  const projectEvents = useMemo(() => {
    const sourceTracks =
      auditionCandidate !== null && aiCandidates[auditionCandidate]
        ? aiCandidates[auditionCandidate].tracks.slice(0, 4).map((tr, i) => {
            const evs: RecordedEvent[] = [];
            normalizeAiEvents(tr.events ?? []).forEach((ev) => {
              evs.push({ type: "on", note: ev.note, velocity: ev.velocity, timeMs: ev.startMs });
              evs.push({ type: "off", note: ev.note, timeMs: ev.startMs + ev.lengthMs });
            });
            evs.sort((a, b) => a.timeMs - b.timeMs || (a.type === "off" ? -1 : 1));
            return { id: i, events: evs };
          })
        : tracks.map((t) => ({ id: t.id, events: t.events }));

    return sourceTracks.flatMap((track) => {
      if (auditionTrack !== null && track.id !== auditionTrack) return [];
      const trackState = tracksRef.current[track.id];
      const trackMuted = Boolean(trackState?.vocalMuted);
      if (trackMuted) return [];
      const trackGain = clamp(trackState?.vocalGain ?? 0.7, 0, 1.0);
      if (trackGain <= 0.001) return [];
      const feel = trackFeel[track.id] ?? { quantize: 1, humanizeMs: 0, variation: 0.15 };
      return track.events.map((ev) => {
        const bpm = Number((analysis?.bpm as number) ?? 120);
        const gridMs = Math.max(30, Math.round((60000 / Math.max(40, bpm)) / 4));
        const snapped = Math.round(ev.timeMs / gridMs) * gridMs;
        const quantizedTime = Math.round(ev.timeMs + (snapped - ev.timeMs) * clamp(feel.quantize, 0, 1));
        const hash = Math.sin((ev.note + 17) * (ev.timeMs + 37) * 0.00017);
        const jitter = Math.round(hash * clamp(feel.humanizeMs, 0, 60));
        const timeMs = Math.max(0, quantizedTime + jitter);
        const velVar = 1 + clamp(feel.variation, 0, 0.8) * 0.2 * Math.sin((ev.note + timeMs) * 0.0019);
        return {
          part: track.id,
          type: ev.type,
          note: ev.note,
          timeMs,
          velocity: clamp((ev.velocity ?? 1) * velVar * trackGain, 0, 1),
        } as TransportEvent;
      });
    });
  }, [aiCandidates, analysis?.bpm, auditionCandidate, auditionTrack, trackFeel, tracks]);

  useEffect(() => {
    if (!isPlaying) return;
    tracks.forEach((track) => {
      const g = vocalPlaybackGainsRef.current.get(track.id);
      const p = vocalPlaybackPannersRef.current.get(track.id);
      if (!g) return;
      const soloMuted = auditionTrack !== null && auditionTrack !== track.id;
      const target = track.vocalMuted || soloMuted ? 0 : clamp(track.vocalGain, 0, 1.0) * clamp(masterVolume, 0, 1.5);
      g.gain.value = target;
      if (p) p.pan.value = clamp(track.vocalPan, -1, 1);
    });
  }, [auditionTrack, isPlaying, masterVolume, tracks]);

  useEffect(() => {
    const id = window.setInterval(() => {
      const now = performance.now();
      const levels: Record<number, number> = {};
      const dbs: Record<number, number> = {};
      const clips: Record<number, boolean> = {};
      const peaks: Record<number, number> = {};
      tracksRef.current.forEach((track) => {
        const analyser = trackMeterAnalyserRef.current.get(track.id);
        const arr = trackMeterDataRef.current.get(track.id);
        let peak = 0;
        if (analyser && arr) {
          analyser.getFloatTimeDomainData(arr);
          for (let i = 0; i < arr.length; i++) peak = Math.max(peak, Math.abs(arr[i]));
          if (peak >= 0.985) {
            trackMeterClipHoldUntilRef.current.set(track.id, now + 1500);
          }
        }
        const noteCount = activeTransportNotesRef.current.get(track.id)?.size ?? 0;
        const soloMuted = auditionTrackRef.current !== null && auditionTrackRef.current !== track.id;
        const trackGain = soloMuted || track.vocalMuted ? 0 : clamp(track.vocalGain, 0, 1.0) * clamp(masterVolume, 0, 1.5);
        const synthEstimate = noteCount > 0 ? clamp((0.08 + noteCount * 0.1) * trackGain, 0, 0.85) : 0;
        const combined = Math.max(peak, synthEstimate);
        let heldPeak = trackMeterPeakLevelRef.current.get(track.id) ?? combined;
        const heldUntil = trackMeterPeakHoldUntilRef.current.get(track.id) ?? 0;
        if (combined >= heldPeak || now >= heldUntil) {
          heldPeak = combined;
          trackMeterPeakHoldUntilRef.current.set(track.id, now + 1250);
        }
        trackMeterPeakLevelRef.current.set(track.id, heldPeak);
        levels[track.id] = combined;
        dbs[track.id] = clamp(levelToDb(combined), -60, 0);
        clips[track.id] = (trackMeterClipHoldUntilRef.current.get(track.id) ?? 0) > now;
        peaks[track.id] = heldPeak;
      });
      setTrackMeterLevel(levels);
      setTrackMeterDb(dbs);
      setTrackMeterClip(clips);
      setTrackMeterPeak(peaks);
    }, 60);
    return () => window.clearInterval(id);
  }, [masterVolume]);

  useEffect(() => {
    if (!isPlaying) return;
    tracks.forEach((track) => {
      const soloMuted = auditionTrack !== null && auditionTrack !== track.id;
      const shouldMuteNow = track.vocalMuted || soloMuted || clamp(track.vocalGain, 0, 1.0) <= 0.001;
      if (shouldMuteNow) {
        void stopTrackNotesNow(track.id);
      }
    });
  }, [auditionTrack, isPlaying, tracks]);

  const startTransport = async (startOverrideMs?: number) => {
    const transport = transportRef.current;
    if (!transport) return;
    transport.setDurationMs(durationMsRef.current);
    transport.setBuffer(mp3Buffer);
    transport.setEdits(mp3CutsRef.current as TransportRange[], mp3FadeInsRef.current as TransportRange[], mp3FadeOutsRef.current as TransportRange[]);
    transport.setEvents(projectEvents);
    const startMs = startOverrideMs ?? getTimelineMs();
    timelineRef.current = startMs;
    setTimelineMs(startMs);
    await transport.play(startMs, recordArmedTrackRef.current !== null);
    await startVocalPlayback(startMs);
    setIsPlaying(true);
  };

  const stopTransport = (reset = false) => {
    const transport = transportRef.current;
    if (!transport) return;
    transport.stop(reset);
    stopVocalPlayback();
    void stopAllTrackNotesNow();
    if (reset) {
      timelineRef.current = 0;
      setTimelineMs(0);
    } else {
      timelineRef.current = transport.getTimelineMs();
      setTimelineMs(timelineRef.current);
    }
    setIsPlaying(false);
  };

  const onUpload: React.ChangeEventHandler<HTMLInputElement> = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadedFile(file);
    const nextUrl = URL.createObjectURL(file);
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    setAudioUrl(nextUrl);
    setTimelineMs(0);
    timelineRef.current = 0;
    setMp3Cuts([]);
    setMp3FadeIns([]);
    setMp3FadeOuts([]);
    setMp3Markers([]);
    setAiError(null);
    setAnalysis(null);
    setAiCandidates([]);
    setSelectedCandidate(0);
    setAiGenerator("unknown");
    setAiModel("unknown");
    setAiFallbackReason(null);
    try {
      const ctx = await getAudioContext();
      if (!ctx) throw new Error("AudioContext not available");
      const arr = await file.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arr.slice(0));
      setMp3DurationMs(decoded.duration * 1000);
      setMp3Peaks(buildAudioPeaks(decoded));
      setMp3Buffer(decoded);
      transportRef.current?.setBuffer(decoded);
    } catch {
      setMp3DurationMs(0);
      setMp3Peaks([]);
      setMp3Buffer(null);
      transportRef.current?.setBuffer(null);
    }

  };

  const analyzeWithAi = async () => {
    if (!uploadedFile) {
      setAiError("Upload an MP3 first.");
      return;
    }
    setAiLoading(true);
    setAiError(null);
    try {
      const fd = new FormData();
      fd.append("file", uploadedFile);
      const analyzeRes = await fetch("http://localhost:8000/analyze_mp3", {
        method: "POST",
        body: fd,
      });
      if (!analyzeRes.ok) throw new Error(`analyze failed (${analyzeRes.status})`);
      const analyzeJson = await analyzeRes.json();
      const analysisObj = analyzeJson.analysis as Record<string, unknown>;
      setAnalysis(analysisObj);

      const genRes = await fetch("http://localhost:8000/generate_synth_candidates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          analysis: analysisObj,
          stylePrompt: "Generate three modern synth options for this track.",
        }),
      });
      if (!genRes.ok) throw new Error(`generate failed (${genRes.status})`);
      const genJson = await genRes.json();
      const cands = (genJson.candidates ?? []) as AiCandidate[];
      setAiGenerator((genJson.generator as "gpt" | "heuristic" | "unknown") ?? "unknown");
      setAiModel((genJson.model as string) ?? "unknown");
      setAiFallbackReason((genJson.fallbackReason as string | null) ?? null);
      setAiCandidates(cands);
      setSelectedCandidate(0);
    } catch (err) {
      console.error(err);
      setAiError("AI analysis/generation failed. Check backend and API key.");
      setAiCandidates([]);
      setAnalysis(null);
      setAiGenerator("unknown");
      setAiModel("unknown");
      setAiFallbackReason(null);
    } finally {
      setAiLoading(false);
    }
  };

  const applyCandidate = (idx: number) => {
    const cand = aiCandidates[idx];
    if (!cand) return;
    setSelectedCandidate(idx);

    const nextTracks = EMPTY_TRACKS.map((t) => ({
      ...t,
      events: [] as RecordedEvent[],
      vocalBuffer: null,
      vocalPeaks: [],
      vocalDurationMs: 0,
    }));
    cand.tracks.slice(0, 4).forEach((tr, i) => {
      const evs: RecordedEvent[] = [];
      const normalizedEvents = normalizeAiEvents(tr.events ?? []);
      normalizedEvents.forEach((ev) => {
        const startMs = Math.max(0, Math.round(ev.startMs));
        const endMs = Math.max(startMs + 10, Math.round(ev.startMs + ev.lengthMs));
        evs.push({ type: "on", note: ev.note, velocity: clamp(ev.velocity, 0.01, 1), timeMs: startMs });
        evs.push({ type: "off", note: ev.note, timeMs: endMs });
      });
      evs.sort((a, b) => a.timeMs - b.timeMs || (a.type === "off" ? -1 : 1));
      nextTracks[i] = { ...nextTracks[i], events: evs };

      // prime oscillator stack from AI track 1 so the user immediately hears model intent.
      if (i === 0 && tr.waveforms && tr.waveforms.length > 0) {
        sendParam("osc1.waveform", tr.waveforms.join(","));
      }
    });
    setTracks(nextTracks);
    setMp3Cuts([]);
    setMp3FadeIns([]);
    setMp3FadeOuts([]);
    setCurrentPart(0);
    setTimelineMs(0);
    timelineRef.current = 0;
  };

  const stopRecord = async () => {
    if (micFinalizePromiseRef.current) {
      await micFinalizePromiseRef.current;
      return;
    }
    const armed = recordArmedTrackRef.current;
    if (armed !== null && recordingHeldNotesRef.current.size > 0) {
      const now = getTimelineMs();
      const offTimeMs = Math.max(0, now - recordStartTimelineRef.current);
      recordingHeldNotesRef.current.forEach((_vel, note) => {
        appendTrackEvent(armed, { type: "off", note, timeMs: offTimeMs });
      });
    }
    recordingHeldNotesRef.current.clear();
    recordArmedTrackRef.current = null;
    setRecordArmedTrack(null);
    const finalizePromise = stopMicTake(armed);
    micFinalizePromiseRef.current = finalizePromise;
    try {
      await finalizePromise;
    } finally {
      if (micFinalizePromiseRef.current === finalizePromise) {
        micFinalizePromiseRef.current = null;
      }
    }
  };

  const finalizeArmedRecording = async () => {
    if (micFinalizePromiseRef.current) {
      await micFinalizePromiseRef.current;
      return;
    }
    if (recordArmedTrackRef.current !== null) {
      await stopRecord();
    }
  };

  const seekTimeline = async (targetMs: number) => {
    const transport = transportRef.current;
    const clampedMs = clamp(targetMs, 0, durationMsRef.current);
    timelineRef.current = clampedMs;
    setTimelineMs(clampedMs);
    if (!transport) return;

    if (seekInFlightRef.current) {
      pendingSeekMsRef.current = clampedMs;
      return;
    }

    seekInFlightRef.current = true;
    try {
      const loopBuffer = recordArmedTrackRef.current !== null;
      if (transport.getIsPlaying()) {
        await Promise.all(
          tracksRef.current.map(async (track) => {
            await stopTrackNotesNow(track.id);
          })
        );
        await transport.seek(clampedMs, loopBuffer);
        await startVocalPlayback(clampedMs);
      } else {
        await transport.seek(clampedMs, loopBuffer);
      }
    } finally {
      seekInFlightRef.current = false;
      const pending = pendingSeekMsRef.current;
      pendingSeekMsRef.current = null;
      if (pending !== null && Math.abs(pending - clampedMs) > 1) {
        void seekTimeline(pending);
      }
    }
  };

  const toggleAudio = async () => {
    if (!isPlaying) {
      // If still armed, finalize the take before playback.
      await finalizeArmedRecording();
      // top transport play always starts from beginning (DAW-style stop/play behavior).
      void startTransport(0);
    }
    else {
      stopTransport(false);
      await finalizeArmedRecording();
    }
  };

  const stopAudio = async () => {
    stopTransport(true);
    await finalizeArmedRecording();
  };

  const armRecord = async (trackId: number) => {
    // Deterministic record start: always begin a fresh take from timeline 0.
    stopTransport(true);
    await finalizeArmedRecording();
    setCurrentPart(trackId);
    recordArmedTrackRef.current = trackId;
    setRecordArmedTrack(trackId);
    const startMs = 0;
    timelineRef.current = 0;
    setTimelineMs(0);
    recordStartTimelineRef.current = startMs;
    setRecordStartTimelineMs(startMs);
    recordingHeldNotesRef.current.clear();
    const micReady = await startMicTake(trackId);
    if (!micReady) {
      recordArmedTrackRef.current = null;
      setRecordArmedTrack(null);
      return;
    }
    await startTransport(startMs);
  };

  const clearTrack = (trackId: number) => {
    setTracks((prev) =>
      prev.map((t) =>
        t.id === trackId ? { ...t, events: [], vocalBuffer: null, vocalPeaks: [], vocalDurationMs: 0 } : t
      )
    );
    setLastVocalTakeSec((prev) => ({ ...prev, [trackId]: 0 }));
    setVocalRecordLevel((prev) => ({ ...prev, [trackId]: 0 }));
    trackMeterClipHoldUntilRef.current.delete(trackId);
    trackMeterPeakLevelRef.current.delete(trackId);
    trackMeterPeakHoldUntilRef.current.delete(trackId);
    setTrackMeterClip((prev) => ({ ...prev, [trackId]: false }));
    setTrackMeterPeak((prev) => ({ ...prev, [trackId]: 0 }));
  };

  const resetTrackMeterIndicators = (trackId: number) => {
    trackMeterClipHoldUntilRef.current.delete(trackId);
    trackMeterPeakLevelRef.current.delete(trackId);
    trackMeterPeakHoldUntilRef.current.delete(trackId);
    setTrackMeterClip((prev) => ({ ...prev, [trackId]: false }));
    setTrackMeterPeak((prev) => ({ ...prev, [trackId]: 0 }));
  };

  const resetAllTrackMeterIndicators = () => {
    trackMeterClipHoldUntilRef.current.clear();
    trackMeterPeakLevelRef.current.clear();
    trackMeterPeakHoldUntilRef.current.clear();
    setTrackMeterClip({});
    setTrackMeterPeak({});
  };

  const setSafeTrackLevels = () => {
    const modeConfig: Record<SafeLevelMode, { targetDb: number; clipMultiplier: number; ceiling: number; floor: number }> = {
      headroom: { targetDb: -16, clipMultiplier: 0.62, ceiling: 0.75, floor: 0.04 },
      balanced: { targetDb: -12, clipMultiplier: 0.7, ceiling: 0.85, floor: 0.05 },
      loud: { targetDb: -9, clipMultiplier: 0.82, ceiling: 0.95, floor: 0.06 },
    };
    const cfg = modeConfig[safeLevelMode];
    setTracks((prev) =>
      prev.map((track) => {
        const meterDb = trackMeterDb[track.id] ?? -60;
        const clipped = Boolean(trackMeterClip[track.id]);
        let gain = track.vocalGain;
        if (clipped) gain *= cfg.clipMultiplier;
        if (meterDb > cfg.targetDb) {
          const reductionDb = meterDb - cfg.targetDb;
          gain *= Math.pow(10, -reductionDb / 20);
        }
        if (gain > cfg.ceiling) gain = cfg.ceiling;
        return { ...track, vocalGain: clamp(gain, cfg.floor, 1.0) };
      })
    );
  };

  const setTrackVocalGain = (trackId: number, gain: number) => {
    setTracks((prev) =>
      prev.map((t) => (t.id === trackId ? { ...t, vocalGain: clamp(gain, 0, 1.0) } : t))
    );
  };

  const setTrackVocalPan = (trackId: number, pan: number) => {
    setTracks((prev) =>
      prev.map((t) => (t.id === trackId ? { ...t, vocalPan: clamp(pan, -1, 1) } : t))
    );
  };

  const toggleTrackVocalMute = (trackId: number) => {
    setTracks((prev) =>
      prev.map((t) => (t.id === trackId ? { ...t, vocalMuted: !t.vocalMuted } : t))
    );
  };

  const playTrack = async (trackId: number) => {
    if (isPlaying) {
      stopTransport(true);
    }
    await finalizeArmedRecording();
    const track = tracksRef.current[trackId];
    if (!track || (track.events.length === 0 && !track.vocalBuffer)) return;
    setAuditionTrack(trackId);
    await startTransport(0);
  };

  const applyBeatSyncSine = () => {
    const local = estimateLocalBeatGrid(mp3Peaks, durationMsRef.current);
    const beatTimesSec = ((analysis?.beatTimesSec as number[]) ?? []).filter((x) => Number.isFinite(x) && x >= 0);
    const bpm = Number((analysis?.bpm as number) ?? local?.bpm ?? 120);
    const fallbackBeatMs = local?.beatMs ?? (bpm > 0 ? 60000 / Math.max(40, bpm) : 500);
    const duration = Math.max(2000, durationMsRef.current);
    const beatsMs =
      beatTimesSec.length > 0
        ? beatTimesSec.map((s) => Math.round(s * 1000)).filter((m) => m < duration)
        : local?.beatsMs && local.beatsMs.length > 0
          ? local.beatsMs.filter((m) => m < duration)
          : Array.from({ length: Math.ceil(duration / fallbackBeatMs) }, (_, i) => Math.round(i * fallbackBeatMs));
    if (beatsMs.length === 0) return;

    const root = inferRootMidi(String((analysis?.key as string) ?? "C minor"));
    const generated: RecordedEvent[] = [];
    for (let i = 0; i < beatsMs.length; i += 1) {
      const start = Math.max(0, beatsMs[i]);
      const next = beatsMs[i + 1] ?? Math.min(duration, start + fallbackBeatMs);
      const len = clamp(Math.round((next - start) * 0.62), 90, 760);
      const note =
        i % 8 === 4
          ? clamp(root + 12, 24, 96)
          : i % 4 === 2
            ? clamp(root + 7, 24, 96)
            : clamp(root, 24, 96);
      const vel = i % 4 === 0 ? 0.92 : 0.78;
      generated.push({ type: "on", note, velocity: vel, timeMs: start });
      generated.push({ type: "off", note, timeMs: Math.min(duration, start + len) });
    }

    sendParam("osc1.waveform", "sine");
    const targetTrack = currentPart;
    setTracks((prev) =>
      prev.map((t) =>
        t.id === targetTrack
          ? {
              ...t,
              events: generated,
            }
          : t
      )
    );
    setAuditionTrack(targetTrack);
  };

  const downloadTrackMp3 = async (trackId: number) => {
    const track = tracksRef.current[trackId];
    if (!track) return;
    if (!track.vocalBuffer && track.events.length === 0) return;
    setExportingTrackId(trackId);
    try {
      const gain = track.vocalMuted ? 0 : clamp(track.vocalGain, 0, 1.0);
      const targetMs = Math.max(
        durationMsRef.current,
        track.vocalDurationMs,
        track.events.reduce((m, e) => Math.max(m, e.timeMs), 0) + 1000,
        1200
      );
      const sampleRate = 44100;
      const length = Math.max(1, Math.ceil((targetMs / 1000) * sampleRate));
      const off = new OfflineAudioContext(1, length, sampleRate);
      const master = off.createGain();
      master.gain.value = gain;
      master.connect(off.destination);

      if (track.vocalBuffer) {
        const vocalSrc = off.createBufferSource();
        vocalSrc.buffer = track.vocalBuffer;
        vocalSrc.connect(master);
        vocalSrc.start(0);
      }

      const intervals = buildNoteIntervals(track.events, targetMs);
      intervals.forEach((iv) => {
        const startSec = Math.max(0, iv.startMs / 1000);
        const endSec = Math.max(startSec + 0.03, Math.min(targetMs / 1000, iv.endMs / 1000));
        const noteLen = Math.max(0.03, endSec - startSec);
        const osc = off.createOscillator();
        osc.type = "sawtooth";
        osc.frequency.setValueAtTime(midiToHz(iv.note), startSec);
        const env = off.createGain();
        const peakGain = clamp(iv.velocity * 0.26, 0.02, 0.34);
        const sustainGain = clamp(iv.velocity * 0.2, 0.018, 0.3);
        const attackEnd = startSec + Math.min(0.012, noteLen * 0.28);
        const decayEnd = Math.min(endSec - 0.035, startSec + 0.14);
        const releaseStart = Math.max(attackEnd + 0.005, endSec - 0.03);
        env.gain.setValueAtTime(0.0001, startSec);
        env.gain.exponentialRampToValueAtTime(Math.max(0.0002, peakGain), attackEnd);
        if (decayEnd > attackEnd + 0.006) {
          env.gain.exponentialRampToValueAtTime(Math.max(0.0002, sustainGain), decayEnd);
        } else {
          env.gain.setValueAtTime(Math.max(0.0002, sustainGain), attackEnd + 0.001);
        }
        env.gain.setValueAtTime(Math.max(0.0002, sustainGain), releaseStart);
        env.gain.exponentialRampToValueAtTime(0.0001, endSec);
        const tone = off.createBiquadFilter();
        tone.type = "lowpass";
        tone.frequency.value = 2400;
        tone.Q.value = 0.8;
        osc.connect(tone);
        tone.connect(env);
        env.connect(master);
        osc.start(startSec);
        osc.stop(endSec + 0.02);
      });

      const rendered = await off.startRendering();
      const safeName = track.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || `track-${trackId + 1}`;
      try {
        const mp3Blob = encodeAudioBufferToMp3(rendered);
        if (!mp3Blob || mp3Blob.size <= 0) throw new Error("Empty MP3 blob");
        triggerBlobDownload(mp3Blob, `${safeName}.mp3`);
      } catch (mp3Err) {
        console.warn("[export] mp3 failed, falling back to wav", mp3Err);
        const wavBlob = encodeAudioBufferToWav(rendered);
        triggerBlobDownload(wavBlob, `${safeName}.wav`);
      }
    } catch (err) {
      console.error("[export] track mp3 failed", err);
      window.alert("Track export failed. Please try again.");
    } finally {
      setExportingTrackId(null);
    }
  };

  const applySnip = () => {
    if (!selection) return;
    const r = sortedRange(selection.startMs, selection.endMs);
    if (selection.lane === "mp3") {
      setMp3Markers((prev) => [...prev, r.startMs, r.endMs].sort((a, b) => a - b));
      return;
    }
    const trackId = Number(selection.lane.replace("track-", ""));
    setTrackMarkers((prev) => ({
      ...prev,
      [trackId]: [...(prev[trackId] ?? []), r.startMs, r.endMs].sort((a, b) => a - b),
    }));
  };

  const applyCut = () => {
    if (!selection) return;
    const r = sortedRange(selection.startMs, selection.endMs);
    if (selection.lane === "mp3") {
      setMp3Cuts((prev) => [...prev, r]);
      return;
    }
    const trackId = Number(selection.lane.replace("track-", ""));
    setTracks((prev) =>
      prev.map((t) =>
        t.id === trackId
          ? {
              ...t,
              events: t.events.filter((ev) => !inRange(ev.timeMs, r)),
            }
          : t
      )
    );
  };

  const applyFade = (mode: "in" | "out") => {
    if (!selection) return;
    const r = sortedRange(selection.startMs, selection.endMs);
    if (selection.lane === "mp3") {
      if (mode === "in") setMp3FadeIns((prev) => [...prev, r]);
      else setMp3FadeOuts((prev) => [...prev, r]);
      return;
    }
    const trackId = Number(selection.lane.replace("track-", ""));
    setTracks((prev) =>
      prev.map((t) =>
        t.id === trackId
          ? {
              ...t,
              events: applyTrackFade(t.events, r, mode),
            }
          : t
      )
    );
  };

  useEffect(() => {
    transportRef.current = new TransportEngine(getAudioContext, {
      onEvent: (event, whenSec) => {
        if (event.type === "on") {
          activeTransportNotesRef.current.get(event.part)?.add(event.note);
          scheduleNoteOnToPart(event.part, event.note, whenSec, event.velocity ?? 1, false);
        } else {
          activeTransportNotesRef.current.get(event.part)?.delete(event.note);
          scheduleNoteOffToPart(event.part, event.note, whenSec, false);
        }
      },
      onStop: () => {
        void stopAllTrackNotesNow();
        stopVocalPlayback();
        setIsPlaying(false);
      },
    });
    return () => {
      stopVocalPlayback();
      transportRef.current?.destroy();
      transportRef.current = null;
    };
  }, [getAudioContext, scheduleNoteOffToPart, scheduleNoteOnToPart, stopAllTrackNotesNow]);

  useEffect(() => {
    transportRef.current?.setDurationMs(durationMs);
  }, [durationMs]);

  useEffect(() => {
    transportRef.current?.setBuffer(mp3Buffer);
  }, [mp3Buffer]);

  useEffect(() => {
    transportRef.current?.setEdits(mp3Cuts, mp3FadeIns, mp3FadeOuts);
  }, [mp3Cuts, mp3FadeIns, mp3FadeOuts]);

  useEffect(() => {
    transportRef.current?.setEvents(projectEvents);
  }, [projectEvents]);

  useEffect(() => {
    setToneMacro("warmth", toneMacros.warmth);
    setToneMacro("width", toneMacros.width);
    setToneMacro("motion", toneMacros.motion);
    setToneMacro("grit", toneMacros.grit);
  }, [setToneMacro, toneMacros.grit, toneMacros.motion, toneMacros.warmth, toneMacros.width]);

  useEffect(() => {
    const unsub = subscribeNotes({
      onNoteOn: ({ note, velocity }) => {
        const targetTrack = recordArmedTrackRef.current;
        if (targetTrack === null) return;
        const now = getTimelineMs();
        const eventTimeMs = Math.max(0, now - recordStartTimelineRef.current);
        appendTrackEvent(targetTrack, { type: "on", note, velocity, timeMs: eventTimeMs });
        recordingHeldNotesRef.current.set(note, velocity);
        setRecordActivity((prev) => ({ ...prev, [targetTrack]: 1 }));
      },
      onNoteOff: ({ note }) => {
        const targetTrack = recordArmedTrackRef.current;
        if (targetTrack === null) return;
        const now = getTimelineMs();
        const eventTimeMs = Math.max(0, now - recordStartTimelineRef.current);
        appendTrackEvent(targetTrack, { type: "off", note, timeMs: eventTimeMs });
        recordingHeldNotesRef.current.delete(note);
        setRecordActivity((prev) => ({ ...prev, [targetTrack]: 1 }));
      },
    });
    return () => unsub();
  }, [subscribeNotes]);

  useEffect(() => {
    const id = window.setInterval(() => {
      setRecordActivity((prev) => {
        const next: Record<number, number> = {};
        Object.entries(prev).forEach(([k, v]) => {
          const decayed = Math.max(0, v - 0.08);
          if (decayed > 0) next[Number(k)] = decayed;
        });
        return next;
      });
    }, 40);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    tracksRef.current = tracks;
  }, [tracks]);

  useEffect(() => {
    auditionTrackRef.current = auditionTrack;
  }, [auditionTrack]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    mp3CutsRef.current = mp3Cuts;
  }, [mp3Cuts]);

  useEffect(() => {
    mp3FadeInsRef.current = mp3FadeIns;
  }, [mp3FadeIns]);

  useEffect(() => {
    mp3FadeOutsRef.current = mp3FadeOuts;
  }, [mp3FadeOuts]);

  useEffect(() => {
    durationMsRef.current = durationMs;
  }, [durationMs]);

  useEffect(() => {
    const tick = () => {
      const now = transportRef.current?.getTimelineMs() ?? timelineRef.current;
      timelineRef.current = now;
      setTimelineMs(now);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      stopVocalPlayback();
      void stopMicTake(null);
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  const timelineLabel = useMemo(() => `${(timelineMs / 1000).toFixed(2)}s`, [timelineMs]);
  const selectionLabel = selection
    ? `${selection.lane} ${(Math.min(selection.startMs, selection.endMs) / 1000).toFixed(2)}s-${(
        Math.max(selection.startMs, selection.endMs) / 1000
      ).toFixed(2)}s`
    : "No range selected";
  const beatMarkers = ((analysis?.beatTimesSec as number[]) ?? []).map((x) => x * 1000);
  const downbeatMarkers = ((analysis?.downbeatTimesSec as number[]) ?? []).map((x) => x * 1000);
  const beatLockBpm = useMemo(() => {
    const analyzed = Number((analysis?.bpm as number) ?? 0);
    if (Number.isFinite(analyzed) && analyzed > 0) return analyzed;
    const local = estimateLocalBeatGrid(mp3Peaks, durationMs);
    return local?.bpm ?? 120;
  }, [analysis?.bpm, durationMs, mp3Peaks]);
  const safeModeHint =
    safeLevelMode === "headroom"
      ? "Target -16 dB, max 0.75"
      : safeLevelMode === "loud"
        ? "Target -9 dB, max 0.95"
        : "Target -12 dB, max 0.85";
  const sectionOverlays: OverlayLabel[] = ((analysis?.sections as Array<Record<string, unknown>>) ?? []).map((s) => ({
    timeMs: Number((s.startSec as number) ?? 0) * 1000,
    label: String((s.label as string) ?? "section"),
    kind: "section",
  }));
  const chordOverlays: OverlayLabel[] = ((analysis?.chords as Array<Record<string, unknown>>) ?? [])
    .slice(0, 128)
    .map((c) => ({
      timeMs: Number((c.startSec as number) ?? 0) * 1000,
      label: String((c.symbol as string) ?? "ch"),
      kind: "chord",
    }));
  const progressionOverlays: OverlayLabel[] = progression.map((step) => ({
    timeMs: step.startMs,
    label: `${NOTE_NAMES[((step.rootPc % 12) + 12) % 12]} ${step.chordType.toUpperCase()}`,
    kind: "chord",
  }));

  const addProgressionStepAtCursor = () => {
    const beatMs = 60000 / Math.max(40, beatLockBpm || 120);
    const bars = clamp(Math.round(progressionBars), 1, 8);
    const lengthMs = Math.round(beatMs * 4 * bars);
    const startMs = Math.max(0, Math.round(getTimelineMs()));
    const step: ProgressionStep = {
      id: `prog-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      startMs,
      lengthMs,
      rootPc: progressionRootPc,
      chordType: progressionChordType,
      velocity: 0.88,
    };
    setProgression((prev) => [...prev, step].sort((a, b) => a.startMs - b.startMs));
    setSelectedProgressionId(step.id);
  };

  const removeSelectedProgressionStep = () => {
    if (!selectedProgressionId) return;
    setProgression((prev) => prev.filter((s) => s.id !== selectedProgressionId));
    setSelectedProgressionId(null);
  };

  const clearProgression = () => {
    setProgression([]);
    setSelectedProgressionId(null);
  };

  const applyProgressionToCurrentTrack = () => {
    if (progression.length === 0) return;
    const feel = trackFeel[currentPart] ?? { quantize: 1, humanizeMs: 0, variation: 0.15 };
    const generated: RecordedEvent[] = [];
    progression
      .slice()
      .sort((a, b) => a.startMs - b.startMs)
      .forEach((step, stepIdx) => {
        const rootMidi = 48 + step.rootPc;
        const notes = buildVoicedChord(rootMidi, step.chordType, true, {
          inversion: 1,
          spread: 0.48,
          density: 0.88,
          bassEmphasis: 0.45,
          topEmphasis: 0.52,
        });
        const startMs = Math.max(0, step.startMs);
        const endMs = Math.min(durationMsRef.current, startMs + step.lengthMs);
        notes.forEach((note, idx) => {
          const hash = Math.sin((note + 31) * (stepIdx + 11) * 0.17);
          const jitter = Math.round(hash * clamp(feel.humanizeMs, 0, 30));
          const onMs = Math.max(0, startMs + jitter);
          const offMs = Math.max(onMs + 40, endMs + jitter - 8);
          const velVar = 1 + clamp(feel.variation, 0, 0.8) * 0.12 * Math.sin((idx + 1) * 1.7);
          generated.push({
            type: "on",
            note,
            timeMs: onMs,
            velocity: clamp(step.velocity * velVar, 0.12, 1),
          });
          generated.push({
            type: "off",
            note,
            timeMs: offMs,
          });
        });
      });
    setTracks((prev) =>
      prev.map((t) =>
        t.id === currentPart
          ? {
              ...t,
              events: generated.sort((a, b) => a.timeMs - b.timeMs || (a.type === "off" ? -1 : 1)),
            }
          : t
      )
    );
    setAuditionTrack(currentPart);
  };

  useEffect(() => {
    updateBeatLockClock(isPlaying, beatLockBpm, timelineMs, recordArmedTrack !== null);
  }, [beatLockBpm, isPlaying, recordArmedTrack, timelineMs, updateBeatLockClock]);

  return (
    <div className="te-panel flex-col gap-3 min-h-[360px]">
      <div className="flex items-center justify-between">
        <h2 className="te-title">Arrangement Editor</h2>
        <span className="te-value">{timelineLabel}</span>
      </div>

      <div className="flex flex-nowrap items-start gap-2 overflow-x-auto pb-1">
        <div className="toolbar-group">
          <span className="te-label">Transport</span>
          <label className="te-btn cursor-pointer">
            Upload MP3
            <input type="file" accept="audio/mpeg,audio/mp3,audio/*" onChange={onUpload} className="hidden" />
          </label>
          <button className="te-btn" onClick={() => void toggleAudio()} type="button">
            {isPlaying ? "Pause" : "Play"}
          </button>
          <button className="te-btn" onClick={() => void stopAudio()} type="button">
            Stop
          </button>
          {aiCandidates.length > 0 && (
            <button className={`te-btn ${auditionCandidate !== null ? "te-btn-rec" : ""}`} onClick={() => setAuditionCandidate((prev) => (prev === null ? selectedCandidate : null))} type="button">
              {auditionCandidate === null ? "Audition Candidate" : "Stop Audition"}
            </button>
          )}
        </div>

        <div className="toolbar-group">
          <span className="te-label">Edit</span>
          <button className="te-btn" onClick={applySnip} type="button" disabled={!selection}>
            Snip
          </button>
          <button className="te-btn" onClick={applyCut} type="button" disabled={!selection}>
            Cut
          </button>
          <button className="te-btn" onClick={() => applyFade("in")} type="button" disabled={!selection}>
            Fade In
          </button>
          <button className="te-btn" onClick={() => applyFade("out")} type="button" disabled={!selection}>
            Fade Out
          </button>
          <span className="te-label text-xs">{selectionLabel}</span>
        </div>

        <div className="toolbar-group">
          <span className="te-label">Gain Stage</span>
          <div className="flex flex-col leading-tight">
            <label className="te-label">Safe Mode</label>
            <select
              value={safeLevelMode}
              className="te-select !w-auto min-w-[110px]"
              onChange={(e) => setSafeLevelMode(e.target.value as SafeLevelMode)}
              title="Auto-gain profile: Headroom = safest, Balanced = default, Loud = hottest."
            >
              <option value="headroom">Headroom</option>
              <option value="balanced">Balanced</option>
              <option value="loud">Loud</option>
            </select>
            <span className="text-[10px] text-zinc-400">{safeModeHint}</span>
          </div>
          <button className="te-btn" onClick={setSafeTrackLevels} type="button">
            Set Safe Levels
          </button>
          <button className="te-btn" onClick={resetAllTrackMeterIndicators} type="button">
            Reset Track Clips
          </button>
        </div>

        <div className="toolbar-group">
          <span className="te-label">Listen</span>
          <button type="button" className={`te-btn ${auditionTrack === null ? "te-btn-rec" : ""}`} onClick={() => setAuditionTrack(null)}>
            All
          </button>
          {[0, 1, 2, 3].map((t) => (
            <button key={t} type="button" className={`te-btn ${auditionTrack === t ? "te-btn-rec" : ""}`} onClick={() => setAuditionTrack(t)}>
              T{t + 1}
            </button>
          ))}
        </div>

        <div className="toolbar-group">
          <span className="te-label">Beat Lock</span>
          <button type="button" className={`te-btn ${beatLockEnabled ? "te-btn-rec" : ""}`} onClick={() => setBeatLockEnabled(!beatLockEnabled)}>
            {beatLockEnabled ? "On" : "Off"}
          </button>
          <label className="te-label">Grid</label>
          <select
            value={beatLockDivision}
            className="te-select !w-auto min-w-[86px]"
            onChange={(e) => setBeatLockDivision(Number(e.target.value) as 4 | 8 | 16)}
          >
            <option value={4}>1/4</option>
            <option value={8}>1/8</option>
            <option value={16}>1/16</option>
          </select>
          <span className="te-value text-xs">BPM {beatLockBpm.toFixed(1)}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(380px,420px)_minmax(0,1fr)] gap-2">
        <div className="glass-surface p-2 flex items-center gap-3 overflow-x-auto">
          <label className="te-label min-w-[130px]">Warmth {toneMacros.warmth.toFixed(2)}
            <input className="te-slider" type="range" min={0} max={1} step={0.01} value={toneMacros.warmth} onChange={(e) => setToneMacros((p) => ({ ...p, warmth: Number(e.target.value) }))} />
          </label>
          <label className="te-label min-w-[130px]">Width {toneMacros.width.toFixed(2)}
            <input className="te-slider" type="range" min={0} max={1} step={0.01} value={toneMacros.width} onChange={(e) => setToneMacros((p) => ({ ...p, width: Number(e.target.value) }))} />
          </label>
          <label className="te-label min-w-[130px]">Motion {toneMacros.motion.toFixed(2)}
            <input className="te-slider" type="range" min={0} max={1} step={0.01} value={toneMacros.motion} onChange={(e) => setToneMacros((p) => ({ ...p, motion: Number(e.target.value) }))} />
          </label>
          <label className="te-label min-w-[130px]">Grit {toneMacros.grit.toFixed(2)}
            <input className="te-slider" type="range" min={0} max={1} step={0.01} value={toneMacros.grit} onChange={(e) => setToneMacros((p) => ({ ...p, grit: Number(e.target.value) }))} />
          </label>
        </div>
        <div className="glass-surface p-2 flex items-center gap-2 overflow-x-auto">
          <span className="te-label shrink-0">AI Co-Producer</span>
          <button type="button" className="te-btn shrink-0" onClick={analyzeWithAi} disabled={!uploadedFile || aiLoading}>
            Analyze
          </button>
          <button type="button" className="te-btn shrink-0" onClick={applyBeatSyncSine} disabled={!uploadedFile}>
            Beat Sync Sine
          </button>
          {aiLoading && <span className="te-value text-xs shrink-0">Analyzing + generating 3 tracks...</span>}
          {!aiLoading && analysis && (
            <span className="te-value text-xs shrink-0">
              BPM {Number((analysis.bpm as number) ?? 0).toFixed(1)} | Key {String(analysis.key ?? "unknown")}
            </span>
          )}
          {!aiLoading && (
            <span className={`te-value text-xs px-2 py-1 rounded border shrink-0 ${aiGenerator === "gpt" ? "border-emerald-400 text-emerald-300" : aiGenerator === "heuristic" ? "border-amber-400 text-amber-300" : "border-zinc-500 text-zinc-300"}`}>
              Source: {aiGenerator.toUpperCase()} ({aiModel})
            </span>
          )}
          {aiGenerator === "heuristic" && aiFallbackReason && (
            <span className="text-amber-200 text-xs shrink-0">Fallback reason: {aiFallbackReason}</span>
          )}
          {aiError && <span className="text-red-300 text-xs shrink-0">{aiError}</span>}
          {aiCandidates.length > 0 &&
            aiCandidates.map((c, i) => (
              <button
                key={`${c.name}-${i}`}
                type="button"
                className={`te-btn shrink-0 ${selectedCandidate === i ? "te-btn-rec" : ""}`}
                onClick={() => setSelectedCandidate(i)}
              >
                {c.name}
              </button>
            ))}
          {aiCandidates.length > 0 && (
            <button type="button" className="te-btn shrink-0" onClick={() => applyCandidate(selectedCandidate)}>
              Apply Selected AI Trackset
            </button>
          )}
        </div>
      </div>

      <div className="glass-surface p-2 flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="te-label shrink-0">Chord Progression Lane</span>
          <label className="te-label">Root</label>
          <select
            className="te-select !w-auto min-w-[72px]"
            value={progressionRootPc}
            onChange={(e) => setProgressionRootPc(Number(e.target.value))}
          >
            {NOTE_NAMES.map((n, idx) => (
              <option key={`prog-root-${n}`} value={idx}>
                {n}
              </option>
            ))}
          </select>
          <label className="te-label">Type</label>
          <select
            className="te-select !w-auto min-w-[92px]"
            value={progressionChordType}
            onChange={(e) => setProgressionChordType(e.target.value as ChordType)}
          >
            {CHORD_TYPE_OPTIONS.map((t) => (
              <option key={`prog-type-${t}`} value={t}>
                {t.toUpperCase()}
              </option>
            ))}
          </select>
          <label className="te-label">Bars</label>
          <input
            type="range"
            min={1}
            max={8}
            step={1}
            value={progressionBars}
            className="te-slider w-28"
            onChange={(e) => setProgressionBars(Number(e.target.value))}
          />
          <span className="te-value text-xs">{progressionBars}</span>
          <button type="button" className="te-btn" onClick={addProgressionStepAtCursor}>
            Add At Cursor
          </button>
          <button type="button" className="te-btn" onClick={removeSelectedProgressionStep} disabled={!selectedProgressionId}>
            Remove Selected
          </button>
          <button type="button" className="te-btn" onClick={clearProgression} disabled={progression.length === 0}>
            Clear Lane
          </button>
          <button type="button" className="te-btn" onClick={applyProgressionToCurrentTrack} disabled={progression.length === 0}>
            Apply To Current Track
          </button>
        </div>
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {progression.length === 0 && <span className="te-label text-xs">No chord steps yet. Add at cursor.</span>}
          {progression
            .slice()
            .sort((a, b) => a.startMs - b.startMs)
            .map((step) => (
              <button
                key={step.id}
                type="button"
                className={`te-btn shrink-0 ${selectedProgressionId === step.id ? "te-btn-rec" : ""}`}
                onClick={() => {
                  setSelectedProgressionId(step.id);
                  void seekTimeline(step.startMs);
                }}
              >
                {`${(step.startMs / 1000).toFixed(2)}s  ${NOTE_NAMES[step.rootPc]} ${step.chordType.toUpperCase()} x${Math.round(step.lengthMs / Math.max(1, (60000 / Math.max(40, beatLockBpm || 120)) * 4))}b`}
              </button>
            ))}
        </div>
      </div>

      <TimelineRuler
        durationMs={durationMs}
        cursorMs={timelineMs}
        bpm={beatLockBpm}
        onSeek={(ms) => {
          void seekTimeline(ms);
        }}
      />

      <div className="grid grid-cols-1 gap-2">
        <WaveLane
          lane="mp3"
          title="MP3 Backing"
          peaks={mp3Peaks.length > 0 ? mp3Peaks : Array.from({ length: 1600 }, () => 0)}
          durationMs={durationMs}
          cursorMs={timelineMs}
          selection={selection}
          markers={mp3Markers}
          overlays={[
            ...beatMarkers.slice(0, 256).map((timeMs) => ({ timeMs, label: "", kind: "beat" as const })),
            ...downbeatMarkers.slice(0, 128).map((timeMs) => ({ timeMs, label: "", kind: "bar" as const })),
            ...sectionOverlays,
            ...chordOverlays,
            ...progressionOverlays,
          ]}
          onSelect={(lane, range) => setSelection({ lane, ...range })}
          onSeek={(ms) => {
            void seekTimeline(ms);
          }}
          heightPx={132}
        />

        {tracks.map((track) => {
          const isArmed = recordArmedTrack === track.id;
          const isSelected = currentPart === track.id;
          const trackDb = trackMeterDb[track.id] ?? -60;
          const trackClip = Boolean(trackMeterClip[track.id]);
          const trackPeak = trackMeterPeak[track.id] ?? 0;
          const trackMeterPct = Math.max(levelToMeterPercent(trackMeterLevel[track.id] ?? 0), dbToMeterPercent(trackDb));
          const trackPeakPct = levelToMeterPercent(trackPeak);
          const panLabel = track.vocalPan < -0.05 ? `L${Math.round(Math.abs(track.vocalPan) * 100)}` : track.vocalPan > 0.05 ? `R${Math.round(track.vocalPan * 100)}` : "C";
          return (
            <div key={track.id} className={`rounded-xl border p-2 ${isSelected ? "border-amber-300 bg-zinc-800" : "border-zinc-700 bg-zinc-900/60"}`}>
              <div className="grid grid-cols-[260px_72px_minmax(0,1fr)] gap-2 items-stretch">
                <div className="glass-deep p-2 grid grid-rows-[auto_auto_auto_auto_1fr_auto] gap-2">
                  <div className="flex items-center justify-between">
                    <button type="button" className={`te-track-pill ${isSelected ? "te-track-pill-on" : ""}`} onClick={() => setCurrentPart(track.id)}>
                      {track.name}
                    </button>
                    <span className="te-label text-[10px]">{track.events.length} ev</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <div className="te-label text-[10px]">Activity</div>
                      <div className="w-full h-2 rounded bg-zinc-800 border border-zinc-700 overflow-hidden">
                        <div className="h-full bg-emerald-400 transition-all duration-75" style={{ width: `${Math.round((recordActivity[track.id] ?? 0) * 100)}%` }} />
                      </div>
                    </div>
                    <div>
                      <div className="te-label text-[10px]">Input</div>
                      <div className="w-full h-2 rounded bg-zinc-800 border border-zinc-700 overflow-hidden">
                        <div className="h-full bg-sky-400 transition-all duration-75" style={{ width: `${Math.round((vocalRecordLevel[track.id] ?? 0) * 100)}%` }} />
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    <button type="button" className={`te-btn ${isArmed ? "te-btn-rec" : ""}`} onClick={() => void (isArmed ? stopRecord() : armRecord(track.id))}>
                      {isArmed ? "Stop Rec" : "Arm"}
                    </button>
                    <button type="button" className="te-btn" onClick={() => void playTrack(track.id)}>
                      Play
                    </button>
                    <button
                      type="button"
                      className="te-btn"
                      onClick={() => void downloadTrackMp3(track.id)}
                      disabled={(track.events.length === 0 && !track.vocalBuffer) || exportingTrackId === track.id}
                    >
                      {exportingTrackId === track.id ? "Export..." : "Export"}
                    </button>
                    <button type="button" className="te-btn" onClick={() => clearTrack(track.id)}>
                      Clear
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    <button type="button" className={`te-btn ${track.vocalMuted ? "te-btn-rec" : ""}`} onClick={() => toggleTrackVocalMute(track.id)}>
                      {track.vocalMuted ? "Muted" : "Mute"}
                    </button>
                    <button
                      type="button"
                      className={`te-btn ${auditionTrack === track.id ? "te-btn-rec" : ""}`}
                      onClick={() => setAuditionTrack((prev) => (prev === track.id ? null : track.id))}
                    >
                      {auditionTrack === track.id ? "Solo On" : "Solo"}
                    </button>
                  </div>
                  <div className="grid grid-cols-[1fr_60px] gap-2 items-stretch">
                    <div className="flex flex-col gap-1">
                      <label className="te-label text-[10px]">
                        Pan {panLabel}
                        <input type="range" min={-1} max={1} step={0.01} value={track.vocalPan} className="te-slider w-full" onChange={(e) => setTrackVocalPan(track.id, Number(e.target.value))} />
                      </label>
                      <label className="te-label text-[10px]">Q
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.05}
                          value={trackFeel[track.id]?.quantize ?? 1}
                          className="te-slider w-full"
                          onChange={(e) => setTrackFeel((prev) => ({ ...prev, [track.id]: { ...(prev[track.id] ?? { quantize: 1, humanizeMs: 0, variation: 0.15 }), quantize: Number(e.target.value) } }))}
                        />
                      </label>
                      <div className="grid grid-cols-2 gap-1">
                        <label className="te-label text-[10px]">H
                          <input
                            type="range"
                            min={0}
                            max={40}
                            step={1}
                            value={trackFeel[track.id]?.humanizeMs ?? 0}
                            className="te-slider w-full"
                            onChange={(e) => setTrackFeel((prev) => ({ ...prev, [track.id]: { ...(prev[track.id] ?? { quantize: 1, humanizeMs: 0, variation: 0.15 }), humanizeMs: Number(e.target.value) } }))}
                          />
                        </label>
                        <label className="te-label text-[10px]">V
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.05}
                            value={trackFeel[track.id]?.variation ?? 0.15}
                            className="te-slider w-full"
                            onChange={(e) => setTrackFeel((prev) => ({ ...prev, [track.id]: { ...(prev[track.id] ?? { quantize: 1, humanizeMs: 0, variation: 0.15 }), variation: Number(e.target.value) } }))}
                          />
                        </label>
                      </div>
                    </div>
                    <div className="rounded border border-zinc-700 bg-zinc-900/60 p-1 flex flex-col items-center justify-between">
                      <span className="te-label text-[10px]">Fader</span>
                      <div className="h-28 w-8 flex items-center justify-center">
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.01}
                          value={track.vocalGain}
                          className="te-slider w-24 -rotate-90"
                          onChange={(e) => setTrackVocalGain(track.id, Number(e.target.value))}
                        />
                      </div>
                      <span className="te-value text-[10px]">{track.vocalGain.toFixed(2)}</span>
                    </div>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="te-label text-[10px]">Take {((lastVocalTakeSec[track.id] ?? 0)).toFixed(2)}s</span>
                    <span className="te-label text-[10px]">{track.vocalBuffer ? "Vocal OK" : "No vocal"}</span>
                  </div>
                </div>
                <div className="glass-deep px-2 py-1 flex flex-col items-center justify-between">
                  <span className="te-label text-[10px]">Meter</span>
                  <div className="relative h-28 w-4 rounded bg-zinc-800 border border-zinc-700 overflow-hidden">
                    <div
                      className={`absolute bottom-0 left-0 w-full transition-all duration-75 ${meterColorClass(trackDb, trackClip)}`}
                      style={{ height: `${trackMeterPct}%` }}
                    />
                    <div
                      className="absolute left-0 w-full h-[2px] bg-zinc-100/90"
                      style={{ bottom: `calc(${trackPeakPct}% - 1px)` }}
                    />
                  </div>
                  <span className="te-value text-[10px]">{trackDb.toFixed(1)} dB</span>
                  <span className={`te-btn ${trackClip ? "te-btn-rec" : ""}`}>Clip</span>
                  <button type="button" className="te-btn" onClick={() => resetTrackMeterIndicators(track.id)}>
                    Reset
                  </button>
                </div>
                <WaveLane
                  lane={`track-${track.id}`}
                  title={`${track.name} Waveform`}
                  peaks={trackPeaks[track.id] ?? Array.from({ length: 1600 }, () => 0)}
                  durationMs={durationMs}
                  cursorMs={timelineMs}
                  selection={selection}
                  markers={trackMarkers[track.id] ?? []}
                  overlays={[
                    ...downbeatMarkers.slice(0, 128).map((timeMs) => ({ timeMs, label: "", kind: "bar" as const })),
                    ...chordOverlays,
                    ...progressionOverlays,
                  ]}
                  onSelect={(lane, range) => setSelection({ lane, ...range })}
                  onSeek={(ms) => {
                    void seekTimeline(ms);
                  }}
                  heightPx={156}
                />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default TapeDeck;
