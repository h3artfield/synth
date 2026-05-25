import React, { useState, useEffect, useRef } from "react";
import { useSynth } from "../context/SynthContext";

/**
 * Mixer – master volume fader and simple level meter (peak hold).
 * Sends `/param_change` REST to backend path `master.volume` (0-1).
 */

const Mixer: React.FC = () => {
  const {
    ready,
    sendParam,
    vocoderEnabled,
    vocoderStatus,
    vocoderAmount,
    vocoderInputLevel,
    vocoderInputDb,
    vocoderInputClip,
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
    setVocoderInputDeviceId,
    refreshVocoderInputDevices,
    setVocoderEnabled,
    setVocoderAmount,
  } = useSynth();
  const keyOptions = [
    "C major", "G major", "D major", "A major", "E major", "B major", "F# major",
    "F major", "Bb major", "Eb major", "Ab major", "Db major",
    "A minor", "E minor", "B minor", "F# minor", "C# minor", "G# minor", "D# minor",
    "D minor", "G minor", "C minor", "F minor", "Bb minor",
  ];
  const [vol, setVol] = useState(0.7);
  const [masterPeak, setMasterPeak] = useState(0);
  const [inputPeak, setInputPeak] = useState(0);
  const masterPeakLevelRef = useRef(0);
  const masterPeakHoldUntilRef = useRef(0);
  const inputPeakLevelRef = useRef(0);
  const inputPeakHoldUntilRef = useRef(0);

  // Send volume to backend
  useEffect(() => {
    if (ready) sendParam("master.volume", vol);
  }, [vol, ready, sendParam]);

  const dbToMeterPercent = (db: number) => {
    const clamped = Math.max(-60, Math.min(0, db));
    return ((clamped + 60) / 60) * 100;
  };
  const levelToMeterPercent = (level: number) => Math.max(0, Math.min(100, level * 100));
  const meterColor = (db: number, clip: boolean) => {
    if (clip || db > -3) return "bg-red-500";
    if (db > -12) return "bg-amber-400";
    return "bg-emerald-400";
  };

  useEffect(() => {
    const now = performance.now();
    let heldPeak = masterPeakLevelRef.current;
    if (masterOutputLevel >= heldPeak || now >= masterPeakHoldUntilRef.current) {
      heldPeak = masterOutputLevel;
      masterPeakHoldUntilRef.current = now + 1200;
    }
    masterPeakLevelRef.current = heldPeak;
    setMasterPeak(heldPeak);
  }, [masterOutputLevel]);

  useEffect(() => {
    const now = performance.now();
    let heldPeak = inputPeakLevelRef.current;
    if (vocoderInputLevel >= heldPeak || now >= inputPeakHoldUntilRef.current) {
      heldPeak = vocoderInputLevel;
      inputPeakHoldUntilRef.current = now + 1200;
    }
    inputPeakLevelRef.current = heldPeak;
    setInputPeak(heldPeak);
  }, [vocoderInputLevel]);

  const resetAllMeterIndicators = () => {
    resetClipIndicators();
    masterPeakLevelRef.current = 0;
    masterPeakHoldUntilRef.current = 0;
    inputPeakLevelRef.current = 0;
    inputPeakHoldUntilRef.current = 0;
    setMasterPeak(0);
    setInputPeak(0);
  };

  return (
    <div className="te-panel flex flex-col gap-4">
      <h2 className="te-title">Master</h2>
      <label className="flex items-center gap-2 text-sm">
        <span className="te-label">Volume</span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={vol}
          onChange={(e) => setVol(Number(e.target.value))}
          className="te-slider flex-1"
        />
        <span className="te-value">{vol.toFixed(2)}</span>
      </label>
      <div className="flex items-center justify-between gap-2">
        <span className="te-label">Master</span>
        <span className="te-value text-xs">{masterOutputDb.toFixed(1)} dBFS</span>
      </div>
      <div className="te-meter h-4 w-full rounded overflow-hidden relative">
        <div
          className={`absolute left-0 top-0 h-full transition-all ${meterColor(masterOutputDb, masterOutputClip)}`}
          style={{ width: `${Math.max(masterOutputLevel * 100, dbToMeterPercent(masterOutputDb))}%` }}
        />
        <div
          className="absolute top-0 h-full w-[2px] bg-zinc-100/90"
          style={{ left: `calc(${levelToMeterPercent(masterPeak)}% - 1px)` }}
        />
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className={`te-btn ${masterOutputClip ? "te-btn-rec" : ""}`}>Master Clip</span>
        <button type="button" className="te-btn" onClick={resetAllMeterIndicators}>
          Reset Clips
        </button>
      </div>
      <div className="glass-surface p-2 flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="te-label">Vocoder / AutoTune</span>
          <div className="flex items-center gap-2">
            <button type="button" className="te-btn" onClick={() => void refreshVocoderInputDevices()}>
              Refresh Inputs
            </button>
            <button
              type="button"
              className={`te-btn ${vocoderEnabled ? "te-btn-rec" : ""}`}
              onClick={() => {
                void setVocoderEnabled(!vocoderEnabled);
              }}
            >
              {vocoderEnabled ? "Vocoder On" : "Enable Mic Vocoder"}
            </button>
          </div>
        </div>
        <label className="flex flex-col gap-1 text-sm">
          <span className="te-label">Mic Input</span>
          <select
            value={vocoderInputDeviceId}
            className="te-select"
            onChange={(e) => setVocoderInputDeviceId(e.target.value)}
          >
            {vocoderInputDevices.length === 0 && <option value="">No mic inputs detected</option>}
            {vocoderInputDevices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="te-label">Input Trim {micInputTrim.toFixed(2)}x</span>
          <input
            type="range"
            min={0.15}
            max={2}
            step={0.01}
            value={micInputTrim}
            onChange={(e) => setMicInputTrim(Number(e.target.value))}
            className="te-slider"
          />
          <span className="text-[10px] text-zinc-400">Lower this if Input Clip stays red.</span>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="te-label">Tune Amount {vocoderAmount.toFixed(2)}</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={vocoderAmount}
            onChange={(e) => setVocoderAmount(Number(e.target.value))}
            className="te-slider"
          />
        </label>
        <label className="flex items-center justify-between text-sm">
          <span className="te-label">Talk Box Color</span>
          <button
            type="button"
            className={`te-btn ${talkboxEnabled ? "te-btn-rec" : ""}`}
            onClick={() => setTalkboxEnabled(!talkboxEnabled)}
          >
            {talkboxEnabled ? "TalkBox On" : "TalkBox Off"}
          </button>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="te-label">AutoTune Key</span>
          <select value={autoTuneKey} className="te-select" onChange={(e) => setAutoTuneKey(e.target.value)} disabled={!keyLockEnabled}>
            {keyOptions.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center justify-between text-sm">
          <span className="te-label">Key Lock</span>
          <button
            type="button"
            className={`te-btn ${keyLockEnabled ? "te-btn-rec" : ""}`}
            onClick={() => setKeyLockEnabled(!keyLockEnabled)}
          >
            {keyLockEnabled ? "On" : "Off"}
          </button>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="te-label">Correction Mode</span>
          <select
            value={keyLockEnabled ? autoTuneMode : "chromatic"}
            className="te-select"
            onChange={(e) => setAutoTuneMode(e.target.value as "scale" | "chromatic")}
            disabled={!keyLockEnabled}
          >
            <option value="scale">Scale (key-safe)</option>
            <option value="chromatic">Chromatic (nearest semitone)</option>
          </select>
          <span className="text-[10px] text-zinc-400">
            Chromatic ignores key. Scale uses selected key.
          </span>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="te-label">Input Type</span>
          <select value={autoTuneInputType} className="te-select" onChange={(e) => setAutoTuneInputType(e.target.value as "low_male" | "alto_tenor")}>
            <option value="low_male">Low Male</option>
            <option value="alto_tenor">Alto/Tenor</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="te-label">Tracking</span>
          <select value={trackingMode} className="te-select" onChange={(e) => setTrackingMode(e.target.value as "fast" | "active")}>
            <option value="fast">Fast</option>
            <option value="active">Active</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="te-label">Retune Speed {Math.round(retuneSpeedMs)}ms</span>
          <input
            type="range"
            min={0}
            max={120}
            step={1}
            value={retuneSpeedMs}
            onChange={(e) => setRetuneSpeedMs(Number(e.target.value))}
            className="te-slider"
          />
          <span className="text-[10px] text-zinc-400">Classic hard tune: 0-10ms</span>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="te-label">Humanize {humanize.toFixed(2)}</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={humanize}
            onChange={(e) => setHumanize(Number(e.target.value))}
            className="te-slider"
          />
        </label>
        <label className="flex items-center justify-between text-sm">
          <span className="te-label">Robot FX</span>
          <button
            type="button"
            className={`te-btn ${robotFxEnabled ? "te-btn-rec" : ""}`}
            onClick={() => setRobotFxEnabled(!robotFxEnabled)}
          >
            {robotFxEnabled ? "On" : "Off"}
          </button>
        </label>
        <label className="flex items-center justify-between text-sm">
          <span className="te-label">Hard Tune Profile</span>
          <button
            type="button"
            className="te-btn"
            onClick={() => setHardTuneEnabled(true)}
          >
            Apply
          </button>
        </label>
        <div className="glass-deep p-2 overflow-x-auto">
          <div className="te-label mb-2">Vocal Vibe Controls</div>
          <div className="flex flex-nowrap items-end gap-3 min-w-[980px]">
            <label className="flex flex-col gap-1 text-sm w-[150px]">
              <span className="te-label">Lyric Clarity {lyricClarity.toFixed(2)}</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={lyricClarity}
                onChange={(e) => setLyricClarity(Number(e.target.value))}
                className="te-slider"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm w-[150px]">
              <span className="te-label">Formant {fxFormant.toFixed(2)}</span>
              <input type="range" min={0} max={1} step={0.01} value={fxFormant} onChange={(e) => setFxFormant(Number(e.target.value))} className="te-slider" />
            </label>
            <label className="flex flex-col gap-1 text-sm w-[150px]">
              <span className="te-label">Drive {fxDrive.toFixed(2)}</span>
              <input type="range" min={0} max={1} step={0.01} value={fxDrive} onChange={(e) => setFxDrive(Number(e.target.value))} className="te-slider" />
            </label>
            <label className="flex flex-col gap-1 text-sm w-[150px]">
              <span className="te-label">Echo {fxEcho.toFixed(2)}</span>
              <input type="range" min={0} max={1} step={0.01} value={fxEcho} onChange={(e) => setFxEcho(Number(e.target.value))} className="te-slider" />
            </label>
            <label className="flex flex-col gap-1 text-sm w-[150px]">
              <span className="te-label">Color {fxColor.toFixed(2)}</span>
              <input type="range" min={0} max={1} step={0.01} value={fxColor} onChange={(e) => setFxColor(Number(e.target.value))} className="te-slider" />
            </label>
            <button type="button" className="te-btn" onClick={randomizeVocalVibe}>
              Randomize Vibe
            </button>
            <button type="button" className="te-btn" onClick={applyRunawayPreset}>
              Apply Runaway Preset
            </button>
          </div>
        </div>
        <span className="te-value text-xs">Status: {vocoderStatus}</span>
        <div className="flex items-center justify-between gap-2">
          <span className="te-label">Input</span>
          <span className="te-value text-xs">{vocoderInputDb.toFixed(1)} dBFS</span>
        </div>
        <div className="te-meter h-3 w-full rounded overflow-hidden relative">
          <div
            className={`absolute left-0 top-0 h-full transition-all ${meterColor(vocoderInputDb, vocoderInputClip)}`}
            style={{ width: `${Math.max(Math.round(vocoderInputLevel * 100), dbToMeterPercent(vocoderInputDb))}%` }}
          />
          <div
            className="absolute top-0 h-full w-[2px] bg-zinc-100/90"
            style={{ left: `calc(${levelToMeterPercent(inputPeak)}% - 1px)` }}
          />
        </div>
        <span className={`te-btn ${vocoderInputClip ? "te-btn-rec" : ""}`}>Input Clip</span>
        <div className="grid grid-cols-3 gap-2 text-xs">
          <div className="info-tile">
            <div className="te-label">Detected</div>
            <div className="te-value">{detectedNote}</div>
          </div>
          <div className="info-tile">
            <div className="te-label">Corrected</div>
            <div className="te-value">{correctedNote}</div>
          </div>
          <div className="info-tile">
            <div className="te-label">Cents</div>
            <div className="te-value">{pitchOffsetCents >= 0 ? `+${pitchOffsetCents}` : pitchOffsetCents}</div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Mixer;
