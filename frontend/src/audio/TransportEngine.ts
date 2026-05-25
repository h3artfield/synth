export type TransportRange = { startMs: number; endMs: number };

export type TransportEvent = {
  part: number;
  timeMs: number;
  type: "on" | "off";
  note: number;
  velocity?: number;
};

type TransportCallbacks = {
  onEvent?: (event: TransportEvent, whenSec: number) => void;
  onStop?: () => void;
};

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

const sortedRange = (range: TransportRange): TransportRange => ({
  startMs: Math.min(range.startMs, range.endMs),
  endMs: Math.max(range.startMs, range.endMs),
});

const inRange = (timeMs: number, range: TransportRange) => timeMs >= range.startMs && timeMs < range.endMs;

export class TransportEngine {
  private readonly getAudioContext: () => Promise<AudioContext | null>;
  private callbacks: TransportCallbacks;
  private isPlaying = false;
  private durationMs = 8000;
  private timelineOffsetMs = 0;
  private transportStartSec = 0;
  private tickTimer: number | null = null;
  private source: AudioBufferSourceNode | null = null;
  private buffer: AudioBuffer | null = null;
  private gainNode: GainNode | null = null;
  private audioContext: AudioContext | null = null;
  private events: TransportEvent[] = [];
  private scheduledEventIndex = 0;
  private cuts: TransportRange[] = [];
  private fadeIns: TransportRange[] = [];
  private fadeOuts: TransportRange[] = [];
  private readonly lookaheadMs = 160;
  private readonly schedulerMs = 25;

  constructor(getAudioContext: () => Promise<AudioContext | null>, callbacks: TransportCallbacks = {}) {
    this.getAudioContext = getAudioContext;
    this.callbacks = callbacks;
  }

  setCallbacks(callbacks: TransportCallbacks) {
    this.callbacks = callbacks;
  }

  setBuffer(buffer: AudioBuffer | null) {
    this.buffer = buffer;
  }

  setDurationMs(durationMs: number) {
    this.durationMs = Math.max(1000, durationMs);
  }

  setEvents(events: TransportEvent[]) {
    // For equal timestamps, process note-off before note-on to avoid blip retrigger cuts.
    this.events = [...events].sort((a, b) => a.timeMs - b.timeMs || (a.type === "off" ? -1 : 1));
    const now = this.getTimelineMs();
    this.scheduledEventIndex = this.findFirstEventAtOrAfter(now);
  }

  setEdits(cuts: TransportRange[], fadeIns: TransportRange[], fadeOuts: TransportRange[]) {
    this.cuts = cuts.map(sortedRange).sort((a, b) => a.startMs - b.startMs);
    this.fadeIns = fadeIns.map(sortedRange);
    this.fadeOuts = fadeOuts.map(sortedRange);
  }

  async play(startMs?: number, loopBuffer = false) {
    const ctx = await this.getAudioContext();
    if (!ctx) return;
    this.audioContext = ctx;
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    if (!this.gainNode) {
      this.gainNode = ctx.createGain();
      this.gainNode.gain.value = 1;
      this.gainNode.connect(ctx.destination);
    }

    const nextStart = clamp(startMs ?? this.getTimelineMs(), 0, this.durationMs);
    this.timelineOffsetMs = nextStart;
    this.transportStartSec = ctx.currentTime;
    this.scheduledEventIndex = this.findFirstEventAtOrAfter(nextStart);
    this.isPlaying = true;
    this.startBufferSource(ctx, nextStart, loopBuffer);
    this.startScheduler();
  }

  pause() {
    this.timelineOffsetMs = this.getTimelineMs();
    this.isPlaying = false;
    this.stopScheduler();
    this.stopBufferSource();
  }

  stop(reset = true) {
    this.isPlaying = false;
    this.stopScheduler();
    this.stopBufferSource();
    if (reset) {
      this.timelineOffsetMs = 0;
      this.scheduledEventIndex = 0;
    }
  }

