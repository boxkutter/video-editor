/**
 * MIDI in the editor, all pure and unit-tested (tests/midi.test.ts): note numbers and names, the
 * operations that edit a MIDI clip's notes, a recorder that turns note-on and note-off messages
 * into notes, and reading and writing Standard MIDI Files so projects can move to and from other
 * music software.
 */
import { INSTRUMENTS, instrumentForProgram, isDrums, type InstrumentSpec } from "./instruments";
import { MIN_CLIP_MS, addMidiClip, addTrack, beatMs, clamp, findClip, newId, type Clip, type Note, type Timeline } from "./timeline";

// --- notes -----------------------------------------------------------------------------------

export const MIN_NOTE_MS = 20;
const NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];

export const midiToFrequency = (pitch: number) => 440 * 2 ** ((pitch - 69) / 12);
/** "C4" for 60. */
export const noteName = (pitch: number) => `${NAMES[((pitch % 12) + 12) % 12]}${Math.floor(pitch / 12) - 1}`;
export const isBlackKey = (pitch: number) => [1, 3, 6, 8, 10].includes(((pitch % 12) + 12) % 12);
/** How loud a velocity is, 0 to 1. */
export const velocityGain = (velocity: number) => (clamp(velocity, 1, 127) / 127) ** 1.5;

/**
 * A MIDI clip's notes as they sound: times relative to the clip's start, notes outside the clip
 * left out and notes crossing its edges cut to fit.
 */
export function clipNotes(clip: Clip): Note[] {
  const from = clip.in_ms ?? 0;
  const to = from + clip.duration_ms;
  const out: Note[] = [];
  for (const n of clip.notes ?? []) {
    const start = Math.max(n.start_ms, from);
    const end = Math.min(n.start_ms + n.duration_ms, to);
    if (end - start >= 1) out.push({ ...n, start_ms: start - from, duration_ms: end - start });
  }
  return out.sort((a, b) => a.start_ms - b.start_ms || a.pitch - b.pitch);
}

function mapNotes(timeline: Timeline, clipId: string, fn: (notes: Note[], clip: Clip) => Note[]): Timeline {
  const found = findClip(timeline, clipId);
  if (!found || !found.clip.notes) return timeline;
  const notes = fn(found.clip.notes, found.clip);
  return { ...timeline, tracks: timeline.tracks.map((t) => (t.id !== found.track.id ? t : { ...t, clips: t.clips.map((c) => (c.id === clipId ? { ...c, notes } : c)) })) };
}

/** Add a note. `start_ms` is relative to the clip's start; the note is cut to end with the clip. */
export function addNote(timeline: Timeline, clipId: string, note: { pitch: number; start_ms: number; duration_ms: number; velocity?: number }): { timeline: Timeline; noteId: string } | null {
  const found = findClip(timeline, clipId);
  if (!found || !found.clip.notes) return null;
  const start = Math.max(0, Math.round(note.start_ms));
  if (start >= found.clip.duration_ms) return null;
  const id = newId("n");
  const entry: Note = {
    id,
    pitch: clamp(Math.round(note.pitch), 0, 127),
    start_ms: (found.clip.in_ms ?? 0) + start,
    duration_ms: Math.max(MIN_NOTE_MS, Math.min(Math.round(note.duration_ms), found.clip.duration_ms - start)),
    velocity: clamp(Math.round(note.velocity ?? 96), 1, 127),
  };
  return { timeline: mapNotes(timeline, clipId, (notes) => [...notes, entry]), noteId: id };
}

