import { describe, expect, it } from "vitest";
import { INSTRUMENTS, instrumentForProgram } from "../src/core/instruments";
import {
  MidiFileError, NoteRecorder, addNote, clipNotes, importMidi, isBlackKey, midiToFrequency, noteName, parseMidi, parseNoteMessage, quantizeNotes, removeNotes, transposeNotes, updateNote, writeMidi,
} from "../src/core/midi";
import { addMidiClip, addTrack, emptyTimeline, findClip, trimStart, type Note, type Timeline } from "../src/core/timeline";

const note = (id: string, pitch: number, start_ms: number, duration_ms: number, velocity = 100): Note => ({ id, pitch, start_ms, duration_ms, velocity });
function clipWith(notes: Note[], length = 4000): { tl: Timeline; clipId: string } {
  const r = addMidiClip(emptyTimeline(), 0, length, notes);
  return { tl: r.timeline, clipId: r.clipId };
}
const notesOf = (tl: Timeline, id: string) => findClip(tl, id)!.clip.notes!;

describe("notes", () => {
  it("names and tunes them", () => {
    expect(noteName(60)).toBe("C4");
    expect(noteName(69)).toBe("A4");
    expect(noteName(61)).toBe("C♯4");
    expect(midiToFrequency(69)).toBeCloseTo(440);
    expect(midiToFrequency(57)).toBeCloseTo(220);
    expect([60, 61, 62, 63, 64, 65, 66].map(isBlackKey)).toEqual([false, true, false, true, false, false, true]);
  });

  it("recognises note messages", () => {
    expect(parseNoteMessage([0x90, 60, 100])).toEqual({ on: true, pitch: 60, velocity: 100, channel: 0 });
    expect(parseNoteMessage([0x93, 60, 0])).toMatchObject({ on: false, channel: 3 }); // note-on at velocity 0 is note-off
    expect(parseNoteMessage([0x80, 61, 64])).toMatchObject({ on: false, pitch: 61 });
    expect(parseNoteMessage([0xb0, 7, 100])).toBeNull(); // a controller
    expect(parseNoteMessage([])).toBeNull();
  });
});

describe("editing a MIDI clip's notes", () => {
  it("adds notes inside the clip, cutting one that would run past the end", () => {
    const { tl, clipId } = clipWith([], 1000);
    const a = addNote(tl, clipId, { pitch: 60, start_ms: 800, duration_ms: 500 })!;
    expect(notesOf(a.timeline, clipId)[0]).toMatchObject({ pitch: 60, start_ms: 800, duration_ms: 200, velocity: 96 });
    expect(addNote(tl, clipId, { pitch: 60, start_ms: 1000, duration_ms: 100 })).toBeNull(); // starts after the clip
    expect(addNote(tl, "nope", { pitch: 60, start_ms: 0, duration_ms: 100 })).toBeNull();
    expect(notesOf(addNote(tl, clipId, { pitch: 300, start_ms: 0, duration_ms: 1, velocity: 999 })!.timeline, clipId)[0]).toMatchObject({ pitch: 127, velocity: 127, duration_ms: 20 });
  });

  it("changes and removes notes", () => {
    const { tl, clipId } = clipWith([note("n1", 60, 0, 500), note("n2", 64, 500, 500)]);
    const moved = updateNote(tl, clipId, "n1", { pitch: 62, start_ms: 100, duration_ms: 250, velocity: 50 });
    expect(notesOf(moved, clipId)[0]).toMatchObject({ pitch: 62, start_ms: 100, duration_ms: 250, velocity: 50 });
    expect(notesOf(updateNote(tl, clipId, "n2", { duration_ms: 99_999 }), clipId)[1]!.duration_ms).toBe(3500); // to the clip's end
    expect(notesOf(removeNotes(tl, clipId, ["n1"]), clipId).map((n) => n.id)).toEqual(["n2"]);
  });

  it("quantises to a grid and transposes, all notes or chosen ones", () => {
    const { tl, clipId } = clipWith([note("n1", 60, 130, 100), note("n2", 64, 640, 100)]);
    expect(notesOf(quantizeNotes(tl, clipId, 250), clipId).map((n) => n.start_ms)).toEqual([250, 750]);
    expect(notesOf(quantizeNotes(tl, clipId, 250, ["n2"]), clipId).map((n) => n.start_ms)).toEqual([130, 750]);
    expect(quantizeNotes(tl, clipId, 0)).toBe(tl);
    expect(notesOf(transposeNotes(tl, clipId, 12), clipId).map((n) => n.pitch)).toEqual([72, 76]);
    expect(notesOf(transposeNotes(tl, clipId, 100, ["n1"]), clipId).map((n) => n.pitch)).toEqual([127, 64]);
  });

  it("shows only what the clip plays after it is trimmed", () => {
    const { tl, clipId } = clipWith([note("n1", 60, 0, 1000), note("n2", 64, 2500, 500)], 4000);
    const trimmed = trimStart(tl, clipId, 500); // the clip now begins 500 ms into its notes
    const clip = findClip(trimmed, clipId)!.clip;
    expect(clip.in_ms).toBe(500);
    expect(clipNotes(clip).map((n) => [n.pitch, n.start_ms, n.duration_ms])).toEqual([[60, 0, 500], [64, 2000, 500]]);
    // a note added at the clip's start goes in at the right place in the notes
    const added = addNote(trimmed, clipId, { pitch: 67, start_ms: 0, duration_ms: 100 })!;
    expect(notesOf(added.timeline, clipId).find((n) => n.pitch === 67)!.start_ms).toBe(500);
  });
});

