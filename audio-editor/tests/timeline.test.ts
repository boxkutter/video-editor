import { describe, expect, it } from "vitest";
import {
  EFFECTS, addAsset, addAssetClip, addMidiClip, addTrack, alignClip, audibleTracks, barBeat, classifyFile, closeGaps, duplicateClip, effectAmount, emptyTimeline, fadeFactor, findClip, firstFit, freeTrackFor, gridStep, moveClip,
  normaliseTimeline, removeAsset, removeTrack, rippleRemove, setMaster, setSpeed, setTrackEffect, snap, sourceTime, splitClip, timelineEnd, trimEnd, trimStart, updateClip, updateTrack, clipEnd, formatTime, type Asset, type Timeline,
} from "../src/core/timeline";

const asset = (id = "a1", ms = 10_000): Asset => ({ id, kind: "audio", ref: `ref-${id}`, name: `${id}.wav`, duration_ms: ms });
function withClip(ms = 10_000, at = 0): { tl: Timeline; clipId: string } {
  const tl = addAsset(emptyTimeline(), asset("a1", ms));
  const r = addAssetClip(tl, "a1", at)!;
  return { tl: r.timeline, clipId: r.clipId };
}
const audio = (tl: Timeline) => tl.tracks.find((t) => t.kind === "audio")!;

describe("the empty project", () => {
  it("has an audio and a MIDI track, a tempo and a master fader", () => {
    const tl = emptyTimeline();
    expect(tl.tracks.map((t) => t.kind)).toEqual(["audio", "midi"]);
    expect(tl.tracks[1]!.instrument).toBe("piano");
    expect([tl.tempo, tl.beats_per_bar, tl.master_volume]).toEqual([120, 4, 1]);
  });

  it("fills in what stored or hand-written projects lack, and keeps what they have", () => {
    const n = normaliseTimeline({ assets: [], tracks: [{ id: "t1", kind: "audio", name: "A", clips: [{ id: "c1", start_ms: 0, duration_ms: 500 }] }] } as unknown as Timeline);
    expect(n.tracks[0]).toMatchObject({ muted: false, solo: false, volume: 1, pan: 0, effects: [] });
    expect(n.tracks[0]!.clips[0]).toMatchObject({ fade_in_ms: 0, fade_out_ms: 0 });
    expect(n.tempo).toBe(120);
    expect(normaliseTimeline(null).tracks).toHaveLength(2);
    expect(normaliseTimeline({ tempo: 9999, beats_per_bar: 0 }).tempo).toBe(300);
    expect(normaliseTimeline({ tempo: 9999, beats_per_bar: 0 }).beats_per_bar).toBe(1);
  });
});

