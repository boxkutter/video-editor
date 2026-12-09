import { useCallback, useEffect, useRef, useState } from "react";
import { Microphone, MidiInput, TakeRecorder, captureProblemKey, listAudioInputs, microphoneSupported, midiSupported, type InputDevice, type MidiNoteEvent, type MidiPort, type Recording } from "../core/capture";
import { PLAY_LEAD_MS, type AudioEngine } from "../core/engine";
import type { LabelKey } from "../core/labels";
import type { Note, Track } from "../core/timeline";

export type RecordPhase = "idle" | "counting" | "recording" | "saving";

export interface RecorderOptions {
  engine: () => AudioEngine | null;
  /** The track a take goes to (its kind decides microphone or MIDI), or null when there is none yet. */
  target: () => Track | null;
  countInBeats: number;
  processing: boolean;
  maxMs: number;
  /** Called when a take is finished. `startMs` is where on the timeline it began. */
  onAudio: (recording: Recording, startMs: number, trackId: string | null) => void | Promise<void>;
  onNotes: (notes: Note[], startMs: number, lengthMs: number, trackId: string | null) => void;
  /** The instrument to sound notes with (the target MIDI track's). */
  instrument: () => string;
}

export interface Recorder {
  phase: RecordPhase;
  /** The microphone is open (the browser has been allowed to use it). */
  micOpen: boolean;
  micLabel: string;
  devices: InputDevice[];
  deviceId: string;
  midiOpen: boolean;
  midiSupported: boolean;
  midiPorts: MidiPort[];
  midiPort: string;
  countIn: boolean;
  /** Notes recorded so far in the current take (MIDI). */
  live: Note[];
  /** Pitches held down right now, from any source. */
  pressed: ReadonlySet<number>;
  /** A label key naming what went wrong, with extra detail if any. */
  problem: { key: LabelKey; detail?: string } | null;
  /** Where the current take began on the timeline. */
  startMs: number;
  trackId: string | null;
  openMic: () => Promise<void>;
  closeMic: () => void;
  setDevice: (id: string) => Promise<void>;
  openMidi: () => Promise<void>;
  setMidiPort: (id: string) => void;
  setCountIn: (on: boolean) => void;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  /** A note from the on-screen or computer keyboard: sounds it, and records it during a take. */
  key: (pitch: number, on: boolean, velocity?: number) => void;
  /** The microphone's level right now, 0 to 1. */
  inputLevel: () => number;
}