/** Change a note. `start_ms` is relative to the clip's start, as in `addNote`. */
export function updateNote(timeline: Timeline, clipId: string, noteId: string, patch: Partial<Pick<Note, "pitch" | "start_ms" | "duration_ms" | "velocity">>): Timeline {
  return mapNotes(timeline, clipId, (notes, clip) =>
    notes.map((n) => {
      if (n.id !== noteId) return n;
      const next = { ...n };
      if (patch.pitch !== undefined) next.pitch = clamp(Math.round(patch.pitch), 0, 127);
      if (patch.velocity !== undefined) next.velocity = clamp(Math.round(patch.velocity), 1, 127);
      if (patch.start_ms !== undefined) next.start_ms = (clip.in_ms ?? 0) + clamp(Math.round(patch.start_ms), 0, Math.max(0, clip.duration_ms - MIN_NOTE_MS));
      if (patch.duration_ms !== undefined) next.duration_ms = Math.max(MIN_NOTE_MS, Math.round(patch.duration_ms));
      const room = (clip.in_ms ?? 0) + clip.duration_ms - next.start_ms;
      next.duration_ms = Math.max(MIN_NOTE_MS, Math.min(next.duration_ms, room));
      return next;
    }),
  );
}

export function removeNotes(timeline: Timeline, clipId: string, noteIds: readonly string[]): Timeline {
  return mapNotes(timeline, clipId, (notes) => notes.filter((n) => !noteIds.includes(n.id)));
}

/** Move the start of notes (all, or the given ones) to the nearest grid step, keeping their lengths. */
export function quantizeNotes(timeline: Timeline, clipId: string, step: number, noteIds?: readonly string[]): Timeline {
  if (step <= 0) return timeline;
  return mapNotes(timeline, clipId, (notes, clip) =>
    notes.map((n) => {
      if (noteIds && !noteIds.includes(n.id)) return n;
      const inMs = clip.in_ms ?? 0;
      const start = Math.max(0, Math.round((n.start_ms - inMs) / step) * step);
      return { ...n, start_ms: inMs + Math.min(start, Math.max(0, clip.duration_ms - MIN_NOTE_MS)) };
    }),
  );
}

export function transposeNotes(timeline: Timeline, clipId: string, semitones: number, noteIds?: readonly string[]): Timeline {
  return mapNotes(timeline, clipId, (notes) => notes.map((n) => (noteIds && !noteIds.includes(n.id) ? n : { ...n, pitch: clamp(n.pitch + semitones, 0, 127) })));
}

// --- recording notes -------------------------------------------------------------------------

/**
 * Turns note-on and note-off messages into notes. Times are milliseconds since recording began.
 * A note still held when recording stops ends there; a repeated note-on for a held pitch ends the
 * earlier one first (as most keyboards and software do).
 */
export class NoteRecorder {
  private held = new Map<number, { start: number; velocity: number }>();
  private notes: Note[] = [];

  noteOn(pitch: number, velocity: number, at: number): void {
    if (this.held.has(pitch)) this.noteOff(pitch, at);
    this.held.set(pitch, { start: Math.max(0, at), velocity: clamp(Math.round(velocity), 1, 127) });
  }

  noteOff(pitch: number, at: number): void {
    const on = this.held.get(pitch);
    if (!on) return;
    this.held.delete(pitch);
    this.notes.push({ id: newId("n"), pitch, start_ms: Math.round(on.start), duration_ms: Math.max(MIN_NOTE_MS, Math.round(at - on.start)), velocity: on.velocity });
  }

  /** Notes recorded so far, including the ones still held (ended at `at`). */
  snapshot(at: number): Note[] {
    const open = [...this.held].map(([pitch, on]) => ({ id: `held-${pitch}`, pitch, start_ms: Math.round(on.start), duration_ms: Math.max(MIN_NOTE_MS, Math.round(at - on.start)), velocity: on.velocity }));
    return [...this.notes, ...open].sort((a, b) => a.start_ms - b.start_ms);
  }

  /** End every held note at `at` and return all the notes. */
  finish(at: number): Note[] {
    for (const pitch of [...this.held.keys()]) this.noteOff(pitch, at);
    return [...this.notes].sort((a, b) => a.start_ms - b.start_ms || a.pitch - b.pitch);
  }

  get count(): number {
    return this.notes.length + this.held.size;
  }
}