describe("adding and arranging clips", () => {
  it("puts an asset on an audio track at its full length", () => {
    const { tl, clipId } = withClip(8000, 1500);
    const c = findClip(tl, clipId)!;
    expect(c.track.kind).toBe("audio");
    expect([c.clip.start_ms, c.clip.duration_ms, c.clip.in_ms, c.clip.speed, c.clip.volume]).toEqual([1500, 8000, 0, 1, 1]);
  });

  it("makes an audio track when there is none, and slides past a clip that is in the way", () => {
    let tl = addAsset({ ...emptyTimeline(), tracks: [] }, asset());
    tl = addAssetClip(tl, "a1", 0)!.timeline;
    expect(tl.tracks).toHaveLength(1);
    const second = addAssetClip(tl, "a1", 2000)!;
    expect(findClip(second.timeline, second.clipId)!.clip.start_ms).toBe(10_000);
    expect(addAssetClip(tl, "missing", 0)).toBeNull();
  });

  it("never lets clips on a track overlap when moving", () => {
    let { tl } = withClip(4000, 0);
    const second = addAssetClip(tl, "a1", 4000)!;
    tl = second.timeline;
    const moved = moveClip(tl, second.clipId, 1000); // would overlap the first: slides to the nearest fit
    expect(findClip(moved, second.clipId)!.clip.start_ms).toBe(4000);
    const free = moveClip(tl, second.clipId, 9000);
    expect(findClip(free, second.clipId)!.clip.start_ms).toBe(9000);
    expect(findClip(moveClip(tl, second.clipId, -50), second.clipId)!.clip.start_ms).toBeGreaterThanOrEqual(4000);
  });

  it("moves a clip to another track of the same kind only", () => {
    const tl = addTrack(withClip().tl, "audio");
    const [a, b] = tl.tracks.filter((t) => t.kind === "audio");
    const id = a!.clips[0]!.id;
    expect(findClip(moveClip(tl, id, 0, b!.id), id)!.track.id).toBe(b!.id);
    const midi = tl.tracks.find((t) => t.kind === "midi")!;
    expect(findClip(moveClip(tl, id, 0, midi.id), id)!.track.id).toBe(a!.id);
  });

  it("finds the first free fit", () => {
    const { tl } = withClip(1000, 0);
    expect(firstFit(audio(tl), 0, 500)).toBe(1000);
    expect(firstFit(audio(tl), 2000, 500)).toBe(2000);
  });

  it("duplicates, removes, ripples and closes gaps", () => {
    let { tl, clipId } = withClip(2000, 0);
    const dup = duplicateClip(tl, clipId)!;
    expect(findClip(dup.timeline, dup.clipId)!.clip.start_ms).toBe(2000);
    tl = dup.timeline;
    const third = addAssetClip(tl, "a1", 9000)!;
    tl = third.timeline;
    const rippled = rippleRemove(tl, clipId);
    expect(findClip(rippled, clipId)).toBeNull();
    expect(findClip(rippled, dup.clipId)!.clip.start_ms).toBe(0);
    expect(findClip(rippled, third.clipId)!.clip.start_ms).toBe(7000);
    const closed = closeGaps(tl, audio(tl).id);
    expect(audio(closed).clips.map((c) => c.start_ms)).toEqual([0, 2000, 4000]);
    expect(timelineEnd(closed)).toBe(6000);
  });

  it("aligns to the playhead, the previous clip and the start", () => {
    let { tl } = withClip(1000, 0);
    const b = addAssetClip(tl, "a1", 5000)!;
    tl = b.timeline;
    expect(findClip(alignClip(tl, b.clipId, "previous", 0), b.clipId)!.clip.start_ms).toBe(1000);
    expect(findClip(alignClip(tl, b.clipId, "playhead", 3000), b.clipId)!.clip.start_ms).toBe(3000);
    expect(findClip(alignClip(tl, b.clipId, "start", 0), b.clipId)!.clip.start_ms).toBe(1000); // the first clip is in the way
  });

  it("removes an asset only when nothing uses it", () => {
    const { tl, clipId } = withClip();
    expect(removeAsset(tl, "a1")).toBe(tl);
    const emptied = { ...tl, tracks: tl.tracks.map((t) => ({ ...t, clips: t.clips.filter((c) => c.id !== clipId) })) };
    expect(removeAsset(emptied, "a1").assets).toHaveLength(0);
  });
});

describe("trimming and splitting", () => {
  it("trims the start, moving the source point with it", () => {
    const { tl, clipId } = withClip(10_000, 0);
    const t = findClip(trimStart(tl, clipId, 2500), clipId)!.clip;
    expect([t.start_ms, t.duration_ms, t.in_ms]).toEqual([2500, 7500, 2500]);
    // dragging back out again restores the source, never past its beginning
    const back = findClip(trimStart(trimStart(tl, clipId, 2500), clipId, -999), clipId)!.clip;
    expect([back.start_ms, back.in_ms]).toEqual([0, 0]);
  });

  it("keeps a minimum length and never trims past the end of the sound", () => {
    const { tl, clipId } = withClip(10_000, 0);
    expect(findClip(trimEnd(tl, clipId, 0), clipId)!.clip.duration_ms).toBe(50);
    const short = trimEnd(tl, clipId, 4000);
    expect(findClip(short, clipId)!.clip.duration_ms).toBe(4000);
    expect(findClip(trimEnd(short, clipId, 99_000), clipId)!.clip.duration_ms).toBe(10_000);
  });

  it("splits a clip in two that together are the whole of it", () => {
    const { tl, clipId } = withClip(10_000, 1000);
    const r = splitClip(tl, clipId, 4000)!;
    const a = findClip(r.timeline, clipId)!.clip;
    const b = findClip(r.timeline, r.clipId)!.clip;
    expect([a.start_ms, a.duration_ms]).toEqual([1000, 3000]);
    expect([b.start_ms, b.duration_ms, b.in_ms]).toEqual([4000, 7000, 3000]);
    expect(clipEnd(a)).toBe(b.start_ms);
    expect(splitClip(tl, clipId, 1010)).toBeNull(); // too near an end
    expect(splitClip(tl, "nope", 4000)).toBeNull();
  });

  it("splits a MIDI clip's notes at the cut, cutting the ones that span it", () => {
    let tl = emptyTimeline();
    const notes = [
      { id: "n1", pitch: 60, start_ms: 0, duration_ms: 500, velocity: 90 },
      { id: "n2", pitch: 64, start_ms: 800, duration_ms: 600, velocity: 90 }, // spans the cut at 1000
      { id: "n3", pitch: 67, start_ms: 1500, duration_ms: 300, velocity: 90 },
    ];
    const added = addMidiClip(tl, 0, 2000, notes);
    tl = added.timeline;
    const r = splitClip(tl, added.clipId, 1000)!;
    const first = findClip(r.timeline, added.clipId)!.clip;
    const second = findClip(r.timeline, r.clipId)!.clip;
    expect(first.notes!.map((n) => [n.pitch, n.start_ms, n.duration_ms])).toEqual([[60, 0, 500], [64, 800, 200]]);
    expect(second.notes!.map((n) => [n.pitch, n.start_ms, n.duration_ms])).toEqual([[64, 0, 400], [67, 500, 300]]);
    expect(second.in_ms).toBe(0);
    expect(new Set([...first.notes!, ...second.notes!].map((n) => n.id)).size).toBe(4); // the cut note got a new id
  });

  it("changes speed, keeping the source it plays", () => {
    const { tl, clipId } = withClip(8000, 0);
    const fast = findClip(setSpeed(tl, clipId, 2), clipId)!.clip;
    expect([fast.speed, fast.duration_ms]).toEqual([2, 4000]);
    expect(sourceTime(fast, 1000)).toBe(2000);
    expect(findClip(setSpeed(tl, clipId, 99), clipId)!.clip.speed).toBe(4);
    const midi = addMidiClip(emptyTimeline(), 0, 1000);
    expect(setSpeed(midi.timeline, midi.clipId, 2)).toBe(midi.timeline); // notes are not stretched this way
  });
});