  async seek(targetMs: number, loopBuffer = false) {
    const ms = clamp(targetMs, 0, this.durationMs);
    this.timelineOffsetMs = ms;
    if (!this.isPlaying) {
      this.scheduledEventIndex = this.findFirstEventAtOrAfter(ms);
      return;
    }
    const ctx = await this.getAudioContext();
    if (!ctx) return;
    this.transportStartSec = ctx.currentTime;
    this.scheduledEventIndex = this.findFirstEventAtOrAfter(ms);
    this.startBufferSource(ctx, ms, loopBuffer);
  }

  getTimelineMs() {
    if (!this.isPlaying) return this.timelineOffsetMs;
    return this.getTimelineMsFromNow();
  }

  getIsPlaying() {
    return this.isPlaying;
  }

  destroy() {
    this.stop(true);
    if (this.gainNode) {
      this.gainNode.disconnect();
      this.gainNode = null;
    }
    this.callbacks = {};
  }

  private getTimelineMsFromNow() {
    const ctx = this.audioContext;
    if (!ctx) return this.timelineOffsetMs;
    const elapsedMs = (ctx.currentTime - this.transportStartSec) * 1000;
    return clamp(this.timelineOffsetMs + elapsedMs, 0, this.durationMs);
  }

  private startScheduler() {
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
    }
    this.tickTimer = window.setInterval(() => {
      void this.schedulerTick();
    }, this.schedulerMs);
  }

  private stopScheduler() {
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  private async schedulerTick() {
    if (!this.isPlaying) return;
    const ctx = await this.getAudioContext();
    if (!ctx) return;
    this.audioContext = ctx;

    let nowMs = this.getTimelineMsFromNow();
    const cut = this.cuts.find((range) => inRange(nowMs, range));
    if (cut) {
      await this.seek(cut.endMs, false);
      nowMs = this.getTimelineMsFromNow();
    }

    this.applyGainAutomation(nowMs, ctx.currentTime);

    const windowEnd = nowMs + this.lookaheadMs;
    while (this.scheduledEventIndex < this.events.length) {
      const evt = this.events[this.scheduledEventIndex];
      if (evt.timeMs > windowEnd) break;
      const whenSec = ctx.currentTime + Math.max(0, (evt.timeMs - nowMs) / 1000);
      this.callbacks.onEvent?.(evt, whenSec);
      this.scheduledEventIndex += 1;
    }

    if (nowMs >= this.durationMs) {
      this.stop(false);
      this.callbacks.onStop?.();
    }
  }

  private applyGainAutomation(nowMs: number, nowSec: number) {
    if (!this.gainNode) return;
    let gain = 1;
    this.fadeIns.forEach((range) => {
      if (inRange(nowMs, range)) {
        gain *= clamp((nowMs - range.startMs) / Math.max(1, range.endMs - range.startMs), 0, 1);
      }
    });
    this.fadeOuts.forEach((range) => {
      if (inRange(nowMs, range)) {
        gain *= clamp(1 - (nowMs - range.startMs) / Math.max(1, range.endMs - range.startMs), 0, 1);
      }
    });
    this.gainNode.gain.setTargetAtTime(clamp(gain, 0, 1), nowSec, 0.015);
  }

  private findFirstEventAtOrAfter(ms: number) {
    for (let i = 0; i < this.events.length; i += 1) {
      if (this.events[i].timeMs >= ms) return i;
    }
    return this.events.length;
  }

  private startBufferSource(ctx: AudioContext, offsetMs: number, loop: boolean) {
    this.stopBufferSource();
    if (!this.buffer || !this.gainNode) return;
    const source = ctx.createBufferSource();
    source.buffer = this.buffer;
    source.loop = loop;
    source.connect(this.gainNode);
    const offsetSec = Math.max(0, offsetMs / 1000);
    const wrappedOffset = source.loop ? offsetSec % Math.max(0.001, this.buffer.duration) : Math.min(offsetSec, this.buffer.duration);
    source.start(ctx.currentTime, wrappedOffset);
    source.onended = () => {
      if (this.source === source) {
        this.source = null;
      }
    };
    this.source = source;
  }

  private stopBufferSource() {
    if (!this.source) return;
    try {
      this.source.stop();
    } catch {
      // ignore stale stop
    }
    this.source.disconnect();
    this.source = null;
  }
}