/** The raw bytes of a MIDI message to a note: `{ on, pitch, velocity }`, or null for anything else. */
export function parseNoteMessage(data: ArrayLike<number>): { on: boolean; pitch: number; velocity: number; channel: number } | null {
  const status = data[0] ?? 0;
  const kind = status & 0xf0;
  if (kind !== 0x90 && kind !== 0x80) return null;
  const velocity = data[2] ?? 0;
  return { on: kind === 0x90 && velocity > 0, pitch: (data[1] ?? 0) & 0x7f, velocity, channel: status & 0x0f };
}

// --- Standard MIDI Files ---------------------------------------------------------------------

const PPQ = 480;

function vlq(value: number): number[] {
  let v = Math.max(0, Math.round(value));
  const out = [v & 0x7f];
  while ((v >>= 7) > 0) out.unshift((v & 0x7f) | 0x80);
  return out;
}

const u32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const u16 = (v: number) => [(v >>> 8) & 255, v & 255];
const ascii = (s: string) => Array.from(s).map((c) => c.charCodeAt(0) & 255);
const utf8 = (s: string) => Array.from(new TextEncoder().encode(s));

function chunk(type: string, data: number[]): number[] {
  return [...ascii(type), ...u32(data.length), ...data];
}

/**
 * The project's MIDI tracks as a Standard MIDI File (format 1): a tempo track, then one track per
 * MIDI track that has notes. Audio tracks are not part of it.
 */
export function writeMidi(timeline: Timeline, instruments: Record<string, InstrumentSpec> = INSTRUMENTS): Uint8Array {
  const ticks = (ms: number) => Math.round((ms / beatMs(timeline.tempo)) * PPQ);
  const micros = Math.round(60_000_000 / timeline.tempo);
  const body: number[][] = [];
  const tempoTrack = [
    0, 0xff, 0x03, ...vlq("Tempo".length), ...ascii("Tempo"),
    0, 0xff, 0x51, 3, (micros >> 16) & 255, (micros >> 8) & 255, micros & 255,
    0, 0xff, 0x58, 4, timeline.beats_per_bar & 255, 2, 24, 8,
    0, 0xff, 0x2f, 0,
  ];
  body.push(chunk("MTrk", tempoTrack));
  let nextChannel = 0;
  for (const t of timeline.tracks) {
    if (t.kind !== "midi") continue;
    const events: { tick: number; order: number; bytes: number[] }[] = [];
    const spec = instruments[t.instrument ?? "piano"];
    const drums = isDrums(spec);
    if (!drums && nextChannel === 9) nextChannel = 10;
    const channel = drums ? 9 : nextChannel % 16;
    let count = 0;
    for (const clip of t.clips) {
      for (const n of clipNotes(clip)) {
        const on = ticks(clip.start_ms + n.start_ms);
        const off = Math.max(on + 1, ticks(clip.start_ms + n.start_ms + n.duration_ms));
        events.push({ tick: on, order: 1, bytes: [0x90 | channel, n.pitch & 127, n.velocity & 127] });
        events.push({ tick: off, order: 0, bytes: [0x80 | channel, n.pitch & 127, 0] });
        count += 1;
      }
    }
    if (!count) continue;
    if (!drums) nextChannel += 1;
    events.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const name = utf8(t.name);
    const data: number[] = [0, 0xff, 0x03, ...vlq(name.length), ...name];
    if (!drums) data.push(0, 0xc0 | channel, (spec?.program ?? 0) & 127);
    let last = 0;
    for (const e of events) {
      data.push(...vlq(e.tick - last), ...e.bytes);
      last = e.tick;
    }
    data.push(0, 0xff, 0x2f, 0);
    body.push(chunk("MTrk", data));
  }
  return Uint8Array.from([...chunk("MThd", [...u16(1), ...u16(body.length), ...u16(PPQ)]), ...body.flat()]);
}

