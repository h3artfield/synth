import React, { useState } from "react";
import { useSynth } from "../context/SynthContext";

/**
 * Minimal 4-slot modulation matrix UI.
 * Sends REST `/route_add` and `/route_remove`.
 */

function post(path: string, body: any) {
  fetch(`http://localhost:8000/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const sources = ["lfo1", "lfo2", "macro1", "macro2"];
const targets = [
  "voice0.pitch",
  "filterA.cutoff",
  "filterA.resonance",
  "osc1.detune",
];

const ModMatrix: React.FC = () => {
  const [rows, setRows] = useState([
    { src: "lfo1", dest: "voice0.pitch", depth: 1 },
  ]);

  const addRoute = () => {
    setRows([...rows, { src: sources[0], dest: targets[0], depth: 1 }]);
  };

  const updateRow = (idx: number, key: string, value: any) => {
    const copy = [...rows];
    (copy as any)[idx][key] = value;
    setRows(copy);
    post("route_add", copy[idx]);
  };

  const removeRow = (idx: number) => {
    const r = rows[idx];
    post("route_remove", r);
    setRows(rows.filter((_, i) => i !== idx));
  };

  return (
    <div className="bg-zinc-800 rounded-lg p-4 shadow-inner flex flex-col gap-4 mt-4">
      <h2 className="text-lg font-semibold">Mod Matrix</h2>
      {rows.map((r, i) => (
        <div key={i} className="flex items-center gap-2">
          <select
            value={r.src}
            onChange={(e) => updateRow(i, "src", e.target.value)}
            className="bg-zinc-700 rounded p-1 text-sm"
          >
            {sources.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          →
          <select
            value={r.dest}
            onChange={(e) => updateRow(i, "dest", e.target.value)}
            className="bg-zinc-700 rounded p-1 text-sm"
          >
            {targets.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          <input
            type="number"
            step={0.1}
            value={r.depth}
            onChange={(e) => updateRow(i, "depth", Number(e.target.value))}
            className="w-20 bg-zinc-700 rounded p-1 text-sm"
          />
          <button
            onClick={() => removeRow(i)}
            className="text-red-400 hover:text-red-300 text-xs"
          >
            ✕
          </button>
        </div>
      ))}
      <button
        onClick={addRoute}
        className="text-emerald-400 hover:text-emerald-300 text-sm self-start"
      >
        + add route
      </button>
    </div>
  );
};

export default ModMatrix;
