/**
 * The audio engine: decodes the project's sound files, plays the timeline (with an optional
 * metronome and count-in), plays notes live for the keyboard, measures the output level, and
 * renders the finished mix. Browser only; the pure parts (the mix graph, peaks, WAV) live in their
 * own files and are tested without one.
 */
import { INSTRUMENTS, type InstrumentSpec } from "./instruments";
import { scheduleTimeline, structureKey, type Scheduled } from "./mixer";
import { startNote, specFor } from "./synth";
import { audibleTracks, beatMs, emptyTimeline, timelineEnd, type Asset, type Timeline } from "./timeline";
import { computePeaks, encodeWav, type BitDepth, type Peaks } from "./wav";

export type MediaUrl = (asset: Asset) => string;

/** Playing starts this long after `play()` is called (the schedule's head start). A recording started at the same moment is this far ahead of the music. */
export const PLAY_LEAD_MS = 60;

export function supportsAudio(): { ok: true } | { ok: false; message: string } {
  if (typeof window === "undefined" || typeof AudioContext === "undefined" || typeof OfflineAudioContext === "undefined") {
    return { ok: false, message: "This browser cannot play or mix audio. Use a current version of Chrome, Edge, Firefox or Safari." };
  }
  return { ok: true };
}

/** The best audio recording format this browser offers (WebM/Opus, Ogg or MP4), if it says. */
export function recorderMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  return ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"].find((m) => MediaRecorder.isTypeSupported(m));
}

export interface RenderOptions {
  sampleRate?: number;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

export class AudioEngine {
  onTime?: (ms: number) => void;
  onEnded?: () => void;
  /** Called when sound files have loaded (so waveforms can be drawn). */
  onAssets?: () => void;
  onAssetError?: (asset: Asset, error: Error) => void;

  private ctx: AudioContext | null = null;
  private bus: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private liveBus: GainNode | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private peakData = new Map<string, Peaks>();
  private loading = new Map<string, Promise<void>>();
  private failed = new Set<string>();
  private timeline: Timeline = emptyTimeline();
  private scheduled: Scheduled | null = null;
  private key = "";
  private playing = false;
  private continuous = false;
  private startPos = 0;
  private startAt = 0;
  private pos = 0;
  private frame = 0;
  private meter: Float32Array<ArrayBuffer> | null = null;
  private clickStops: (() => void)[] = [];
  /** Clicks on the beat while playing. */
  metronome = false;
  metronomeVolume = 0.5;
  instruments: Record<string, InstrumentSpec> = INSTRUMENTS;

  constructor(private mediaUrl: MediaUrl, private crossOrigin?: "anonymous" | "use-credentials") {}

  // --- context -------------------------------------------------------------------------------