describe("recording notes", () => {
  it("pairs note-ons with note-offs, ending held notes when recording stops", () => {
    const r = new NoteRecorder();
    r.noteOn(60, 100, 100);
    r.noteOn(64, 80, 200);
    r.noteOff(60, 700);
    r.noteOff(99, 710); // never pressed: ignored
    expect(r.count).toBe(2);
    expect(r.snapshot(900).map((n) => [n.pitch, n.start_ms, n.duration_ms])).toEqual([[60, 100, 600], [64, 200, 700]]);
    const done = r.finish(1000);
    expect(done.map((n) => [n.pitch, n.start_ms, n.duration_ms, n.velocity])).toEqual([[60, 100, 600, 100], [64, 200, 800, 80]]);
    expect(new Set(done.map((n) => n.id)).size).toBe(2);
  });

  it("ends a held note when the same key is pressed again", () => {
    const r = new NoteRecorder();
    r.noteOn(60, 90, 0);
    r.noteOn(60, 90, 300);
    r.noteOff(60, 500);
    expect(r.finish(600).map((n) => [n.start_ms, n.duration_ms])).toEqual([[0, 300], [300, 200]]);
  });

  it("never records before the start or a zero-length note", () => {
    const r = new NoteRecorder();
    r.noteOn(60, 90, -50);
    r.noteOff(60, -50);
    expect(r.finish(0)[0]).toMatchObject({ start_ms: 0, duration_ms: 20 });
  });
});

