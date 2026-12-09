/**
 * The audio editor's timeline: types matching what a host stores, and the pure operations the
 * editor applies to it (add, move, trim, split, align, fades, track mix and effects). Nothing here
 * touches the browser, so it is unit-tested (tests/timeline.test.ts). Every operation returns a new
 * timeline and keeps the rules a server can enforce (clips on a track never overlap, a clip is at
 * least MIN_CLIP_MS long), so a saved project is never refused for its shape.
 *
 * Times are milliseconds on the timeline. The project's tempo only decides the grid (bars, beats,
 * snapping, quantising) and the metronome; it never changes where anything sits.
 */

export const MIN_CLIP_MS = 50;
export const MAX_DURATION_MS = 2 * 60 * 60 * 1000;
export const MAX_SPEED = 4;
export const MIN_SPEED = 0.25;

/** An audio track holds recorded or uploaded sound; a MIDI track holds notes played by an instrument. */
export type TrackKind = "audio" | "midi";

export interface Asset {
  id: string;
  kind: "audio";
  ref: string;
  name: string;
  duration_ms: number;
  channels?: number;
  sample_rate?: number;
}

/** One MIDI note. Times are in the clip's own content time (see `Clip.in_ms`). */
export interface Note {
  id: string;
  /** MIDI note number, 0 to 127 (60 is middle C). */
  pitch: number;
  start_ms: number;
  duration_ms: number;
  /** 1 to 127. */
  velocity: number;
}

export type EffectType = "low_cut" | "high_cut" | "echo" | "reverb" | "compressor";
export interface Effect {
  type: EffectType;
  amount: number;
}

export interface Clip {
  id: string;
  start_ms: number;
  duration_ms: number;
  fade_in_ms: number;
  fade_out_ms: number;
  /** A name for the clip (audio clips fall back to their file's name). */
  name?: string;
  /** Audio clips: the file. */
  asset_id?: string;
  /** Where in the content the clip begins (audio file or MIDI notes), in content milliseconds. */
  in_ms?: number;
  /** Audio clips: playback speed, which also changes pitch (0.25 to 4). */
  speed?: number;
  /** Clip gain, 0 to 2 (1 is unchanged). */
  volume?: number;
  /** Clip pan, -1 (left) to 1 (right). */
  pan?: number;
  /** MIDI clips: the notes. */
  notes?: Note[];
}

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  /** When any track is soloed, only soloed tracks are heard. */
  solo: boolean;
  /** Track fader, 0 to 2 (1 is unchanged). */
  volume: number;
  /** -1 (left) to 1 (right). */
  pan: number;
  /** MIDI tracks: an instrument id from the editor's instruments. */
  instrument?: string;
  /** Applied in order to the track's sound. */
  effects: Effect[];
  clips: Clip[];
}

export interface Timeline {
  assets: Asset[];
  tracks: Track[];
  /** Beats per minute: the grid, the metronome and MIDI quantising follow it. */
  tempo: number;
  /** The top number of the time signature (beats in a bar). */
  beats_per_bar: number;
  /** The master fader, 0 to 2. */
  master_volume: number;
}

export const EFFECTS: Record<EffectType, { label: string; min: number; max: number; step: number; neutral: number; unit: string }> = {
  low_cut: { label: "Low cut", min: 20, max: 2000, step: 10, neutral: 20, unit: "Hz" },
  high_cut: { label: "High cut", min: 500, max: 20000, step: 100, neutral: 20000, unit: "Hz" },
  echo: { label: "Echo", min: 0, max: 1, step: 0.05, neutral: 0, unit: "" },
  reverb: { label: "Reverb", min: 0, max: 1, step: 0.05, neutral: 0, unit: "" },
  compressor: { label: "Compressor", min: 0, max: 1, step: 0.05, neutral: 0, unit: "" },
};

