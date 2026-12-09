import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useMemo, useReducer, useRef, useState, type ReactNode } from "react";
import type { EditorAdapter, ExportFormat, MediaRef, Project } from "../core/adapter";
import { exportDownload, exportFormats, keyboardOn, resolveConfig, type EditorOptions } from "../core/config";
import { recordingName, type Recording } from "../core/capture";
import { PLAY_LEAD_MS, AudioEngine, supportsAudio } from "../core/engine";
import { placeClip, type AddMode } from "../core/edits";
import { createT, type LabelOverrides } from "../core/labels";
import { importMidi, parseMidi, writeMidi, MidiFileError } from "../core/midi";
import { initialState, reduce } from "../core/state";
import {
  GRID_DIVISIONS, addAsset, addAssetClip, addMidiClip, addTrack, barBeat, classifyFile, findClip, findTrack, formatTime, freeTrackFor, gridStep, newId, normaliseTimeline, removeAsset, setMaster, timelineEnd, updateClip, updateTrack,
  type Asset, type GridDivision, type Note, type Timeline, type Track,
} from "../core/timeline";
import { EditorProvider, ICONS, Icon, useCx, useEditor, type ClassNames } from "./context";
import { Inspector } from "./Inspector";
import { Keyboard } from "./Keyboard";
import { MediaPanel, Meter } from "./MediaPanel";
import { PianoRoll } from "./PianoRoll";
import { TimelinePanel } from "./Timeline";
import { type DragPayload } from "./drag";
import { useRecorder } from "./useRecorder";

export interface AudioEditorProps {
  /** The project to edit. Pass a new `key` to open a different one. */
  project: Project;
  adapter: EditorAdapter;
  /** Switch features on or off, set limits and autosave. See `EditorConfig`. */
  options?: EditorOptions;
  /** Reword or translate any text. */
  labels?: LabelOverrides;
  /** Extra class names for parts of the editor, to match the host's styles. */
  classNames?: ClassNames;
  className?: string;
  /** Rendered after the export controls once a file has been made (for example "Use in a lesson"). */
  exportActions?: (media: MediaRef | null, project: Project, format: ExportFormat) => ReactNode;
  /** Content above the editor, inside its root. */
  header?: ReactNode;
  /** Changing this lists the host's library again (`adapter.listMedia`). */
  libraryKey?: unknown;
  /** Content at the start of the top bar, before the title (for example a link back to the host's list). */
  barStart?: ReactNode;
}

export interface AudioEditorHandle {
  getProject: () => Project;
  save: () => Promise<void>;
}

type Saving = "saved" | "dirty" | "saving" | "error";
type Place = { at: number; trackId?: string; clipId?: string | null };
type Made = { format: ExportFormat; name: string; url: string | null; media: MediaRef | null };

/**
 * The editor. It owns the editing state; the host supplies storage through `adapter` and shapes
 * the editor through `options`, `labels`, `classNames` and CSS variables (`--ae-*`).
 */
export const AudioEditor = forwardRef<AudioEditorHandle, AudioEditorProps>(function AudioEditor(props, ref) {
  const config = useMemo(() => resolveConfig(props.options), [props.options]);
  const t = useMemo(() => createT(props.labels), [props.labels]);
  const value = useMemo(() => ({ config, adapter: props.adapter, t, classNames: props.classNames ?? {} }), [config, props.adapter, t, props.classNames]);
  return (
    <EditorProvider value={value}>
      <Editor {...props} handleRef={ref} />
    </EditorProvider>
  );
});

const fileOf = (data: BlobPart, name: string, type: string) => new File([data], name, { type });
const errorOf = (e: unknown) => (e instanceof Error ? e : new Error(String(e)));

