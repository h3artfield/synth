import React, { useState } from "react";
import { useSynth } from "../context/SynthContext";

/**
 * TR-REC style 16‑step sequencer row for a single MIDI note (kick demo).
 * Sends `/sequencer/clip` REST on every change.
 */

function postClip(steps: boolean[]) {
  const events = steps
    .map((on, i) => (on ? { step: i, note: 36, velocity: 1, length: 4, channel: 0 } : null))
    .filter(Boolean);
  fetch("http://localhost:8000/clip", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pad: 0, events }),
  });
}

const Sequencer: React.FC = () => {
  const [steps, setSteps] = useState<Array<boolean>>(Array(16).fill(false));

  const toggle = (idx: number) => {
    const arr = [...steps];
    arr[idx] = !arr[idx];
    setSteps(arr);
    postClip(arr);
  };

  return (
    <div className="bg-zinc-800 rounded-lg p-4 shadow-inner flex flex-col gap-4 mt-4">
      <h2 className="text-lg font-semibold">Sequencer (Kick)</h2>
      <div className="grid grid-cols-16 gap-1">
        {steps.map((on, i) => (
          <button
            key={i}
            onClick={() => toggle(i)}
            className={`aspect-square rounded-sm text-xs ${
              on ? "bg-emerald-500" : "bg-zinc-600 hover:bg-zinc-500"}
            `}
          >
            {i + 1}
          </button>
        ))}
      </div>
    </div>
  );
};

export default Sequencer;
