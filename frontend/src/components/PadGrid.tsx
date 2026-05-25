import React from "react";
import { useSynth } from "../context/SynthContext";

/**
 * 4×4 RGB pad grid – triggers note‑on/off via SynthContext.
 * Pads map to a fixed MIDI note set (60‑75) for MVP.
 */

const NOTES = Array.from({ length: 16 }, (_, i) => 60 + i); // C4‑D#5

const Pad: React.FC<{ idx: number }> = ({ idx }) => {
  const { voices, sendNoteOn, sendNoteOff } = useSynth();
  const note = NOTES[idx];
  const active = voices.some((v) => v.active && v.note === note);

  const handleMouseDown = () => sendNoteOn(note, 1);
  const handleMouseUp = () => sendNoteOff(note);

  return (
    <button
      onMouseDown={handleMouseDown}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      className={`flex items-center justify-center aspect-square rounded-xl text-xs font-semibold select-none shadow-md transition-transform active:translate-y-0.5 border ${
        active ? "bg-orange-400 text-black border-orange-100" : "bg-zinc-700 hover:bg-zinc-600 border-zinc-500 text-zinc-100"
      }`}
    >
      {note}
    </button>
  );
};

const PadGrid: React.FC = () => (
  <div className="grid grid-cols-4 gap-3 te-panel">
    {Array.from({ length: 16 }).map((_, i) => (
      <Pad key={i} idx={i} />
    ))}
  </div>
);

export default PadGrid;