  /** The audio context, made on first use (browsers only start sound after a click or key press). */
  ensureAudio(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: "interactive" });
      this.bus = this.ctx.createGain();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.bus.connect(this.analyser).connect(this.ctx.destination);
      this.liveBus = this.ctx.createGain();
      this.liveBus.connect(this.bus);
      this.meter = new Float32Array(this.analyser.fftSize);
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
    return this.ctx;
  }

  get sampleRate(): number {
    return this.ctx?.sampleRate ?? 48000;
  }

  // --- sound files ---------------------------------------------------------------------------

  /** Decode a file's sound (for a new upload or recording, before it has an asset). */
  async decodeBlob(blob: Blob): Promise<AudioBuffer> {
    return this.ensureAudio().decodeAudioData(await blob.arrayBuffer());
  }

  async decodeUrl(url: string): Promise<AudioBuffer> {
    const response = await fetch(url, { credentials: this.crossOrigin === "use-credentials" ? "include" : "same-origin" });
    if (!response.ok) throw new Error(`Could not load the sound (${response.status}).`);
    return this.ensureAudio().decodeAudioData(await response.arrayBuffer());
  }

  /** Use an already decoded sound for an asset (so it is not fetched again). */
  adopt(assetId: string, buffer: AudioBuffer): void {
    this.buffers.set(assetId, buffer);
    this.peakData.set(assetId, computePeaks(Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c)), buffer.sampleRate, 100));
    this.failed.delete(assetId);
    this.onAssets?.();
    this.refresh();
  }

  has(assetId: string): boolean {
    return this.buffers.has(assetId);
  }

  peaks(assetId: string): Peaks | null {
    return this.peakData.get(assetId) ?? null;
  }

  /** Make sure every asset the timeline uses is decoded; resolves when they are all tried. */
  loadAll(timeline: Timeline = this.timeline): Promise<void> {
    return Promise.all(timeline.assets.map((a) => this.load(a))).then(() => undefined);
  }

  private load(asset: Asset): Promise<void> {
    if (this.buffers.has(asset.id) || this.failed.has(asset.id)) return Promise.resolve();
    let pending = this.loading.get(asset.id);
    if (!pending) {
      pending = this.decodeUrl(this.mediaUrl(asset))
        .then((buffer) => this.adopt(asset.id, buffer))
        .catch((error: unknown) => {
          this.failed.add(asset.id);
          this.onAssetError?.(asset, error instanceof Error ? error : new Error(String(error)));
        })
        .finally(() => this.loading.delete(asset.id));
      this.loading.set(asset.id, pending);
    }
    return pending;
  }

  // --- the timeline --------------------------------------------------------------------------

  setTimeline(timeline: Timeline): void {
    this.timeline = timeline;
    for (const asset of timeline.assets) void this.load(asset);
    this.refresh();
  }

  /** Apply a changed timeline to what is playing: level changes live, anything else restarts the schedule where it is. */
  private refresh(): void {
    if (!this.playing || !this.ctx || !this.scheduled) return;
    const key = structureKey(this.timeline) + this.buffers.size + this.metronome;
    if (key !== this.key) {
      const at = this.position;
      this.stopSources();
      this.startAt0(at);
      return;
    }
    const now = this.ctx.currentTime;
    const heard = new Set(audibleTracks(this.timeline).map((t) => t.id));
    for (const t of this.timeline.tracks) {
      const nodes = this.scheduled.tracks.get(t.id);
      if (!nodes) continue;
      nodes.fader.gain.setTargetAtTime(heard.has(t.id) ? t.volume : 0, now, 0.01);
      nodes.pan.pan.setTargetAtTime(t.pan, now, 0.01);
    }
    this.scheduled.master.gain.setTargetAtTime(this.timeline.master_volume, now, 0.01);
  }

  setMetronome(on: boolean): void {
    this.metronome = on;
    this.refresh();
  }

  // --- transport -----------------------------------------------------------------------------

  get isPlaying(): boolean {
    return this.playing;
  }

  /** The playhead, in milliseconds. */
  get position(): number {
    if (!this.playing || !this.ctx) return this.pos;
    return Math.max(this.startPos, this.startPos + (this.ctx.currentTime - this.startAt) * 1000);
  }

  private stopSources(): void {
    this.scheduled?.stop();
    this.scheduled = null;
  }

  private startAt0(from: number): void {
    const ctx = this.ensureAudio();
    const at = ctx.currentTime + PLAY_LEAD_MS / 1000;
    this.scheduled = scheduleTimeline(ctx, this.bus!, this.timeline, from, {
      at,
      buffers: this.buffers,
      instruments: this.instruments,
      metronome: this.metronome ? { destination: this.bus!, volume: this.metronomeVolume } : null,
    });
    this.key = structureKey(this.timeline) + this.buffers.size + this.metronome;
    this.startPos = from;
    this.startAt = at;
  }

  /** Play from the playhead (from the start if it is at the end). `continuous` keeps going past the end (for recording). */
  play(options: { continuous?: boolean } = {}): void {
    if (this.playing) return;
    const end = timelineEnd(this.timeline);
    let from = this.pos;
    if (!options.continuous && end > 0 && from >= end) from = 0;
    this.continuous = !!options.continuous;
    this.playing = true;
    this.startAt0(from);
    this.tick();
  }

  pause(): void {
    if (!this.playing) return;
    this.pos = this.position;
    this.playing = false;
    this.stopSources();
    cancelAnimationFrame(this.frame);
    this.cancelClicks();
    this.onTime?.(this.pos);
  }

  seek(ms: number): void {
    const to = Math.max(0, ms);
    if (this.playing) {
      this.stopSources();
      this.startAt0(to);
    }
    this.pos = to;
    this.onTime?.(to);
  }

  private tick = (): void => {
    if (!this.playing) return;
    const at = this.position;
    this.onTime?.(at);
    const end = timelineEnd(this.timeline);
    if (!this.continuous && at >= end) {
      this.pos = end;
      this.playing = false;
      this.stopSources();
      this.onTime?.(end);
      this.onEnded?.();
      return;
    }
    this.frame = requestAnimationFrame(this.tick);
  };

  /** Clicks for a count-in: `beats` clicks at the tempo, then resolves. Cancel with the returned function. */
  countIn(beats: number): { done: Promise<void>; cancel: () => void } {
    const ctx = this.ensureAudio();
    const step = beatMs(this.timeline.tempo) / 1000;
    const start = ctx.currentTime + 0.08;
    const stops: (() => void)[] = [];
    for (let i = 0; i < beats; i += 1) {
      const when = start + i * step;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.frequency.value = i % this.timeline.beats_per_bar === 0 ? 1760 : 1175;
      g.gain.setValueAtTime(this.metronomeVolume * 0.9, when);
      g.gain.exponentialRampToValueAtTime(0.001, when + 0.06);
      osc.connect(g).connect(this.bus!);
      osc.start(when);
      osc.stop(when + 0.08);
      stops.push(() => { try { osc.stop(); } catch { /* not started */ } });
    }
    let timer = 0;
    let finish: () => void = () => {};
    const done = new Promise<void>((resolve) => { finish = resolve; timer = window.setTimeout(resolve, Math.max(0, (start + beats * step - ctx.currentTime) * 1000)); });
    const cancel = () => { clearTimeout(timer); stops.forEach((s) => s()); finish(); };
    this.clickStops.push(cancel);
    return { done, cancel };
  }

  private cancelClicks(): void {
    for (const c of this.clickStops.splice(0)) c();
  }

  // --- live notes and the level meter --------------------------------------------------------

  /** Start a note on an instrument now (the keyboard). Returns a function that lets go of it. */
  noteOn(instrument: string, pitch: number, velocity = 96): () => void {
    const ctx = this.ensureAudio();
    const voice = startNote(ctx, this.liveBus!, specFor(instrument, this.instruments), pitch, velocity, ctx.currentTime);
    return () => voice.release(ctx.currentTime);
  }

  /** The output level right now, 0 to 1. */
  level(): number {
    if (!this.analyser || !this.meter) return 0;
    this.analyser.getFloatTimeDomainData(this.meter);
    let max = 0;
    for (let i = 0; i < this.meter.length; i += 1) { const v = Math.abs(this.meter[i]!); if (v > max) max = v; }
    return Math.min(1, max);
  }

  // --- the finished mix ----------------------------------------------------------------------

  /** Mix the whole timeline to stereo sound, as fast as the browser can. Muted tracks are left out. */
  async render(timeline: Timeline = this.timeline, options: RenderOptions = {}): Promise<AudioBuffer> {
    await this.loadAll(timeline);
    const sampleRate = options.sampleRate ?? 44100;
    const hasTail = timeline.tracks.some((t) => t.effects.some((e) => (e.type === "echo" || e.type === "reverb") && e.amount > 0));
    const seconds = Math.max(0.1, timelineEnd(timeline) / 1000) + (hasTail ? 3 : 0.25);
    const ctx = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate);
    scheduleTimeline(ctx, ctx.destination, timeline, 0, { at: 0, buffers: this.buffers, instruments: this.instruments, skipInaudible: true });
    // OfflineAudioContext reports no progress itself: pause it at a few points along the way to say so (and to be able to stop).
    const steps = seconds > 20 ? 20 : 0;
    for (let i = 1; i <= steps; i += 1) {
      ctx.suspend((seconds * i) / (steps + 1)).then(() => {
        options.onProgress?.(i / (steps + 1));
        if (options.signal?.aborted) return; // left suspended and let go of
        void ctx.resume();
      }).catch(() => {});
    }
    const rendering = ctx.startRendering();
    const aborted = options.signal ? new Promise<never>((_, reject) => options.signal!.addEventListener("abort", () => reject(new DOMException("Export cancelled.", "AbortError")), { once: true })) : null;
    const buffer = await (aborted ? Promise.race([rendering, aborted]) : rendering);
    options.onProgress?.(1);
    return buffer;
  }

  /** The mix as a WAV file. */
  async renderWav(timeline: Timeline = this.timeline, options: RenderOptions & { bitDepth?: BitDepth } = {}): Promise<Blob> {
    const buffer = await this.render(timeline, options);
    const bytes = encodeWav(Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c)), buffer.sampleRate, options.bitDepth ?? 16);
    return new Blob([bytes as BlobPart], { type: "audio/wav" });
  }

  dispose(): void {
    this.pause();
    this.cancelClicks();
    this.stopSources();
    void this.ctx?.close();
    this.ctx = null;
  }
}