/** Sets up inputs and runs takes: microphone audio or MIDI notes, with an optional count-in and overdubbing. */
export function useRecorder(options: RecorderOptions): Recorder {
  const opts = useRef(options);
  opts.current = options;
  const [phase, setPhase] = useState<RecordPhase>("idle");
  const phaseRef = useRef<RecordPhase>("idle");
  const setPhaseBoth = (p: RecordPhase) => { phaseRef.current = p; setPhase(p); };
  const [mic, setMic] = useState<Microphone | null>(null);
  const micRef = useRef<Microphone | null>(null);
  const [devices, setDevices] = useState<InputDevice[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const [midi, setMidi] = useState<MidiInput | null>(null);
  const [midiPorts, setMidiPorts] = useState<MidiPort[]>([]);
  const [midiPort, setMidiPortId] = useState("all");
  const [countIn, setCountIn] = useState(options.countInBeats > 0);
  const [live, setLive] = useState<Note[]>([]);
  const [pressed, setPressed] = useState<ReadonlySet<number>>(new Set());
  const [problem, setProblem] = useState<Recorder["problem"]>(null);
  const [startMs, setStartMs] = useState(0);
  const [trackId, setTrackId] = useState<string | null>(null);
  const take = useRef<TakeRecorder | null>(null);
  const releases = useRef(new Map<number, () => void>());
  const counting = useRef<{ cancel: () => void } | null>(null);
  const limit = useRef(0);
  const startRef = useRef({ startMs: 0, trackId: null as string | null, mode: "microphone" as "microphone" | "midi", at: 0 });

  const refreshDevices = useCallback(async () => setDevices(await listAudioInputs()), []);

  const closeMic = useCallback(() => {
    micRef.current?.close();
    micRef.current = null;
    setMic(null);
  }, []);

  const openWith = useCallback(async (id: string) => {
    setProblem(null);
    micRef.current?.close();
    try {
      const m = await Microphone.open({ deviceId: id || undefined, processing: opts.current.processing });
      micRef.current = m;
      setMic(m);
      await refreshDevices();
    } catch (error) {
      micRef.current = null;
      setMic(null);
      setProblem({ key: captureProblemKey(error) });
    }
  }, [refreshDevices]);

  const openMic = useCallback(async () => {
    if (!microphoneSupported()) return setProblem({ key: "captureFailed" });
    await openWith(deviceId);
  }, [deviceId, openWith]);

  const setDevice = useCallback(async (id: string) => {
    setDeviceId(id);
    if (micRef.current) await openWith(id);
  }, [openWith]);

  const sound = useCallback((pitch: number, on: boolean, velocity: number) => {
    const engine = opts.current.engine();
    if (!engine) return;
    if (on) {
      releases.current.get(pitch)?.();
      releases.current.set(pitch, engine.noteOn(opts.current.instrument(), pitch, velocity));
    } else {
      releases.current.get(pitch)?.();
      releases.current.delete(pitch);
    }
    setPressed((p) => { const n = new Set(p); if (on) n.add(pitch); else n.delete(pitch); return n; });
  }, []);

  const handleNote = useCallback((event: MidiNoteEvent) => {
    sound(event.pitch, event.on, event.velocity || 96);
    const t = take.current;
    if (t && phaseRef.current === "recording") {
      t.handle(event);
      setLive(t.snapshot());
    }
  }, [sound]);

  const openMidi = useCallback(async () => {
    setProblem(null);
    if (!midiSupported()) return setProblem({ key: "midiUnsupported" });
    try {
      const input = await MidiInput.open();
      input.onNote = (e) => handleNoteRef.current(e);
      input.onPorts = setMidiPorts;
      setMidiPorts(input.ports());
      setMidi((old) => { old?.close(); return input; });
    } catch (error) {
      setProblem({ key: error instanceof DOMException && error.name === "SecurityError" ? "captureDenied" : "midiFailed" });
    }
  }, []);
  const handleNoteRef = useRef(handleNote);
  handleNoteRef.current = handleNote;

  const setMidiPort = useCallback((id: string) => { setMidiPortId(id); midi?.select(id); }, [midi]);

  const key = useCallback((pitch: number, on: boolean, velocity = 96) => {
    handleNoteRef.current({ on, pitch, velocity, at: performance.now() });
  }, []);

  const start = useCallback(async () => {
    if (phaseRef.current !== "idle") return;
    const engine = opts.current.engine();
    const target = opts.current.target();
    if (!engine) return;
    const mode = target?.kind === "midi" ? "midi" : "microphone";
    setProblem(null);
    if (mode === "microphone") {
      if (!micRef.current) {
        await openWith(deviceId);
        if (!micRef.current) return;
      }
    }
    const begin = engine.position;
    startRef.current = { startMs: begin, trackId: target?.id ?? null, mode, at: 0 };
    setStartMs(begin);
    setTrackId(target?.id ?? null);
    setLive([]);
    const beats = countIn ? opts.current.countInBeats : 0;
    if (beats > 0) {
      setPhaseBoth("counting");
      const c = engine.countIn(beats);
      counting.current = c;
      await c.done;
      counting.current = null;
      if ((phaseRef.current as RecordPhase) !== "counting") return; // cancelled
    }
    startRef.current.at = performance.now();
    take.current = new TakeRecorder(startRef.current.at + PLAY_LEAD_MS); // notes are timed from when the music actually starts
    if (mode === "microphone") micRef.current!.start();
    engine.play({ continuous: true });
    setPhaseBoth("recording");
    limit.current = window.setTimeout(() => void stopRef.current(), opts.current.maxMs);
  }, [countIn, deviceId, openWith]);

  const stop = useCallback(async () => {
    const engine = opts.current.engine();
    clearTimeout(limit.current);
    if (phaseRef.current === "counting") {
      counting.current?.cancel();
      setPhaseBoth("idle");
      return;
    }
    if (phaseRef.current !== "recording") return;
    const { startMs: begin, trackId: id, mode } = startRef.current;
    const lengthMs = Math.max(0, (engine?.position ?? begin) - begin);
    engine?.pause();
    setPhaseBoth("saving");
    try {
      if (mode === "microphone") {
        const recording = await micRef.current!.stop();
        await opts.current.onAudio(recording, begin, id);
      } else {
        const notes = take.current?.finish() ?? [];
        if (notes.length) opts.current.onNotes(notes, begin, lengthMs, id);
      }
    } finally {
      take.current = null;
      setLive([]);
      for (const release of releases.current.values()) release();
      releases.current.clear();
      setPressed(new Set());
      setPhaseBoth("idle");
    }
  }, []);
  const stopRef = useRef(stop);
  stopRef.current = stop;

  // Let go of the inputs when the editor goes away.
  useEffect(() => () => {
    clearTimeout(limit.current);
    micRef.current?.close();
  }, []);
  useEffect(() => () => midi?.close(), [midi]);

  return {
    phase, micOpen: !!mic, micLabel: mic?.label ?? "", devices, deviceId, midiOpen: !!midi, midiSupported: midiSupported(), midiPorts, midiPort, countIn, live, pressed, problem, startMs, trackId,
    openMic, closeMic, setDevice, openMidi, setMidiPort, setCountIn, start, stop, key,
    inputLevel: () => micRef.current?.level() ?? 0,
  };
}
