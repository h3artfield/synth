import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSynth } from "../context/SynthContext";
import { buildVoicedChord, CHORD_BUTTONS, chordDisplayName, type ChordType, NOTE_NAMES } from "../audio/chordEngine";

const KEYBOARD_START = 48; // C3
const OCTAVES = 4;
const WHITE_PER_OCTAVE = [0, 2, 4, 5, 7, 9, 11];
const CHROMA_ROW_A = ["KeyZ", "KeyS", "KeyX", "KeyD", "KeyC", "KeyV", "KeyG", "KeyB", "KeyH", "KeyN", "KeyJ", "KeyM"] as const;
const CHROMA_ROW_B = ["KeyQ", "Digit2", "KeyW", "Digit3", "KeyE", "KeyR", "Digit5", "KeyT", "Digit6", "KeyY", "Digit7", "KeyU"] as const;

const CODE_LABELS: Record<string, string> = {
  KeyZ: "Z",
  KeyS: "S",
  KeyX: "X",
  KeyD: "D",
  KeyC: "C",
  KeyV: "V",
  KeyG: "G",
  KeyB: "B",
  KeyH: "H",
  KeyN: "N",
  KeyJ: "J",
  KeyM: "M",
  KeyQ: "Q",
  Digit2: "2",
  KeyW: "W",
  Digit3: "3",
  KeyE: "E",
  KeyR: "R",
  Digit5: "5",
  KeyT: "T",
  Digit6: "6",
  KeyY: "Y",
  Digit7: "7",
  KeyU: "U",
};

type ShortcutBinding = {
  code: string;
  shift: boolean;
  label: string;
};

type TriggerState = {
  notes: number[];
  immediate: boolean;
};

type ArpTimeSignature = "3/4" | "4/4" | "5/4" | "7/8";
type ArpOrder = "up" | "down" | "upDown" | "insideOut" | "random" | "chord";

type ChordPreset = {
  id: string;
  name: string;
  favorite: boolean;
  updatedAt: number;
  payload: {
    chordMode: boolean;
    chordType: ChordType;
    rootPc: number;
    inversion: number;
    spread: number;
    density: number;
    bassEmphasis: number;
    topEmphasis: number;
    voicingHumanize: number;
    masterVolume: number;
    vocoderEnabled: boolean;
    vocoderAmount: number;
    autoTuneKey: string;
    autoTuneMode: "scale" | "chromatic";
    retuneSpeedMs: number;
    autoTuneInputType: "low_male" | "alto_tenor";
    vocalHumanize: number;
    robotFxEnabled: boolean;
    trackingMode: "fast" | "active";
    lyricClarity: number;
    fxFormant: number;
    fxDrive: number;
    fxEcho: number;
    fxColor: number;
    keyLockEnabled: boolean;
    talkboxEnabled: boolean;
    micInputTrim: number;
    arpEnabled: boolean;
    arpNotesPerBeat: number;
    arpGate: number;
    arpTimeSignature: ArpTimeSignature;
    arpOrder: ArpOrder;
    arpOctaveRange: 1 | 2 | 3;
  };
};

const PRESET_STORAGE_KEY = "synth01.chord-presets.v1";

const isInteractiveTarget = (target: EventTarget | null) => {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
};

