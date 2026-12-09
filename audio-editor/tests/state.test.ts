import { describe, expect, it } from "vitest";
import { HISTORY_LIMIT, initialState, reduce } from "../src/core/state";
import { addAsset, addAssetClip, emptyTimeline, moveClip } from "../src/core/timeline";

const base = () => addAssetClip(addAsset(emptyTimeline(), { id: "a1", kind: "audio", ref: "r", name: "n", duration_ms: 1000 }), "a1", 0)!;

describe("editor state", () => {
  it("undoes and redoes edits, and a new edit clears redo", () => {
    let s = initialState(emptyTimeline());
    const placed = base();
    s = reduce(s, { type: "edit", timeline: placed.timeline, select: placed.clipId });
    expect(s.selected).toBe(placed.clipId);
    s = reduce(s, { type: "undo" });
    expect(s.timeline.tracks.every((t) => t.clips.length === 0)).toBe(true);
    expect(s.selected).toBeNull(); // the clip is gone, so is the selection
    s = reduce(s, { type: "redo" });
    expect(s.timeline).toBe(placed.timeline);
    s = reduce(s, { type: "undo" });
    s = reduce(s, { type: "edit", timeline: { ...emptyTimeline(), tempo: 90 } });
    expect(s.future).toHaveLength(0);
  });

  it("makes one undo step of a whole drag", () => {
    const placed = base();
    let s = reduce(initialState(emptyTimeline()), { type: "edit", timeline: placed.timeline });
    const before = s.timeline;
    for (const at of [100, 500, 900]) s = reduce(s, { type: "live", timeline: moveClip(s.timeline, placed.clipId, at) });
    s = reduce(s, { type: "commit", before });
    expect(s.past).toHaveLength(2);
    s = reduce(s, { type: "undo" });
    expect(s.timeline).toBe(before);
  });

  it("does nothing when there is nothing to undo or redo", () => {
    const s = initialState(emptyTimeline());
    expect(reduce(s, { type: "undo" })).toBe(s);
    expect(reduce(s, { type: "redo" })).toBe(s);
    expect(reduce(s, { type: "edit", timeline: s.timeline })).toBe(s);
    expect(reduce(s, { type: "commit", before: s.timeline })).toBe(s);
  });

  it("bumps the revision on every change so autosave notices, and keeps only so much history", () => {
    let s = initialState(emptyTimeline());
    for (let i = 0; i < HISTORY_LIMIT + 20; i += 1) s = reduce(s, { type: "edit", timeline: { ...emptyTimeline(), tempo: 60 + i } });
    expect(s.past).toHaveLength(HISTORY_LIMIT);
    expect(s.revision).toBe(HISTORY_LIMIT + 20);
  });
});
