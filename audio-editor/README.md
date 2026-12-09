# @boxkutter/audio-editor

An embeddable browser audio editor: a simple DAW. Record the microphone or MIDI, or upload sound files, and arrange them on a multi-track timeline with a piano roll, track mixer and effects. Every feature is an option, every word can be changed, and the look comes from CSS variables, so it can sit inside your own application. It is built the same way as `@boxkutter/video-editor` (same adapter, options, labels, undo state and layout ideas).

- **Everything runs in the browser** (Web Audio, MediaRecorder, Web MIDI). Nothing is sent anywhere except through *your* adapter. No server-side processing, no samples to download (instruments are synthesised).
- **You supply storage** through a small adapter (`mediaUrl`, `uploadMedia`, `saveProject`, `uploadExport`).
- **Three ways in:** a framework-free core, a React component, and an `<audio-editor>` web component (Vue, Angular, Svelte, plain HTML, Capacitor/Ionic shells).
- **Accessible:** every drag has a typed or button equivalent; keyboard, screen-reader labels, live status.

Browsers: current Chrome, Edge, Firefox, Safari. MIDI keyboards need Web MIDI (Chrome, Edge, Firefox; not Safari): the on-screen piano and computer keys work everywhere.

## Install

It lives in the `audio-editor/` folder of this repository and is published to GitHub Packages as its own package (tag `audio-vX.Y.Z`):

```bash
npm install @boxkutter/audio-editor
```

```text
@boxkutter:registry=https://npm.pkg.github.com
```

React is an optional peer dependency (needed only for `/react`).

## React

```tsx
import { AudioEditor } from "@boxkutter/audio-editor/react";
import { emptyTimeline } from "@boxkutter/audio-editor";
import "@boxkutter/audio-editor/styles.css";

<AudioEditor
  project={{ title: "Song", timeline: emptyTimeline() }}
  adapter={{
    mediaUrl: (asset) => `/media/${asset.ref}`,
    uploadMedia: async (file, kind, onProgress) => ({ ref: await myUpload(file, onProgress), kind }),
    saveProject: async (project) => { await myApi.save(project); },
    uploadExport: async (file, onProgress, project, format) => ({ ref: await myUpload(file, onProgress), kind: "audio" }),
  }}
  options={{ features: { midi: false, effects: ["echo", "reverb"] } }}
  labels={{ play: "Listen" }}
/>
```

## Web component (no framework)

```html
<script type="module">
  import "@boxkutter/audio-editor/element";
  const el = document.querySelector("audio-editor");
  el.adapter = { mediaUrl, uploadMedia, saveProject };
  el.project = { title: "Demo", timeline: { assets: [], tracks: [], tempo: 120, beats_per_bar: 4, master_volume: 1 } };
  el.options = { features: { library: false } };
  el.addEventListener("ae-change", (e) => console.log(e.detail));   // the project
</script>
<audio-editor></audio-editor>
```

Set properties, not attributes. It renders in the light DOM so your CSS variables and `styles.css` apply. The bundle includes React.

## Using it

- **Upload:** sound files go on an audio track; a `.mid` file becomes one MIDI track and clip per track in the file (the tempo is adopted on an empty project).
- **Record:** arm a track (the **R** button, or *Record to* in the Record tab). An audio track records the microphone; a MIDI track records notes from a MIDI keyboard, the on-screen piano or the computer's keys (A W S E D F T G Y H U J K; Z and X change octave). Recording plays the other tracks (use headphones), with an optional count-in and metronome. A take never lands on top of existing clips: it goes on the first free track of that kind, or a new one.
- **Edit:** drag clips and their ends; the arrow keys nudge a selected clip. Select a MIDI clip to edit its notes in the piano roll (click to add, drag to move, drag the right edge to lengthen, Delete to remove).
- **Export:** *Mix to WAV* renders the whole mix offline; *MIDI file* writes the MIDI tracks. With `adapter.uploadExport` the file is stored by your server; the person can also download it unless `features.export.download` is false.

## The adapter

