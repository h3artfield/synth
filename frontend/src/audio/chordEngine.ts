export const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export const CHORD_FORMULAS = {
  major: [0, 4, 7],
  minor: [0, 3, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  sus2: [0, 2, 7],
  sus4: [0, 5, 7],
  m7: [0, 3, 7, 10],
  dom7: [0, 4, 7, 10],
  maj7: [0, 4, 7, 11],
  add9: [0, 4, 7, 14],
  nine: [0, 4, 7, 10, 14],
} as const;

export type ChordType = keyof typeof CHORD_FORMULAS;

export const CHORD_BUTTONS: Array<{ id: ChordType; label: string }> = [
  { id: "major", label: "Major" },
  { id: "minor", label: "Minor" },
  { id: "dim", label: "Dim" },
  { id: "sus2", label: "Sus2" },
  { id: "sus4", label: "Sus4" },
  { id: "maj7", label: "M7" },
  { id: "m7", label: "m7" },
  { id: "dom7", label: "7" },
  { id: "add9", label: "Add9" },
  { id: "nine", label: "9" },
  { id: "aug", label: "Aug" },
];

type VoicingParams = {
  inversion: number;
  spread: number;
  density: number;
  bassEmphasis: number;
  topEmphasis: number;
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export const buildVoicedChord = (
  root: number,
  chordType: ChordType,
  chordMode: boolean,
  voicing: VoicingParams
) => {
  if (!chordMode) return [root];

  let intervals = [...CHORD_FORMULAS[chordType]];

  if (voicing.density < 0.5 && intervals.length > 3) {
    intervals = intervals.filter((_, idx) => idx < 3 || idx === intervals.length - 1);
  }
  if (voicing.density < 0.28 && intervals.length > 2) {
    intervals = intervals.filter((_, idx) => idx !== 2);
  }

  const inv = clamp(Math.round(voicing.inversion), 0, 4);
  for (let i = 0; i < inv && intervals.length > 1; i++) {
    const moved = intervals.shift();
    if (moved !== undefined) intervals.push(moved + 12);
  }

  const spreadSemis = Math.round(voicing.spread * 18);
  intervals = intervals.map((intv, idx) => {
    if (idx === 0 || intervals.length <= 1) return intv;
    return intv + Math.round((spreadSemis * idx) / (intervals.length - 1));
  });

  const notes = intervals.map((intv) => clamp(root + intv, 12, 120));
  if (voicing.bassEmphasis > 0.35) {
    notes.unshift(clamp(root - 12, 12, 108));
  }
  if (voicing.topEmphasis > 0.7) {
    notes.push(clamp(notes[notes.length - 1] + 12, 12, 120));
  }
  return Array.from(new Set(notes)).sort((a, b) => a - b);
};

export const chordDisplayName = (rootPc: number, chordType: ChordType) => `${NOTE_NAMES[((rootPc % 12) + 12) % 12]} ${chordType.toUpperCase()}`;