describe("clip settings", () => {
  it("clamps gain and pan, and keeps fades inside the clip", () => {
    const { tl, clipId } = withClip(1000, 0);
    const c = findClip(updateClip(tl, clipId, { volume: 9, pan: -4, fade_in_ms: 5000, fade_out_ms: 400 }), clipId)!.clip;
    expect([c.volume, c.pan, c.fade_in_ms, c.fade_out_ms]).toEqual([2, -1, 1000, 400]);
  });

  it("fades in and out", () => {
    const { tl, clipId } = withClip(1000, 0);
    const c = findClip(updateClip(tl, clipId, { fade_in_ms: 200, fade_out_ms: 200 }), clipId)!.clip;
    expect(fadeFactor(c, 0)).toBe(0);
    expect(fadeFactor(c, 100)).toBeCloseTo(0.5);
    expect(fadeFactor(c, 500)).toBe(1);
    expect(fadeFactor(c, 900)).toBeCloseTo(0.5);
  });
});

describe("tracks and the mix", () => {
  it("adds, names and removes tracks", () => {
    let tl = addTrack(emptyTimeline(), "midi", "bass");
    expect(tl.tracks[2]).toMatchObject({ kind: "midi", name: "MIDI 2", instrument: "bass" });
    tl = addTrack(tl, "audio");
    expect(tl.tracks[3]!.name).toBe("Audio 2");
    expect(removeTrack(tl, tl.tracks[3]!.id).tracks).toHaveLength(3);
  });

  it("clamps fader and pan", () => {
    const tl = emptyTimeline();
    const id = tl.tracks[0]!.id;
    const t = updateTrack(tl, id, { volume: 5, pan: 3 }).tracks[0]!;
    expect([t.volume, t.pan]).toEqual([2, 1]);
  });

  it("hears every unmuted track, or only the soloed ones", () => {
    let tl = emptyTimeline();
    expect(audibleTracks(tl)).toHaveLength(2);
    tl = updateTrack(tl, tl.tracks[0]!.id, { muted: true });
    expect(audibleTracks(tl).map((t) => t.name)).toEqual(["MIDI 1"]);
    tl = updateTrack(tl, tl.tracks[0]!.id, { solo: true }); // solo wins over mute
    expect(audibleTracks(tl).map((t) => t.name)).toEqual(["Audio 1"]);
  });

  it("sets effects, and removes one set back to its neutral value", () => {
    let tl = emptyTimeline();
    const id = tl.tracks[0]!.id;
    tl = setTrackEffect(tl, id, { type: "reverb", amount: 0.4 });
    tl = setTrackEffect(tl, id, { type: "low_cut", amount: 200 });
    expect(tl.tracks[0]!.effects).toEqual([{ type: "reverb", amount: 0.4 }, { type: "low_cut", amount: 200 }]);
    tl = setTrackEffect(tl, id, { type: "reverb", amount: 0.6 });
    expect(effectAmount(tl.tracks[0]!, "reverb")).toBe(0.6);
    expect(tl.tracks[0]!.effects).toHaveLength(2);
    tl = setTrackEffect(tl, id, { type: "reverb", amount: EFFECTS.reverb.neutral });
    expect(tl.tracks[0]!.effects.map((e) => e.type)).toEqual(["low_cut"]);
    expect(effectAmount(tl.tracks[0]!, "echo")).toBe(0);
    expect(setTrackEffect(tl, id, { type: "low_cut", amount: 99999 }).tracks[0]!.effects[0]!.amount).toBe(2000);
  });

  it("sets tempo, time signature and master volume within range", () => {
    const tl = setMaster(emptyTimeline(), { tempo: 1000, beats_per_bar: 40, master_volume: 7 });
    expect([tl.tempo, tl.beats_per_bar, tl.master_volume]).toEqual([300, 16, 2]);
    expect(setMaster(emptyTimeline(), { tempo: 93.456 }).tempo).toBe(93.5);
  });

  it("finds a free track for a take, keeping the preferred one when it is free", () => {
    const { tl } = withClip(4000, 0);
    const preferred = audio(tl).id;
    expect(freeTrackFor(tl, "audio", 5000, 1000, preferred).trackId).toBe(preferred);
    const busy = freeTrackFor(tl, "audio", 1000, 1000, preferred); // taken: a new track
    expect(busy.trackId).not.toBe(preferred);
    expect(busy.timeline.tracks.filter((t) => t.kind === "audio")).toHaveLength(2);
    const reuse = freeTrackFor(busy.timeline, "audio", 1000, 1000, preferred); // now the new one is free
    expect(reuse.trackId).toBe(busy.trackId);
    expect(reuse.timeline).toBe(busy.timeline);
  });
});

