import React, { useEffect } from "react";
import { SynthProvider, useSynth } from "./context/SynthContext";
import Keyboard from "./components/Keyboard";
import OscillatorPanel from "./components/OscillatorPanel";
import Mixer from "./components/Mixer";
import Scope from "./components/Scope";
import TapeDeck from "./components/TapeDeck";

const Layout: React.FC = () => {
  const { connect, ready } = useSynth();

  // connect WebSocket on mount
  useEffect(() => {
    connect();
  }, [connect]);

  return (
    <div className="h-screen w-screen bg-zinc-950 text-zinc-100 p-4 overflow-hidden">
      <div className="h-full w-full max-w-[2600px] mx-auto rounded-3xl border border-zinc-700 bg-gradient-to-b from-zinc-900 to-zinc-950 shadow-2xl p-4 flex flex-col gap-4 overflow-auto">
        <header className="te-panel flex-row items-center justify-between">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">SYNTH-01</h1>
            <p className="text-xs text-zinc-400 uppercase tracking-[0.2em]">
              Warm Analog Performance Synth
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className={`te-led ${ready ? "te-led-on" : ""}`} />
            <span className="te-label">{ready ? "Connected" : "Offline"}</span>
          </div>
        </header>

        <div className="grid grid-cols-1 2xl:grid-cols-[minmax(0,1fr)_500px] gap-4 items-start">
          <section className="flex flex-col gap-4">
            <div className="te-panel min-h-0 flex-col">
              <h2 className="te-title mb-3">Scope</h2>
              <div className="h-[220px]">
                <Scope />
              </div>
            </div>

            <section>
              <Keyboard />
            </section>

            <section>
              <TapeDeck />
            </section>
          </section>

          <aside>
            <div className="flex flex-col gap-4">
              <OscillatorPanel />
              <Mixer />
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
};

const App: React.FC = () => (
  <SynthProvider>
    <Layout />
  </SynthProvider>
);

export default App;

