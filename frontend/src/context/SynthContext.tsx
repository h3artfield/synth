import React, { createContext, useContext, useState, useMemo, useCallback, useEffect, useRef } from "react";
import { useWebSocket } from "../hooks/useWebSocket";

// -----------------------------------------------------------------------------
// Types
// -----------------------------------------------------------------------------

interface VoiceState {
  active: boolean;
  note: number | null;
  pitch_hz: number | null;
}

interface SynthCtx {
  connect: () => void;
  ready: boolean;
  voices: VoiceState[];
  currentPart: number;
  setCurrentPart: (part: number) => void;
  sendNoteOn: (note: number, velocity?: number) => void;
  sendNoteOff: (note: number) => void;
  sendNoteOnToPart: (part: number, note: number, velocity?: number) => void;
  sendNoteOffToPart: (part: number, note: number) => void;
  scheduleNoteOnToPart: (part: number, note: number, whenSec: number, velocity?: number, sendRemote?: boolean) => void;
  scheduleNoteOffToPart: (part: number, note: number, whenSec: number, sendRemote?: boolean) => void;
  sendParam: (path: string, value: number | string) => void;
  setToneMacro: (name: "warmth" | "width" | "motion" | "grit", value: number) => void;
  vocoderEnabled: boolean;
  vocoderStatus: string;
  vocoderAmount: number;
  vocoderInputLevel: number;
  vocoderInputDb: number;
  vocoderInputClip: boolean;
  masterVolume: number;
  masterOutputLevel: number;
  masterOutputDb: number;
  masterOutputClip: boolean;
  resetClipIndicators: () => void;
  detectedNote: string;
  correctedNote: string;
  pitchOffsetCents: number;
  autoTuneKey: string;
  autoTuneMode: "scale" | "chromatic";
  retuneSpeedMs: number;
  autoTuneInputType: "low_male" | "alto_tenor";
  humanize: number;
  robotFxEnabled: boolean;
  trackingMode: "fast" | "active";
  hardTuneEnabled: boolean;
  lyricClarity: number;
  fxFormant: number;
  fxDrive: number;
  fxEcho: number;
  fxColor: number;
  keyLockEnabled: boolean;
  setAutoTuneKey: (keyName: string) => void;
  setAutoTuneMode: (mode: "scale" | "chromatic") => void;
  setRetuneSpeedMs: (value: number) => void;
  setAutoTuneInputType: (value: "low_male" | "alto_tenor") => void;
  setHumanize: (value: number) => void;
  setRobotFxEnabled: (enabled: boolean) => void;
  setTrackingMode: (mode: "fast" | "active") => void;
  setHardTuneEnabled: (enabled: boolean) => void;
  setLyricClarity: (value: number) => void;
  setFxFormant: (value: number) => void;
  setFxDrive: (value: number) => void;
  setFxEcho: (value: number) => void;
  setFxColor: (value: number) => void;
  randomizeVocalVibe: () => void;
  setKeyLockEnabled: (enabled: boolean) => void;
  applyRunawayPreset: () => void;
  talkboxEnabled: boolean;
  setTalkboxEnabled: (enabled: boolean) => void;
  vocoderInputDevices: Array<{ id: string; label: string }>;
  vocoderInputDeviceId: string;
  micInputTrim: number;
  setMicInputTrim: (value: number) => void;
  setVocoderInputDeviceId: (id: string) => void;
  refreshVocoderInputDevices: () => Promise<void>;
  setVocoderEnabled: (enabled: boolean) => Promise<void>;
  setVocoderAmount: (amount: number) => void;
  beatLockEnabled: boolean;
  setBeatLockEnabled: (enabled: boolean) => void;
  beatLockDivision: 4 | 8 | 16;
  setBeatLockDivision: (division: 4 | 8 | 16) => void;
  updateBeatLockClock: (playing: boolean, bpm: number, timelineMs: number, recording: boolean) => void;
  getBeatClock: () => { playing: boolean; bpm: number; timelineMs: number; audioSec: number; recording: boolean };
  subscribeNotes: (observer: NoteObserver) => () => void;
  getAudioContext: () => Promise<AudioContext | null>;
  getProcessedVocalRecordStream: () => Promise<MediaStream | null>;
}

const Ctx = createContext<SynthCtx | undefined>(undefined);
type NoteObserver = {
  onNoteOn?: (evt: { part: number; note: number; velocity: number }) => void;
  onNoteOff?: (evt: { part: number; note: number }) => void;
};

type LocalVoice = {
  oscillators: OscillatorNode[];
  sub: OscillatorNode;
  subGain: GainNode;
  fmMod?: OscillatorNode;
  fmModGain?: GainNode;
  mix: GainNode;
  preDrive: GainNode;
  shaper: WaveShaperNode;
  filter: BiquadFilterNode;
  vca: GainNode;
};

type VocoderVoice = {
  oscillators: OscillatorNode[];
  mix: GainNode;
};

type BeatLockEntry = {
  held: boolean;
  velocity: number;
  pulseTimer: number | null;
  active: boolean;
};

const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const AUTO_TUNE_KEYS = [
  "C major", "G major", "D major", "A major", "E major", "B major", "F# major",
  "F major", "Bb major", "Eb major", "Ab major", "Db major",
  "A minor", "E minor", "B minor", "F# minor", "C# minor", "G# minor", "D# minor",
  "D minor", "G minor", "C minor", "F minor", "Bb minor",
];

const midiToHz = (note: number) => 440 * Math.pow(2, (note - 69) / 12);

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const levelToDb = (v: number) => 20 * Math.log10(Math.max(1e-5, v));

const toOscType = (wave: string): OscillatorType => {
  if (wave === "sine") return "sine";
  if (wave === "triangle" || wave === "tri") return "triangle";
  if (wave === "square" || wave === "pulse") return "square";
  if (wave === "noise") return "sawtooth";
  return "sawtooth";
};

const makeDriveCurve = (amount: number) => {
  const n = 1024;
  const curve = new Float32Array(n);
  const k = 2 + amount * 48;
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = ((1 + k) * x) / (1 + k * Math.abs(x));
  }
  return curve;
};

const makeAbsCurve = () => {
  const n = 2048;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = Math.abs(x);
  }
  return curve;
};

const midiToNoteName = (midi: number) => {
  const m = Math.round(midi);
  const name = NOTE_NAMES[((m % 12) + 12) % 12];
  const oct = Math.floor(m / 12) - 1;
  return `${name}${oct}`;
};

const freqToMidi = (freq: number) => 69 + 12 * Math.log2(freq / 440);

const midiToFreq = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);

const autoCorrelatePitch = (buffer: Float32Array, sampleRate: number, minHz = 70, maxHz = 1200): number => {
  const n = buffer.length;
  let rms = 0;
  for (let i = 0; i < n; i++) rms += buffer[i] * buffer[i];
  rms = Math.sqrt(rms / n);
  if (rms < 0.01) return 0;
  let bestOffset = -1;
  let bestCorr = 0;
  const maxSamples = Math.floor(sampleRate / Math.max(1, minHz));
  const minSamples = Math.floor(sampleRate / Math.max(1, maxHz));
  for (let offset = minSamples; offset <= maxSamples; offset++) {
    let corr = 0;
    for (let i = 0; i < n - offset; i++) corr += buffer[i] * buffer[i + offset];
    if (corr > bestCorr) {
      bestCorr = corr;
      bestOffset = offset;
    }
  }
  return bestOffset > 0 ? sampleRate / bestOffset : 0;
};

const yinDetectPitch = (
  buffer: Float32Array,
  sampleRate: number,
  minHz = 70,
  maxHz = 1200,
  threshold = 0.14
): { freq: number; confidence: number } => {
  const size = buffer.length;
  const tauMin = Math.max(2, Math.floor(sampleRate / Math.max(1, maxHz)));
  const tauMax = Math.min(size - 2, Math.floor(sampleRate / Math.max(1, minHz)));
  if (tauMin >= tauMax) return { freq: 0, confidence: 0 };

  const diff = new Float32Array(tauMax + 1);
  for (let tau = tauMin; tau <= tauMax; tau++) {
    let sum = 0;
    for (let i = 0; i < size - tau; i++) {
      const d = buffer[i] - buffer[i + tau];
      sum += d * d;
    }
    diff[tau] = sum;
  }

  const cmnd = new Float32Array(tauMax + 1);
  cmnd[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    running += diff[tau];
    cmnd[tau] = running > 0 ? (diff[tau] * tau) / running : 1;
  }

  let bestTau = -1;
  for (let tau = tauMin; tau < tauMax; tau++) {
    if (cmnd[tau] < threshold && cmnd[tau] <= cmnd[tau + 1]) {
      bestTau = tau;
      break;
    }
  }
  if (bestTau < 0) {
    let minVal = Number.POSITIVE_INFINITY;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (cmnd[tau] < minVal) {
        minVal = cmnd[tau];
        bestTau = tau;
      }
    }
  }
  if (bestTau <= 0) return { freq: 0, confidence: 0 };

  const c = cmnd[Math.max(tauMin, bestTau - 1)] ?? cmnd[bestTau];
  const b = cmnd[bestTau];
  const a = cmnd[Math.min(tauMax, bestTau + 1)] ?? cmnd[bestTau];
  const denom = a + c - 2 * b;
  const betterTau = Math.abs(denom) > 1e-9 ? bestTau + (c - a) / (2 * denom) : bestTau;
  const freq = sampleRate / Math.max(1e-6, betterTau);
  const confidence = clamp(1 - b, 0, 1);
  if (!Number.isFinite(freq) || freq <= 0) return { freq: 0, confidence: 0 };
  return { freq, confidence };
};