| Function | Needed for | Notes |
|---|---|---|
| `mediaUrl(asset)` | everything | A URL the browser can fetch (the sound is decoded in memory, so no `Range` support needed). Same origin, or CORS-enabled. |
| `uploadMedia(file, kind, onProgress)` | uploading and recording sound | Return `{ ref, kind: "audio" }`. Throw to refuse; the message is shown. Missing: sound upload and microphone recording are off. MIDI needs no storage: notes live in the project. |
| `saveProject(project)` | autosave, Save | Missing: no saving UI. |
| `uploadExport(file, onProgress, project, format)` | storing finished files | `format` is `"wav"` or `"midi"`. Optional. |
| `listMedia()` / `pickMedia()` | `features.library` | Your own sound library, in the editor or in your own window. |
| `onChange`, `onExported`, `onError` | | Hooks for your app. |

## Options

Pass only what differs from the defaults (`DEFAULT_CONFIG`).

```ts
options={{
  features: {
    upload: true | { accept: "audio/wav" },
    record: true | { microphone: true, midi: true, keyboard: true },
    library, midi, split, trim, fades, volume, pan, speed,
    effects: true | ["echo", "reverb"],
    mixer, tracks, arrange, history, zoom, metronome, tempo,
    export: true | { wav: true, midi: true, download: true },
    preview, mediaPanel, inspector, projectBar,
  },
  limits: { maxDurationMs, maxTracks, maxClips, maxAssets, maxUploadBytes, maxRecordingMs },
  audio: { exportSampleRate: 44100, exportBitDepth: 16, recordingLatencyMs: 0, countInBeats: 4, microphoneProcessing: false },
  instruments: { ...INSTRUMENTS, harp: { label: "Harp", wave: "triangle", attack: 0.002, decay: 1, sustain: 0.1, release: 0.4, gain: 0.5, program: 46 } },
  autosave: 1500 | false,
  zoom: 40,
  layout: "workspace" | "stacked",
}}
```

`recordingLatencyMs`: a recording is placed this much earlier so it lines up with what was playing; measure it on your audio set-up (a loopback test works). The microphone is recorded raw (no echo cancelling or noise suppression), as music needs; `microphoneProcessing: true` suits speech through speakers.

## Fitting it in

- **Words:** `labels={{ ... }}` replaces any text (`DEFAULT_LABELS`), including translations.
- **Look:** set `--ae-accent`, `--ae-bg`, `--ae-text`, `--ae-border`, `--ae-audio`, `--ae-midi`, `--ae-record`, `--ae-radius`, `--ae-font` and the rest at the top of `styles.css` on any ancestor. Dark mode follows `prefers-color-scheme`, or set `data-theme="dark" | "light"` on `.ae-root`. Give it a height with `--ae-height` (default `calc(100vh - 2rem)`); below 62rem wide the parts stack.
- **Your own styles:** skip `styles.css`, target the `.ae-*` classes, or pass `classNames={{ button: "btn", input: "form-control", panel: "card" }}`.
- **Extra UI:** `header`, `barStart`, `exportActions(media, project, format)`. **Imperative:** `ref` gives `getProject()` and `save()`.

## Core (any UI)

`@boxkutter/audio-editor` exports the timeline model and operations (`addAssetClip`, `addMidiClip`, `splitClip`, `trimStart`, `moveClip`, `setTrackEffect`, …), note operations (`addNote`, `quantizeNotes`, …), the undo state (`reduce`), the engine (`AudioEngine`: play, record-side helpers, offline render), the mix (`scheduleTimeline`), recording (`Microphone`, `MidiInput`, `NoteRecorder`), Standard MIDI File reading and writing (`parseMidi`, `writeMidi`, `importMidi`), WAV encoding (`encodeWav`) and peaks, configuration (`resolveConfig`) and labels. The project data is described by `schema/project.schema.json`, so native apps and server-side renderers can read and write the same projects.

## Limits

- Sound files are decoded whole in memory: very long files (an hour of stereo is ~1 GB decoded) are impractical.
- Microphone takes are compressed (WebM/Opus, Ogg or MP4, whatever the browser records) and aligned by the latency setting, not sample-accurately.
- The WAV is rendered offline in the browser, so the tab must stay open. Compressed formats (MP3, AAC) are not produced; convert on your server if needed.
- Media files are not validated by the package; validate on your server. Your server should also validate saved projects against the schema.

## Development

```bash
cd audio-editor
npm install
npm run typecheck && npm test && npm run build
```

Release: bump `version`, tag `audio-vX.Y.Z`, push the tag (the *Publish audio editor* workflow publishes it).