const noteName = (note: number) => {
  const name = NOTE_NAMES[note % 12];
  const octave = Math.floor(note / 12) - 1;
  return `${name}${octave}`;
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const Key: React.FC<{
  note: number;
  black?: boolean;
  active: boolean;
  noteLabel: string;
  shortcutLabel: string;
  onPress: (note: number) => void;
  onRelease: (note: number) => void;
}> = ({ note, black = false, active, noteLabel, shortcutLabel, onPress, onRelease }) => {
  const isDownRef = useRef(false);

  const releaseInternal = () => {
    if (!isDownRef.current) return;
    isDownRef.current = false;
    onRelease(note);
  };

  const onDown = () => {
    if (isDownRef.current) return;
    isDownRef.current = true;
    onPress(note);
    window.addEventListener("mouseup", releaseInternal, { once: true });
  };

  return (
    <button
      type="button"
      onMouseDown={onDown}
      onMouseUp={releaseInternal}
      onMouseLeave={releaseInternal}
      className={`relative select-none cursor-pointer border rounded-sm flex items-end justify-center text-xs font-semibold transition-colors ${
        black
          ? active
            ? "bg-orange-500 text-black h-36 z-20 w-7 border-zinc-900"
            : "bg-zinc-900 text-zinc-100 h-36 z-20 w-7 border-zinc-700"
          : active
          ? "bg-zinc-100 text-black h-56 w-11 border-zinc-900"
          : "bg-zinc-300 text-black h-56 w-11 border-zinc-700"
      }`}
    >
      <span className={`absolute top-1 left-1 ${black ? "text-[9px]" : "text-[10px]"} font-medium opacity-80`}>
        {noteLabel}
      </span>
      <span className={`pb-1 ${black ? "text-[10px]" : "text-[11px]"}`}>{shortcutLabel}</span>
    </button>
  );
};

const Keyboard: React.FC = () => {
  const {
    currentPart,
    sendNoteOn,
    sendNoteOff,
    sendNoteOnToPart,
    sendNoteOffToPart,
    scheduleNoteOnToPart,
    scheduleNoteOffToPart,
    sendParam,
    masterVolume,
    vocoderEnabled,
    vocoderAmount,
    autoTuneKey,
    autoTuneMode,
    retuneSpeedMs,
    autoTuneInputType,
    humanize,
    robotFxEnabled,
    trackingMode,
    lyricClarity,
    fxFormant,
    fxDrive,
    fxEcho,
    fxColor,
    keyLockEnabled,
    talkboxEnabled,
    micInputTrim,
    setVocoderEnabled,
    setVocoderAmount,
    setAutoTuneKey,
    setAutoTuneMode,
    setRetuneSpeedMs,
    setAutoTuneInputType,
    setHumanize,
    setRobotFxEnabled,
    setTrackingMode,
    setLyricClarity,
    setFxFormant,
    setFxDrive,
    setFxEcho,
    setFxColor,
    setKeyLockEnabled,
    setTalkboxEnabled,
    setMicInputTrim,
    getAudioContext,
    getBeatClock,
  } = useSynth();
  const [pressedNotes, setPressedNotes] = useState<Set<number>>(new Set());
  const [chordMode, setChordMode] = useState(true);
  const [chordType, setChordType] = useState<ChordType>("minor");
  const [inversion, setInversion] = useState(0);
  const [spread, setSpread] = useState(0.4);
  const [density, setDensity] = useState(0.85);
  const [bassEmphasis, setBassEmphasis] = useState(0.45);
  const [topEmphasis, setTopEmphasis] = useState(0.5);
  const [voicingHumanize, setVoicingHumanize] = useState(0.1);
  const [rootPc, setRootPc] = useState(0);
  const [arpEnabled, setArpEnabled] = useState(false);
  const [arpNotesPerBeat, setArpNotesPerBeat] = useState(2);
  const [arpGate, setArpGate] = useState(0.72);
  const [arpTimeSignature, setArpTimeSignature] = useState<ArpTimeSignature>("4/4");
  const [arpOrder, setArpOrder] = useState<ArpOrder>("upDown");
  const [arpOctaveRange, setArpOctaveRange] = useState<1 | 2 | 3>(2);
  const [presets, setPresets] = useState<ChordPreset[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>("");
  const heldKeyMapRef = useRef<Map<string, number>>(new Map()); // code -> root note
  const heldTriggersRef = useRef<Map<string, TriggerState>>(new Map());
  const arpIntervalRef = useRef<number | null>(null);
  const arpNextStepSecRef = useRef(0);
  const arpStepIndexRef = useRef(0);
  const arpLiveNotesRef = useRef<Set<number>>(new Set());
  const arpLastRandomRef = useRef<number | null>(null);

  const markPressed = useCallback((note: number) => {
    setPressedNotes((prev) => {
      if (prev.has(note)) return prev;
      const next = new Set(prev);
      next.add(note);
      return next;
    });
  }, []);

  const markReleased = useCallback((note: number) => {
    setPressedNotes((prev) => {
      if (!prev.has(note)) return prev;
      const next = new Set(prev);
      next.delete(note);
      return next;
    });
  }, []);

  const buildChordNotes = useCallback(
    (root: number) =>
      buildVoicedChord(root, chordType, chordMode, {
        inversion,
        spread,
        density,
        bassEmphasis,
        topEmphasis,
      }),
    [bassEmphasis, chordMode, chordType, density, inversion, spread, topEmphasis]
  );

  const getArpSourceNotes = useCallback(() => {
    const merged: number[] = [];
    heldTriggersRef.current.forEach((state) => {
      merged.push(...state.notes);
    });
    if (merged.length === 0) return [];

    const normalized = Array.from(new Set(merged))
      .map((note) => {
        let n = note;
        while (n < 48) n += 12;
        while (n > 84) n -= 12;
        return clamp(n, 36, 96);
      })
      .sort((a, b) => a - b);

    // Avoid low-register semitone clusters that get muddy in arpeggios.
    for (let i = 1; i < normalized.length; i++) {
      if (normalized[i] - normalized[i - 1] === 1 && normalized[i - 1] < 57) {
        normalized[i] = clamp(normalized[i] + 12, 36, 96);
      }
    }
    return Array.from(new Set(normalized)).sort((a, b) => a - b);
  }, []);

  const buildArpSequence = useCallback((notes: number[], order: ArpOrder) => {
    if (notes.length <= 1) return notes;
    if (order === "up") return [...notes];
    if (order === "down") return [...notes].reverse();
    if (order === "upDown") {
      const up = [...notes];
      const down = notes.slice(1, -1).reverse();
      return [...up, ...down];
    }
    if (order === "insideOut") {
      const seq: number[] = [];
      if (notes.length % 2 === 0) {
        let lo = notes.length / 2 - 1;
        let hi = notes.length / 2;
        while (lo >= 0 || hi < notes.length) {
          if (lo >= 0) seq.push(notes[lo--]);
          if (hi < notes.length) seq.push(notes[hi++]);
        }
      } else {
        let lo = Math.floor(notes.length / 2);
        seq.push(notes[lo]);
        lo -= 1;
        let hi = Math.floor(notes.length / 2) + 1;
        while (lo >= 0 || hi < notes.length) {
          if (hi < notes.length) seq.push(notes[hi++]);
          if (lo >= 0) seq.push(notes[lo--]);
        }
      }
      return seq;
    }
    return [...notes];
  }, []);

  const buildArpNotePool = useCallback((notes: number[], octaveRange: 1 | 2 | 3) => {
    const pool: number[] = [];
    for (let oct = 0; oct < octaveRange; oct++) {
      const shift = oct * 12;
      notes.forEach((n) => pool.push(clamp(n + shift, 36, 108)));
    }
    return Array.from(new Set(pool)).sort((a, b) => a - b);
  }, []);

  const stopArpImmediately = useCallback(() => {
    if (arpIntervalRef.current !== null) {
      window.clearInterval(arpIntervalRef.current);
      arpIntervalRef.current = null;
    }
    arpNextStepSecRef.current = 0;
    arpStepIndexRef.current = 0;
    arpLastRandomRef.current = null;
    arpLiveNotesRef.current.forEach((note) => sendNoteOffToPart(currentPart, note));
    arpLiveNotesRef.current.clear();
  }, [currentPart, sendNoteOffToPart]);

  const runArpScheduler = useCallback(async () => {
    if (!arpEnabled) return;
    const source = getArpSourceNotes();
    if (source.length === 0) return;
    const pool = buildArpNotePool(source, arpOctaveRange);
    const sequence = buildArpSequence(pool, arpOrder);
    if (sequence.length === 0) return;

    const ctx = await getAudioContext();
    if (!ctx) return;

    const beatClock = getBeatClock();
    const bpm = clamp(Number.isFinite(beatClock.bpm) ? beatClock.bpm : 120, 40, 220);
    const stepSec = (60 / bpm) / Math.max(1, arpNotesPerBeat);
    const gateSec = Math.max(0.03, stepSec * clamp(arpGate, 0.2, 0.95));
    const [sigNumRaw, sigDenRaw] = arpTimeSignature.split("/");
    const sigNum = Math.max(1, Number(sigNumRaw) || 4);
    const sigDen = Math.max(1, Number(sigDenRaw) || 4);
    const beatsPerBar = sigNum * (4 / sigDen);
    const stepsPerBar = Math.max(1, Math.round(beatsPerBar * Math.max(1, arpNotesPerBeat)));
    const lookAheadSec = 0.12;

    if (arpNextStepSecRef.current <= 0 || arpNextStepSecRef.current < ctx.currentTime - stepSec * 2) {
      arpNextStepSecRef.current = ctx.currentTime + 0.01;
      arpStepIndexRef.current = 0;
    }

    while (arpNextStepSecRef.current < ctx.currentTime + lookAheadSec) {
      const stepInBar = arpStepIndexRef.current % stepsPerBar;
      const idx = arpStepIndexRef.current % sequence.length;
      const isDownbeat = stepInBar === 0;
      let stepNotes = [sequence[idx]];
      if (arpOrder === "random" && sequence.length > 1) {
        let pick = Math.floor(Math.random() * sequence.length);
        if (arpLastRandomRef.current !== null && pick === arpLastRandomRef.current) {
          pick = (pick + 1 + Math.floor(Math.random() * (sequence.length - 1))) % sequence.length;
        }
        arpLastRandomRef.current = pick;
        stepNotes = [sequence[pick]];
      } else if (arpOrder === "chord") {
        const chordSize = sequence.length >= 5 ? 3 : Math.min(2, sequence.length);
        const offsets = chordSize === 3 ? [0, 2, 4] : [0, 2];
        stepNotes = offsets.map((off) => sequence[(idx + off) % sequence.length]);
        if (isDownbeat) {
          stepNotes[0] = source[0] ?? stepNotes[0];
        }
        stepNotes = Array.from(new Set(stepNotes)).sort((a, b) => a - b);
      }
      if (isDownbeat && arpOrder !== "chord") {
        stepNotes = [source[0] ?? stepNotes[0]];
      }
      const baseVel = isDownbeat ? 0.94 : stepInBar % Math.max(1, Math.round(arpNotesPerBeat)) === 0 ? 0.84 : 0.74;
      const jitter = (Math.random() * 2 - 1) * voicingHumanize * 0.05;
      const velocity = clamp(baseVel + jitter, 0.2, 1);

      stepNotes.forEach((note, noteIdx) => {
        const strumOffset = arpOrder === "chord" ? noteIdx * 0.008 : 0;
        const onSec = arpNextStepSecRef.current + strumOffset;
        const offSec = onSec + gateSec;
        scheduleNoteOnToPart(currentPart, note, onSec, velocity, false);
        scheduleNoteOffToPart(currentPart, note, offSec, false);
        arpLiveNotesRef.current.add(note);
        window.setTimeout(() => arpLiveNotesRef.current.delete(note), Math.round((gateSec + 0.12) * 1000));
      });

      arpStepIndexRef.current += 1;
      arpNextStepSecRef.current += stepSec;
    }
  }, [
    arpEnabled,
    arpGate,
    arpNotesPerBeat,
    arpOctaveRange,
    arpOrder,
    arpTimeSignature,
    buildArpNotePool,
    buildArpSequence,
    currentPart,
    getArpSourceNotes,
    getAudioContext,
    getBeatClock,
    scheduleNoteOffToPart,
    scheduleNoteOnToPart,
    voicingHumanize,
  ]);

  const playTrigger = useCallback(
    (triggerId: string, rootNote: number, immediate: boolean) => {
      if (heldTriggersRef.current.has(triggerId)) return;
      const notes = buildChordNotes(rootNote);
      setRootPc(((rootNote % 12) + 12) % 12);
      notes.forEach(markPressed);
      const topIdx = Math.max(0, notes.length - 1);
      notes.forEach((note, idx) => {
        const base = 0.84;
        const topBoost = idx === topIdx ? topEmphasis * 0.14 : 0;
        const lowBoost = idx === 0 ? bassEmphasis * 0.12 : 0;
        const jitter = (Math.random() * 2 - 1) * voicingHumanize * 0.08;
        const vel = clamp(base + topBoost + lowBoost + jitter, 0.12, 1);
        if (!arpEnabled) {
          if (immediate) sendNoteOnToPart(currentPart, note, vel);
          else sendNoteOn(note, vel);
        }
      });
      heldTriggersRef.current.set(triggerId, { notes, immediate });
    },
    [arpEnabled, bassEmphasis, buildChordNotes, currentPart, markPressed, sendNoteOn, sendNoteOnToPart, topEmphasis, voicingHumanize]
  );

  const releaseTrigger = useCallback(
    (triggerId: string) => {
      const state = heldTriggersRef.current.get(triggerId);
      if (!state) return;
      state.notes.forEach(markReleased);
      if (!arpEnabled) {
        state.notes.forEach((note) => {
          if (state.immediate) sendNoteOffToPart(currentPart, note);
          else sendNoteOff(note);
        });
      } else {
        state.notes.forEach((note) => sendNoteOffToPart(currentPart, note));
      }
      heldTriggersRef.current.delete(triggerId);
      if (arpEnabled && heldTriggersRef.current.size === 0) {
        arpNextStepSecRef.current = 0;
        arpStepIndexRef.current = 0;
      }
    },
    [arpEnabled, currentPart, markReleased, sendNoteOff, sendNoteOffToPart]
  );

  const pressNoteImmediate = useCallback(
    (note: number) => {
      playTrigger(`mouse:${note}`, note, true);
    },
    [playTrigger]
  );

  const releaseNoteImmediate = useCallback(
    (note: number) => {
      releaseTrigger(`mouse:${note}`);
    },
    [releaseTrigger]
  );

  const whiteNotes = useMemo(() => {
    const notes: number[] = [];
    for (let oct = 0; oct < OCTAVES; oct++) {
      for (const offset of WHITE_PER_OCTAVE) notes.push(KEYBOARD_START + oct * 12 + offset);
    }
    return notes;
  }, []);

  const blackKeys = useMemo(() => {
    const keys: Array<{ note: number; leftPercent: number }> = [];
    const totalWhites = OCTAVES * WHITE_PER_OCTAVE.length;
    const step = 100 / totalWhites;
    for (let oct = 0; oct < OCTAVES; oct++) {
      const base = KEYBOARD_START + oct * 12;
      const whiteOffset = oct * WHITE_PER_OCTAVE.length;
      const map = [
        { semitone: 1, whitePos: 0.65 },
        { semitone: 3, whitePos: 1.65 },
        { semitone: 6, whitePos: 3.65 },
        { semitone: 8, whitePos: 4.65 },
        { semitone: 10, whitePos: 5.65 },
      ];
      map.forEach(({ semitone, whitePos }) => {
        keys.push({ note: base + semitone, leftPercent: (whiteOffset + whitePos) * step });
      });
    }
    return keys;
  }, []);

  const shortcutByNote = useMemo(() => {
    const map = new Map<number, ShortcutBinding>();
    for (let oct = 0; oct < OCTAVES; oct++) {
      const base = KEYBOARD_START + oct * 12;
      const useRowA = oct === 0 || oct === 2;
      const shift = oct >= 2;
      const row = useRowA ? CHROMA_ROW_A : CHROMA_ROW_B;
      row.forEach((code, idx) => {
        const note = base + idx;
        const baseLabel = CODE_LABELS[code] ?? code;
        map.set(note, { code, shift, label: shift ? `Shift+${baseLabel}` : baseLabel });
      });
    }
    return map;
  }, []);

  const noteByShortcutToken = useMemo(() => {
    const map = new Map<string, number>();
    shortcutByNote.forEach((binding, note) => {
      map.set(`${binding.shift ? 1 : 0}:${binding.code}`, note);
    });
    return map;
  }, [shortcutByNote]);

  const activeChordNotes = useMemo(
    () => Array.from(pressedNotes.values()).sort((a, b) => a - b),
    [pressedNotes]
  );
  const previewNotes = useMemo(() => buildChordNotes(60 + rootPc), [buildChordNotes, rootPc]);
  const harmonicOrbits = useMemo(() => {
    const src = activeChordNotes.length > 0 ? activeChordNotes : previewNotes;
    const rootRef = src[0] ?? 60 + rootPc;
    return src.map((n, idx) => {
      const pc = ((n % 12) + 12) % 12;
      const angle = (pc / 12) * Math.PI * 2 - Math.PI / 2;
      const semisFromRoot = n - rootRef;
      const radius = clamp(36 + semisFromRoot * 1.2 + idx * 2.5, 32, 84);
      return {
        note: n,
        x: 100 + Math.cos(angle) * radius,
        y: 100 + Math.sin(angle) * radius,
      };
    });
  }, [activeChordNotes, previewNotes, rootPc]);

  useEffect(() => {
    if (!arpEnabled) {
      stopArpImmediately();
      return;
    }
    void runArpScheduler();
    arpIntervalRef.current = window.setInterval(() => {
      void runArpScheduler();
    }, 30);
    return () => {
      stopArpImmediately();
    };
  }, [arpEnabled, runArpScheduler, stopArpImmediately]);

  const buildCurrentPresetPayload = useCallback(
    (): ChordPreset["payload"] => ({
      chordMode,
      chordType,
      rootPc,
      inversion,
      spread,
      density,
      bassEmphasis,
      topEmphasis,
      voicingHumanize,
      masterVolume,
      vocoderEnabled,
      vocoderAmount,
      autoTuneKey,
      autoTuneMode,
      retuneSpeedMs,
      autoTuneInputType,
      vocalHumanize: humanize,
      robotFxEnabled,
      trackingMode,
      lyricClarity,
      fxFormant,
      fxDrive,
      fxEcho,
      fxColor,
      keyLockEnabled,
      talkboxEnabled,
      micInputTrim,
      arpEnabled,
      arpNotesPerBeat,
      arpGate,
      arpTimeSignature,
      arpOrder,
      arpOctaveRange,
    }),
    [
      autoTuneInputType,
      autoTuneKey,
      autoTuneMode,
      bassEmphasis,
      chordMode,
      chordType,
      density,
      fxColor,
      fxDrive,
      fxEcho,
      fxFormant,
      humanize,
      inversion,
      keyLockEnabled,
      lyricClarity,
      masterVolume,
      micInputTrim,
      arpEnabled,
      arpGate,
      arpNotesPerBeat,
      arpOrder,
      arpOctaveRange,
      arpTimeSignature,
      retuneSpeedMs,
      robotFxEnabled,
      rootPc,
      spread,
      talkboxEnabled,
      topEmphasis,
      trackingMode,
      vocoderAmount,
      vocoderEnabled,
      voicingHumanize,
    ]
  );

  const applyPresetPayload = useCallback(
    (payload: ChordPreset["payload"]) => {
      setChordMode(payload.chordMode);
      setChordType(payload.chordType);
      setRootPc(payload.rootPc);
      setInversion(payload.inversion);
      setSpread(payload.spread);
      setDensity(payload.density);
      setBassEmphasis(payload.bassEmphasis);
      setTopEmphasis(payload.topEmphasis);
      setVoicingHumanize(payload.voicingHumanize);

      sendParam("master.volume", payload.masterVolume);
      void setVocoderEnabled(payload.vocoderEnabled);
      setVocoderAmount(payload.vocoderAmount);
      setAutoTuneKey(payload.autoTuneKey);
      setAutoTuneMode(payload.autoTuneMode);
      setRetuneSpeedMs(payload.retuneSpeedMs);
      setAutoTuneInputType(payload.autoTuneInputType);
      setHumanize(payload.vocalHumanize);
      setRobotFxEnabled(payload.robotFxEnabled);
      setTrackingMode(payload.trackingMode);
      setLyricClarity(payload.lyricClarity);
      setFxFormant(payload.fxFormant);
      setFxDrive(payload.fxDrive);
      setFxEcho(payload.fxEcho);
      setFxColor(payload.fxColor);
      setKeyLockEnabled(payload.keyLockEnabled);
      setTalkboxEnabled(payload.talkboxEnabled);
      setMicInputTrim(payload.micInputTrim);
      setArpEnabled(Boolean(payload.arpEnabled));
      setArpNotesPerBeat(clamp(Number(payload.arpNotesPerBeat) || 2, 1, 8));
      setArpGate(clamp(Number(payload.arpGate) || 0.72, 0.2, 0.95));
      const validSig = payload.arpTimeSignature === "3/4" || payload.arpTimeSignature === "4/4" || payload.arpTimeSignature === "5/4" || payload.arpTimeSignature === "7/8";
      setArpTimeSignature(validSig ? payload.arpTimeSignature : "4/4");
      const validOrder =
        payload.arpOrder === "up" ||
        payload.arpOrder === "down" ||
        payload.arpOrder === "upDown" ||
        payload.arpOrder === "insideOut" ||
        payload.arpOrder === "random" ||
        payload.arpOrder === "chord";
      setArpOrder(validOrder ? payload.arpOrder : "upDown");
      const rawRange = Number(payload.arpOctaveRange);
      const clampedRange = rawRange >= 3 ? 3 : rawRange <= 1 ? 1 : 2;
      setArpOctaveRange(clampedRange as 1 | 2 | 3);
    },
    [
      sendParam,
      setAutoTuneInputType,
      setAutoTuneKey,
      setAutoTuneMode,
      setFxColor,
      setFxDrive,
      setFxEcho,
      setFxFormant,
      setHumanize,
      setKeyLockEnabled,
      setLyricClarity,
      setMicInputTrim,
      setArpEnabled,
      setArpNotesPerBeat,
      setArpGate,
      setArpTimeSignature,
      setArpOrder,
      setArpOctaveRange,
      setRetuneSpeedMs,
      setRobotFxEnabled,
      setTalkboxEnabled,
      setTrackingMode,
      setVocoderAmount,
      setVocoderEnabled,
    ]
  );

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(PRESET_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as ChordPreset[];
      if (!Array.isArray(parsed)) return;
      const clean = parsed.filter((p) => p && typeof p.id === "string" && p.payload).slice(0, 64);
      setPresets(clean);
      if (clean.length > 0) setSelectedPresetId(clean[0].id);
    } catch {
      // ignore corrupt preset storage
    }
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(PRESET_STORAGE_KEY, JSON.stringify(presets));
    } catch {
      // ignore storage quota errors
    }
  }, [presets]);

  const saveNewPreset = useCallback(() => {
    const suggested = `${NOTE_NAMES[rootPc]} ${chordType.toUpperCase()} ${new Date().toLocaleTimeString()}`;
    const name = window.prompt("Preset name", suggested);
    if (!name || !name.trim()) return;
    const next: ChordPreset = {
      id: `preset-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: name.trim(),
      favorite: false,
      updatedAt: Date.now(),
      payload: buildCurrentPresetPayload(),
    };
    setPresets((prev) => [next, ...prev].slice(0, 64));
    setSelectedPresetId(next.id);
  }, [buildCurrentPresetPayload, chordType, rootPc]);

  const overwriteSelectedPreset = useCallback(() => {
    if (!selectedPresetId) return;
    setPresets((prev) =>
      prev.map((p) =>
        p.id === selectedPresetId
          ? { ...p, updatedAt: Date.now(), payload: buildCurrentPresetPayload() }
          : p
      )
    );
  }, [buildCurrentPresetPayload, selectedPresetId]);

  const loadSelectedPreset = useCallback(() => {
    if (!selectedPresetId) return;
    const selected = presets.find((p) => p.id === selectedPresetId);
    if (!selected) return;
    applyPresetPayload(selected.payload);
  }, [applyPresetPayload, presets, selectedPresetId]);

  const deleteSelectedPreset = useCallback(() => {
    if (!selectedPresetId) return;
    setPresets((prev) => prev.filter((p) => p.id !== selectedPresetId));
    setSelectedPresetId((prevId) => {
      const next = presets.find((p) => p.id !== prevId);
      return next?.id ?? "";
    });
  }, [presets, selectedPresetId]);

  const toggleFavoriteSelected = useCallback(() => {
    if (!selectedPresetId) return;
    setPresets((prev) =>
      prev.map((p) => (p.id === selectedPresetId ? { ...p, favorite: !p.favorite } : p))
    );
  }, [selectedPresetId]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (isInteractiveTarget(e.target) || e.repeat || heldKeyMapRef.current.has(e.code)) return;
      const token = `${e.shiftKey ? 1 : 0}:${e.code}`;
      const note = noteByShortcutToken.get(token);
      if (note === undefined) return;
      e.preventDefault();
      heldKeyMapRef.current.set(e.code, note);
      playTrigger(`kbd:${e.code}`, note, false);
    };
    const up = (e: KeyboardEvent) => {
      if (isInteractiveTarget(e.target) && e.key !== "Shift") return;
      if (heldKeyMapRef.current.has(e.code)) {
        e.preventDefault();
        heldKeyMapRef.current.delete(e.code);
        releaseTrigger(`kbd:${e.code}`);
      }
      if (e.key === "Shift") {
        heldKeyMapRef.current.forEach((note, code) => {
          const binding = shortcutByNote.get(note);
          if (!binding?.shift) return;
          heldKeyMapRef.current.delete(code);
          releaseTrigger(`kbd:${code}`);
        });
      }
    };
    const blur = () => {
      Array.from(heldTriggersRef.current.keys()).forEach((id) => releaseTrigger(id));
      heldKeyMapRef.current.clear();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [noteByShortcutToken, playTrigger, releaseTrigger, shortcutByNote]);

  return (
    <div className="w-full glass-deep p-3">
      <div className="mb-3 glass-surface p-2 flex flex-wrap items-center gap-2">
        <span className="te-label">Preset System</span>
        <select
          className="te-select !w-auto min-w-[240px]"
          value={selectedPresetId}
          onChange={(e) => setSelectedPresetId(e.target.value)}
        >
          <option value="">Select preset...</option>
          {presets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.favorite ? "★ " : ""}{p.name}
            </option>
          ))}
        </select>
        <button type="button" className="te-btn" onClick={loadSelectedPreset} disabled={!selectedPresetId}>
          Load
        </button>
        <button type="button" className="te-btn" onClick={saveNewPreset}>
          Save New
        </button>
        <button type="button" className="te-btn" onClick={overwriteSelectedPreset} disabled={!selectedPresetId}>
          Overwrite
        </button>
        <button type="button" className="te-btn" onClick={toggleFavoriteSelected} disabled={!selectedPresetId}>
          Favorite
        </button>
        <button type="button" className="te-btn" onClick={deleteSelectedPreset} disabled={!selectedPresetId}>
          Delete
        </button>
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-[300px_minmax(0,1fr)_300px] gap-3">
        <div className="glass-surface p-3">
          <div className="flex items-center justify-between mb-2">
            <h3 className="te-title">Chord Matrix</h3>
            <button type="button" className={`te-btn ${chordMode ? "te-btn-rec" : ""}`} onClick={() => setChordMode((v) => !v)}>
              {chordMode ? "Chord Mode On" : "Single Note"}
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {CHORD_BUTTONS.map((ch) => (
              <button
                key={ch.id}
                type="button"
                className={`te-btn ${chordType === ch.id ? "te-btn-rec" : ""}`}
                onClick={() => setChordType(ch.id)}
              >
                {ch.label}
              </button>
            ))}
          </div>
          <div className="mt-3 text-xs text-zinc-300">
            Active: <span className="text-amber-300">{chordDisplayName(rootPc, chordType)}</span>
          </div>
          <div className="mt-2 flex flex-wrap gap-1">
            {(activeChordNotes.length > 0 ? activeChordNotes : previewNotes).map((n) => (
              <span key={`n-${n}`} className="px-2 py-0.5 rounded border border-zinc-600 te-value text-[10px]">
                {noteName(n)}
              </span>
            ))}
          </div>
          <div className="mt-3 glass-deep p-2 space-y-2">
            <div className="flex items-center justify-between">
              <span className="te-label text-xs">Arpeggiator</span>
              <button type="button" className={`te-btn ${arpEnabled ? "te-btn-rec" : ""}`} onClick={() => setArpEnabled((v) => !v)}>
                {arpEnabled ? "On" : "Off"}
              </button>
            </div>
            <label className="te-label text-xs">
              Speed {arpNotesPerBeat.toFixed(0)} notes/beat
              <input
                className="te-slider w-full"
                type="range"
                min={1}
                max={8}
                step={1}
                value={arpNotesPerBeat}
                onChange={(e) => setArpNotesPerBeat(Number(e.target.value))}
              />
            </label>
            <label className="te-label text-xs">
              Gate {(arpGate * 100).toFixed(0)}%
              <input
                className="te-slider w-full"
                type="range"
                min={0.2}
                max={0.95}
                step={0.01}
                value={arpGate}
                onChange={(e) => setArpGate(Number(e.target.value))}
              />
            </label>
            <label className="te-label text-xs">
              Time Signature
              <select
                className="te-select mt-1 !w-full"
                value={arpTimeSignature}
                onChange={(e) => setArpTimeSignature(e.target.value as ArpTimeSignature)}
              >
                <option value="3/4">3/4</option>
                <option value="4/4">4/4</option>
                <option value="5/4">5/4</option>
                <option value="7/8">7/8</option>
              </select>
            </label>
            <label className="te-label text-xs">
              Octave Range {arpOctaveRange}x
              <input
                className="te-slider w-full"
                type="range"
                min={1}
                max={3}
                step={1}
                value={arpOctaveRange}
                onChange={(e) => setArpOctaveRange(Number(e.target.value) as 1 | 2 | 3)}
              />
            </label>
            <label className="te-label text-xs">
              Order
              <select
                className="te-select mt-1 !w-full"
                value={arpOrder}
                onChange={(e) => setArpOrder(e.target.value as ArpOrder)}
              >
                <option value="up">Up</option>
                <option value="down">Down</option>
                <option value="upDown">Up Down</option>
                <option value="insideOut">Inside Out</option>
                <option value="random">Random</option>
                <option value="chord">Chord</option>
              </select>
            </label>
          </div>
        </div>

        <div className="relative select-none glass-deep p-3 overflow-x-auto">
          <div className="mb-2 flex items-center gap-1 flex-wrap">
            {NOTE_NAMES.map((name, pc) => (
              <button
                key={`root-${name}`}
                type="button"
                className={`te-btn ${rootPc === pc ? "te-btn-rec" : ""}`}
                onClick={() => setRootPc(pc)}
              >
                {name}
              </button>
            ))}
          </div>
          <div className="relative min-w-[1220px] h-[240px]">
            <div className="flex h-full">
              {whiteNotes.map((note) => (
                <div key={note} className="flex-1">
                  <Key
                    note={note}
                    noteLabel={noteName(note)}
                    shortcutLabel={shortcutByNote.get(note)?.label ?? ""}
                    active={pressedNotes.has(note)}
                    onPress={pressNoteImmediate}
                    onRelease={releaseNoteImmediate}
                  />
                </div>
              ))}
            </div>
            {blackKeys.map((k) => (
              <div key={k.note} className="absolute top-0 -translate-x-1/2" style={{ left: `${k.leftPercent}%` }}>
                <Key
                  note={k.note}
                  noteLabel={noteName(k.note)}
                  shortcutLabel={shortcutByNote.get(k.note)?.label ?? ""}
                  black
                  active={pressedNotes.has(k.note)}
                  onPress={pressNoteImmediate}
                  onRelease={releaseNoteImmediate}
                />
              </div>
            ))}
          </div>
        </div>

        <div className="glass-surface p-3">
          <h3 className="te-title mb-2">Voicing Engine</h3>
          <label className="te-label text-xs">Spread {spread.toFixed(2)}
            <input className="te-slider w-full" type="range" min={0} max={1} step={0.01} value={spread} onChange={(e) => setSpread(Number(e.target.value))} />
          </label>
          <label className="te-label text-xs">Inversion {inversion}
            <input className="te-slider w-full" type="range" min={0} max={4} step={1} value={inversion} onChange={(e) => setInversion(Number(e.target.value))} />
          </label>
          <label className="te-label text-xs">Density {density.toFixed(2)}
            <input className="te-slider w-full" type="range" min={0} max={1} step={0.01} value={density} onChange={(e) => setDensity(Number(e.target.value))} />
          </label>
          <label className="te-label text-xs">Bass Emphasis {bassEmphasis.toFixed(2)}
            <input className="te-slider w-full" type="range" min={0} max={1} step={0.01} value={bassEmphasis} onChange={(e) => setBassEmphasis(Number(e.target.value))} />
          </label>
          <label className="te-label text-xs">Top Emphasis {topEmphasis.toFixed(2)}
            <input className="te-slider w-full" type="range" min={0} max={1} step={0.01} value={topEmphasis} onChange={(e) => setTopEmphasis(Number(e.target.value))} />
          </label>
          <label className="te-label text-xs">Humanize {voicingHumanize.toFixed(2)}
            <input className="te-slider w-full" type="range" min={0} max={1} step={0.01} value={voicingHumanize} onChange={(e) => setVoicingHumanize(Number(e.target.value))} />
          </label>
          <div className="mt-3 glass-deep p-2">
            <div className="te-label text-[10px] mb-2">Voicing Wheel</div>
            <div className="relative h-[210px] rounded-lg border border-zinc-800 bg-zinc-950 overflow-hidden">
              <svg viewBox="0 0 200 200" className="w-full h-full">
                <circle cx="100" cy="100" r="84" fill="none" stroke="rgba(63,63,70,0.65)" strokeWidth="1" />
                <circle cx="100" cy="100" r="60" fill="none" stroke="rgba(63,63,70,0.45)" strokeWidth="1" />
                <circle cx="100" cy="100" r="38" fill="none" stroke="rgba(63,63,70,0.35)" strokeWidth="1" />
                {harmonicOrbits.map((p) => (
                  <line
                    key={`line-${p.note}`}
                    x1="100"
                    y1="100"
                    x2={p.x}
                    y2={p.y}
                    stroke="rgba(251,191,36,0.28)"
                    strokeWidth="1"
                  />
                ))}
                {harmonicOrbits.map((p, idx) => (
                  <g key={`orb-${p.note}-${idx}`}>
                    <circle cx={p.x} cy={p.y} r="5.6" fill="rgba(251,191,36,0.92)" />
                    <text
                      x={p.x}
                      y={p.y + 12}
                      textAnchor="middle"
                      fontSize="7"
                      fill="rgba(245,245,245,0.9)"
                    >
                      {NOTE_NAMES[((p.note % 12) + 12) % 12]}
                    </text>
                  </g>
                ))}
                <circle cx="100" cy="100" r="8.5" fill="rgba(161,161,170,0.95)" />
                <text x="100" y="103" textAnchor="middle" fontSize="7" fill="rgba(9,9,11,0.95)">
                  {NOTE_NAMES[rootPc]}
                </text>
              </svg>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Keyboard;
