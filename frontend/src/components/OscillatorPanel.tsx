import React, { useEffect, useState } from "react";
import { useSynth } from "../context/SynthContext";

const waveforms = ["sine", "triangle", "saw", "square", "pulse", "noise"] as const;
type Waveform = typeof waveforms[number];
type EngineTab = "analog" | "fm" | "ep";

const OscillatorPanel: React.FC = () => {
  const { ready, sendParam } = useSynth();
  const [engineTab, setEngineTab] = useState<EngineTab>("analog");
  const [selected, setSelected] = useState<Waveform[]>(["saw"]);
  const [drive, setDrive] = useState(0.22);
  const [cutoff, setCutoff] = useState(1400);
  const [res, setRes] = useState(0.32);
  const [fmIndex, setFmIndex] = useState(0.45);
  const [fmRatio, setFmRatio] = useState(1.5);
  const [epTone, setEpTone] = useState(0.55);
  const [epBark, setEpBark] = useState(0.28);
  const [fxDelay, setFxDelay] = useState(0.24);
  const [fxReverb, setFxReverb] = useState(0.36);
  const [fxChorus, setFxChorus] = useState(0.3);
  const [fxSat, setFxSat] = useState(0.2);
  const [fxWidth, setFxWidth] = useState(0.52);
  const [macroA, setMacroA] = useState(0.5);
  const [macroB, setMacroB] = useState(0.45);
  const [motion, setMotion] = useState(0.35);

  useEffect(() => {
    if (ready) sendParam("osc1.waveform", selected.join(","));
  }, [selected, ready, sendParam]);

  useEffect(() => {
    if (!ready) return;
    sendParam("engine.mode", engineTab);
  }, [engineTab, ready, sendParam]);

  useEffect(() => {
    if (!ready) return;
    sendParam("filterA.drive", drive);
    sendParam("filterA.cutoff", cutoff);
    sendParam("filterA.resonance", res);
  }, [cutoff, drive, ready, res, sendParam]);

  useEffect(() => {
    if (!ready) return;
    sendParam("engine.fm_index", fmIndex);
    sendParam("engine.fm_ratio", fmRatio);
    sendParam("engine.ep_tone", epTone);
    sendParam("engine.ep_bark", epBark);
  }, [epBark, epTone, fmIndex, fmRatio, ready, sendParam]);

  return (
    <div className="te-panel synth-rack relative overflow-hidden flex flex-col gap-3">
      <div className="synth-rack-glow" />
      <div className="flex items-center justify-between">
        <h2 className="te-title">Synth Engines</h2>
        <span className="te-label">Engine Rack</span>
      </div>

      <div className="grid grid-cols-3 gap-2 rounded-xl border border-zinc-700/70 bg-zinc-950/50 p-1">
        <button type="button" className={`te-btn synth-tab ${engineTab === "analog" ? "synth-tab-on" : ""}`} onClick={() => setEngineTab("analog")}>
          Analog
        </button>
        <button type="button" className={`te-btn synth-tab ${engineTab === "fm" ? "synth-tab-on" : ""}`} onClick={() => setEngineTab("fm")}>
          FM
        </button>
        <button type="button" className={`te-btn synth-tab ${engineTab === "ep" ? "synth-tab-on" : ""}`} onClick={() => setEngineTab("ep")}>
          Electric Piano
        </button>
      </div>

      <div className="synth-section">
        <div className="synth-section-title">Engine Parameters</div>
        {engineTab === "analog" && (
          <>
            <div className="text-sm flex flex-col gap-2">
              <span className="te-label">Oscillator Blend (multi-select)</span>
              <div className="grid grid-cols-3 gap-2">
                {waveforms.map((w) => {
                  const active = selected.includes(w);
                  return (
                    <button
                      key={w}
                      type="button"
                      className={`te-chip ${active ? "te-chip-on" : ""}`}
                      onClick={() => {
                        setSelected((prev) => {
                          if (prev.includes(w)) {
                            const next = prev.filter((x) => x !== w);
                            return next.length > 0 ? next : prev;
                          }
                          return [...prev, w];
                        });
                      }}
                    >
                      {w}
                    </button>
                  );
                })}
              </div>
            </div>
            <label className="flex flex-col gap-1 text-sm">
              <span className="te-label">Drive {drive.toFixed(2)}</span>
              <input type="range" min={0} max={0.9} step={0.01} value={drive} onChange={(e) => setDrive(Number(e.target.value))} className="te-slider" />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="te-label">Cutoff {cutoff.toFixed(0)} Hz</span>
              <input type="range" min={60} max={16000} step={1} value={cutoff} onChange={(e) => setCutoff(Number(e.target.value))} className="te-slider" />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="te-label">Resonance {res.toFixed(2)}</span>
              <input type="range" min={0.05} max={0.98} step={0.01} value={res} onChange={(e) => setRes(Number(e.target.value))} className="te-slider" />
            </label>
          </>
        )}

        {engineTab === "fm" && (
          <>
            <label className="flex flex-col gap-1 text-sm">
              <span className="te-label">Mod Index {fmIndex.toFixed(2)}</span>
              <input type="range" min={0} max={1} step={0.01} value={fmIndex} onChange={(e) => setFmIndex(Number(e.target.value))} className="te-slider" />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="te-label">Carrier:Mod Ratio {fmRatio.toFixed(2)}</span>
              <input type="range" min={0.5} max={8} step={0.01} value={fmRatio} onChange={(e) => setFmRatio(Number(e.target.value))} className="te-slider" />
            </label>
            <p className="te-label text-xs">FM now uses true carrier/modulator voice synthesis in local audio engine.</p>
          </>
        )}

        {engineTab === "ep" && (
          <>
            <label className="flex flex-col gap-1 text-sm">
              <span className="te-label">Tine Tone {epTone.toFixed(2)}</span>
              <input type="range" min={0} max={1} step={0.01} value={epTone} onChange={(e) => setEpTone(Number(e.target.value))} className="te-slider" />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="te-label">Reed Bark {epBark.toFixed(2)}</span>
              <input type="range" min={0} max={1} step={0.01} value={epBark} onChange={(e) => setEpBark(Number(e.target.value))} className="te-slider" />
            </label>
            <p className="te-label text-xs">EP now uses dedicated tine-style envelope/filter profile in local audio engine.</p>
          </>
        )}
      </div>

      <div className="synth-section">
        <h3 className="te-title text-base">FX Bus</h3>
        <div className="grid grid-cols-2 gap-2">
          <label className="te-label text-xs">Delay {fxDelay.toFixed(2)}<input type="range" min={0} max={1} step={0.01} value={fxDelay} onChange={(e) => setFxDelay(Number(e.target.value))} className="te-slider w-full" /></label>
          <label className="te-label text-xs">Reverb {fxReverb.toFixed(2)}<input type="range" min={0} max={1} step={0.01} value={fxReverb} onChange={(e) => setFxReverb(Number(e.target.value))} className="te-slider w-full" /></label>
          <label className="te-label text-xs">Chorus {fxChorus.toFixed(2)}<input type="range" min={0} max={1} step={0.01} value={fxChorus} onChange={(e) => setFxChorus(Number(e.target.value))} className="te-slider w-full" /></label>
          <label className="te-label text-xs">Saturation {fxSat.toFixed(2)}<input type="range" min={0} max={1} step={0.01} value={fxSat} onChange={(e) => setFxSat(Number(e.target.value))} className="te-slider w-full" /></label>
        </div>
        <label className="te-label text-xs">Stereo Width {fxWidth.toFixed(2)}<input type="range" min={0} max={1} step={0.01} value={fxWidth} onChange={(e) => setFxWidth(Number(e.target.value))} className="te-slider w-full" /></label>
      </div>

      <div className="synth-section">
        <h3 className="te-title text-base">Performance Macros</h3>
        <label className="te-label text-xs">Macro A {macroA.toFixed(2)}<input type="range" min={0} max={1} step={0.01} value={macroA} onChange={(e) => setMacroA(Number(e.target.value))} className="te-slider w-full" /></label>
        <label className="te-label text-xs">Macro B {macroB.toFixed(2)}<input type="range" min={0} max={1} step={0.01} value={macroB} onChange={(e) => setMacroB(Number(e.target.value))} className="te-slider w-full" /></label>
        <label className="te-label text-xs">Motion {motion.toFixed(2)}<input type="range" min={0} max={1} step={0.01} value={motion} onChange={(e) => setMotion(Number(e.target.value))} className="te-slider w-full" /></label>
      </div>
    </div>
  );
};

export default OscillatorPanel;