const keyToScalePcs = (keyName: string): number[] => {
  const [root, modeRaw] = keyName.split(" ");
  const mode = modeRaw?.toLowerCase() === "minor" ? "minor" : "major";
  const rootMap: Record<string, number> = {
    C: 0, "C#": 1, Db: 1, D: 2, "D#": 3, Eb: 3, E: 4, F: 5, "F#": 6, Gb: 6, G: 7, "G#": 8, Ab: 8, A: 9, "A#": 10, Bb: 10, B: 11,
  };
  const tonic = rootMap[root] ?? 0;
  const intervals = mode === "minor" ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  return intervals.map((x) => (x + tonic) % 12);
};

const nearestScaleMidi = (midi: number, pcs: number[]) => {
  const m = Math.round(midi);
  let best = m;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let octDelta = -2; octDelta <= 2; octDelta++) {
    const oct = Math.floor(m / 12) + octDelta;
    pcs.forEach((pc) => {
      const cand = oct * 12 + pc;
      const dist = Math.abs(cand - m);
      if (dist < bestDist) {
        bestDist = dist;
        best = cand;
      }
    });
  }
  return best;
};

const nearestChromaticMidi = (midi: number) => Math.round(midi);

// -----------------------------------------------------------------------------
// Provider
// -----------------------------------------------------------------------------