export interface ParsedMidiTrack {
  name: string;
  /** 0 to 15; channel 9 is the drum kit. */
  channel: number;
  program: number;
  notes: Note[];
}

export interface ParsedMidi {
  tempo: number;
  beats_per_bar: number;
  tracks: ParsedMidiTrack[];
}

export class MidiFileError extends Error {}

/** Read a Standard MIDI File (format 0 or 1; tempo changes are followed, so notes land at their true times). */
export function parseMidi(input: ArrayBuffer | Uint8Array): ParsedMidi {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let at = 0;
  const str = (n: number) => String.fromCharCode(...bytes.subarray(at, at + n));
  const read32 = () => { const v = ((bytes[at] ?? 0) * 2 ** 24) + ((bytes[at + 1] ?? 0) << 16) + ((bytes[at + 2] ?? 0) << 8) + (bytes[at + 3] ?? 0); at += 4; return v; };
  const read16 = () => { const v = ((bytes[at] ?? 0) << 8) + (bytes[at + 1] ?? 0); at += 2; return v; };
  if (bytes.length < 14 || str(4) !== "MThd") throw new MidiFileError("Not a MIDI file.");
  at += 4;
  const headerLength = read32();
  read16(); // format: 0 and 1 read the same way here
  const trackCount = read16();
  const division = read16();
  at += Math.max(0, headerLength - 6);
  if (division & 0x8000) throw new MidiFileError("This MIDI file uses timecode timing, which the editor cannot read.");
  const ppq = division || PPQ;

  const tempos: { tick: number; micros: number }[] = [{ tick: 0, micros: 500_000 }];
  let beatsPerBar: number | null = null;
  const raw: { name: string; channel: number; program: number; notes: { pitch: number; on: number; off: number; velocity: number }[] }[] = [];

  for (let i = 0; i < trackCount && at + 8 <= bytes.length; i += 1) {
    const type = str(4);
    at += 4;
    const length = read32();
    const end = Math.min(bytes.length, at + length);
    if (type !== "MTrk") { at = end; continue; }
    let tick = 0;
    let running = 0;
    let name = "";
    const byChannel = new Map<number, { program: number; notes: { pitch: number; on: number; off: number; velocity: number }[] }>();
    const open = new Map<string, { on: number; velocity: number }>();
    const channelOf = (c: number) => { let v = byChannel.get(c); if (!v) { v = { program: 0, notes: [] }; byChannel.set(c, v); } return v; };
    const vlqRead = () => { let v = 0; for (let k = 0; k < 4 && at < end; k += 1) { const b = bytes[at++] ?? 0; v = (v << 7) | (b & 0x7f); if (!(b & 0x80)) break; } return v; };
    while (at < end) {
      tick += vlqRead();
      let status = bytes[at] ?? 0;
      if (status & 0x80) { at += 1; if (status < 0xf0) running = status; } else status = running;
      if (status === 0xff) {
        const metaType = bytes[at++] ?? 0;
        const len = vlqRead();
        const data = bytes.subarray(at, at + len);
        at += len;
        if (metaType === 0x03 && !name) name = new TextDecoder().decode(data);
        else if (metaType === 0x51 && len === 3) {
          const micros = ((data[0] ?? 0) << 16) + ((data[1] ?? 0) << 8) + (data[2] ?? 0);
          if (tick === 0) tempos[0] = { tick: 0, micros };
          else tempos.push({ tick, micros });
        }
        else if (metaType === 0x58 && len >= 2 && beatsPerBar === null) beatsPerBar = Math.round(((data[0] ?? 4) * 4) / 2 ** (data[1] ?? 2)) || 4;
        else if (metaType === 0x2f) break;
      } else if (status === 0xf0 || status === 0xf7) {
        at += vlqRead();
      } else {
        const kind = status & 0xf0;
        const channel = status & 0x0f;
        const one = kind === 0xc0 || kind === 0xd0;
        const d1 = bytes[at++] ?? 0;
        const d2 = one ? 0 : (bytes[at++] ?? 0);
        if (kind === 0xc0) channelOf(channel).program = d1;
        else if (kind === 0x90 && d2 > 0) {
          const key = `${channel}:${d1}`;
          const held = open.get(key);
          if (held) channelOf(channel).notes.push({ pitch: d1, on: held.on, off: tick, velocity: held.velocity });
          open.set(key, { on: tick, velocity: d2 });
        } else if (kind === 0x80 || kind === 0x90) {
          const key = `${channel}:${d1}`;
          const held = open.get(key);
          if (held) { open.delete(key); channelOf(channel).notes.push({ pitch: d1, on: held.on, off: tick, velocity: held.velocity }); }
        }
      }
    }
    for (const [key, held] of open) channelOf(Number(key.split(":")[0])).notes.push({ pitch: Number(key.split(":")[1]), on: held.on, off: Math.max(tick, held.on + ppq / 4), velocity: held.velocity });
    at = end;
    const channels = [...byChannel.entries()].filter(([, v]) => v.notes.length);
    for (const [channel, v] of channels) raw.push({ name: channels.length > 1 ? `${name || "Track"} ${channel + 1}` : name, channel, program: v.program, notes: v.notes });
  }

  tempos.sort((a, b) => a.tick - b.tick);
  // ticks to milliseconds, following the tempo changes
  const toMs = (tick: number) => {
    let ms = 0;
    let lastTick = 0;
    let micros = tempos[0]!.micros;
    for (const t of tempos) {
      if (t.tick >= tick) break;
      ms += ((t.tick - lastTick) * micros) / ppq / 1000;
      lastTick = t.tick;
      micros = t.micros;
    }
    return ms + ((tick - lastTick) * micros) / ppq / 1000;
  };
  return {
    tempo: clamp(Math.round((60_000_000 / tempos[0]!.micros) * 10) / 10, 20, 300),
    beats_per_bar: beatsPerBar ?? 4,
    tracks: raw.map((t, i) => ({
      name: t.name || `Track ${i + 1}`,
      channel: t.channel,
      program: t.program,
      notes: t.notes
        .map((n) => ({ id: newId("n"), pitch: n.pitch & 127, start_ms: Math.round(toMs(n.on)), duration_ms: Math.max(MIN_NOTE_MS, Math.round(toMs(n.off) - toMs(n.on))), velocity: clamp(n.velocity, 1, 127) }))
        .sort((a, b) => a.start_ms - b.start_ms || a.pitch - b.pitch),
    })),
  };
}

