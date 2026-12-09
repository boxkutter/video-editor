/**
 * Everything a host can switch on, off or change. Every feature is an option; `resolveConfig`
 * fills in the defaults, so a host passes only what differs. Pure and framework-free, so the
 * React UI, the web component and any other UI built on the core read the same configuration.
 */
import type { CaptureMode } from "./capture";
import { INSTRUMENTS, type InstrumentSpec } from "./instruments";
import { EFFECTS, type EffectType } from "./timeline";
import type { BitDepth } from "./wav";
import type { ExportFormat } from "./adapter";

export interface FeatureOptions {
  /** Upload sound files (and .mid files, which become MIDI tracks) from the computer. `accept` narrows the file types. */
  upload: boolean | { accept?: string };
  /**
   * Record from the computer: the microphone, a MIDI keyboard, and the on-screen / computer keyboard.
   * (Recording a MIDI keyboard needs the `midi` feature.)
   */
  record: boolean | { microphone?: boolean; midi?: boolean; keyboard?: boolean };
  /** Pick sound from the host's own library (needs `adapter.listMedia` or `adapter.pickMedia`). */
  library: boolean;
  /** MIDI tracks, the piano roll and instruments. Off: an audio-only editor. */
  midi: boolean;
  /** Cut a clip in two at the playhead. */
  split: boolean;
  /** Trim by dragging, by the playhead and by typing. */
  trim: boolean;
  /** Fade in and out. */
  fades: boolean;
  /** Clip gain. */
  volume: boolean;
  /** Clip pan. */
  pan: boolean;
  /** Playback speed (which also changes pitch). */
  speed: boolean;
  /** Track effects: true for all, or the list to offer. */
  effects: boolean | EffectType[];
  /** Track faders: volume, pan, mute and solo, and the master volume. */
  mixer: boolean;
  /** Add, remove and rename tracks. */
  tracks: boolean;
  /** Align, close gaps, ripple delete, duplicate. */
  arrange: boolean;
  /** Undo and redo. */
  history: boolean;
  /** Zoom the timeline. */
  zoom: boolean;
  /** The metronome and count-in. */
  metronome: boolean;
  /** Change the tempo and the beats in a bar (the grid, metronome and quantising follow). */
  tempo: boolean;
  /** Make the finished files: a WAV mix and a .mid file of the MIDI tracks; `download` also saves them to the person's computer. */
  export: boolean | { wav?: boolean; midi?: boolean; download?: boolean };
  /** The stage (level meter, big clock, keyboard, piano roll) and transport. */
  preview: boolean;
  /** The media panel as a whole. */
  mediaPanel: boolean;
  /** The inspector (clip and track settings) as a whole. */
  inspector: boolean;
  /** Title and tempo bar. */
  projectBar: boolean;
}

export interface LimitOptions {
  maxDurationMs: number;
  maxTracks: number;
  maxClips: number;
  maxAssets: number;
  /** Largest file accepted for upload, in bytes. */
  maxUploadBytes: number;
  /** Longest single recording, in milliseconds. */
  maxRecordingMs: number;
}

export interface AudioOptions {
  /** The finished mix's sample rate (Hz). */
  exportSampleRate: number;
  exportBitDepth: BitDepth;
  /**
   * Input latency to cancel out when a recording is placed on the timeline, in milliseconds. A recording
   * is moved this much earlier so it lines up with what was playing. Measure it on your audio set-up.
   */
  recordingLatencyMs: number;
  /** Beats of clicks before recording starts when the count-in is on. */
  countInBeats: number;
  /** Echo cancelling, noise suppression and automatic gain on the microphone (good for speech through speakers, bad for music). */
  microphoneProcessing: boolean;
}

export interface EditorConfig {
  features: FeatureOptions;
  limits: LimitOptions;
  audio: AudioOptions;
  /** The instruments for MIDI tracks: the built-ins, plus any the host adds (pass `{ ...INSTRUMENTS, mine }` to keep both). */
  instruments: Record<string, InstrumentSpec>;
  /** Autosave: the delay in milliseconds after the last change, or false to save only on request. */
  autosave: number | false;
  /** Pixels per second the timeline starts at. */
  zoom: number;
  /**
   * "workspace" (default): an editing workspace of the host's height (CSS variable --ae-height): media,
   * stage and settings side by side, the timeline across the bottom, each scrolling on its own, like a
   * desktop audio workstation; on narrow screens the parts stack. "stacked": everything in one column.
   */
  layout: "workspace" | "stacked";
  /** Set when the host serves media from another origin and needs credentials sent. */
  crossOrigin?: "anonymous" | "use-credentials";
}

