import React, { useState, useEffect } from "react";
import { useSynth } from "../context/SynthContext";

/**
 * FilterPanel – controls global low-pass cutoff & resonance via REST `/param_change`.
 * For MVP we simply POST to the FastAPI endpoint; SynthContext doesn’t yet expose
 * a param-change helper.
 */

const FilterPanel: React.FC = () => {
  const [cutoff, setCutoff] = useState(1000);
  const [res, setRes] = useState(0.3);
  const { ready, sendParam } = useSynth();

  // send param on change debounce
  useEffect(() => {
    if (!ready) return;
    sendParam("filterA.cutoff", cutoff);
  }, [cutoff, ready, sendParam]);

  useEffect(() => {
    if (!ready) return;
    sendParam("filterA.resonance", res);
  }, [res, ready, sendParam]);

  return (
    <div className="te-panel flex flex-col gap-4">
      <h2 className="te-title">Filter</h2>
      <label className="flex flex-col gap-1 text-sm">
        <span className="te-label">Cutoff {cutoff.toFixed(0)} Hz</span>
        <input
          type="range"
          min={40}
          max={16000}
          step={1}
          value={cutoff}
          onChange={(e) => setCutoff(Number(e.target.value))}
          className="te-slider"
        />
      </label>

      <label className="flex flex-col gap-1 text-sm">
        <span className="te-label">Resonance {res.toFixed(2)}</span>
        <input
          type="range"
          min={0.05}
          max={0.98}
          step={0.01}
          value={res}
          onChange={(e) => setRes(Number(e.target.value))}
          className="te-slider"
        />
      </label>
    </div>
  );
};

export default FilterPanel;