export const SynthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { readyState, lastMessage, send, connect } = useWebSocket();
  const [voices, setVoices] = useState<VoiceState[]>(Array(16).fill({ active: false, note: null, pitch_hz: null }));
  const [currentPart, setCurrentPart] = useState(0);
  const [vocoderEnabled, setVocoderEnabledState] = useState(false);
  const [vocoderStatus, setVocoderStatus] = useState("off");
  const [vocoderAmount, setVocoderAmountState] = useState(0.72);
  const [vocoderInputLevel, setVocoderInputLevel] = useState(0);
  const [vocoderInputDb, setVocoderInputDb] = useState(-60);
  const [vocoderInputClip, setVocoderInputClip] = useState(false);
  const [masterVolume, setMasterVolume] = useState(0.9);
  const [masterOutputLevel, setMasterOutputLevel] = useState(0);
  const [masterOutputDb, setMasterOutputDb] = useState(-60);
  const [masterOutputClip, setMasterOutputClip] = useState(false);
  const [detectedNote, setDetectedNote] = useState("--");
  const [correctedNote, setCorrectedNote] = useState("--");
  const [pitchOffsetCents, setPitchOffsetCents] = useState(0);
  const [autoTuneKey, setAutoTuneKeyState] = useState("C minor");
  const [autoTuneMode, setAutoTuneModeState] = useState<"scale" | "chromatic">("scale");
  const [retuneSpeedMs, setRetuneSpeedMsState] = useState(8);
  const [autoTuneInputType, setAutoTuneInputTypeState] = useState<"low_male" | "alto_tenor">("alto_tenor");
  const [humanize, setHumanizeState] = useState(0.08);
  const [robotFxEnabled, setRobotFxEnabledState] = useState(true);
  const [trackingMode, setTrackingModeState] = useState<"fast" | "active">("active");
  const [hardTuneEnabled, setHardTuneEnabledState] = useState(false);
  const [lyricClarity, setLyricClarityState] = useState(0.62);
  const [fxFormant, setFxFormantState] = useState(0.5);
  const [fxDrive, setFxDriveState] = useState(0.45);
  const [fxEcho, setFxEchoState] = useState(0.35);
  const [fxColor, setFxColorState] = useState(0.55);
  const [keyLockEnabled, setKeyLockEnabledState] = useState(false);
  const [talkboxEnabled, setTalkboxEnabledState] = useState(true);
  const [beatLockEnabled, setBeatLockEnabledState] = useState(false);
  const [beatLockDivision, setBeatLockDivisionState] = useState<4 | 8 | 16>(8);
  const [vocoderInputDevices, setVocoderInputDevices] = useState<Array<{ id: string; label: string }>>([]);
  const [vocoderInputDeviceId, setVocoderInputDeviceId] = useState("");
  const [micInputTrim, setMicInputTrimState] = useState(0.65);
  const noteObserversRef = useRef<NoteObserver[]>([]);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const masterGainRef = useRef<GainNode | null>(null);
  const masterAnalyserRef = useRef<AnalyserNode | null>(null);
  const masterAnalyserDataRef = useRef<Float32Array | null>(null);
  const localVoicesRef = useRef<Map<string, LocalVoice>>(new Map());
  const vocoderVoicesRef = useRef<Map<string, VocoderVoice>>(new Map());
  const micStreamRef = useRef<MediaStream | null>(null);
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const vocoderCarrierBusRef = useRef<GainNode | null>(null);
  const vocoderVcaRef = useRef<GainNode | null>(null);
  const vocoderWetRef = useRef<GainNode | null>(null);
  const vocoderDryRef = useRef<GainNode | null>(null);
  const vocoderToneRef = useRef<BiquadFilterNode | null>(null);
  const talkboxFormantRef = useRef<BiquadFilterNode | null>(null);
  const talkboxCarrierBypassRef = useRef<GainNode | null>(null);
  const autoTuneOscRef = useRef<OscillatorNode | null>(null);
  const autoTuneGainRef = useRef<GainNode | null>(null);
  const autoTuneDriveRef = useRef<WaveShaperNode | null>(null);
  const autoTuneFilterRef = useRef<BiquadFilterNode | null>(null);
  const autoTuneDelayRef = useRef<DelayNode | null>(null);
  const autoTuneDelayFeedbackRef = useRef<GainNode | null>(null);
  const autoTuneDelayWetRef = useRef<GainNode | null>(null);
  const vocoderEnvGainRef = useRef<GainNode | null>(null);
  const vocoderGateBiasRef = useRef<ConstantSourceNode | null>(null);
  const vocoderMonitorRef = useRef<GainNode | null>(null);
  const vocoderSafetyRef = useRef<GainNode | null>(null);
  const vocoderBypassRef = useRef<GainNode | null>(null);
  const vocoderEmergencyRef = useRef<GainNode | null>(null);
  const micPreGainRef = useRef<GainNode | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const micAnalyserDataRef = useRef<Float32Array | null>(null);
  const vocoderHeldNotesRef = useRef(0);
  const heldNotesRef = useRef<Set<number>>(new Set());
  const currentPartRef = useRef(currentPart);
  const vocoderAmountRef = useRef(0.72);
  const autoTunePrevTargetHzRef = useRef(0);
  const detectedFreqRef = useRef(0);
  const vocoderClipHoldUntilRef = useRef(0);
  const masterClipHoldUntilRef = useRef(0);
  const beatClockRef = useRef({ playing: false, bpm: 120, timelineMs: 0, audioSec: 0, recording: false });
  const beatLockNotesRef = useRef<Map<number, BeatLockEntry>>(new Map());
  const vocalPrintBusRef = useRef<GainNode | null>(null);
  const vocalPrintLimiterRef = useRef<DynamicsCompressorNode | null>(null);
  const vocalPrintTrimRef = useRef<GainNode | null>(null);
  const vocalPrintDestRef = useRef<MediaStreamAudioDestinationNode | null>(null);
  const vocalPrintLinkedRef = useRef(false);
  const localParamsRef = useRef({
    engineMode: "analog" as "analog" | "fm" | "ep",
    waveforms: ["saw"] as string[],
    cutoff: 1000,
    resonance: 0.3,
    drive: 0.22,
    fmIndex: 0.45,
    fmRatio: 1.5,
    epTone: 0.55,
    epBark: 0.28,
    partVolumes: [0.8, 0.8, 0.8, 0.8],
    tone: {
      warmth: 0.5,
      width: 0.4,
      motion: 0.3,
      grit: 0.25,
    },
  });

  // handle inbound messages
  useEffect(() => {
    if (!lastMessage) return;
    const { type, data } = lastMessage;
    if (type === "state") {
      setVoices(data.voices);
    }
  }, [lastMessage]);

  useEffect(() => {
    currentPartRef.current = currentPart;
  }, [currentPart]);

  const initLocalAudio = useCallback(async () => {
    if (!audioCtxRef.current) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      const ctx = new Ctor();
      const master = ctx.createGain();
      master.gain.value = 0.9;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      analyser.smoothingTimeConstant = 0.55;
      master.connect(analyser);
      analyser.connect(ctx.destination);
      audioCtxRef.current = ctx;
      masterGainRef.current = master;
      masterAnalyserRef.current = analyser;
      masterAnalyserDataRef.current = new Float32Array(analyser.fftSize);
    }

    if (audioCtxRef.current?.state === "suspended") {
      await audioCtxRef.current.resume();
    }

    return audioCtxRef.current;
  }, []);

  const clearMicInputGraph = useCallback(() => {
    if (micSourceRef.current) {
      micSourceRef.current.disconnect();
      micSourceRef.current = null;
    }
    if (micPreGainRef.current) {
      micPreGainRef.current.disconnect();
      micPreGainRef.current = null;
    }
    if (micAnalyserRef.current) {
      micAnalyserRef.current.disconnect();
      micAnalyserRef.current = null;
    }
    micAnalyserDataRef.current = null;
  }, []);

  const ensureVocalPrintBus = useCallback(async (ctx?: AudioContext) => {
    const audio = ctx ?? (await initLocalAudio());
    if (!audio) return null;
    if (!vocalPrintBusRef.current) {
      vocalPrintBusRef.current = audio.createGain();
      vocalPrintBusRef.current.gain.value = 0.78;
    }
    if (!vocalPrintLimiterRef.current) {
      vocalPrintLimiterRef.current = audio.createDynamicsCompressor();
      vocalPrintLimiterRef.current.threshold.value = -18;
      vocalPrintLimiterRef.current.knee.value = 10;
      vocalPrintLimiterRef.current.ratio.value = 14;
      vocalPrintLimiterRef.current.attack.value = 0.001;
      vocalPrintLimiterRef.current.release.value = 0.12;
    }
    if (!vocalPrintTrimRef.current) {
      vocalPrintTrimRef.current = audio.createGain();
      vocalPrintTrimRef.current.gain.value = 0.85;
    }
    if (!vocalPrintDestRef.current) {
      vocalPrintDestRef.current = audio.createMediaStreamDestination();
      vocalPrintBusRef.current.connect(vocalPrintLimiterRef.current);
      vocalPrintLimiterRef.current.connect(vocalPrintTrimRef.current);
      vocalPrintTrimRef.current.connect(vocalPrintDestRef.current);
    }
    return vocalPrintBusRef.current;
  }, [initLocalAudio]);

  const refreshVocoderInputDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices
      .filter((d) => d.kind === "audioinput")
      .map((d) => ({
        id: d.deviceId,
        label: d.label?.trim() || `Input ${d.deviceId.slice(0, 6)}`,
      }));
    setVocoderInputDevices(inputs);
    if (!inputs.find((x) => x.id === vocoderInputDeviceId)) {
      setVocoderInputDeviceId(inputs[0]?.id ?? "");
    }
  }, [vocoderInputDeviceId]);

  const stopVocoderVoices = useCallback(() => {
    vocoderVoicesRef.current.forEach((voice) => {
      try {
        voice.mix.gain.setTargetAtTime(0.0001, audioCtxRef.current?.currentTime ?? 0, 0.03);
        voice.oscillators.forEach((osc) => osc.stop((audioCtxRef.current?.currentTime ?? 0) + 0.08));
      } catch {
        // no-op
      }
    });
    vocoderVoicesRef.current.clear();
    vocoderHeldNotesRef.current = 0;
    const ctx = audioCtxRef.current;
    if (ctx && vocoderMonitorRef.current) {
      vocoderMonitorRef.current.gain.setTargetAtTime(0.55, ctx.currentTime, 0.03);
    }
  }, []);

  const updateVocoderAmount = useCallback((amount: number) => {
    const v = clamp(amount, 0, 1);
    vocoderAmountRef.current = v;
    setVocoderAmountState(v);
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    if (vocoderEnvGainRef.current) {
      vocoderEnvGainRef.current.gain.setTargetAtTime(0.15 + v * 0.95, ctx.currentTime, 0.02);
    }
    if (vocoderWetRef.current) {
      // More aggressive keyed output for hard-tune feel.
      const baseWet = talkboxEnabled ? 0.75 : 0.55;
      vocoderWetRef.current.gain.setTargetAtTime(baseWet + v * 1.1, ctx.currentTime, 0.03);
    }
    if (vocoderDryRef.current) {
      // Keep a stable articulation bed regardless of hard-tune mode.
      const held = vocoderHeldNotesRef.current > 0;
      const dry = held
        ? 0.08 + lyricClarity * 0.14 + (1 - v) * 0.05
        : 0.28 + lyricClarity * 0.16 + (1 - v) * 0.14;
      vocoderDryRef.current.gain.setTargetAtTime(dry, ctx.currentTime, 0.03);
    }
    if (vocoderMonitorRef.current) {
      const held = vocoderHeldNotesRef.current > 0 ? 1 : 0;
      const base = 0.42 + lyricClarity * 0.12 + (1 - v) * 0.18;
      const keyed = 0.08 + lyricClarity * 0.1 + (1 - v) * 0.06;
      vocoderMonitorRef.current.gain.setTargetAtTime(held ? keyed : base, ctx.currentTime, 0.04);
    }
    if (vocoderSafetyRef.current) {
      const floor = 0.26 + lyricClarity * 0.14;
      vocoderSafetyRef.current.gain.setTargetAtTime(floor, ctx.currentTime, 0.03);
    }
    if (vocoderBypassRef.current) {
      const bypass = 0.24 + lyricClarity * 0.12;
      vocoderBypassRef.current.gain.setTargetAtTime(bypass, ctx.currentTime, 0.03);
    }
    if (vocoderEmergencyRef.current) {
      const emergency = 0.22 + lyricClarity * 0.1;
      vocoderEmergencyRef.current.gain.setTargetAtTime(emergency, ctx.currentTime, 0.03);
    }
    if (vocoderToneRef.current) {
      vocoderToneRef.current.frequency.setTargetAtTime(1100 + v * 3600, ctx.currentTime, 0.04);
      vocoderToneRef.current.Q.setTargetAtTime(2.8 + v * 8.2, ctx.currentTime, 0.04);
    }
    if (talkboxFormantRef.current) {
      talkboxFormantRef.current.frequency.setTargetAtTime(700 + v * 1700, ctx.currentTime, 0.04);
      talkboxFormantRef.current.Q.setTargetAtTime(1.1 + v * 4.2, ctx.currentTime, 0.04);
      talkboxFormantRef.current.gain.setTargetAtTime((talkboxEnabled ? 8 : 3) + v * 8, ctx.currentTime, 0.05);
    }
    if (talkboxCarrierBypassRef.current) {
      const held = vocoderHeldNotesRef.current > 0;
      const amt = held ? (talkboxEnabled ? 0.22 : 0.1) : 0.0;
      talkboxCarrierBypassRef.current.gain.setTargetAtTime(amt, ctx.currentTime, 0.04);
    }
    if (vocoderGateBiasRef.current) {
      const held = vocoderHeldNotesRef.current > 0;
      const bias = held ? 0.52 + v * 0.32 : 0;
      vocoderGateBiasRef.current.offset.setTargetAtTime(bias, ctx.currentTime, 0.03);
    }
  }, [hardTuneEnabled, lyricClarity, talkboxEnabled]);

  useEffect(() => {
    // Keep vocal monitor/dry paths stable when toggles change.
    updateVocoderAmount(vocoderAmountRef.current);
  }, [updateVocoderAmount]);

  const ensureVocoderGraph = useCallback(
    async (ctx: AudioContext) => {
      if (!masterGainRef.current) return false;
      if (!vocoderCarrierBusRef.current) {
        vocoderCarrierBusRef.current = ctx.createGain();
        vocoderCarrierBusRef.current.gain.value = 1;

        vocoderVcaRef.current = ctx.createGain();
        vocoderVcaRef.current.gain.value = 0;
        vocoderGateBiasRef.current = ctx.createConstantSource();
        vocoderGateBiasRef.current.offset.value = 0;
        vocoderGateBiasRef.current.connect(vocoderVcaRef.current.gain);
        vocoderGateBiasRef.current.start();

        vocoderToneRef.current = ctx.createBiquadFilter();
        vocoderToneRef.current.type = "bandpass";
        vocoderToneRef.current.frequency.value = 2200;
        vocoderToneRef.current.Q.value = 3.2;
        talkboxFormantRef.current = ctx.createBiquadFilter();
        talkboxFormantRef.current.type = "peaking";
        talkboxFormantRef.current.frequency.value = 1300;
        talkboxFormantRef.current.Q.value = 2.6;
        talkboxFormantRef.current.gain.value = 8;

        vocoderWetRef.current = ctx.createGain();
        vocoderDryRef.current = ctx.createGain();
        vocoderMonitorRef.current = ctx.createGain();
        vocoderSafetyRef.current = ctx.createGain();
        vocoderBypassRef.current = ctx.createGain();
        vocoderEmergencyRef.current = ctx.createGain();
        talkboxCarrierBypassRef.current = ctx.createGain();
        vocoderWetRef.current.gain.value = 1.1;
        vocoderDryRef.current.gain.value = 0.16;
        vocoderMonitorRef.current.gain.value = 0.28;
        vocoderSafetyRef.current.gain.value = 0.24;
        vocoderBypassRef.current.gain.value = 0.22;
        vocoderEmergencyRef.current.gain.value = 0.2;
        talkboxCarrierBypassRef.current.gain.value = 0;

        vocoderCarrierBusRef.current.connect(vocoderVcaRef.current);
        vocoderVcaRef.current.connect(vocoderToneRef.current);
        vocoderToneRef.current.connect(talkboxFormantRef.current);
        talkboxFormantRef.current.connect(vocoderWetRef.current);
        vocoderCarrierBusRef.current.connect(talkboxCarrierBypassRef.current);
        talkboxCarrierBypassRef.current.connect(vocoderWetRef.current);
        vocoderWetRef.current.connect(masterGainRef.current);

        // Auto-tune "sans amp" voiced synth layer.
        autoTuneOscRef.current = ctx.createOscillator();
        autoTuneOscRef.current.type = "triangle";
        autoTuneOscRef.current.frequency.value = 220;
        autoTuneDriveRef.current = ctx.createWaveShaper();
        autoTuneDriveRef.current.curve = makeDriveCurve(0.45);
        autoTuneDriveRef.current.oversample = "4x";
        autoTuneFilterRef.current = ctx.createBiquadFilter();
        autoTuneFilterRef.current.type = "lowpass";
        autoTuneFilterRef.current.frequency.value = 1900;
        autoTuneFilterRef.current.Q.value = 0.9;
        autoTuneGainRef.current = ctx.createGain();
        autoTuneGainRef.current.gain.value = 0.0001;
        autoTuneDelayRef.current = ctx.createDelay(0.8);
        autoTuneDelayRef.current.delayTime.value = 0.24;
        autoTuneDelayFeedbackRef.current = ctx.createGain();
        autoTuneDelayFeedbackRef.current.gain.value = 0.28;
        autoTuneDelayWetRef.current = ctx.createGain();
        autoTuneDelayWetRef.current.gain.value = 0.18;
        autoTuneOscRef.current.connect(autoTuneDriveRef.current);
        autoTuneDriveRef.current.connect(autoTuneFilterRef.current);
        autoTuneFilterRef.current.connect(autoTuneGainRef.current);
        autoTuneGainRef.current.connect(masterGainRef.current);
        autoTuneGainRef.current.connect(autoTuneDelayRef.current);
        autoTuneDelayRef.current.connect(autoTuneDelayFeedbackRef.current);
        autoTuneDelayFeedbackRef.current.connect(autoTuneDelayRef.current);
        autoTuneDelayRef.current.connect(autoTuneDelayWetRef.current);
        autoTuneDelayWetRef.current.connect(masterGainRef.current);
        autoTuneOscRef.current.start();
      }

      if (micSourceRef.current || !micStreamRef.current) {
        updateVocoderAmount(vocoderAmountRef.current);
        return true;
      }

      const stream = micStreamRef.current;
      micSourceRef.current = ctx.createMediaStreamSource(stream);

      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 130;
      hp.Q.value = 0.8;

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -28;
      comp.knee.value = 18;
      comp.ratio.value = 6;
      comp.attack.value = 0.003;
      comp.release.value = 0.14;

      const envInput = ctx.createGain();
      envInput.gain.value = 1;

      const rect = ctx.createWaveShaper();
      rect.curve = makeAbsCurve();
      rect.oversample = "4x";

      const envLP = ctx.createBiquadFilter();
      envLP.type = "lowpass";
      envLP.frequency.value = 42;
      envLP.Q.value = 0.6;

      const envGain = ctx.createGain();
      // Strong envelope so articulation actually opens the keyed path.
      envGain.gain.value = 10.0;
      vocoderEnvGainRef.current = envGain;

      hp.connect(comp);
      comp.connect(envInput);
      envInput.connect(rect);
      rect.connect(envLP);
      envLP.connect(envGain);
      if (vocoderVcaRef.current) {
        envGain.connect(vocoderVcaRef.current.gain);
      }

      if (vocoderDryRef.current) {
        comp.connect(vocoderDryRef.current);
        vocoderDryRef.current.connect(masterGainRef.current);
      }
      if (vocoderMonitorRef.current) {
        hp.connect(vocoderMonitorRef.current);
        vocoderMonitorRef.current.connect(masterGainRef.current);
      }
      if (vocoderSafetyRef.current) {
        comp.connect(vocoderSafetyRef.current);
        vocoderSafetyRef.current.connect(masterGainRef.current);
      }
      micPreGainRef.current = ctx.createGain();
      micPreGainRef.current.gain.value = clamp(micInputTrim, 0.15, 2);
      if (vocoderBypassRef.current) {
        micPreGainRef.current.connect(vocoderBypassRef.current);
        vocoderBypassRef.current.connect(masterGainRef.current);
      }
      micAnalyserRef.current = ctx.createAnalyser();
      micAnalyserRef.current.fftSize = 512;
      micAnalyserRef.current.smoothingTimeConstant = 0.7;
      micAnalyserDataRef.current = new Float32Array(micAnalyserRef.current.fftSize);

      micSourceRef.current.connect(micPreGainRef.current);
      if (vocoderEmergencyRef.current) {
        micSourceRef.current.connect(vocoderEmergencyRef.current);
        vocoderEmergencyRef.current.connect(masterGainRef.current);
      }
      micPreGainRef.current.connect(hp);
      micPreGainRef.current.connect(micAnalyserRef.current);

      if (!vocalPrintLinkedRef.current) {
        const printBus = await ensureVocalPrintBus(ctx);
        if (printBus) {
          if (vocoderWetRef.current) vocoderWetRef.current.connect(printBus);
          if (vocoderDryRef.current) vocoderDryRef.current.connect(printBus);
          if (vocoderMonitorRef.current) vocoderMonitorRef.current.connect(printBus);
          if (autoTuneGainRef.current) autoTuneGainRef.current.connect(printBus);
          if (autoTuneDelayWetRef.current) autoTuneDelayWetRef.current.connect(printBus);
          vocalPrintLinkedRef.current = true;
        }
      }

      updateVocoderAmount(vocoderAmountRef.current);
      return true;
    },
    [ensureVocalPrintBus, micInputTrim, updateVocoderAmount]
  );

  const getProcessedVocalRecordStream = useCallback(async () => {
    if (!vocoderEnabled) return null;
    if (!vocalPrintLinkedRef.current || !vocalPrintDestRef.current) return null;
    const track = vocalPrintDestRef.current.stream.getAudioTracks()[0];
    return track ? vocalPrintDestRef.current.stream : null;
  }, [vocoderEnabled]);

  const startVocoderCarrier = useCallback(
    async (part: number, note: number, velocity: number, whenSec?: number) => {
      if (!vocoderEnabled) return;
      const ctx = await initLocalAudio();
      if (!ctx || !vocoderCarrierBusRef.current) return;
      const key = `${part}:${note}`;
      if (vocoderVoicesRef.current.has(key)) return;
      const now = whenSec ?? ctx.currentTime;
      const hz = midiToHz(note);
      const selected = localParamsRef.current.waveforms.length > 0 ? localParamsRef.current.waveforms : ["saw"];
      const oscillators = selected.slice(0, 3).map(() => ctx.createOscillator());
      const mix = ctx.createGain();
      mix.gain.setValueAtTime(clamp(velocity, 0.05, 1) * 0.65, now);
      oscillators.forEach((osc, idx) => {
        osc.type = toOscType(selected[idx] ?? "saw");
        osc.frequency.setValueAtTime(hz, now);
        osc.detune.setValueAtTime((idx - (oscillators.length - 1) / 2) * 8, now);
        osc.connect(mix);
        osc.start(now);
      });
      mix.connect(vocoderCarrierBusRef.current);
      vocoderVoicesRef.current.set(key, { oscillators, mix });
      vocoderHeldNotesRef.current += 1;
      updateVocoderAmount(vocoderAmountRef.current);
    },
    [initLocalAudio, updateVocoderAmount, vocoderEnabled]
  );

  const stopVocoderCarrier = useCallback(
    async (part: number, note: number, whenSec?: number) => {
      const ctx = await initLocalAudio();
      if (!ctx) return;
      const key = `${part}:${note}`;
      const voice = vocoderVoicesRef.current.get(key);
      if (!voice) return;
      const now = whenSec ?? ctx.currentTime;
      voice.mix.gain.cancelScheduledValues(now);
      voice.mix.gain.setValueAtTime(Math.max(voice.mix.gain.value, 0.001), now);
      voice.mix.gain.exponentialRampToValueAtTime(0.0001, now + 0.08);
      try {
        voice.oscillators.forEach((osc) => osc.stop(now + 0.1));
      } catch {
        // no-op
      }
      vocoderVoicesRef.current.delete(key);
      vocoderHeldNotesRef.current = Math.max(0, vocoderHeldNotesRef.current - 1);
      updateVocoderAmount(vocoderAmountRef.current);
    },
    [initLocalAudio, updateVocoderAmount]
  );

  const setVocoderEnabled = useCallback(
    async (enabled: boolean) => {
      if (!enabled) {
        setVocoderEnabledState(false);
        setVocoderStatus("off");
        stopVocoderVoices();
        if (micStreamRef.current) {
          micStreamRef.current.getTracks().forEach((t) => t.stop());
          micStreamRef.current = null;
        }
        clearMicInputGraph();
        return;
      }
      try {
        const ctx = await initLocalAudio();
        if (!ctx) {
          setVocoderStatus("audio-unavailable");
          return;
        }
        if (!navigator.mediaDevices?.getUserMedia) {
          setVocoderStatus("mic-api-unavailable");
          return;
        }
        await refreshVocoderInputDevices();
        const requestedDeviceId = vocoderInputDeviceId;
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            ...(requestedDeviceId ? { deviceId: { exact: requestedDeviceId } } : {}),
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
        });
        if (micStreamRef.current) {
          micStreamRef.current.getTracks().forEach((t) => t.stop());
        }
        micStreamRef.current = stream;
        clearMicInputGraph();
        const ok = await ensureVocoderGraph(ctx);
        if (!ok) {
          setVocoderStatus("vocoder-init-failed");
          return;
        }
        setVocoderEnabledState(true);
        await refreshVocoderInputDevices();
        const track = stream.getAudioTracks()[0];
        const label = track?.label || "microphone";
        const settings = track?.getSettings();
        if (settings?.deviceId && settings.deviceId !== vocoderInputDeviceId) {
          setVocoderInputDeviceId(settings.deviceId);
        }
        setVocoderStatus(`ready (${label})`);
      } catch (err) {
        console.error("[vocoder] enable failed", err);
        setVocoderEnabledState(false);
        setVocoderStatus("mic-open-failed");
      }
    },
    [clearMicInputGraph, ensureVocoderGraph, initLocalAudio, refreshVocoderInputDevices, stopVocoderVoices, vocoderInputDeviceId]
  );

  const startLocalNote = useCallback(
    async (part: number, note: number, velocity: number, whenSec?: number) => {
      const ctx = await initLocalAudio();
      if (!ctx || !masterGainRef.current) return;

      const key = `${part}:${note}`;
      const existing = localVoicesRef.current.get(key);
      if (existing) {
        try {
          existing.oscillators.forEach((osc) => osc.stop());
          existing.sub.stop();
          existing.fmMod?.stop();
        } catch {
          // ignore stale node stop attempts
        }
        localVoicesRef.current.delete(key);
      }

      const now = whenSec ?? ctx.currentTime;
      const hz = midiToHz(note);
      const params = localParamsRef.current;
      const partVol = params.partVolumes[part] ?? 0.8;

      const selected = params.waveforms.length > 0 ? params.waveforms : ["saw"];
      const engineMode = params.engineMode ?? "analog";
      const activeWaves =
        engineMode === "fm"
          ? (["sine"] as string[])
          : engineMode === "ep"
            ? (["triangle", "sine"] as string[])
            : selected;
      const oscillators = activeWaves.map(() => ctx.createOscillator());
      const sub = ctx.createOscillator();
      const subGain = ctx.createGain();
      const mix = ctx.createGain();
      const preDrive = ctx.createGain();
      const shaper = ctx.createWaveShaper();
      const filter = ctx.createBiquadFilter();
      const vca = ctx.createGain();
      let fmMod: OscillatorNode | undefined;
      let fmModGain: GainNode | undefined;

      const widthCents = clamp(params.tone.width, 0, 1) * 22;
      const motion = clamp(params.tone.motion, 0, 1);
      const grit = clamp(params.tone.grit, 0, 1);
      const warmth = clamp(params.tone.warmth, 0, 1);

      oscillators.forEach((osc, idx) => {
        const wave = activeWaves[idx] ?? "saw";
        osc.type = toOscType(wave);
        osc.frequency.setValueAtTime(hz, now);
        osc.detune.setValueAtTime((idx - (activeWaves.length - 1) / 2) * widthCents, now);
      });
      sub.type = "sine";
      sub.frequency.setValueAtTime(hz * 0.5, now);

      if (engineMode === "fm") {
        // True FM voice: carrier pitch is modulated by a dedicated sine modulator.
        fmMod = ctx.createOscillator();
        fmMod.type = "sine";
        fmMod.frequency.setValueAtTime(hz * clamp(params.fmRatio, 0.5, 8), now);
        fmModGain = ctx.createGain();
        fmModGain.gain.setValueAtTime(hz * clamp(params.fmIndex, 0, 1) * 4.2, now);
        fmMod.connect(fmModGain);
        fmModGain.connect(oscillators[0].frequency);

        mix.gain.setValueAtTime(0.7, now);
        subGain.gain.setValueAtTime(0.05, now);
        preDrive.gain.setValueAtTime(1 + clamp(params.drive * 0.35 + grit * 0.12, 0, 0.6) * 2.2, now);
        shaper.curve = makeDriveCurve(clamp(params.drive * 0.35 + params.fmIndex * 0.2, 0, 1));
        shaper.oversample = "2x";
        filter.type = "bandpass";
        filter.frequency.setValueAtTime(clamp(500 + params.fmRatio * 1450, 180, 6200), now);
        filter.Q.setValueAtTime(clamp(3 + params.fmIndex * 10, 0.3, 18), now);
        if (motion > 0.01) {
          filter.frequency.linearRampToValueAtTime(clamp(900 + params.fmRatio * 1700 + 300 * motion, 180, 9000), now + 0.14);
        }
        const amp = clamp(velocity, 0, 1) * partVol * 0.28;
        vca.gain.setValueAtTime(0.0001, now);
        vca.gain.exponentialRampToValueAtTime(Math.max(0.001, amp), now + 0.012);
      } else if (engineMode === "ep") {
        // Electric piano profile: cleaner body + bark transient + shorter sustain.
        mix.gain.setValueAtTime(0.62 + Math.min(0.18, activeWaves.length * 0.05), now);
        subGain.gain.setValueAtTime(0.12, now);
        preDrive.gain.setValueAtTime(1 + clamp(params.epBark, 0, 1) * 1.4, now);
        shaper.curve = makeDriveCurve(clamp(params.epBark * 0.45 + params.drive * 0.18, 0, 1));
        shaper.oversample = "2x";
        filter.type = "bandpass";
        filter.frequency.setValueAtTime(clamp(450 + params.epTone * 2900 - warmth * 350, 180, 5600), now);
        filter.Q.setValueAtTime(clamp(0.8 + params.epBark * 5.2, 0.1, 12), now);
        if (motion > 0.01) {
          filter.frequency.linearRampToValueAtTime(clamp(700 + params.epTone * 3600 + 260 * motion, 220, 9000), now + 0.1);
        }
        const amp = clamp(velocity, 0, 1) * partVol * 0.31;
        vca.gain.setValueAtTime(0.0001, now);
        vca.gain.exponentialRampToValueAtTime(Math.max(0.001, amp), now + 0.008);
        vca.gain.exponentialRampToValueAtTime(Math.max(0.0008, amp * (0.56 + params.epTone * 0.18)), now + 0.16);
      } else {
        mix.gain.setValueAtTime(0.55 + Math.min(0.25, activeWaves.length * 0.08), now);
        subGain.gain.setValueAtTime(0.45, now);
        preDrive.gain.setValueAtTime(1 + (params.drive + grit * 0.4) * 3.5, now);
        shaper.curve = makeDriveCurve(clamp(params.drive + grit * 0.45, 0, 1));
        shaper.oversample = "2x";
        filter.type = "lowpass";
        const warmthCut = 1200 * warmth;
        filter.frequency.setValueAtTime(clamp(params.cutoff - warmthCut, 40, 16000), now);
        filter.Q.setValueAtTime(clamp(params.resonance * (12 + warmth * 8), 0.1, 18), now);
        if (motion > 0.01) {
          filter.frequency.linearRampToValueAtTime(clamp(params.cutoff + 500 * motion, 40, 16000), now + 0.18);
        }
        const amp = clamp(velocity, 0, 1) * partVol * 0.35;
        vca.gain.setValueAtTime(0.0001, now);
        vca.gain.exponentialRampToValueAtTime(Math.max(0.001, amp), now + 0.02);
      }

      oscillators.forEach((osc) => osc.connect(mix));
      sub.connect(subGain);
      subGain.connect(mix);
      mix.connect(preDrive);
      preDrive.connect(shaper);
      shaper.connect(filter);
      filter.connect(vca);
      vca.connect(masterGainRef.current);

      oscillators.forEach((osc) => osc.start(now));
      sub.start(now);
      fmMod?.start(now);

      localVoicesRef.current.set(key, { oscillators, sub, subGain, fmMod, fmModGain, mix, preDrive, shaper, filter, vca });
    },
    [initLocalAudio]
  );

  const stopLocalNote = useCallback(async (part: number, note: number, whenSec?: number) => {
    const ctx = await initLocalAudio();
    if (!ctx) return;
    const key = `${part}:${note}`;
    const voice = localVoicesRef.current.get(key);
    if (!voice) return;
    const now = whenSec ?? ctx.currentTime;
    voice.vca.gain.cancelScheduledValues(now);
    voice.vca.gain.setValueAtTime(Math.max(voice.vca.gain.value, 0.001), now);
    voice.vca.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
    try {
      voice.oscillators.forEach((osc) => osc.stop(now + 0.18));
      voice.sub.stop(now + 0.18);
      voice.fmMod?.stop(now + 0.18);
    } catch {
      // no-op
    }
    localVoicesRef.current.delete(key);
  }, [initLocalAudio]);

  // helpers -----------------------------------------------------------
  const sendNoteOnToPart = useCallback(
    (part: number, note: number, velocity: number = 1) => {
      send({ type: "note_on", data: { part, note, velocity, channel: part } });
      void startLocalNote(part, note, velocity);
      void startVocoderCarrier(part, note, velocity);
      heldNotesRef.current.add(note);
      noteObserversRef.current.forEach((obs) => obs.onNoteOn?.({ part, note, velocity }));
    },
    [send, startLocalNote, startVocoderCarrier]
  );

  const sendNoteOffToPart = useCallback(
    (part: number, note: number) => {
      send({ type: "note_off", data: { part, note, channel: part } });
      void stopLocalNote(part, note);
      void stopVocoderCarrier(part, note);
      heldNotesRef.current.delete(note);
      noteObserversRef.current.forEach((obs) => obs.onNoteOff?.({ part, note }));
    },
    [send, stopLocalNote, stopVocoderCarrier]
  );

  const scheduleRemoteMessage = useCallback(
    async (payload: { type: string; data: Record<string, unknown> }, whenSec: number) => {
      const ctx = await initLocalAudio();
      if (!ctx) {
        send(payload);
        return;
      }
      const delay = Math.max(0, (whenSec - ctx.currentTime) * 1000);
      window.setTimeout(() => send(payload), delay);
    },
    [initLocalAudio, send]
  );

  const scheduleObserverDispatch = useCallback((whenSec: number, fn: () => void) => {
    const ctx = audioCtxRef.current;
    if (!ctx || !Number.isFinite(whenSec)) {
      fn();
      return;
    }
    const delayMs = Math.max(0, (whenSec - ctx.currentTime) * 1000);
    if (delayMs <= 2) {
      fn();
      return;
    }
    window.setTimeout(fn, delayMs);
  }, []);

  const scheduleNoteOnToPart = useCallback(
    (part: number, note: number, whenSec: number, velocity: number = 1, sendRemote = false) => {
      void startLocalNote(part, note, velocity, whenSec);
      void startVocoderCarrier(part, note, velocity, whenSec);
      heldNotesRef.current.add(note);
      if (sendRemote) {
        void scheduleRemoteMessage({ type: "note_on", data: { part, note, velocity, channel: part } }, whenSec);
      }
      scheduleObserverDispatch(whenSec, () => {
        noteObserversRef.current.forEach((obs) => obs.onNoteOn?.({ part, note, velocity }));
      });
    },
    [scheduleObserverDispatch, scheduleRemoteMessage, startLocalNote, startVocoderCarrier]
  );

  const scheduleNoteOffToPart = useCallback(
    (part: number, note: number, whenSec: number, sendRemote = false) => {
      void stopLocalNote(part, note, whenSec);
      void stopVocoderCarrier(part, note, whenSec);
      heldNotesRef.current.delete(note);
      if (sendRemote) {
        void scheduleRemoteMessage({ type: "note_off", data: { part, note, channel: part } }, whenSec);
      }
      scheduleObserverDispatch(whenSec, () => {
        noteObserversRef.current.forEach((obs) => obs.onNoteOff?.({ part, note }));
      });
    },
    [scheduleObserverDispatch, scheduleRemoteMessage, stopLocalNote, stopVocoderCarrier]
  );

  const stopBeatLockNote = useCallback(
    (note: number, forceOff: boolean) => {
      const entry = beatLockNotesRef.current.get(note);
      if (!entry) return;
      if (entry.pulseTimer !== null) window.clearTimeout(entry.pulseTimer);
      if (forceOff && entry.active) {
        sendNoteOffToPart(currentPartRef.current, note);
      }
      beatLockNotesRef.current.delete(note);
    },
    [sendNoteOffToPart]
  );

  const scheduleBeatLockedStart = useCallback(
    (note: number) => {
      const entry = beatLockNotesRef.current.get(note);
      if (!entry || !entry.held) return;
      const ctx = audioCtxRef.current;
      const { playing, bpm, timelineMs, audioSec } = beatClockRef.current;
      const stepMs = (60000 / Math.max(40, bpm)) * (4 / beatLockDivision);
      if (!playing || !ctx) {
        sendNoteOnToPart(currentPartRef.current, note, entry.velocity);
        entry.active = true;
        return;
      }
      const nowTimelineMs = Math.max(0, timelineMs + (ctx.currentTime - audioSec) * 1000);
      let nextTimelineMs = Math.ceil(nowTimelineMs / Math.max(1, stepMs)) * stepMs;
      if (nextTimelineMs - nowTimelineMs < 6) nextTimelineMs += stepMs;
      const waitMs = Math.max(0, nextTimelineMs - nowTimelineMs);
      entry.pulseTimer = window.setTimeout(() => {
        const live = beatLockNotesRef.current.get(note);
        if (!live || !live.held) return;
        sendNoteOnToPart(currentPartRef.current, note, live.velocity);
        live.active = true;
      }, waitMs);
    },
    [beatLockDivision, sendNoteOnToPart]
  );

  const sendNoteOn = useCallback(
    (note: number, velocity: number = 1) => {
      if (beatLockEnabled && beatClockRef.current.playing && !beatClockRef.current.recording) {
        if (beatLockNotesRef.current.has(note)) return;
        beatLockNotesRef.current.set(note, {
          held: true,
          velocity: clamp(velocity, 0.01, 1),
          pulseTimer: null,
          active: false,
        });
        scheduleBeatLockedStart(note);
        return;
      }
      sendNoteOnToPart(currentPart, note, velocity);
    },
    [beatLockEnabled, currentPart, scheduleBeatLockedStart, sendNoteOnToPart]
  );

  const sendNoteOff = useCallback(
    (note: number) => {
      if (beatLockEnabled) {
        const entry = beatLockNotesRef.current.get(note);
        if (entry) {
          entry.held = false;
          stopBeatLockNote(note, true);
          return;
        }
      }
      sendNoteOffToPart(currentPart, note);
    },
    [beatLockEnabled, currentPart, sendNoteOffToPart, stopBeatLockNote]
  );

  const sendParam = useCallback((path: string, value: number | string) => {
    if (path === "osc1.waveform" || path === "waveform") {
      const raw = String(value)
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
      localParamsRef.current.waveforms = raw.length > 0 ? raw : ["saw"];
    } else if (path === "engine.mode") {
      const mode = String(value);
      localParamsRef.current.engineMode = mode === "fm" || mode === "ep" ? mode : "analog";
    } else if (path === "engine.fm_index") {
      localParamsRef.current.fmIndex = clamp(Number(value), 0, 1);
    } else if (path === "engine.fm_ratio") {
      localParamsRef.current.fmRatio = clamp(Number(value), 0.5, 8);
    } else if (path === "engine.ep_tone") {
      localParamsRef.current.epTone = clamp(Number(value), 0, 1);
    } else if (path === "engine.ep_bark") {
      localParamsRef.current.epBark = clamp(Number(value), 0, 1);
    } else if (path === "filterA.cutoff" || path === "cutoff") {
      localParamsRef.current.cutoff = Number(value);
      const ctx = audioCtxRef.current;
      if (ctx) {
        localVoicesRef.current.forEach((v) => {
          v.filter.frequency.setTargetAtTime(clamp(Number(value), 40, 16000), ctx.currentTime, 0.02);
        });
      }
    } else if (path === "filterA.resonance" || path === "resonance") {
      localParamsRef.current.resonance = Number(value);
      const ctx = audioCtxRef.current;
      if (ctx) {
        localVoicesRef.current.forEach((v) => {
          v.filter.Q.setTargetAtTime(clamp(Number(value) * 18, 0.1, 18), ctx.currentTime, 0.03);
        });
      }
    } else if (path === "filterA.drive" || path === "drive") {
      localParamsRef.current.drive = Number(value);
      localVoicesRef.current.forEach((v) => {
        v.preDrive.gain.value = 1 + Number(value) * 3.5;
        v.shaper.curve = makeDriveCurve(Number(value));
      });
    } else if (path === "master.volume") {
      setMasterVolume(clamp(Number(value), 0, 1.5));
      const ctx = audioCtxRef.current;
      if (ctx && masterGainRef.current) {
        masterGainRef.current.gain.setTargetAtTime(clamp(Number(value), 0, 1.5), ctx.currentTime, 0.03);
      }
    } else if (path === "volume") {
      localParamsRef.current.partVolumes[currentPart] = Number(value);
    }

    fetch("http://localhost:8000/param_change", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, value, part: currentPart }),
    }).catch((err) => {
      console.error("[param_change] failed", err);
    });
  }, [currentPart]);

  const setToneMacro = useCallback((name: "warmth" | "width" | "motion" | "grit", value: number) => {
    const v = clamp(value, 0, 1);
    localParamsRef.current.tone[name] = v;
    fetch("http://localhost:8000/param_change", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: `tone.${name}`, value: v, part: currentPart }),
    }).catch((err) => {
      console.error("[tone_macro] failed", err);
    });
  }, [currentPart]);

  const setVocoderAmount = useCallback((amount: number) => {
    updateVocoderAmount(amount);
  }, [updateVocoderAmount]);

  const setMicInputTrim = useCallback((value: number) => {
    const next = clamp(value, 0.15, 2);
    setMicInputTrimState(next);
    const ctx = audioCtxRef.current;
    if (ctx && micPreGainRef.current) {
      micPreGainRef.current.gain.setTargetAtTime(next, ctx.currentTime, 0.03);
    }
  }, []);

  const setBeatLockEnabled = useCallback((enabled: boolean) => {
    setBeatLockEnabledState(enabled);
  }, []);

  const setBeatLockDivision = useCallback((division: 4 | 8 | 16) => {
    setBeatLockDivisionState(division);
  }, []);

  const updateBeatLockClock = useCallback((playing: boolean, bpm: number, timelineMs: number, recording: boolean) => {
    const ctx = audioCtxRef.current;
    beatClockRef.current = {
      playing,
      bpm: Number.isFinite(bpm) && bpm > 0 ? bpm : 120,
      timelineMs: Math.max(0, timelineMs),
      audioSec: ctx?.currentTime ?? 0,
      recording,
    };
    if (!playing) {
      beatLockNotesRef.current.forEach((_entry, note) => stopBeatLockNote(note, true));
    }
  }, [stopBeatLockNote]);

  const getBeatClock = useCallback(() => ({ ...beatClockRef.current }), []);

  const setTalkboxEnabled = useCallback((enabled: boolean) => {
    setTalkboxEnabledState(enabled);
    updateVocoderAmount(vocoderAmountRef.current);
  }, [updateVocoderAmount]);

  const setAutoTuneKey = useCallback((keyName: string) => {
    if (!AUTO_TUNE_KEYS.includes(keyName)) return;
    setAutoTuneKeyState(keyName);
  }, []);

  const setAutoTuneMode = useCallback((mode: "scale" | "chromatic") => {
    setAutoTuneModeState(mode);
  }, []);

  const setRetuneSpeedMs = useCallback((value: number) => {
    setRetuneSpeedMsState(clamp(value, 0, 120));
  }, []);

  const setAutoTuneInputType = useCallback((value: "low_male" | "alto_tenor") => {
    setAutoTuneInputTypeState(value);
  }, []);

  const setHumanize = useCallback((value: number) => {
    setHumanizeState(clamp(value, 0, 1));
  }, []);

  const setRobotFxEnabled = useCallback((enabled: boolean) => {
    setRobotFxEnabledState(enabled);
  }, []);

  const setTrackingMode = useCallback((mode: "fast" | "active") => {
    setTrackingModeState(mode);
  }, []);

  const setHardTuneEnabled = useCallback((enabled: boolean) => {
    // Safety lock: keep the internal hard-tune branch disabled.
    // We still apply the hard-tune sounding profile when requested.
    setHardTuneEnabledState(false);
    if (enabled) {
      setHumanizeState(0);
      setRetuneSpeedMsState(2);
      setTrackingModeState("fast");
      setKeyLockEnabledState(true);
      setAutoTuneModeState("scale");
      setRobotFxEnabledState(true);
      updateVocoderAmount(Math.max(0.88, vocoderAmountRef.current));
    }
    updateVocoderAmount(vocoderAmountRef.current);
  }, [updateVocoderAmount]);

  const setLyricClarity = useCallback((value: number) => {
    setLyricClarityState(clamp(value, 0, 1));
  }, []);

  const setFxFormant = useCallback((value: number) => setFxFormantState(clamp(value, 0, 1)), []);
  const setFxDrive = useCallback((value: number) => setFxDriveState(clamp(value, 0, 1)), []);
  const setFxEcho = useCallback((value: number) => setFxEchoState(clamp(value, 0, 1)), []);
  const setFxColor = useCallback((value: number) => setFxColorState(clamp(value, 0, 1)), []);

  const randomizeVocalVibe = useCallback(() => {
    setFxFormantState(0.2 + Math.random() * 0.75);
    setFxDriveState(0.2 + Math.random() * 0.8);
    setFxEchoState(0.08 + Math.random() * 0.8);
    setFxColorState(0.25 + Math.random() * 0.7);
  }, []);

  const setKeyLockEnabled = useCallback((enabled: boolean) => {
    setKeyLockEnabledState(enabled);
    setAutoTuneModeState(enabled ? "scale" : "chromatic");
  }, []);

  const applyRunawayPreset = useCallback(() => {
    // Runaway signature is more expressive tuned-vocoder/talkbox, not max-hard robotic lock.
    setAutoTuneKeyState("C# minor");
    setKeyLockEnabledState(true);
    setAutoTuneModeState("scale");
    setRetuneSpeedMsState(6);
    setAutoTuneInputTypeState("alto_tenor");
    setHumanizeState(0.06);
    setRobotFxEnabledState(true);
    setTrackingModeState("active");
    setTalkboxEnabledState(true);
    updateVocoderAmount(0.86);
  }, [updateVocoderAmount]);

  const selectVocoderInputDevice = useCallback((id: string) => {
    setVocoderInputDeviceId(id);
  }, []);

  const subscribeNotes = useCallback((observer: NoteObserver) => {
    noteObserversRef.current.push(observer);
    return () => {
      noteObserversRef.current = noteObserversRef.current.filter((o) => o !== observer);
    };
  }, []);

  const getAudioContext = useCallback(async () => initLocalAudio(), [initLocalAudio]);

  const resetClipIndicators = useCallback(() => {
    vocoderClipHoldUntilRef.current = 0;
    masterClipHoldUntilRef.current = 0;
    setVocoderInputClip(false);
    setMasterOutputClip(false);
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => {
      const analyser = micAnalyserRef.current;
      const arr = micAnalyserDataRef.current;
      if (!analyser || !arr || !vocoderEnabled) {
        setVocoderInputLevel(0);
        setVocoderInputDb(-60);
        setVocoderInputClip(false);
        setDetectedNote("--");
        setCorrectedNote("--");
        setPitchOffsetCents(0);
        if (autoTuneGainRef.current && audioCtxRef.current) {
          autoTuneGainRef.current.gain.setTargetAtTime(0.0001, audioCtxRef.current.currentTime, 0.03);
        }
        return;
      }
      analyser.getFloatTimeDomainData(arr);
      let sum = 0;
      let peakAbs = 0;
      for (let i = 0; i < arr.length; i++) {
        sum += arr[i] * arr[i];
        peakAbs = Math.max(peakAbs, Math.abs(arr[i]));
      }
      const rms = Math.sqrt(sum / arr.length);
      const level = clamp(rms * 6.5, 0, 1);
      setVocoderInputLevel((prev) => (level > prev ? level : Math.max(0, prev - 0.04)));
      setVocoderInputDb(clamp(levelToDb(rms), -60, 0));
      const clipNow = performance.now();
      if (peakAbs >= 0.985) {
        vocoderClipHoldUntilRef.current = clipNow + 1500;
        setVocoderInputClip(true);
      } else if (clipNow > vocoderClipHoldUntilRef.current) {
        setVocoderInputClip(false);
      }
      const ctx = audioCtxRef.current;
      if (!ctx) return;

      const minHz = autoTuneInputType === "low_male" ? 75 : 110;
      const maxHz = autoTuneInputType === "low_male" ? 420 : 780;
      // Safety: keep hard-tune-specific live branch disabled; use hard-tune as profile settings only.
      const hardTuneLive = false;
      const yinThreshold = hardTuneLive ? 0.24 : trackingMode === "fast" ? 0.2 : 0.14;
      const minConfidence = hardTuneLive ? 0.52 : trackingMode === "fast" ? 0.62 : 0.75;
      const minLevel = hardTuneLive ? 0.015 : trackingMode === "fast" ? 0.02 : 0.03;
      const yin = yinDetectPitch(arr, ctx.sampleRate, minHz, maxHz, yinThreshold);
      let freq = yin.freq;
      let confidence = yin.confidence;
      if (!Number.isFinite(freq) || freq <= 0 || confidence < minConfidence) {
        freq = autoCorrelatePitch(arr, ctx.sampleRate, minHz, maxHz);
        confidence = confidence * 0.7;
      }
      if (!Number.isFinite(freq) || freq <= 50 || level < minLevel) {
        setDetectedNote("--");
        setCorrectedNote("--");
        setPitchOffsetCents(0);
        autoTunePrevTargetHzRef.current = 0;
        detectedFreqRef.current = 0;
        if (autoTuneGainRef.current) {
          autoTuneGainRef.current.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.04);
        }
        return;
      }
      const prevDetected = detectedFreqRef.current;
      if (prevDetected > 0) {
        const ratio = freq / prevDetected;
        if (ratio > 1.45 || ratio < 0.69) {
          freq = prevDetected + (freq - prevDetected) * 0.28;
        }
      }
      detectedFreqRef.current = freq;

      const detectedMidi = clamp(freqToMidi(freq), autoTuneInputType === "low_male" ? 40 : 52, autoTuneInputType === "low_male" ? 72 : 86);
      const scale = keyToScalePcs(autoTuneKey);
      const effectiveMode = keyLockEnabled ? autoTuneMode : "chromatic";
      let correctedMidi = effectiveMode === "chromatic" ? nearestChromaticMidi(detectedMidi) : nearestScaleMidi(detectedMidi, scale);
      const held = Array.from(heldNotesRef.current.values());
      if (held.length > 0) {
        correctedMidi = held.reduce((best, n) => (Math.abs(n - detectedMidi) < Math.abs(best - detectedMidi) ? n : best), held[0]);
      }
      const correctedFreq = midiToFreq(correctedMidi);
      const cents = Math.round((detectedMidi - correctedMidi) * 100);
      setDetectedNote(midiToNoteName(detectedMidi));
      setCorrectedNote(midiToNoteName(correctedMidi));
      setPitchOffsetCents(cents);

      if (autoTuneOscRef.current) {
        const t = clamp(vocoderAmountRef.current, 0, 1);
        let targetFreq = freq * (1 - t) + correctedFreq * t;
        targetFreq = clamp(targetFreq, 105, 540);
        const prev = autoTunePrevTargetHzRef.current;
        if (prev > 0 && held.length === 0) {
          const ratio = targetFreq / prev;
          if (ratio > 1.35 || ratio < 0.74) {
            targetFreq = prev + (targetFreq - prev) * 0.2;
          }
        }
        autoTunePrevTargetHzRef.current = targetFreq;
        const smooth = hardTuneLive ? 0.001 : Math.max(0.001, retuneSpeedMs / 1000 + humanize * 0.02);
        autoTuneOscRef.current.frequency.setTargetAtTime(targetFreq, ctx.currentTime, smooth);
      }
      if (autoTuneFilterRef.current) {
        const brightness = hardTuneLive ? 1.35 : robotFxEnabled ? 1.15 : 0.8;
        const color = 0.72 + fxColor * 0.9;
        autoTuneFilterRef.current.frequency.setTargetAtTime((850 + level * 900 + vocoderAmountRef.current * 450) * brightness * color, ctx.currentTime, 0.03);
        autoTuneFilterRef.current.Q.setTargetAtTime((0.75 + vocoderAmountRef.current * 1.9 + fxColor * 0.9) * (hardTuneLive ? 1.8 : robotFxEnabled ? 1.35 : 1), ctx.currentTime, 0.03);
      }
      if (autoTuneGainRef.current) {
        const active = held.length > 0 ? 1 : hardTuneLive ? 0.12 : 0.3;
        const robotBoost = hardTuneLive ? 2.2 : robotFxEnabled ? 2.1 : 1.0;
        autoTuneGainRef.current.gain.setTargetAtTime(0.0001 + level * active * (0.22 + vocoderAmountRef.current * 0.55) * robotBoost * clamp(confidence + 0.2, 0.3, 1), ctx.currentTime, 0.03);
      }
      if (autoTuneDriveRef.current) {
        autoTuneDriveRef.current.curve = makeDriveCurve(0.2 + fxDrive * 0.9);
      }
      if (talkboxFormantRef.current) {
        const formantMul = 0.55 + fxFormant * 1.3;
        talkboxFormantRef.current.frequency.setTargetAtTime((700 + vocoderAmountRef.current * 1700) * formantMul, ctx.currentTime, 0.03);
      }
      if (autoTuneDelayWetRef.current) {
        autoTuneDelayWetRef.current.gain.setTargetAtTime((hardTuneLive ? 0.16 : robotFxEnabled ? 0.24 : 0.08) * (0.4 + fxEcho), ctx.currentTime, 0.04);
      }
      if (autoTuneDelayFeedbackRef.current) {
        autoTuneDelayFeedbackRef.current.gain.setTargetAtTime((hardTuneLive ? 0.28 : robotFxEnabled ? 0.34 : 0.2) * (0.45 + fxEcho * 0.8), ctx.currentTime, 0.04);
      }
      if (autoTuneDelayRef.current) {
        autoTuneDelayRef.current.delayTime.setTargetAtTime(0.08 + fxEcho * 0.26, ctx.currentTime, 0.05);
      }
    }, 40);
    return () => window.clearInterval(id);
  }, [autoTuneInputType, autoTuneKey, autoTuneMode, fxColor, fxDrive, fxEcho, fxFormant, humanize, keyLockEnabled, retuneSpeedMs, robotFxEnabled, trackingMode, vocoderEnabled]);

  useEffect(() => {
    const id = window.setInterval(() => {
      const analyser = masterAnalyserRef.current;
      const arr = masterAnalyserDataRef.current;
      if (!analyser || !arr) {
        setMasterOutputLevel(0);
        setMasterOutputDb(-60);
        if (performance.now() > masterClipHoldUntilRef.current) {
          setMasterOutputClip(false);
        }
        return;
      }
      analyser.getFloatTimeDomainData(arr);
      let sum = 0;
      let peak = 0;
      for (let i = 0; i < arr.length; i++) {
        const v = arr[i];
        sum += v * v;
        peak = Math.max(peak, Math.abs(v));
      }
      const rms = Math.sqrt(sum / arr.length);
      setMasterOutputLevel(clamp(peak, 0, 1));
      setMasterOutputDb(clamp(levelToDb(rms), -60, 0));
      const now = performance.now();
      if (peak >= 0.985) {
        masterClipHoldUntilRef.current = now + 1500;
        setMasterOutputClip(true);
      } else if (now > masterClipHoldUntilRef.current) {
        setMasterOutputClip(false);
      }
    }, 50);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    void refreshVocoderInputDevices();
  }, [refreshVocoderInputDevices]);

  useEffect(() => {
    if (!vocoderEnabled) return;
    // Re-open vocoder with selected input device.
    void setVocoderEnabled(true);
  }, [setVocoderEnabled, vocoderEnabled, vocoderInputDeviceId]);

  useEffect(() => {
    if (beatLockEnabled) return;
    beatLockNotesRef.current.forEach((_entry, note) => stopBeatLockNote(note, true));
  }, [beatLockEnabled, stopBeatLockNote]);

  useEffect(() => {
    return () => {
      beatLockNotesRef.current.forEach((_entry, note) => stopBeatLockNote(note, true));
      localVoicesRef.current.forEach((v) => {
        try {
          v.oscillators.forEach((osc) => osc.stop());
          v.sub.stop();
        } catch {
          // no-op
        }
      });
      localVoicesRef.current.clear();
      stopVocoderVoices();
      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach((t) => t.stop());
        micStreamRef.current = null;
      }
      if (vocoderGateBiasRef.current) {
        try {
          vocoderGateBiasRef.current.stop();
        } catch {
          // no-op
        }
        vocoderGateBiasRef.current.disconnect();
        vocoderGateBiasRef.current = null;
      }
      if (autoTuneOscRef.current) {
        try {
          autoTuneOscRef.current.stop();
        } catch {
          // no-op
        }
        autoTuneOscRef.current.disconnect();
        autoTuneOscRef.current = null;
      }
      if (autoTuneDriveRef.current) {
        autoTuneDriveRef.current.disconnect();
        autoTuneDriveRef.current = null;
      }
      if (autoTuneFilterRef.current) {
        autoTuneFilterRef.current.disconnect();
        autoTuneFilterRef.current = null;
      }
      if (autoTuneDelayRef.current) {
        autoTuneDelayRef.current.disconnect();
        autoTuneDelayRef.current = null;
      }
      if (autoTuneDelayFeedbackRef.current) {
        autoTuneDelayFeedbackRef.current.disconnect();
        autoTuneDelayFeedbackRef.current = null;
      }
      if (autoTuneDelayWetRef.current) {
        autoTuneDelayWetRef.current.disconnect();
        autoTuneDelayWetRef.current = null;
      }
      if (autoTuneGainRef.current) {
        autoTuneGainRef.current.disconnect();
        autoTuneGainRef.current = null;
      }
      if (vocoderSafetyRef.current) {
        vocoderSafetyRef.current.disconnect();
        vocoderSafetyRef.current = null;
      }
      if (vocoderBypassRef.current) {
        vocoderBypassRef.current.disconnect();
        vocoderBypassRef.current = null;
      }
      if (vocoderEmergencyRef.current) {
        vocoderEmergencyRef.current.disconnect();
        vocoderEmergencyRef.current = null;
      }
      if (vocalPrintBusRef.current) {
        vocalPrintBusRef.current.disconnect();
        vocalPrintBusRef.current = null;
      }
      if (vocalPrintLimiterRef.current) {
        vocalPrintLimiterRef.current.disconnect();
        vocalPrintLimiterRef.current = null;
      }
      if (vocalPrintTrimRef.current) {
        vocalPrintTrimRef.current.disconnect();
        vocalPrintTrimRef.current = null;
      }
      if (vocalPrintDestRef.current) {
        vocalPrintDestRef.current.disconnect();
        vocalPrintDestRef.current = null;
      }
      vocalPrintLinkedRef.current = false;
      if (masterAnalyserRef.current) {
        masterAnalyserRef.current.disconnect();
        masterAnalyserRef.current = null;
      }
      masterAnalyserDataRef.current = null;
      clearMicInputGraph();
      if (audioCtxRef.current && audioCtxRef.current.state !== "closed") {
        void audioCtxRef.current.close();
      }
    };
  }, [clearMicInputGraph, stopBeatLockNote, stopVocoderVoices]);

  const value = useMemo<SynthCtx>(
    () => ({
      connect,
      ready: readyState === WebSocket.OPEN,
      voices,
      currentPart,
      setCurrentPart,
      sendNoteOn,
      sendNoteOff,
      sendNoteOnToPart,
      sendNoteOffToPart,
      scheduleNoteOnToPart,
      scheduleNoteOffToPart,
      sendParam,
      setToneMacro,
      vocoderEnabled,
      vocoderStatus,
      vocoderAmount,
      vocoderInputLevel,
      vocoderInputDb,
      vocoderInputClip,
      masterVolume,
      masterOutputLevel,
      masterOutputDb,
      masterOutputClip,
      resetClipIndicators,
      detectedNote,
      correctedNote,
      pitchOffsetCents,
      autoTuneKey,
      autoTuneMode,
      retuneSpeedMs,
      autoTuneInputType,
      humanize,
      robotFxEnabled,
      trackingMode,
      hardTuneEnabled,
      lyricClarity,
      fxFormant,
      fxDrive,
      fxEcho,
      fxColor,
      keyLockEnabled,
      setAutoTuneKey,
      setAutoTuneMode,
      setRetuneSpeedMs,
      setAutoTuneInputType,
      setHumanize,
      setRobotFxEnabled,
      setTrackingMode,
      setHardTuneEnabled,
      setLyricClarity,
      setFxFormant,
      setFxDrive,
      setFxEcho,
      setFxColor,
      randomizeVocalVibe,
      setKeyLockEnabled,
      applyRunawayPreset,
      talkboxEnabled,
      setTalkboxEnabled,
      vocoderInputDevices,
      vocoderInputDeviceId,
      micInputTrim,
      setMicInputTrim,
      setVocoderInputDeviceId: selectVocoderInputDevice,
      refreshVocoderInputDevices,
      setVocoderEnabled,
      setVocoderAmount,
      beatLockEnabled,
      setBeatLockEnabled,
      beatLockDivision,
      setBeatLockDivision,
      updateBeatLockClock,
      getBeatClock,
      subscribeNotes,
      getAudioContext,
      getProcessedVocalRecordStream,
    }),
    [
      connect,
      readyState,
      voices,
      currentPart,
      sendNoteOn,
      sendNoteOff,
      sendNoteOnToPart,
      sendNoteOffToPart,
      scheduleNoteOnToPart,
      scheduleNoteOffToPart,
      sendParam,
      setToneMacro,
      vocoderEnabled,
      vocoderStatus,
      vocoderAmount,
      vocoderInputLevel,
      vocoderInputDb,
      vocoderInputClip,
      masterVolume,
      masterOutputLevel,
      masterOutputDb,
      masterOutputClip,
      resetClipIndicators,
      detectedNote,
      correctedNote,
      pitchOffsetCents,
      autoTuneKey,
      autoTuneMode,
      retuneSpeedMs,
      autoTuneInputType,
      humanize,
      robotFxEnabled,
      trackingMode,
      hardTuneEnabled,
      lyricClarity,
      fxFormant,
      fxDrive,
      fxEcho,
      fxColor,
      keyLockEnabled,
      setAutoTuneKey,
      setAutoTuneMode,
      setRetuneSpeedMs,
      setAutoTuneInputType,
      setHumanize,
      setRobotFxEnabled,
      setTrackingMode,
      setHardTuneEnabled,
      setLyricClarity,
      setFxFormant,
      setFxDrive,
      setFxEcho,
      setFxColor,
      randomizeVocalVibe,
      setKeyLockEnabled,
      applyRunawayPreset,
      talkboxEnabled,
      setTalkboxEnabled,
      vocoderInputDevices,
      vocoderInputDeviceId,
      micInputTrim,
      setMicInputTrim,
      selectVocoderInputDevice,
      refreshVocoderInputDevices,
      setVocoderEnabled,
      setVocoderAmount,
      beatLockEnabled,
      setBeatLockEnabled,
      beatLockDivision,
      setBeatLockDivision,
      updateBeatLockClock,
      getBeatClock,
      subscribeNotes,
      getAudioContext,
      getProcessedVocalRecordStream,
    ]
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
};

// -----------------------------------------------------------------------------
// Hook
// -----------------------------------------------------------------------------

export function useSynth() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useSynth must be used within SynthProvider");
  return ctx;
}