describe("the tempo grid", () => {
  const tl = emptyTimeline(); // 120 bpm, 4 beats: a beat is 500 ms, a bar 2000 ms
  it("measures steps", () => {
    expect([gridStep(tl, "bar"), gridStep(tl, "beat"), gridStep(tl, "half"), gridStep(tl, "quarter"), gridStep(tl, "off")]).toEqual([2000, 500, 250, 125, 0]);
  });
  it("names bars and beats from 1", () => {
    expect(barBeat(tl, 0)).toEqual({ bar: 1, beat: 1 });
    expect(barBeat(tl, 600)).toEqual({ bar: 1, beat: 2 });
    expect(barBeat(tl, 2000)).toEqual({ bar: 2, beat: 1 });
    expect(barBeat(tl, 7700)).toEqual({ bar: 4, beat: 4 });
  });
  it("snaps to clip edges first, then the grid", () => {
    const { tl: withOne } = withClip(1234, 0);
    expect(snap(withOne, 1240, 0, null, 20, 500)).toBe(1234); // near the clip's end
    expect(snap(withOne, 3190, 0, null, 20, 500)).toBe(3000); // the grid
    expect(snap(withOne, 3190, 0, null, 20, 0)).toBe(3190); // no grid: ten milliseconds
    expect(snap(withOne, 3190, 3200, null, 20, 500)).toBe(3200); // the playhead
  });
});

describe("files and times", () => {
  it("tells sound from MIDI from the rest", () => {
    expect(classifyFile({ type: "audio/wav", name: "a.wav" })).toBe("audio");
    expect(classifyFile({ type: "audio/mpeg", name: "a.mp3" })).toBe("audio");
    expect(classifyFile({ type: "audio/midi", name: "a.mid" })).toBe("midi");
    expect(classifyFile({ type: "", name: "Song.MID" })).toBe("midi");
    expect(classifyFile({ type: "audio/x-midi", name: "x" })).toBe("midi");
    expect(classifyFile({ type: "image/png", name: "a.png" })).toBeNull();
    expect(classifyFile({ type: "video/mp4", name: "a.mp4" })).toBeNull();
  });
  it("formats times", () => {
    expect(formatTime(65_450)).toBe("1:05.4");
    expect(formatTime(65_450, false)).toBe("1:05");
    expect(formatTime(-5)).toBe("0:00.0");
  });
});