/**
 * Put a parsed MIDI file on the timeline: one new MIDI track and clip for each of its tracks, from
 * `at`. On an empty project the file's tempo and time signature are adopted too.
 */
export function importMidi(timeline: Timeline, parsed: ParsedMidi, at = 0, instruments: Record<string, InstrumentSpec> = INSTRUMENTS): { timeline: Timeline; clipIds: string[] } {
  let working = timeline;
  if (!timeline.tracks.some((t) => t.clips.length)) working = { ...working, tempo: parsed.tempo, beats_per_bar: parsed.beats_per_bar };
  const clipIds: string[] = [];
  for (const p of parsed.tracks) {
    if (!p.notes.length) continue;
    const wanted = instrumentForProgram(p.program, p.channel);
    const instrument = wanted in instruments ? wanted : (Object.keys(instruments)[0] ?? "piano");
    working = addTrack(working, "midi", instrument);
    const trackId = working.tracks[working.tracks.length - 1]!.id;
    working = { ...working, tracks: working.tracks.map((t) => (t.id === trackId ? { ...t, name: p.name.slice(0, 60) } : t)) };
    const length = Math.max(MIN_CLIP_MS, ...p.notes.map((n) => n.start_ms + n.duration_ms));
    const added = addMidiClip(working, at, length, p.notes, trackId, p.name.slice(0, 60));
    working = added.timeline;
    clipIds.push(added.clipId);
  }
  return { timeline: working, clipIds };
}

