import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import type { LibraryItem, MediaRef } from "../core/adapter";
import { instrumentChoices, recordModes, uploadAccept } from "../core/config";
import { formatTime, type Asset, type Timeline, type Track } from "../core/timeline";
import { useCx, useEditor } from "./context";
import { setDrag } from "./drag";
import type { Recorder } from "./useRecorder";
import { Icon, ICONS } from "./context";
import type { AddMode } from "../core/edits";

type Tab = "project" | "library" | "upload" | "record";

interface Props {
  timeline: Timeline;
  onUploadFiles: (files: File[]) => void;
  uploading: { name: string; fraction: number } | null;
  onAddAsset: (assetId: string) => void;
  onRemoveAsset: (assetId: string) => void;
  onAddMedia: (media: MediaRef) => void;
  libraryKey: unknown;
  recorder: Recorder;
  armed: Track | null;
  onArm: (trackId: string) => void;
  onNewTrack: (kind: "audio" | "midi") => void;
  onInstrument: (instrument: string) => void;
  inputLevel: () => number;
  addMode: AddMode;
  onAddMode: (mode: AddMode) => void;
}

function useMeter(level: () => number, active: boolean) {
  const bar = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!active) return;
    let frame = 0;
    let shown = 0;
    const loop = () => {
      const raw = level();
      shown = raw > shown ? raw : shown * 0.9;
      if (bar.current) { bar.current.style.width = `${Math.min(100, Math.round(shown * 100))}%`; bar.current.dataset.hot = shown > 0.95 ? "true" : "false"; }
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [level, active]);
  return bar;
}

/** A level bar for the input or the output. */
export function Meter({ level, active, label }: { level: () => number; active: boolean; label: string }) {
  const bar = useMeter(level, active);
  return (
    <span className="ae-meter" role="img" aria-label={label}>
      <span className="ae-meter__bar" ref={bar} />
    </span>
  );
}