let counter = 0;
/** A short id that is unique within a project (letters, digits, - and _). */
export function newId(prefix: string): string {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

export function track(kind: TrackKind, name: string, instrument?: string): Track {
  return { id: newId("t"), kind, name, muted: false, solo: false, volume: 1, pan: 0, ...(kind === "midi" ? { instrument: instrument ?? "piano" } : {}), effects: [], clips: [] };
}

export function emptyTimeline(): Timeline {
  return { assets: [], tracks: [track("audio", "Audio 1"), track("midi", "MIDI 1")], tempo: 120, beats_per_bar: 4, master_volume: 1 };
}

/** A timeline from stored data, with anything an older or hand-written project lacks filled in. */
export function normaliseTimeline(raw: Partial<Timeline> | undefined | null): Timeline {
  const base = emptyTimeline();
  if (!raw) return base;
  const tracks = (raw.tracks ?? []).map((t) => ({
    ...t,
    muted: !!t.muted,
    solo: !!t.solo,
    volume: t.volume ?? 1,
    pan: t.pan ?? 0,
    effects: t.effects ?? [],
    clips: (t.clips ?? []).map((c) => ({ ...c, fade_in_ms: c.fade_in_ms ?? 0, fade_out_ms: c.fade_out_ms ?? 0 })),
  }));
  return {
    assets: raw.assets ?? [],
    tracks: tracks.length ? tracks : base.tracks,
    tempo: clamp(raw.tempo ?? 120, 20, 300),
    beats_per_bar: Math.round(clamp(raw.beats_per_bar ?? 4, 1, 16)),
    master_volume: raw.master_volume ?? 1,
  };
}

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function clipEnd(clip: Clip): number {
  return clip.start_ms + clip.duration_ms;
}

export function timelineEnd(timeline: Timeline): number {
  let end = 0;
  for (const t of timeline.tracks) for (const c of t.clips) end = Math.max(end, clipEnd(c));
  return end;
}

export function findClip(timeline: Timeline, clipId: string | null): { track: Track; clip: Clip } | null {
  if (!clipId) return null;
  for (const t of timeline.tracks) {
    const clip = t.clips.find((c) => c.id === clipId);
    if (clip) return { track: t, clip };
  }
  return null;
}

export function findTrack(timeline: Timeline, trackId: string | null): Track | undefined {
  return trackId ? timeline.tracks.find((t) => t.id === trackId) : undefined;
}

export function assetOf(timeline: Timeline, clip: Clip): Asset | undefined {
  return clip.asset_id ? timeline.assets.find((a) => a.id === clip.asset_id) : undefined;
}

const sorted = (clips: Clip[]) => [...clips].sort((a, b) => a.start_ms - b.start_ms);

function mapTrack(timeline: Timeline, trackId: string, fn: (t: Track) => Track): Timeline {
  return { ...timeline, tracks: timeline.tracks.map((t) => (t.id === trackId ? fn(t) : t)) };
}

function mapClip(timeline: Timeline, clipId: string, fn: (c: Clip, t: Track) => Clip): Timeline {
  return { ...timeline, tracks: timeline.tracks.map((t) => ({ ...t, clips: t.clips.map((c) => (c.id === clipId ? fn(c, t) : c)) })) };
}

/** The gap on a track around `start`: [lowest start, highest end]. */
function room(clips: Clip[], ignoreId: string | null, start: number): { from: number; to: number } {
  let from = 0;
  let to = MAX_DURATION_MS;
  for (const c of clips) {
    if (c.id === ignoreId) continue;
    if (clipEnd(c) <= start) from = Math.max(from, clipEnd(c));
    else if (c.start_ms >= start) to = Math.min(to, c.start_ms);
    else return { from: start, to: start }; // `start` is inside another clip
  }
  return { from, to };
}

/** The earliest start at or after `start` where `length` fits on the track, without moving others. */
export function firstFit(t: Track, start: number, length: number, ignoreId: string | null = null): number {
  let at = Math.max(0, start);
  for (const c of sorted(t.clips)) {
    if (c.id === ignoreId) continue;
    if (clipEnd(c) <= at) continue;
    if (c.start_ms >= at + length) break;
    at = clipEnd(c);
  }
  return Math.min(at, MAX_DURATION_MS - length);
}

export function addAsset(timeline: Timeline, asset: Asset): Timeline {
  return { ...timeline, assets: [...timeline.assets, asset] };
}

/** Remove an asset nothing uses. */
export function removeAsset(timeline: Timeline, assetId: string): Timeline {
  if (timeline.tracks.some((t) => t.clips.some((c) => c.asset_id === assetId))) return timeline;
  return { ...timeline, assets: timeline.assets.filter((a) => a.id !== assetId) };
}

function baseClip(start: number, duration: number): Clip {
  return { id: newId("c"), start_ms: start, duration_ms: Math.max(MIN_CLIP_MS, Math.round(duration)), fade_in_ms: 0, fade_out_ms: 0 };
}

const nextName = (timeline: Timeline, kind: TrackKind) => `${kind === "midi" ? "MIDI" : "Audio"} ${timeline.tracks.filter((t) => t.kind === kind).length + 1}`;

/** An asset's clip: on the given audio track (or the first, or a new one), at `at` or the first free place after it. */
export function addAssetClip(timeline: Timeline, assetId: string, at: number, trackId?: string): { timeline: Timeline; clipId: string } | null {
  const asset = timeline.assets.find((a) => a.id === assetId);
  if (!asset) return null;
  let target = timeline.tracks.find((t) => t.id === trackId && t.kind === "audio") ?? timeline.tracks.find((t) => t.kind === "audio");
  let working = timeline;
  if (!target) {
    target = track("audio", nextName(timeline, "audio"));
    working = { ...timeline, tracks: [...timeline.tracks, target] };
  }
  const length = Math.max(MIN_CLIP_MS, asset.duration_ms || 5000);
  const clip: Clip = { ...baseClip(firstFit(target, at, length), length), asset_id: asset.id, in_ms: 0, speed: 1, volume: 1, pan: 0 };
  return { timeline: mapTrack(working, target.id, (t) => ({ ...t, clips: [...t.clips, clip] })), clipId: clip.id };
}

/** An empty MIDI clip (or one holding `notes`) of `length`, on the given MIDI track, the first, or a new one. */
export function addMidiClip(timeline: Timeline, at: number, length: number, notes: Note[] = [], trackId?: string, name?: string): { timeline: Timeline; clipId: string } {
  let target = timeline.tracks.find((t) => t.id === trackId && t.kind === "midi") ?? timeline.tracks.find((t) => t.kind === "midi");
  let working = timeline;
  if (!target) {
    target = track("midi", nextName(timeline, "midi"));
    working = { ...timeline, tracks: [...timeline.tracks, target] };
  }
  const len = Math.max(MIN_CLIP_MS, Math.round(length));
  const clip: Clip = { ...baseClip(firstFit(target, at, len), len), in_ms: 0, volume: 1, notes: notes.map((n) => ({ ...n })), ...(name ? { name } : {}) };
  return { timeline: mapTrack(working, target.id, (t) => ({ ...t, clips: [...t.clips, clip] })), clipId: clip.id };
}

export function addTrack(timeline: Timeline, kind: TrackKind, instrument?: string): Timeline {
  return { ...timeline, tracks: [...timeline.tracks, track(kind, nextName(timeline, kind), instrument)] };
}

export function removeTrack(timeline: Timeline, trackId: string): Timeline {
  return { ...timeline, tracks: timeline.tracks.filter((t) => t.id !== trackId) };
}

export function updateTrack(timeline: Timeline, trackId: string, patch: Partial<Pick<Track, "name" | "muted" | "solo" | "volume" | "pan" | "instrument">>): Timeline {
  const clean = { ...patch };
  if (clean.volume !== undefined) clean.volume = clamp(clean.volume, 0, 2);
  if (clean.pan !== undefined) clean.pan = clamp(clean.pan, -1, 1);
  return mapTrack(timeline, trackId, (t) => ({ ...t, ...clean }));
}

export function setMaster(timeline: Timeline, patch: Partial<Pick<Timeline, "tempo" | "beats_per_bar" | "master_volume">>): Timeline {
  return {
    ...timeline,
    ...(patch.tempo !== undefined ? { tempo: clamp(Math.round(patch.tempo * 10) / 10, 20, 300) } : {}),
    ...(patch.beats_per_bar !== undefined ? { beats_per_bar: Math.round(clamp(patch.beats_per_bar, 1, 16)) } : {}),
    ...(patch.master_volume !== undefined ? { master_volume: clamp(patch.master_volume, 0, 2) } : {}),
  };
}

/** Set a track effect to an amount; the neutral amount removes it. */
export function setTrackEffect(timeline: Timeline, trackId: string, effect: Effect): Timeline {
  const spec = EFFECTS[effect.type];
  const amount = clamp(effect.amount, spec.min, spec.max);
  const neutral = Math.abs(amount - spec.neutral) < 1e-9;
  return mapTrack(timeline, trackId, (t) => {
    const at = t.effects.findIndex((e) => e.type === effect.type);
    if (neutral) return { ...t, effects: t.effects.filter((e) => e.type !== effect.type) };
    if (at === -1) return { ...t, effects: [...t.effects, { type: effect.type, amount }] };
    return { ...t, effects: t.effects.map((e, i) => (i === at ? { type: e.type, amount } : e)) };
  });
}

export function effectAmount(t: Track, type: EffectType): number {
  return t.effects.find((e) => e.type === type)?.amount ?? EFFECTS[type].neutral;
}

/** The tracks that are heard: the soloed ones when any are soloed, else every track that is not muted. */
export function audibleTracks(timeline: Timeline): Track[] {
  const solo = timeline.tracks.filter((t) => t.solo);
  return solo.length ? solo : timeline.tracks.filter((t) => !t.muted);
}

export function removeClip(timeline: Timeline, clipId: string): Timeline {
  return { ...timeline, tracks: timeline.tracks.map((t) => ({ ...t, clips: t.clips.filter((c) => c.id !== clipId) })) };
}

/** Close the gap a removed clip left (ripple delete): later clips on its track move earlier. */
export function rippleRemove(timeline: Timeline, clipId: string): Timeline {
  const found = findClip(timeline, clipId);
  if (!found) return timeline;
  const { track: t, clip } = found;
  return mapTrack(removeClip(timeline, clipId), t.id, (tr) => ({
    ...tr,
    clips: tr.clips.map((c) => (c.start_ms >= clipEnd(clip) ? { ...c, start_ms: c.start_ms - clip.duration_ms } : c)),
  }));
}

const cloneClip = (clip: Clip): Clip => JSON.parse(JSON.stringify(clip)) as Clip;

export function duplicateClip(timeline: Timeline, clipId: string): { timeline: Timeline; clipId: string } | null {
  const found = findClip(timeline, clipId);
  if (!found) return null;
  const copy: Clip = { ...cloneClip(found.clip), id: newId("c") };
  if (copy.notes) copy.notes = copy.notes.map((n) => ({ ...n, id: newId("n") }));
  copy.start_ms = firstFit(found.track, clipEnd(found.clip), copy.duration_ms);
  return { timeline: mapTrack(timeline, found.track.id, (t) => ({ ...t, clips: [...t.clips, copy] })), clipId: copy.id };
}

/** The free gaps on a track, ignoring one clip: [from, to] pairs, the last one open-ended. */
function gaps(clips: Clip[], ignoreId: string | null): [number, number][] {
  const out: [number, number][] = [];
  let at = 0;
  for (const c of sorted(clips)) {
    if (c.id === ignoreId) continue;
    if (c.start_ms > at) out.push([at, c.start_ms]);
    at = Math.max(at, clipEnd(c));
  }
  out.push([at, MAX_DURATION_MS]);
  return out;
}

/** Move a clip to a new start (and optionally another track of the same kind). It slides to the
 *  nearest place where it fits, so it never overlaps a neighbour; with no room anywhere it stays. */
export function moveClip(timeline: Timeline, clipId: string, start: number, toTrackId?: string): Timeline {
  const found = findClip(timeline, clipId);
  if (!found) return timeline;
  const dest = timeline.tracks.find((t) => t.id === (toTrackId ?? found.track.id));
  if (!dest || dest.kind !== found.track.kind) return timeline;
  const length = found.clip.duration_ms;
  const wanted = Math.max(0, Math.round(start));
  let at: number | null = null;
  for (const [from, to] of gaps(dest.clips, clipId)) {
    if (to - from < length) continue;
    const candidate = Math.min(Math.max(wanted, from), to - length);
    if (at === null || Math.abs(candidate - wanted) < Math.abs(at - wanted)) at = candidate;
  }
  if (at === null) return timeline;
  if (dest.id === found.track.id) return mapClip(timeline, clipId, (c) => ({ ...c, start_ms: at }));
  const moved: Clip = { ...found.clip, start_ms: at };
  return {
    ...timeline,
    tracks: timeline.tracks.map((t) => (t.id === found.track.id ? { ...t, clips: t.clips.filter((c) => c.id !== clipId) } : t.id === dest.id ? { ...t, clips: [...t.clips, moved] } : t)),
  };
}

/** How long an audio clip's source is (for trimming); notes and unknown lengths are unlimited. */
function sourceLimit(timeline: Timeline, clip: Clip): number {
  const asset = assetOf(timeline, clip);
  if (!asset || !asset.duration_ms) return Infinity;
  return asset.duration_ms;
}

/** Trim the start of a clip to `at` on the timeline: the clip gets shorter (or longer, back to its source's start). */
export function trimStart(timeline: Timeline, clipId: string, at: number): Timeline {
  const found = findClip(timeline, clipId);
  if (!found) return timeline;
  const { clip, track: t } = found;
  const speed = clip.speed ?? 1;
  const end = clipEnd(clip);
  const { from } = room(t.clips, clipId, clip.start_ms);
  let next = Math.round(Math.min(Math.max(at, from), end - MIN_CLIP_MS));
  if (clip.in_ms !== undefined) {
    const movedSource = (next - clip.start_ms) * speed;
    if (clip.in_ms + movedSource < 0) next = Math.round(clip.start_ms - clip.in_ms / speed);
  }
  return mapClip(timeline, clipId, (c) => ({
    ...c,
    start_ms: next,
    duration_ms: end - next,
    ...(c.in_ms !== undefined ? { in_ms: Math.max(0, Math.round(c.in_ms + (next - c.start_ms) * speed)) } : {}),
  }));
}

/** Trim the end of a clip to `at` on the timeline. */
export function trimEnd(timeline: Timeline, clipId: string, at: number): Timeline {
  const found = findClip(timeline, clipId);
  if (!found) return timeline;
  const { clip, track: t } = found;
  const speed = clip.speed ?? 1;
  const { to } = room(t.clips, clipId, clip.start_ms);
  let end = Math.max(clip.start_ms + MIN_CLIP_MS, Math.min(Math.round(at), to));
  const limit = sourceLimit(timeline, clip);
  if (clip.in_ms !== undefined && Number.isFinite(limit)) end = Math.min(end, clip.start_ms + (limit - clip.in_ms) / speed);
  end = Math.max(clip.start_ms + MIN_CLIP_MS, Math.round(end));
  return mapClip(timeline, clipId, (c) => ({ ...c, duration_ms: end - c.start_ms }));
}

/**
 * Split the clip under `at` in two. The second half starts where the first ends, in the source too.
 * MIDI notes that span the cut are cut too: the first half keeps the front, the second the rest.
 */
export function splitClip(timeline: Timeline, clipId: string, at: number): { timeline: Timeline; clipId: string } | null {
  const found = findClip(timeline, clipId);
  if (!found) return null;
  const { clip, track: t } = found;
  const cut = Math.round(at);
  if (cut < clip.start_ms + MIN_CLIP_MS || cut > clipEnd(clip) - MIN_CLIP_MS) return null;
  const speed = clip.speed ?? 1;
  const first: Clip = { ...cloneClip(clip), id: clip.id, duration_ms: cut - clip.start_ms, fade_out_ms: 0 };
  const second: Clip = { ...cloneClip(clip), id: newId("c"), start_ms: cut, duration_ms: clipEnd(clip) - cut, fade_in_ms: 0 };
  if (clip.in_ms !== undefined) second.in_ms = Math.round(clip.in_ms + (cut - clip.start_ms) * speed);
  if (clip.notes) {
    // the cut in content time
    const cutAt = (clip.in_ms ?? 0) + (cut - clip.start_ms);
    first.notes = clip.notes.filter((n) => n.start_ms < cutAt).map((n) => ({ ...n, duration_ms: Math.max(1, Math.min(n.duration_ms, cutAt - n.start_ms)) }));
    second.notes = clip.notes
      .filter((n) => n.start_ms + n.duration_ms > cutAt)
      .map((n) => ({ ...n, id: n.start_ms < cutAt ? newId("n") : n.id, start_ms: Math.max(n.start_ms, cutAt) - cutAt, duration_ms: n.start_ms + n.duration_ms - Math.max(n.start_ms, cutAt) }));
    second.in_ms = 0;
  }
  return { timeline: mapTrack(timeline, t.id, (tr) => ({ ...tr, clips: tr.clips.map((c) => (c.id === clipId ? first : c)).concat(second) })), clipId: second.id };
}

export type Alignment = "playhead" | "previous" | "start";

/** Align a clip: start at the playhead, butt up against the previous clip, or start at zero. */
export function alignClip(timeline: Timeline, clipId: string, how: Alignment, playhead: number): Timeline {
  const found = findClip(timeline, clipId);
  if (!found) return timeline;
  const { clip, track: t } = found;
  if (how === "playhead") return moveClip(timeline, clipId, playhead);
  if (how === "start") return moveClip(timeline, clipId, 0);
  const before = sorted(t.clips).filter((c) => c.id !== clipId && clipEnd(c) <= clip.start_ms + 1);
  const previous = before[before.length - 1];
  return moveClip(timeline, clipId, previous ? clipEnd(previous) : 0);
}

/** Close every gap on a track so its clips follow one another. */
export function closeGaps(timeline: Timeline, trackId: string): Timeline {
  return mapTrack(timeline, trackId, (t) => {
    let at = 0;
    return { ...t, clips: sorted(t.clips).map((c) => { const moved = { ...c, start_ms: at }; at += c.duration_ms; return moved; }) };
  });
}

export function updateClip(timeline: Timeline, clipId: string, patch: Partial<Clip>): Timeline {
  const found = findClip(timeline, clipId);
  if (!found) return timeline;
  const next = { ...found.clip, ...patch };
  if (patch.volume !== undefined) next.volume = clamp(patch.volume, 0, 2);
  if (patch.pan !== undefined) next.pan = clamp(patch.pan, -1, 1);
  // fades can never be longer than the clip itself
  next.fade_in_ms = Math.min(next.fade_in_ms, next.duration_ms);
  next.fade_out_ms = Math.min(next.fade_out_ms, next.duration_ms);
  return mapClip(timeline, clipId, () => next);
}

/** Change the speed of an audio clip, keeping its start and the source it plays; the length follows (and the pitch). */
export function setSpeed(timeline: Timeline, clipId: string, speed: number): Timeline {
  const found = findClip(timeline, clipId);
  if (!found || !found.clip.asset_id) return timeline;
  const { clip } = found;
  const next = clamp(speed, MIN_SPEED, MAX_SPEED);
  const sourceSpan = clip.duration_ms * (clip.speed ?? 1);
  const wanted = Math.max(MIN_CLIP_MS, Math.round(sourceSpan / next));
  const { to } = room(found.track.clips, clipId, clip.start_ms);
  const duration = Math.max(MIN_CLIP_MS, Math.min(wanted, to - clip.start_ms));
  return updateClip(timeline, clipId, { speed: next, duration_ms: duration });
}

/** 0 to 1 across the fade in and fade out of a clip at a moment on the timeline. */
export function fadeFactor(clip: Clip, at: number): number {
  const into = at - clip.start_ms;
  const left = clipEnd(clip) - at;
  let f = 1;
  if (clip.fade_in_ms > 0 && into < clip.fade_in_ms) f = Math.min(f, Math.max(0, into) / clip.fade_in_ms);
  if (clip.fade_out_ms > 0 && left < clip.fade_out_ms) f = Math.min(f, Math.max(0, left) / clip.fade_out_ms);
  return f;
}

/** The clips sounding at a moment. */
export function activeClips(timeline: Timeline, at: number): { track: Track; clip: Clip }[] {
  const out: { track: Track; clip: Clip }[] = [];
  for (const t of timeline.tracks) for (const clip of t.clips) if (at >= clip.start_ms && at < clipEnd(clip)) out.push({ track: t, clip });
  return out;
}

/** Where in its content a clip is at a moment on the timeline (ms). */
export function sourceTime(clip: Clip, at: number): number {
  return (clip.in_ms ?? 0) + (at - clip.start_ms) * (clip.speed ?? 1);
}

// --- the tempo grid --------------------------------------------------------------------------

export const beatMs = (tempo: number) => 60_000 / tempo;
export const barMs = (timeline: Pick<Timeline, "tempo" | "beats_per_bar">) => beatMs(timeline.tempo) * timeline.beats_per_bar;

/** Grid divisions offered for snapping: a bar, a beat, or a fraction of a beat (`off` snaps to clip edges only). */
export type GridDivision = "off" | "bar" | "beat" | "half" | "quarter";
export const GRID_DIVISIONS: GridDivision[] = ["off", "bar", "beat", "half", "quarter"];

/** The length of a grid step in milliseconds (0 when off). */
export function gridStep(timeline: Pick<Timeline, "tempo" | "beats_per_bar">, division: GridDivision): number {
  switch (division) {
    case "bar": return barMs(timeline);
    case "beat": return beatMs(timeline.tempo);
    case "half": return beatMs(timeline.tempo) / 2;
    case "quarter": return beatMs(timeline.tempo) / 4;
    default: return 0;
  }
}

/** "3.2" for the third bar, second beat (both counted from 1). */
export function barBeat(timeline: Pick<Timeline, "tempo" | "beats_per_bar">, ms: number): { bar: number; beat: number } {
  const beats = Math.max(0, ms) / beatMs(timeline.tempo);
  return { bar: Math.floor(beats / timeline.beats_per_bar) + 1, beat: Math.floor(beats % timeline.beats_per_bar) + 1 };
}

/**
 * Snap a time to the clip edges and playhead within `threshold`, else to the grid step when there
 * is one, else to ten milliseconds.
 */
export function snap(timeline: Timeline, value: number, playhead: number, ignoreId: string | null, threshold: number, step = 0): number {
  const unit = step > 0 ? step : 10;
  let best = Math.round(value / unit) * unit;
  let distance = Infinity;
  const points = [0, playhead];
  for (const t of timeline.tracks) for (const c of t.clips) if (c.id !== ignoreId) points.push(c.start_ms, clipEnd(c));
  for (const p of points) {
    const d = Math.abs(p - value);
    if (d <= threshold && d < distance) {
      best = p;
      distance = d;
    }
  }
  return Math.max(0, Math.round(best));
}

export function formatTime(ms: number, withTenths = true): string {
  const total = Math.max(0, ms) / 1000;
  const m = Math.floor(total / 60);
  const s = Math.floor(total % 60);
  const base = `${m}:${String(s).padStart(2, "0")}`;
  return withTenths ? `${base}.${Math.floor((total * 10) % 10)}` : base;
}

/** The length in words for screen readers: "1 minute 4.5 seconds". */
export function spokenDuration(ms: number): string {
  const total = Math.round(ms / 100) / 10;
  const m = Math.floor(total / 60);
  const s = Math.round((total - m * 60) * 10) / 10;
  return [m ? `${m} minute${m === 1 ? "" : "s"}` : "", s || !m ? `${s} second${s === 1 ? "" : "s"}` : ""].filter(Boolean).join(" ");
}

/** What a file is to the editor: sound, a MIDI file, or neither. */
export function classifyFile(file: { type: string; name?: string }): "audio" | "midi" | null {
  const name = (file.name ?? "").toLowerCase();
  if (file.type === "audio/midi" || file.type === "audio/x-midi" || file.type === "audio/mid" || /\.midi?$/.test(name)) return "midi";
  if (file.type.startsWith("audio/")) return "audio";
  return null;
}

export const MEDIA_ACCEPT = "audio/*,.mid,.midi,audio/midi,audio/x-midi";

/**
 * A track of `kind` that is free over [at, at + length): the preferred one if it is, else the first
 * that is, else a new one. Recording goes through this so a take never lands on top of (or is
 * slid away from) what is already there.
 */
export function freeTrackFor(timeline: Timeline, kind: TrackKind, at: number, length: number, preferredId?: string | null, instrument?: string): { timeline: Timeline; trackId: string } {
  const free = (t: Track) => t.kind === kind && !t.clips.some((c) => c.start_ms < at + length && clipEnd(c) > at);
  const preferred = timeline.tracks.find((t) => t.id === preferredId);
  const found = (preferred && free(preferred) ? preferred : undefined) ?? timeline.tracks.find(free);
  if (found) return { timeline, trackId: found.id };
  const next = addTrack(timeline, kind, instrument);
  return { timeline: next, trackId: next.tracks[next.tracks.length - 1]!.id };
}