describe("Standard MIDI Files", () => {
  function song(): Timeline {
    let tl = emptyTimeline();
    tl = { ...tl, tempo: 100, beats_per_bar: 3 };
    const piano = addMidiClip(tl, 0, 4000, [note("a", 60, 0, 600, 90), note("b", 64, 600, 600, 70), note("c", 67, 1200, 1200, 120)]);
    tl = addTrack(piano.timeline, "midi", "bass");
    const bassId = tl.tracks[tl.tracks.length - 1]!.id;
    tl = addMidiClip(tl, 2000, 2000, [note("d", 36, 0, 500, 100)], bassId).timeline; // a clip that starts later
    tl = addTrack(tl, "midi", "drums");
    tl = addMidiClip(tl, 0, 2000, [note("e", 36, 0, 100), note("f", 38, 600, 100)], tl.tracks[tl.tracks.length - 1]!.id).timeline;
    return tl;
  }

  it("starts with the right header", () => {
    const bytes = writeMidi(song());
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe("MThd");
    const v = new DataView(bytes.buffer);
    expect([v.getUint16(8, false), v.getUint16(10, false), v.getUint16(12, false)]).toEqual([1, 4, 480]); // format 1; tempo track + 3 with notes; 480 per quarter
  });

  it("round-trips the notes, tempo and time signature", () => {
    const parsed = parseMidi(writeMidi(song()));
    expect(parsed.tempo).toBe(100);
    expect(parsed.beats_per_bar).toBe(3);
    expect(parsed.tracks.map((t) => [t.name, t.channel, t.notes.length])).toEqual([["MIDI 1", 0, 3], ["MIDI 2", 1, 1], ["MIDI 3", 9, 2]]);
    const piano = parsed.tracks[0]!;
    expect(piano.notes.map((n) => [n.pitch, n.velocity])).toEqual([[60, 90], [64, 70], [67, 120]]);
    for (const [got, want] of piano.notes.map((n, i) => [n, [0, 600, 1200][i]!] as const)) expect(Math.abs(got.start_ms - want)).toBeLessThanOrEqual(2);
    expect(Math.abs(piano.notes[2]!.duration_ms - 1200)).toBeLessThanOrEqual(2);
    // the clip that begins at 2 seconds keeps its place
    expect(Math.abs(parsed.tracks[1]!.notes[0]!.start_ms - 2000)).toBeLessThanOrEqual(2);
    expect(parsed.tracks[2]!.program).toBe(0);
  });

  it("writes the instrument as a program change", () => {
    const parsed = parseMidi(writeMidi(song()));
    expect(parsed.tracks[0]!.program).toBe(INSTRUMENTS.piano!.program);
    expect(parsed.tracks[1]!.program).toBe(INSTRUMENTS.bass!.program);
  });

  it("leaves audio tracks and empty MIDI tracks out", () => {
    const parsed = parseMidi(writeMidi(emptyTimeline()));
    expect(parsed.tracks).toHaveLength(0);
  });

  it("follows tempo changes, so notes land at their true times", () => {
    // A hand-made file: 480 per quarter; 120 bpm for one beat, then 60 bpm. A note at tick 960 (two beats in) is at 500 + 1000 ms.
    const track = [
      0x00, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, // 120 bpm at tick 0
      0x83, 0x60, 0xff, 0x51, 3, 0x0f, 0x42, 0x40, // at tick 480: 60 bpm
      0x83, 0x60, 0x90, 60, 100, // at tick 960: note on
      0x83, 0x60, 0x80, 60, 0, // at tick 1440: note off
      0x00, 0xff, 0x2f, 0,
    ];
    const bytes = Uint8Array.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, track.length, ...track]);
    const parsed = parseMidi(bytes);
    expect(parsed.tempo).toBe(120);
    expect(parsed.tracks[0]!.notes[0]).toMatchObject({ pitch: 60, start_ms: 1500, duration_ms: 1000 });
  });

  it("splits a one-track file by channel, and understands running status", () => {
    const track = [
      0x00, 0x90, 60, 100, // note on, channel 0
      0x00, 0x62, 100, // running status: channel 0, pitch 98?? no: this is a data byte pair under 0x90 → pitch 0x62
      0x00, 0x91, 40, 90, // channel 1
      0x60, 0x80, 60, 0, 0x00, 0x80, 0x62, 0, 0x00, 0x81, 40, 0,
      0x00, 0xff, 0x2f, 0,
    ];
    const bytes = Uint8Array.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, track.length, ...track]);
    const parsed = parseMidi(bytes);
    expect(parsed.tracks.map((t) => [t.channel, t.notes.map((n) => n.pitch)])).toEqual([[0, [60, 98]], [1, [40]]]);
  });

  it("refuses what it cannot read, with a message", () => {
    expect(() => parseMidi(new Uint8Array([1, 2, 3]))).toThrow(MidiFileError);
    const smpte = Uint8Array.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0xe7, 0x28]);
    expect(() => parseMidi(smpte)).toThrow(/timecode/);
  });

  it("imports a file as tracks and clips, adopting its tempo on an empty project", () => {
    const parsed = parseMidi(writeMidi(song()));
    const { timeline: tl, clipIds } = importMidi(emptyTimeline(), parsed, 1000);
    expect(clipIds).toHaveLength(3);
    expect([tl.tempo, tl.beats_per_bar]).toEqual([100, 3]);
    const added = tl.tracks.slice(2);
    expect(added.map((t) => t.instrument)).toEqual(["piano", "bass", "drums"]);
    expect(findClip(tl, clipIds[0]!)!.clip.start_ms).toBe(1000);
    // a project that already has material keeps its own tempo
    const busy = addMidiClip(emptyTimeline(), 0, 1000, [note("x", 60, 0, 100)]).timeline;
    expect(importMidi(busy, parsed).timeline.tempo).toBe(120);
  });

  it("picks an instrument for a General MIDI program", () => {
    expect([instrumentForProgram(0, 0), instrumentForProgram(33, 0), instrumentForProgram(19, 0), instrumentForProgram(89, 0), instrumentForProgram(0, 9)]).toEqual(["piano", "bass", "organ", "pad", "drums"]);
  });
});