function Library({ libraryKey, onAdd }: { libraryKey: unknown; onAdd: (m: MediaRef) => void }) {
  const { adapter, t } = useEditor();
  const cx = useCx();
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setItems(null);
    setFailed(false);
    if (!adapter.listMedia) return;
    adapter.listMedia().then((list) => { if (live) setItems(list); }).catch((e: unknown) => { if (live) { setFailed(true); adapter.onError?.(e instanceof Error ? e : new Error(String(e))); } });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- listed again when the host changes the key
  }, [libraryKey]);

  if (!adapter.listMedia) {
    return adapter.pickMedia ? (
      <button type="button" className={cx("buttonSecondary", "ae-button ae-button--secondary")} onClick={() => void adapter.pickMedia!().then((picked) => picked.forEach(onAdd))}>{t("chooseFromLibrary")}</button>
    ) : null;
  }
  if (failed) return <p className={cx("alert", "ae-alert")} role="alert">{t("libraryFailed")}</p>;
  if (!items) return <p className="ae-muted" role="status">{t("libraryLoading")}</p>;
  if (!items.length) return <p className="ae-muted">{t("libraryEmpty")}</p>;
  const groups = new Map<string, LibraryItem[]>();
  for (const item of items) groups.set(item.group ?? "", [...(groups.get(item.group ?? "") ?? []), item]);
  return (
    <>
      <p className="ae-hint">{t("libraryHint")}</p>
      {[...groups].map(([group, list]) => (
        <section key={group} className="ae-group">
          {group ? <h4 className="ae-subheading">{group}</h4> : null}
          {group && list[0]?.groupNote ? <p className="ae-hint">{list[0].groupNote}</p> : null}
          <ul className="ae-assets">
            {list.map((item) => (
              <li key={item.ref} className="ae-asset" draggable onDragStart={(e: DragEvent) => setDrag(e, { media: item }, item.name ?? item.ref)}>
                <span className="ae-asset__name" title={item.name ?? item.ref}>{item.name ?? item.ref}</span>
                {item.durationMs ? <span className="ae-muted">{formatTime(item.durationMs, false)}</span> : null}
                <button type="button" className={cx("buttonSecondary", "ae-button ae-button--secondary")} onClick={() => onAdd(item)} aria-label={t("addItemToTimeline", { name: item.name ?? item.ref })}>{t("addShort")}</button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function RecordPanel({ recorder, armed, timeline, onArm, onNewTrack, onInstrument, inputLevel }: Pick<Props, "recorder" | "armed" | "timeline" | "onArm" | "onNewTrack" | "onInstrument" | "inputLevel">) {
  const { config, adapter, t } = useEditor();
  const cx = useCx();
  const uid = useId();
  const btn = cx("button", "ae-button");
  const btn2 = cx("buttonSecondary", "ae-button ae-button--secondary");
  const select = cx("input", "ae-input");
  const modes = recordModes(config);
  const r = recorder;
  const busy = r.phase !== "idle";
  const kind = armed?.kind ?? (modes[0] === "midi" ? "midi" : "audio");
  const canAudio = modes.includes("microphone") && !!adapter.uploadMedia;
  const canMidi = modes.includes("midi");
  const ready = kind === "audio" ? canAudio : canMidi;
  const recordable = timeline.tracks.filter((tr) => (tr.kind === "audio" ? canAudio : canMidi));
  const meter = useMeter(inputLevel, r.micOpen && kind === "audio");
  const problem = r.problem ? t(r.problem.key) : null;

  return (
    <div className="ae-record">
      <div className="ae-field">
        <label htmlFor={`${uid}-to`}>{t("recordTo")}</label>
        <select id={`${uid}-to`} className={select} value={armed?.id ?? ""} disabled={busy}
          onChange={(e) => { if (e.target.value === "+audio") onNewTrack("audio"); else if (e.target.value === "+midi") onNewTrack("midi"); else onArm(e.target.value); }}>
          {recordable.map((tr) => <option key={tr.id} value={tr.id}>{tr.name} ({tr.kind === "midi" ? t("trackMidi") : t("trackAudio")})</option>)}
          {canAudio && config.features.tracks ? <option value="+audio">{t("newAudioTrack")}</option> : null}
          {canMidi && config.features.tracks ? <option value="+midi">{t("newMidiTrack")}</option> : null}
        </select>
      </div>

      {kind === "audio" && canAudio ? (
        <>
          {!r.micOpen ? (
            <button type="button" className={btn2} onClick={() => void r.openMic()} disabled={busy}><Icon d={ICONS.mic} /> {t("enableMicrophone")}</button>
          ) : (
            <>
              <div className="ae-field">
                <label htmlFor={`${uid}-dev`}>{t("inputDevice")}</label>
                <select id={`${uid}-dev`} className={select} value={r.deviceId} disabled={busy} onChange={(e) => void r.setDevice(e.target.value)}>
                  <option value="">{r.micLabel || t("defaultInput")}</option>
                  {r.devices.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
                </select>
              </div>
              <div className="ae-field">
                <span id={`${uid}-lvl`}>{t("inputLevel")}</span>
                <span className="ae-meter" role="img" aria-labelledby={`${uid}-lvl`}><span className="ae-meter__bar" ref={meter} /></span>
              </div>
              <p className="ae-hint">{t("headphonesHint")}</p>
            </>
          )}
        </>
      ) : null}

      {kind === "midi" && canMidi ? (
        <>
          <div className="ae-field">
            <label htmlFor={`${uid}-inst`}>{t("instrument")}</label>
            <select id={`${uid}-inst`} className={select} value={armed?.instrument ?? "piano"} onChange={(e) => onInstrument(e.target.value)} disabled={busy}>
              {instrumentChoices(config).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </div>
          {r.midiSupported ? (
            !r.midiOpen ? (
              <button type="button" className={btn2} onClick={() => void r.openMidi()} disabled={busy}><Icon d={ICONS.keys} /> {t("connectMidi")}</button>
            ) : (
              <div className="ae-field">
                <label htmlFor={`${uid}-port`}>{t("midiInput")}</label>
                <select id={`${uid}-port`} className={select} value={r.midiPort} onChange={(e) => r.setMidiPort(e.target.value)}>
                  <option value="all">{r.midiPorts.length ? t("allMidiInputs") : t("noMidiInputs")}</option>
                  {r.midiPorts.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
            )
          ) : <p className="ae-hint">{t("midiUnsupported")}</p>}
          <p className="ae-hint">{t("keyboardRecordHint")}</p>
        </>
      ) : null}

      {config.features.metronome ? (
        <label className="ae-check"><input type="checkbox" checked={r.countIn} onChange={(e) => r.setCountIn(e.target.checked)} disabled={busy} /> {t("countIn", { n: config.audio.countInBeats })}</label>
      ) : null}
      {problem ? <p className={cx("alert", "ae-alert")} role="alert">{problem}</p> : null}
      {!ready ? <p className="ae-hint">{kind === "audio" ? t("recordingNeedsUpload") : t("midiOff")}</p> : null}
      <div className={cx("actions", "ae-actions")}>
        {r.phase === "idle" ? (
          <button type="button" className={`${btn} ae-record__button`} onClick={() => void r.start()} disabled={!ready}>{t("record")}</button>
        ) : (
          <button type="button" className={`${btn} ae-record__button`} onClick={() => void r.stop()} disabled={r.phase === "saving"}>{r.phase === "counting" ? t("cancel") : r.phase === "saving" ? t("saving") : t("stopRecording")}</button>
        )}
      </div>
    </div>
  );
}

/** Media: what is in the project, the host's library, uploading, and recording. */
export function MediaPanel(props: Props) {
  const { config, adapter, t } = useEditor();
  const cx = useCx();
  const uid = useId();
  const f = config.features;
  const [dragging, setDragging] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const hasLibrary = f.library && !!(adapter.listMedia || adapter.pickMedia);
  const canUpload = !!f.upload && !!adapter.uploadMedia;
  const canRecord = recordModes(config).length > 0;
  const tabs: [Tab, string][] = [["project", t("tabProject")]];
  if (hasLibrary) tabs.push(["library", t("tabLibrary")]);
  if (canUpload) tabs.push(["upload", t("tabUpload")]);
  if (canRecord) tabs.push(["record", t("tabRecord")]);
  const [tab, setTab] = useState<Tab>(props.timeline.assets.length ? "project" : hasLibrary ? "library" : canUpload ? "upload" : "project");
  const btn = cx("button", "ae-button");
  const btn2 = cx("buttonSecondary", "ae-button ae-button--secondary");
  const used = (a: Asset) => props.timeline.tracks.some((tr) => tr.clips.some((c) => c.asset_id === a.id));

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    if (canUpload && event.dataTransfer.files.length) props.onUploadFiles(Array.from(event.dataTransfer.files));
  }

  return (
    <section className={cx("panel", "ae-panel ae-media")} aria-labelledby={`${uid}-h`} onDragOver={(e) => { if (canUpload && e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDragging(true); } }} onDragLeave={() => setDragging(false)} onDrop={onDrop} data-dragging={dragging || undefined}>
      <h2 id={`${uid}-h`} className={cx("heading", "ae-heading")}>{t("media")}</h2>
      <div className="ae-tabs" role="tablist" aria-label={t("mediaTabs")}>
        {tabs.map(([id, label]) => (
          <button key={id} type="button" role="tab" id={`${uid}-tab-${id}`} aria-selected={tab === id} aria-controls={`${uid}-panel`} className="ae-tab" onClick={() => setTab(id)}>{label}</button>
        ))}
      </div>
      <div role="tabpanel" id={`${uid}-panel`} aria-labelledby={`${uid}-tab-${tab}`} className="ae-tabpanel">
        {tab === "project" ? (
          <>
            <p className="ae-hint">{t("projectHint")}</p>
            {props.timeline.assets.length ? (
              <ul className="ae-assets">
                {props.timeline.assets.map((a) => (
                  <li key={a.id} className="ae-asset" draggable onDragStart={(e: DragEvent) => setDrag(e, { asset: a.id }, a.name)}>
                    <span className="ae-asset__name" title={a.name}>{a.name}</span>
                    <span className="ae-muted">{formatTime(a.duration_ms, false)}</span>
                    <button type="button" className={btn2} onClick={() => props.onAddAsset(a.id)} aria-label={t("addItemToTimeline", { name: a.name })}>{t("addShort")}</button>
                    <button type="button" className={btn2} disabled={used(a)} title={used(a) ? t("removeClipsFirst") : undefined} onClick={() => props.onRemoveAsset(a.id)} aria-label={t("removeAssetFrom", { name: a.name })}>✕</button>
                  </li>
                ))}
              </ul>
            ) : <p className="ae-muted">{t("nothingYet")}</p>}
          </>
        ) : null}
        {tab === "library" ? <Library libraryKey={props.libraryKey} onAdd={props.onAddMedia} /> : null}
        {tab === "upload" ? (
          <>
            <input ref={file} type="file" hidden multiple accept={uploadAccept(config)} onChange={(e) => { props.onUploadFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
            <button type="button" className={btn} onClick={() => file.current?.click()}>{t("uploadMedia")}</button>
            <p className="ae-hint">{t("dropFiles")}</p>
            {props.uploading ? (
              <p role="status" className="ae-muted">{t("uploading", { name: props.uploading.name })} <progress value={props.uploading.fraction} max={1} aria-label={t("uploading", { name: props.uploading.name })} /></p>
            ) : null}
          </>
        ) : null}
        {tab === "record" ? <RecordPanel recorder={props.recorder} armed={props.armed} timeline={props.timeline} onArm={props.onArm} onNewTrack={props.onNewTrack} onInstrument={props.onInstrument} inputLevel={props.inputLevel} /> : null}
      </div>
      {tab === "project" || tab === "library" ? (
        <div className="ae-addmode" role="radiogroup" aria-label={t("whenAdding")} title={t("addModeHelp")}>
          <span className="ae-muted">{t("whenAdding")}</span>
          {(["insert", "replace"] as const).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={props.addMode === m} className="ae-chip" onClick={() => props.onAddMode(m)}>{m === "insert" ? t("modeInsert") : t("modeReplace")}</button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
