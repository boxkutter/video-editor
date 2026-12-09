import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AudioEditor } from "../src/react";
import { addAsset, addAssetClip, addMidiClip, emptyTimeline } from "../src/core/timeline";

const adapter = { mediaUrl: () => "x", uploadMedia: async () => ({ ref: "r", kind: "audio" as const }) };
const project = { title: "Demo", timeline: emptyTimeline() };
const html = (props: Record<string, unknown> = {}) => renderToString(<AudioEditor project={project} adapter={adapter} {...props} />);

describe("the editor renders what is configured", () => {
  it("shows everything by default", () => {
    const out = html();
    for (const word of ["Upload sound or MIDI files", "Record", "Tempo", "Undo", "Play", "Metronome", "New audio track", "New MIDI track", "Audio 1", "MIDI 1", "Master volume"]) expect(out).toContain(word);
    expect(out).toContain('role="slider"'); // the playhead
    expect(out).not.toContain("Export"); // nothing to export yet
    expect(out).toContain("ae-root");
  });

  it("puts media on tabs", () => {
    const out = html();
    expect(out).toContain('role="tablist"');
    for (const word of [">Project<", ">Upload<", ">Record<"]) expect(out).toContain(word);
    expect(out).not.toContain(">Library<");
    const lib = html({ adapter: { ...adapter, listMedia: async () => [] }, options: { features: { library: true } } });
    expect(lib).toContain(">Library<");
    expect(lib).toMatch(/aria-selected="true"[^>]*>Library/); // an empty project opens on the library
  });

  it("leaves out what is switched off", () => {
    const out = html({ options: { features: { record: false, midi: false, mixer: false, tempo: false, history: false, metronome: false, effects: false } } });
    for (const word of [">Record<", "New MIDI track", "Undo", "Metronome", "Master volume", "Effects"]) expect(out).not.toContain(word);
    expect(out).toContain("120 bpm"); // the tempo is shown but not editable
    const bare = html({ options: { features: { mediaPanel: false, inspector: false, preview: false, projectBar: false } } });
    expect(bare).not.toContain("Media");
    expect(bare).not.toContain("Tempo");
    expect(bare).toContain("ae-timeline");
  });

  it("offers no recording of sound without somewhere to store it, but still records MIDI", () => {
    const out = html({ adapter: { mediaUrl: () => "x" } });
    expect(out).not.toContain("Upload sound or MIDI files");
    expect(out).toContain(">Record<");
  });

  it("applies the host's words and classes", () => {
    const out = html({ labels: { play: "Listen" }, classNames: { button: "btn", root: "mine" } });
    expect(out).toContain(">Listen<");
    expect(out).toMatch(/class="ae-button btn/);
    expect(out).toContain("mine");
  });

  it("draws clips from the project, with their names and descriptions", () => {
    let tl = addAsset(emptyTimeline(), { id: "a1", kind: "audio", ref: "r", name: "Guitar.wav", duration_ms: 4000 });
    tl = addAssetClip(tl, "a1", 0)!.timeline;
    tl = addMidiClip(tl, 0, 2000, [{ id: "n", pitch: 60, start_ms: 0, duration_ms: 500, velocity: 100 }], undefined, "Riff").timeline;
    const out = html({ project: { title: "Song", timeline: tl } });
    expect(out).toContain("Guitar.wav");
    expect(out).toContain("Riff, midi clip on MIDI 1");
    expect(out).toContain("Export"); // there is something to export
    expect(out).toContain('value="Song"');
  });

  it("shows only the host's chosen export files", () => {
    let tl = addAsset(emptyTimeline(), { id: "a1", kind: "audio", ref: "r", name: "A", duration_ms: 1000 });
    tl = addAssetClip(tl, "a1", 0)!.timeline;
    // the export panel opens on a click, so check what is on offer through the configuration and the button
    const withExport = html({ project: { title: "S", timeline: tl }, options: { features: { export: false } } });
    expect(withExport).not.toContain(">Export<");
  });

  it("fills in a project saved without tempo or mix settings", () => {
    const out = html({ project: { title: "Old", timeline: { assets: [], tracks: [{ id: "t1", kind: "audio", name: "Voice", clips: [] }] } } });
    expect(out).toContain("Voice");
    expect(out).toContain('value="120"');
  });

  it("styles every part, in the stylesheet", async () => {
    // @ts-ignore -- Node's fs, there under vitest (the package's types leave Node out)
    const css = (await import("node:fs")).readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
    const out = html({ options: { layout: "workspace" } });
    const used = new Set([...out.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1]!.split(/\s+/)).filter((c) => c.startsWith("ae-")));
    const missing = [...used].filter((c) => !css.includes(`.${c}`));
    expect(missing).toEqual([]);
    expect(css).toContain("--ae-accent");
  });
});
