/**
 * Recording from the computer: the microphone (or any audio input) as a sound file, and MIDI
 * keyboards as notes. The browser asks the person's permission each time; nothing is recorded
 * before they choose Record, and the input is released as soon as it is no longer needed.
 * What is recorded is uploaded as an ordinary file of the host and never leaves it otherwise.
 */
import { recorderMimeType } from "./engine";
import { NoteRecorder, parseNoteMessage } from "./midi";

export type CaptureMode = "microphone" | "midi";

/** Which label explains why an input could not be opened (see `labels.ts`). */
export function captureProblemKey(error: unknown): "captureDenied" | "captureNotFound" | "captureBusy" | "captureFailed" {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "captureDenied";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "captureNotFound";
  if (name === "NotReadableError") return "captureBusy";
  return "captureFailed";
}

export function microphoneSupported(): boolean {
  return typeof navigator !== "undefined" && !!navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function" && typeof MediaRecorder !== "undefined";
}

export function midiSupported(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.requestMIDIAccess === "function";
}

export interface InputDevice {
  id: string;
  label: string;
}

/** The audio inputs the browser knows of. Names appear only once the person has allowed the microphone. */
export async function listAudioInputs(): Promise<InputDevice[]> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return [];
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === "audioinput" && d.deviceId).map((d, i) => ({ id: d.deviceId, label: d.label || `Input ${i + 1}` }));
}

export interface Recording {
  blob: Blob;
  durationMs: number;
  mimeType: string;
}

export interface MicrophoneOptions {
  deviceId?: string;
  /**
   * Echo cancelling, noise suppression and automatic gain: good for speech over speakers, bad for
   * music (it dulls and pumps). Off by default, as in a recording studio; use headphones.
   */
  processing?: boolean;
}

/** An open audio input with a level meter, which can record. */
export class Microphone {
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;
  private analyser: AnalyserNode;
  private meter: Float32Array<ArrayBuffer>;

  private constructor(private stream: MediaStream, private context: AudioContext) {
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(this.analyser);
    this.meter = new Float32Array(this.analyser.fftSize);
  }

  static async open(options: MicrophoneOptions = {}): Promise<Microphone> {
    const on = !!options.processing;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { ...(options.deviceId ? { deviceId: { exact: options.deviceId } } : {}), echoCancellation: on, noiseSuppression: on, autoGainControl: on, channelCount: { ideal: 2 } },
    });
    return new Microphone(stream, new AudioContext());
  }

  /** The input level right now, 0 to 1. */
  level(): number {
    this.analyser.getFloatTimeDomainData(this.meter);
    let max = 0;
    for (let i = 0; i < this.meter.length; i += 1) { const v = Math.abs(this.meter[i]!); if (v > max) max = v; }
    return Math.min(1, max);
  }

  get label(): string {
    return this.stream.getAudioTracks()[0]?.label ?? "";
  }

  get recording(): boolean {
    return this.recorder?.state === "recording";
  }

  start(): void {
    const mimeType = recorderMimeType();
    this.chunks = [];
    this.recorder = new MediaRecorder(this.stream, mimeType ? { mimeType } : undefined);
    this.recorder.ondataavailable = (e) => { if (e.data.size) this.chunks.push(e.data); };
    this.startedAt = performance.now();
    this.recorder.start(500);
  }

  elapsedMs(): number {
    return this.recording ? performance.now() - this.startedAt : 0;
  }

  stop(): Promise<Recording> {
    const recorder = this.recorder;
    const durationMs = performance.now() - this.startedAt;
    return new Promise((resolve) => {
      if (!recorder || recorder.state === "inactive") return resolve({ blob: new Blob(this.chunks, { type: "audio/webm" }), durationMs, mimeType: "audio/webm" });
      recorder.onstop = () => resolve({ blob: new Blob(this.chunks, { type: (recorder.mimeType || "audio/webm").split(";")[0] }), durationMs, mimeType: recorder.mimeType });
      recorder.stop();
    });
  }

  /** Let go of the input (the browser's recording indicator goes out). */
  close(): void {
    if (this.recorder && this.recorder.state !== "inactive") { this.recorder.onstop = null; this.recorder.stop(); }
    this.stream.getTracks().forEach((t) => t.stop());
    void this.context.close();
  }
}

export interface MidiPort {
  id: string;
  name: string;
}

export interface MidiNoteEvent {
  on: boolean;
  pitch: number;
  velocity: number;
  /** The browser's high-resolution clock (`performance.now()`) at the moment of the message. */
  at: number;
}

/** MIDI keyboards and controllers, through the browser's Web MIDI (Chrome, Edge, Firefox; not Safari). */
export class MidiInput {
  onNote?: (event: MidiNoteEvent) => void;
  onPorts?: (ports: MidiPort[]) => void;
  private selected = "all";

  private constructor(private access: MIDIAccess) {
    access.onstatechange = () => { this.attach(); this.onPorts?.(this.ports()); };
    this.attach();
  }

  static async open(): Promise<MidiInput> {
    return new MidiInput(await navigator.requestMIDIAccess({ sysex: false }));
  }

  ports(): MidiPort[] {
    return [...this.access.inputs.values()].filter((i) => i.state !== "disconnected").map((i) => ({ id: i.id, name: i.name || i.id }));
  }

  /** Listen to one port, or "all". */
  select(id: string): void {
    this.selected = id;
  }

  private attach(): void {
    for (const input of this.access.inputs.values()) {
      input.onmidimessage = (event) => {
        if (this.selected !== "all" && input.id !== this.selected) return;
        const note = event.data ? parseNoteMessage(event.data) : null;
        if (note) this.onNote?.({ on: note.on, pitch: note.pitch, velocity: note.velocity, at: event.timeStamp });
      };
    }
  }

  close(): void {
    for (const input of this.access.inputs.values()) input.onmidimessage = null;
    this.access.onstatechange = null;
  }
}

/** Notes being recorded, with their times kept relative to when recording began. */
export class TakeRecorder {
  private notes = new NoteRecorder();
  constructor(private startedAt: number) {}
  /** Feed a note event whose `at` is on the `performance.now()` clock. */
  handle(event: MidiNoteEvent): void {
    const at = event.at - this.startedAt;
    if (event.on) this.notes.noteOn(event.pitch, event.velocity, at);
    else this.notes.noteOff(event.pitch, at);
  }
  snapshot(now = performance.now()) { return this.notes.snapshot(now - this.startedAt); }
  finish(now = performance.now()) { return this.notes.finish(now - this.startedAt); }
  get count(): number { return this.notes.count; }
}

/** A file name for a recording: "Voice recording 2026-10-28 10.30.webm". */
export function recordingName(mode: CaptureMode, mimeType = "", at = new Date()): string {
  const label = mode === "midi" ? "MIDI recording" : "Voice recording";
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}.${pad(at.getMinutes())}`;
  const ext = mimeType.includes("mp4") ? "m4a" : mimeType.includes("ogg") ? "ogg" : "webm";
  return `${label} ${stamp}${mode === "midi" ? "" : `.${ext}`}`;
}

/** The notes a computer keyboard plays (two rows, like a piano): key → semitones above the base note. */
export const KEYBOARD_KEYS: Record<string, number> = {
  a: 0, w: 1, s: 2, e: 3, d: 4, f: 5, t: 6, g: 7, y: 8, h: 9, u: 10, j: 11, k: 12, o: 13, l: 14, p: 15, ";": 16,
};