function Editor({ project, exportActions, header, barStart, libraryKey, className, handleRef }: AudioEditorProps & { handleRef: React.Ref<AudioEditorHandle> }) {
  const { config, adapter, t } = useEditor();
  const cx = useCx();
  const uid = useId();
  const f = config.features;
  const [state, dispatch] = useReducer(reduce, project.timeline, (tl) => initialState(normaliseTimeline(tl)));
  const [title, setTitle] = useState(project.title);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [zoom, setZoom] = useState(config.zoom);
  const [saving, setSaving] = useState<Saving>("saved");
  const [message, setMessage] = useState<string | null>(null);
  const [snapping, setSnapping] = useState(true);
  const [grid, setGrid] = useState<GridDivision>("beat");
  const [addMode, setAddMode] = useState<AddMode>("insert");
  const addModeRef = useRef(addMode);
  addModeRef.current = addMode;
  const [metronome, setMetronome] = useState(false);
  const [armedId, setArmedId] = useState<string | null>(null);
  const [uploading, setUploading] = useState<{ name: string; fraction: number } | null>(null);
  const [, setAssetsVersion] = useState(0);
  const [exportOpen, setExportOpen] = useState(false);
  const [making, setMaking] = useState<{ format: ExportFormat; phase: "mixing" | "uploading"; fraction: number } | null>(null);
  const [made, setMade] = useState<Made | null>(null);
  const [tempoText, setTempoText] = useState<string | null>(null);
  const engine = useRef<AudioEngine | null>(null);
  const liveBefore = useRef<Timeline | null>(null);
  const savedRevision = useRef(0);
  const metaRevision = useRef(0);
  const savedMeta = useRef(0);
  const exporting = useRef<AbortController | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const current = (): Project => ({ id: project.id, title: title.trim() || t("untitled"), timeline: state.timeline });
  const currentRef = useRef(current);
  currentRef.current = current;
  const capable = useMemo(() => (typeof window === "undefined" ? ({ ok: true } as const) : supportsAudio()), []);

  const { timeline, selected } = state;
  const selection = findClip(timeline, selected);
  const duration = timelineEnd(timeline);
  const canSave = !!adapter.saveProject;
  const timeRef = useRef(0);
  timeRef.current = time;
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;

  // The track a take goes to: the one armed, else the first the editor can record on.
  const canMic = !!adapter.uploadMedia;
  const armedTrack: Track | null =
    findTrack(timeline, armedId) ?? timeline.tracks.find((tr) => (tr.kind === "audio" ? canMic : f.midi)) ?? timeline.tracks[0] ?? null;
  const armedRef = useRef(armedTrack);
  armedRef.current = armedTrack;
  const keyboardTrack = (selection?.track.kind === "midi" ? selection.track : null) ?? (armedTrack?.kind === "midi" ? armedTrack : null);
  const keyboardTrackRef = useRef(keyboardTrack);
  keyboardTrackRef.current = keyboardTrack;

  useEffect(() => {
    if (!capable.ok) return;
    const e = new AudioEngine((asset) => adapter.mediaUrl(asset), config.crossOrigin);
    e.instruments = config.instruments;
    e.onTime = setTime;
    e.onEnded = () => setPlaying(false);
    e.onAssets = () => setAssetsVersion((v) => v + 1);
    e.onAssetError = (asset, error) => { adapter.onError?.(error); setMessage(t("assetFailed", { name: asset.name })); };
    engine.current = e;
    e.setTimeline(stateRef.current.timeline);
    return () => {
      e.dispose();
      engine.current = null;
    };
    // made once; the timeline and settings are pushed below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [capable.ok]);
  useEffect(() => engine.current?.setTimeline(timeline), [timeline]);
  useEffect(() => engine.current?.setMetronome(metronome), [metronome]);
  useEffect(() => { if (engine.current) engine.current.instruments = config.instruments; }, [config.instruments]);
  useEffect(() => () => { exporting.current?.abort(); }, []);
  useEffect(() => () => { if (made?.url) URL.revokeObjectURL(made.url); }, [made]);

  const save = useCallback(async () => {
    if (!adapter.saveProject) return;
    const at = stateRef.current.revision;
    const meta = metaRevision.current;
    setSaving("saving");
    try {
      await adapter.saveProject(currentRef.current());
      savedRevision.current = at;
      savedMeta.current = meta;
      setMessage(null);
      setSaving(stateRef.current.revision === at && metaRevision.current === meta ? "saved" : "dirty");
    } catch (error) {
      adapter.onError?.(errorOf(error));
      setSaving("error");
      setMessage(error instanceof Error ? error.message : t("saveFailed"));
    }
  }, [adapter, t]);

  useImperativeHandle(handleRef, () => ({ getProject: () => currentRef.current(), save }), [save]);

  const titleRevision = useRef(project.title);
  useEffect(() => { if (title !== titleRevision.current) { titleRevision.current = title; metaRevision.current += 1; } }, [title]);

  useEffect(() => {
    if (state.revision === 0 && metaRevision.current === 0) return;
    adapter.onChange?.(currentRef.current());
    if (!canSave) return;
    if (state.revision === savedRevision.current && metaRevision.current === savedMeta.current) return;
    setSaving("dirty");
    if (config.autosave === false) return;
    const timer = setTimeout(() => void save(), config.autosave);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.revision, title]);

  useEffect(() => {
    if (!canSave) return;
    const warn = (event: BeforeUnloadEvent) => {
      if (stateRef.current.revision !== savedRevision.current || metaRevision.current !== savedMeta.current) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [canSave]);

  const edit = useCallback((next: Timeline, select?: string | null) => dispatch({ type: "edit", timeline: next, select }), []);
  const live = useCallback((next: Timeline) => {
    liveBefore.current ??= stateRef.current.timeline;
    dispatch({ type: "live", timeline: next });
  }, []);
  const commit = useCallback((before?: Timeline) => {
    const b = before ?? liveBefore.current;
    liveBefore.current = null;
    if (b) dispatch({ type: "commit", before: b });
  }, []);

  // --- adding sound ----------------------------------------------------------------------------

  function limitMessage(name: string): string | null {
    const tl = stateRef.current.timeline;
    if (tl.assets.length >= config.limits.maxAssets) return t("fileRefused", { name });
    return null;
  }

  /** Put a decoded, stored sound on the timeline (reading the timeline as it is now, not as it was). */
  function placeAsset(asset: Asset, place?: Place) {
    const tl = stateRef.current.timeline;
    let next = addAsset(tl, asset);
    let select: string | null | undefined;
    const placed = place ? placeClip(next, asset.id, place.at, addModeRef.current, place) : addAssetClip(next, asset.id, timeRef.current);
    if (placed) { next = placed.timeline; select = placed.clipId; }
    edit(next, select);
  }

  async function addFile(file: File, place?: Place) {
    const kind = classifyFile(file);
    if (!kind || (kind === "midi" && !f.midi)) return setMessage(t("unsupportedFile", { name: file.name }));
    if (file.size > config.limits.maxUploadBytes) return setMessage(t("fileTooLarge", { name: file.name, limit: `${Math.round(config.limits.maxUploadBytes / 1024 ** 2)} MB` }));
    if (kind === "midi") {
      try {
        const parsed = parseMidi(await file.arrayBuffer());
        const tl = stateRef.current.timeline;
        if (tl.tracks.length + parsed.tracks.filter((p) => p.notes.length).length > config.limits.maxTracks) return setMessage(t("fileRefused", { name: file.name }));
        const r = importMidi(tl, parsed, place?.at ?? timeRef.current, config.instruments);
        if (!r.clipIds.length) return setMessage(t("midiEmpty", { name: file.name }));
        edit(r.timeline, r.clipIds[0]);
      } catch (error) {
        setMessage(error instanceof MidiFileError ? error.message : t("unsupportedFile", { name: file.name }));
      }
      return;
    }
    const refused = limitMessage(file.name);
    if (refused) return setMessage(refused);
    if (!adapter.uploadMedia || !engine.current) return setMessage(t("fileRefused", { name: file.name }));
    setUploading({ name: file.name, fraction: 0 });
    try {
      const buffer = await engine.current.decodeBlob(file).catch(() => { throw new Error(t("unsupportedFile", { name: file.name })); });
      const media = await adapter.uploadMedia(file, "audio", (fraction) => setUploading({ name: file.name, fraction }));
      const asset: Asset = { id: newId("a"), kind: "audio", ref: media.ref, name: (media.name ?? file.name).slice(0, 200), duration_ms: media.durationMs ?? Math.round(buffer.duration * 1000), channels: buffer.numberOfChannels, sample_rate: buffer.sampleRate };
      engine.current?.adopt(asset.id, buffer);
      placeAsset(asset, place);
      setMessage(null);
    } catch (error) {
      adapter.onError?.(errorOf(error));
      setMessage(error instanceof Error && error.message ? error.message : t("fileRefused", { name: file.name }));
    } finally {
      setUploading(null);
    }
  }

  async function uploadFiles(files: File[]) {
    setMessage(null);
    for (const file of files) await addFile(file);
  }

  /** A library file onto the timeline (at the playhead, or where it was dropped); added to the project once. */
  async function addMedia(media: MediaRef, place?: Place) {
    setMessage(null);
    const at = place ?? { at: timeRef.current };
    const known = stateRef.current.timeline.assets.find((a) => a.ref === media.ref);
    if (known) {
      const placed = placeClip(stateRef.current.timeline, known.id, at.at, addModeRef.current, at);
      if (placed) edit(placed.timeline, placed.clipId);
      return;
    }
    const refused = limitMessage(media.name ?? media.ref);
    if (refused) return setMessage(refused);
    try {
      const url = media.url ?? adapter.mediaUrl({ ref: media.ref, kind: "audio", name: media.name ?? media.ref });
      const buffer = await engine.current!.decodeUrl(url);
      const asset: Asset = { id: newId("a"), kind: "audio", ref: media.ref, name: (media.name ?? media.ref).slice(0, 200), duration_ms: media.durationMs ?? Math.round(buffer.duration * 1000), channels: buffer.numberOfChannels, sample_rate: buffer.sampleRate };
      engine.current!.adopt(asset.id, buffer);
      placeAsset(asset, at);
    } catch (error) {
      adapter.onError?.(errorOf(error));
      setMessage(t("assetFailed", { name: media.name ?? media.ref }));
    }
  }

  function dropped(payload: DragPayload, place: { trackId: string; at: number; clipId: string | null }) {
    if ("media" in payload) return void addMedia(payload.media, place);
    const placed = placeClip(stateRef.current.timeline, payload.asset, place.at, addModeRef.current, place);
    if (placed) edit(placed.timeline, placed.clipId);
  }

  // --- recording ---------------------------------------------------------------------------------

  const recorder = useRecorder({
    engine: () => engine.current,
    target: () => armedRef.current,
    countInBeats: config.audio.countInBeats,
    processing: config.audio.microphoneProcessing,
    maxMs: config.limits.maxRecordingMs,
    instrument: () => keyboardTrackRef.current?.instrument ?? timelineRef.current.tracks.find((tr) => tr.kind === "midi")?.instrument ?? "piano",
    onAudio: async (recording: Recording, startMs: number, trackId: string | null) => {
      if (!adapter.uploadMedia || !engine.current) return;
      const name = recordingName("microphone", recording.mimeType);
      const file = fileOf(recording.blob, name, recording.blob.type);
      setUploading({ name, fraction: 0 });
      try {
        const buffer = await engine.current.decodeBlob(recording.blob);
        const media = await adapter.uploadMedia(file, "audio", (fraction) => setUploading({ name, fraction }));
        const asset: Asset = { id: newId("a"), kind: "audio", ref: media.ref, name: (media.name ?? name).slice(0, 200), duration_ms: media.durationMs ?? Math.round(buffer.duration * 1000), channels: buffer.numberOfChannels, sample_rate: buffer.sampleRate };
        engine.current.adopt(asset.id, buffer);
        // The microphone started a moment before the music did, and the audio set-up adds latency of its own: move the take earlier by both.
        const early = startMs - PLAY_LEAD_MS - config.audio.recordingLatencyMs;
        const at = Math.max(0, early);
        const skip = Math.max(0, -early);
        let tl = addAsset(stateRef.current.timeline, asset);
        const length = Math.max(50, asset.duration_ms - skip);
        const free = freeTrackFor(tl, "audio", at, length, trackId);
        const placed = addAssetClip(free.timeline, asset.id, at, free.trackId);
        if (!placed) return;
        tl = skip ? updateClip(placed.timeline, placed.clipId, { in_ms: skip, duration_ms: length }) : placed.timeline;
        edit(tl, placed.clipId);
        setMessage(null);
      } catch (error) {
        adapter.onError?.(errorOf(error));
        setMessage(error instanceof Error && error.message ? error.message : t("fileRefused", { name }));
      } finally {
        setUploading(null);
      }
    },
    onNotes: (notes: Note[], startMs: number, lengthMs: number, trackId: string | null) => {
      const tl = stateRef.current.timeline;
      const length = Math.max(lengthMs, ...notes.map((n) => n.start_ms + n.duration_ms));
      const free = freeTrackFor(tl, "midi", startMs, length, trackId);
      const added = addMidiClip(free.timeline, startMs, length, notes, free.trackId, t("midiRecordingName"));
      edit(added.timeline, added.clipId);
    },
  });
  const recording = recorder.phase === "recording" || recorder.phase === "saving";

  function arm(trackId: string) {
    setArmedId(trackId);
  }

  function newTrack(kind: "audio" | "midi") {
    if (stateRef.current.timeline.tracks.length >= config.limits.maxTracks) return setMessage(t("tooManyTracks"));
    const next = addTrack(stateRef.current.timeline, kind, kind === "midi" ? Object.keys(config.instruments)[0] : undefined);
    edit(next);
    setArmedId(next.tracks[next.tracks.length - 1]!.id);
  }

  // --- transport -----------------------------------------------------------------------------------

  const isPlaying = playing || recorder.phase === "recording";
  const play = useCallback(() => {
    const e = engine.current;
    if (!e) return;
    e.play();
    setPlaying(e.isPlaying);
  }, []);
  const pause = useCallback(() => {
    engine.current?.pause();
    setPlaying(false);
  }, []);
  const toggle = useCallback(() => {
    if (recorder.phase !== "idle") return void recorder.stop();
    if (engine.current?.isPlaying) pause(); else play();
  }, [pause, play, recorder]);
  const seek = useCallback((ms: number) => { const e = engine.current; if (e) e.seek(ms); else setTime(Math.max(0, ms)); }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable]")) return;
      const mod = event.ctrlKey || event.metaKey;
      if (event.key === " " && target?.tagName !== "BUTTON" && !target?.closest("[role=button]")) { event.preventDefault(); toggle(); }
      else if (event.key === "Home" && !target?.closest(".ae-timeline__playhead")) { seek(0); }
      else if (mod && event.key.toLowerCase() === "z" && f.history) { event.preventDefault(); dispatch({ type: event.shiftKey ? "redo" : "undo" }); }
      else if (mod && event.key.toLowerCase() === "y" && f.history) { event.preventDefault(); dispatch({ type: "redo" }); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle, seek, f.history]);

  // --- finished files -------------------------------------------------------------------------------

  async function makeFile(format: ExportFormat) {
    if (making) return;
    const snapshot = currentRef.current();
    const baseName = (snapshot.title || t("untitled")).replace(/[\\/:*?"<>|]+/g, "-").slice(0, 80);
    const controller = new AbortController();
    exporting.current = controller;
    setMade(null);
    setMessage(null);
    setMaking({ format, phase: "mixing", fraction: 0 });
    pause();
    try {
      let file: File;
      if (format === "wav") {
        const blob = await engine.current!.renderWav(snapshot.timeline, { sampleRate: config.audio.exportSampleRate, bitDepth: config.audio.exportBitDepth, signal: controller.signal, onProgress: (fraction) => setMaking({ format, phase: "mixing", fraction }) });
        file = fileOf(blob, `${baseName}.wav`, "audio/wav");
      } else {
        file = fileOf(writeMidi(snapshot.timeline, config.instruments) as BlobPart, `${baseName}.mid`, "audio/midi");
      }
      let media: MediaRef | null = null;
      if (adapter.uploadExport) {
        setMaking({ format, phase: "uploading", fraction: 0 });
        media = (await adapter.uploadExport(file, (fraction) => setMaking({ format, phase: "uploading", fraction }), snapshot, format)) ?? null;
      }
      const url = exportDownload(config) ? URL.createObjectURL(file) : null;
      setMade({ format, name: file.name, url, media });
      await adapter.onExported?.(media, snapshot, format);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        adapter.onError?.(errorOf(error));
        setMessage(error instanceof Error && error.message ? error.message : t("exportFailed"));
      }
    } finally {
      exporting.current = null;
      setMaking(null);
    }
  }

  // --- the screen ---------------------------------------------------------------------------------

  const btn = cx("button", "ae-button");
  const btn2 = cx("buttonSecondary", "ae-button ae-button--secondary");
  const input = cx("input", "ae-input");
  const at = barBeat(timeline, time);
  const step = gridStep(timeline, grid);
  const formats = exportFormats(config);
  const canExport = formats.length > 0 && (!!adapter.uploadExport || exportDownload(config)) && duration > 0;
  const midiSelected = selection && selection.track.kind === "midi" ? selection : null;
  const showKeyboard = keyboardOn(config) && !!keyboardTrack;
  const peaksOf = (id: string) => engine.current?.peaks(id) ?? null;
  const liveTake = recording && recorder.trackId ? { trackId: recorder.trackId, startMs: recorder.startMs, notes: recorder.live } : null;
  const levelOut = useCallback(() => engine.current?.level() ?? 0, []);

  if (!capable.ok) return <div className={cx("root", `ae-root ${className ?? ""}`)}><p className={cx("alert", "ae-alert")} role="alert">{capable.message}</p></div>;

  const transport = (
    <div className="ae-transport" role="group" aria-label={t("transport")}>
      <button type="button" className={`${btn2} ae-icon-button`} onClick={() => seek(0)} aria-label={t("toStart")} title={t("toStart")}><Icon d={ICONS.toStart} /></button>
      <button type="button" className={`${btn2} ae-icon-button`} onClick={(e) => seek(time - (e.shiftKey ? 5000 : 1000))} aria-label={t("back1")} title={t("back1")}><Icon d={ICONS.back} /></button>
      <button type="button" className={`${btn} ae-transport__play`} onClick={() => (isPlaying ? (recorder.phase !== "idle" ? void recorder.stop() : pause()) : play())} aria-pressed={isPlaying}>{isPlaying ? t("pause") : t("play")}</button>
      <button type="button" className={`${btn2} ae-icon-button`} onClick={(e) => seek(time + (e.shiftKey ? 5000 : 1000))} aria-label={t("forward1")} title={t("forward1")}><Icon d={ICONS.forward} /></button>
      {f.record && armedTrack ? (
        <button type="button" className={`${btn2} ae-transport__record`} data-recording={recorder.phase !== "idle" || undefined} aria-pressed={recorder.phase !== "idle"}
          onClick={() => (recorder.phase === "idle" ? void recorder.start() : void recorder.stop())} disabled={recorder.phase === "saving" || (armedTrack.kind === "audio" ? !canMic : !f.midi)} title={t("recordHelp", { track: armedTrack.name })}>
          <span className="ae-record-dot" aria-hidden="true" /> {recorder.phase === "idle" ? t("record") : recorder.phase === "counting" ? t("countingIn") : recorder.phase === "saving" ? t("saving") : t("stopRecording")}
        </button>
      ) : null}
      <label htmlFor={`${uid}-pos`} className="ae-visually-hidden">{t("position")}</label>
      <input id={`${uid}-pos`} className={`${input} ae-transport__position`} type="range" min={0} max={Math.max(duration, 10_000)} step={10} value={Math.min(time, Math.max(duration, 10_000))} aria-valuetext={formatTime(time)} onChange={(e) => seek(Number(e.target.value))} />
      {f.metronome ? (
        <button type="button" className={`${btn2} ae-icon-button`} onClick={() => setMetronome((m) => !m)} aria-pressed={metronome} aria-label={t("metronome")} title={t("metronome")}><Icon d={ICONS.metronome} /></button>
      ) : null}
    </div>
  );

  return (
    <div className={cx("root", `ae-root ${className ?? ""}`)} data-layout={config.layout}>
      {header}
      {f.projectBar ? (
        <div className="ae-topbar" role="group" aria-label={t("projectBar")}>
          {barStart ? <div className="ae-topbar__start">{barStart}</div> : null}
          <label htmlFor={`${uid}-title`} className="ae-visually-hidden">{t("projectTitle")}</label>
          <input id={`${uid}-title`} className={`${input} ae-topbar__title`} type="text" maxLength={120} value={title} placeholder={t("untitled")} onChange={(e) => setTitle(e.target.value)} />
          {f.tempo ? (
            <div className="ae-topbar__group">
              <label htmlFor={`${uid}-tempo`} className="ae-topbar__label">{t("tempo")}</label>
              <input id={`${uid}-tempo`} className={`${input} ae-topbar__tempo`} type="number" min={20} max={300} step={1} value={tempoText ?? String(timeline.tempo)}
                onChange={(e) => setTempoText(e.target.value)}
                onBlur={() => { if (tempoText !== null && Number(tempoText) > 0) edit(setMaster(timeline, { tempo: Number(tempoText) })); setTempoText(null); }}
                onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
              <label htmlFor={`${uid}-bpb`} className="ae-visually-hidden">{t("beatsPerBar")}</label>
              <select id={`${uid}-bpb`} className={input} value={timeline.beats_per_bar} onChange={(e) => edit(setMaster(timeline, { beats_per_bar: Number(e.target.value) }))} title={t("beatsPerBar")}>
                {[2, 3, 4, 5, 6, 7].map((n) => <option key={n} value={n}>{n}/4</option>)}
              </select>
            </div>
          ) : <span className="ae-topbar__meta ae-muted">{`${Math.round(timeline.tempo)} ${t("bpm")}`}</span>}
          {f.history ? (
            <div className="ae-topbar__group" role="group" aria-label={t("history")}>
              <button type="button" className={`${btn2} ae-icon-button`} onClick={() => dispatch({ type: "undo" })} disabled={!state.past.length} aria-label={t("undo")} title={t("undo")}><Icon d={ICONS.undo} /></button>
              <button type="button" className={`${btn2} ae-icon-button`} onClick={() => dispatch({ type: "redo" })} disabled={!state.future.length} aria-label={t("redo")} title={t("redo")}><Icon d={ICONS.redo} /></button>
            </div>
          ) : null}
          {canSave ? (
            <p className="ae-topbar__save" role="status" data-state={saving}>
              {saving === "saved" ? t("saved") : saving === "saving" ? t("saving") : saving === "error" ? t("saveFailed") : t("unsaved")}
              {saving !== "saved" && saving !== "saving" ? <> <button type="button" className={btn2} onClick={() => void save()}>{t("saveNow")}</button></> : null}
            </p>
          ) : null}
          {canExport ? (
            <div className="ae-topbar__group ae-topbar__export">
              <button type="button" className={btn} aria-expanded={exportOpen} aria-controls={`${uid}-export`} onClick={() => setExportOpen((o) => !o)}>{t("export")}</button>
              {exportOpen ? (
                <div id={`${uid}-export`} className="ae-popover" role="group" aria-label={t("export")}>
                  <p className="ae-hint">{t("exportHelp")}</p>
                  <div className={cx("actions", "ae-actions")}>
                    {formats.map((format) => (
                      <button key={format} type="button" className={btn2} onClick={() => void makeFile(format)} disabled={!!making}>{format === "wav" ? t("exportWav") : t("exportMidi")}</button>
                    ))}
                    {making ? <button type="button" className={btn2} onClick={() => exporting.current?.abort()}>{t("cancel")}</button> : null}
                  </div>
                  {making ? <p role="status">{making.phase === "mixing" ? t("mixing") : t("exportUploading")} <progress value={making.fraction || undefined} max={1} aria-label={making.phase === "mixing" ? t("mixing") : t("exportUploading")} /></p> : null}
                  {made ? (
                    <div role="status" className="ae-made">
                      <p>{t("exportDone", { name: made.name })}</p>
                      {made.url ? <a className={btn2} href={made.url} download={made.name}>{t("download")}</a> : null}
                      {exportActions ? exportActions(made.media, currentRef.current(), made.format) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
      {message ? <p className={cx("alert", "ae-alert")} role="alert">{message} <button type="button" className={btn2} onClick={() => setMessage(null)}>{t("close")}</button></p> : null}

      <div className="ae-work" data-media={f.mediaPanel || undefined} data-inspector={f.inspector || undefined}>
        {f.mediaPanel ? (
          <div className="ae-work__media">
            <MediaPanel
              timeline={timeline}
              onUploadFiles={(files) => void uploadFiles(files)}
              uploading={uploading}
              onAddAsset={(id) => { const placed = placeClip(stateRef.current.timeline, id, timeRef.current, addModeRef.current); if (placed) edit(placed.timeline, placed.clipId); }}
              onRemoveAsset={(id) => edit(removeAsset(stateRef.current.timeline, id))}
              onAddMedia={(m) => void addMedia(m)}
              libraryKey={libraryKey}
              recorder={recorder}
              armed={armedTrack}
              onArm={arm}
              onNewTrack={newTrack}
              onInstrument={(instrument) => armedTrack && edit(updateTrack(timeline, armedTrack.id, { instrument }))}
              inputLevel={recorder.inputLevel}
              addMode={addMode}
              onAddMode={setAddMode}
            />
          </div>
        ) : null}

        {f.preview ? (
          <section className={cx("panel", "ae-panel ae-stage")} aria-label={t("preview")}>
            <div className="ae-stage__screen">
              <div className="ae-clock" role="timer" aria-live="off">
                <span className="ae-clock__time">{formatTime(time)}</span>
                <span className="ae-clock__bars" title={t("barBeat")}>{at.bar}.{at.beat}</span>
                <span className="ae-clock__total ae-muted">/ {formatTime(duration)}</span>
              </div>
              <Meter level={levelOut} active={true} label={t("outputLevel")} />
              {recorder.phase === "counting" ? <p className="ae-stage__status" role="status">{t("countingIn")}</p> : recording ? <p className="ae-stage__status" role="status">{t("recordingNow")}</p> : null}
            </div>
            {transport}
            {midiSelected && f.midi ? (
              <PianoRoll
                key={midiSelected.clip.id}
                timeline={timeline}
                clip={midiSelected.clip}
                track={midiSelected.track}
                playhead={time}
                grid={grid}
                drums={config.instruments[midiSelected.track.instrument ?? ""]?.kind === "drums"}
                onLive={live}
                onCommit={commit}
                onEdit={edit}
                onAudition={(pitch, velocity) => { const e = engine.current; if (!e) return; const release = e.noteOn(midiSelected.track.instrument ?? "piano", pitch, velocity); setTimeout(release, 250); }}
              />
            ) : (
              <p className="ae-hint ae-stage__hint">{duration === 0 ? t("emptyHint") : t("selectHint")}</p>
            )}
            {showKeyboard ? <Keyboard pressed={recorder.pressed} onKey={recorder.key} computerKeys={true} /> : null}
          </section>
        ) : null}

        {f.inspector ? (
          <div className="ae-work__inspector">
            <Inspector timeline={timeline} clipId={selected} fallbackTrack={armedTrack} playhead={time} onEdit={edit} onLive={live} onCommit={commit}
              onAuditionInstrument={(instrument) => { const e = engine.current; if (e) setTimeout(e.noteOn(instrument, 60, 96), 300); }} />
          </div>
        ) : null}

        <div className="ae-work__timeline">
          <div className="ae-toolbar" role="group" aria-label={t("editingTools")}>
            {f.tracks ? (
              <>
                <button type="button" className={btn2} onClick={() => newTrack("audio")}>{t("newAudioTrack")}</button>
                {f.midi ? <button type="button" className={btn2} onClick={() => newTrack("midi")}>{t("newMidiTrack")}</button> : null}
              </>
            ) : null}
            <span className="ae-toolbar__spacer" />
            <button type="button" className={btn2} aria-pressed={snapping} onClick={() => setSnapping((s) => !s)} title={t("snapHelp")}>{t("snap")}: {snapping ? t("on") : t("off")}</button>
            <label className="ae-toolbar__field">{t("grid")}
              <select className={input} value={grid} onChange={(e) => setGrid(e.target.value as GridDivision)}>
                {GRID_DIVISIONS.map((g) => <option key={g} value={g}>{t(`grid_${g}`)}</option>)}
              </select>
            </label>
            {f.zoom ? (
              <label className="ae-toolbar__field">{t("zoom")}
                <input className={input} type="range" min={8} max={400} step={2} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} aria-valuetext={t("pixelsPerSecond", { n: zoom })} />
              </label>
            ) : null}
          </div>
          <TimelinePanel
            timeline={timeline}
            selected={selected}
            armed={armedTrack?.id ?? null}
            playhead={time}
            zoom={zoom}
            onSelect={(id) => dispatch({ type: "select", id })}
            onArm={arm}
            onSeek={seek}
            onLive={live}
            onCommit={commit}
            onEdit={edit}
            onDrop={dropped}
            gridStep={step}
            snapping={snapping}
            addMode={addMode}
            peaksOf={peaksOf}
            recording={liveTake}
          />
        </div>
      </div>
      <p className="ae-visually-hidden" role="status">{recording ? t("recordingNow") : isPlaying ? t("playing") : ""}</p>
    </div>
  );
}