export interface EditorOptions {
  features?: Partial<FeatureOptions>;
  limits?: Partial<LimitOptions>;
  audio?: Partial<AudioOptions>;
  instruments?: Record<string, InstrumentSpec>;
  autosave?: number | false;
  zoom?: number;
  layout?: "workspace" | "stacked";
  crossOrigin?: "anonymous" | "use-credentials";
}

export const DEFAULT_CONFIG: EditorConfig = {
  features: {
    upload: true,
    record: true,
    library: false,
    midi: true,
    split: true,
    trim: true,
    fades: true,
    volume: true,
    pan: true,
    speed: true,
    effects: true,
    mixer: true,
    tracks: true,
    arrange: true,
    history: true,
    zoom: true,
    metronome: true,
    tempo: true,
    export: true,
    preview: true,
    mediaPanel: true,
    inspector: true,
    projectBar: true,
  },
  limits: { maxDurationMs: 2 * 60 * 60 * 1000, maxTracks: 24, maxClips: 800, maxAssets: 100, maxUploadBytes: 500 * 1024 ** 2, maxRecordingMs: 60 * 60 * 1000 },
  audio: { exportSampleRate: 44100, exportBitDepth: 16, recordingLatencyMs: 0, countInBeats: 4, microphoneProcessing: false },
  instruments: INSTRUMENTS,
  autosave: 1500,
  zoom: 40,
  layout: "workspace",
};

/** The configuration with every default filled in. Unknown feature names are ignored. */
export function resolveConfig(options: EditorOptions = {}): EditorConfig {
  const features = { ...DEFAULT_CONFIG.features };
  for (const key of Object.keys(features) as (keyof FeatureOptions)[]) {
    const given = options.features?.[key];
    if (given !== undefined) (features as Record<string, unknown>)[key] = given;
  }
  const instruments = options.instruments && Object.keys(options.instruments).length ? options.instruments : DEFAULT_CONFIG.instruments;
  return {
    features,
    limits: { ...DEFAULT_CONFIG.limits, ...options.limits },
    audio: { ...DEFAULT_CONFIG.audio, ...options.audio },
    instruments,
    autosave: options.autosave === undefined ? DEFAULT_CONFIG.autosave : options.autosave,
    zoom: options.zoom ?? DEFAULT_CONFIG.zoom,
    layout: options.layout === "stacked" ? "stacked" : "workspace",
    crossOrigin: options.crossOrigin,
  };
}

export function featureOn(value: boolean | object): boolean {
  return value !== false;
}

export function uploadAccept(config: EditorConfig): string {
  const u = config.features.upload;
  if (typeof u === "object" && u.accept) return u.accept;
  return config.features.midi ? "audio/*,.mid,.midi,audio/midi,audio/x-midi" : "audio/*";
}

/** The recording sources on offer, in order. */
export function recordModes(config: EditorConfig): CaptureMode[] {
  const r = config.features.record;
  if (!r) return [];
  const on = typeof r === "object" ? r : {};
  const all: [CaptureMode, boolean][] = [
    ["microphone", on.microphone !== false],
    ["midi", on.midi !== false && config.features.midi],
  ];
  return all.filter(([, enabled]) => enabled).map(([mode]) => mode);
}

/** Whether the on-screen and computer keyboard is offered for playing and recording notes. */
export function keyboardOn(config: EditorConfig): boolean {
  if (!config.features.midi) return false;
  const r = config.features.record;
  return typeof r === "object" ? r.keyboard !== false : !!r || config.features.preview;
}

export function effectsOffered(config: EditorConfig): EffectType[] {
  const e = config.features.effects;
  if (!e) return [];
  return e === true ? (Object.keys(EFFECTS) as EffectType[]) : e.filter((x) => x in EFFECTS);
}

/** The instruments to choose from, as [id, label]. */
export function instrumentChoices(config: EditorConfig): [string, string][] {
  return Object.entries(config.instruments).map(([id, spec]) => [id, spec.label]);
}

/** The finished files on offer. */
export function exportFormats(config: EditorConfig): ExportFormat[] {
  const e = config.features.export;
  if (!e) return [];
  const on = typeof e === "object" ? e : {};
  const out: ExportFormat[] = [];
  if (on.wav !== false) out.push("wav");
  if (on.midi !== false && config.features.midi) out.push("midi");
  return out;
}

/** Whether a finished file can be saved to the person's computer. */
export function exportDownload(config: EditorConfig): boolean {
  const e = config.features.export;
  return !e || typeof e !== "object" || e.download !== false;
}
