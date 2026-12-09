import { memo, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type PointerEvent } from "react";
import { assetOf, barBeat, beatMs, clipEnd, formatTime, moveClip, removeClip, removeTrack, snap, spokenDuration, trimEnd, trimStart, updateTrack, barMs, type Clip, type Note, type Timeline, type Track } from "../core/timeline";
import type { Peaks } from "../core/wav";
import { useCx, useEditor } from "./context";
import { isMediaDrag, readDrag, type DragPayload } from "./drag";
import { NoteBars, Waveform } from "./Waveform";

interface Props {
  timeline: Timeline;
  selected: string | null;
  armed: string | null;
  playhead: number;
  zoom: number;
  onSelect: (id: string | null) => void;
  onArm: (trackId: string) => void;
  onSeek: (ms: number) => void;
  onLive: (next: Timeline) => void;
  onCommit: (before: Timeline) => void;
  onEdit: (next: Timeline, select?: string | null) => void;
  /** Media from the media panel was dropped on a track at a time. */
  onDrop: (payload: DragPayload, place: { trackId: string; at: number; clipId: string | null }) => void;
  /** The grid step in milliseconds to snap to (0: clip edges and ten milliseconds only). */
  gridStep: number;
  /** Snap on: the playhead and moved clips settle on clip edges and the grid. */
  snapping: boolean;
  /** Replace: media dropped onto a clip takes its place (the clip is outlined while dragging). */
  addMode: "insert" | "replace";
  peaksOf: (assetId: string) => Peaks | null;
  /** The take being recorded: where it began, on which track, and the notes so far. */
  recording: { trackId: string; startMs: number; notes: Note[] } | null;
}

type Drag = { mode: "move" | "start" | "end"; clipId: string; originX: number; before: Timeline; start: number; end: number; moved: boolean };
const LABEL_WIDTH = 190;
const ROW_HEIGHT = 56;

/** The clip start, end or join (or the very start) within `threshold` of `at`, nearest first. */
export function nearestEdge(timeline: Timeline, at: number, threshold: number): number | null {
  let best: number | null = null;
  for (const p of [0, ...timeline.tracks.flatMap((t) => t.clips.flatMap((c) => [c.start_ms, clipEnd(c)]))]) {
    if (Math.abs(p - at) <= threshold && (best === null || Math.abs(p - at) < Math.abs(best - at))) best = p;
  }
  return best;
}

interface ClipProps {
  clip: Clip;
  track: Track;
  name: string;
  description: string;
  peaks: Peaks | null;
  selected: boolean;
  zoom: number;
  canTrim: boolean;
  dropOutline: boolean;
  className: string;
  onSelect: (id: string) => void;
  down: (event: PointerEvent<HTMLElement>, clip: Clip, mode: Drag["mode"]) => void;
  move: (event: PointerEvent<HTMLElement>) => void;
  up: () => void;
  onKey: (event: KeyboardEvent<HTMLElement>, clip: Clip) => void;
}

const ClipView = memo(function ClipView(p: ClipProps) {
  const { clip, track } = p;
  const width = Math.max(6, (clip.duration_ms / 1000) * p.zoom);
  return (
    <div className="ae-clip-wrap" data-clip-id={clip.id} data-drop={p.dropOutline || undefined} style={{ left: (clip.start_ms / 1000) * p.zoom, width }}>
      <button
        type="button"
        className={p.className}
        data-selected={p.selected}
        data-kind={track.kind}
        aria-pressed={p.selected}
        aria-label={p.description}
        onClick={(e) => { e.stopPropagation(); p.onSelect(clip.id); }}
        onPointerDown={(e) => p.down(e, clip, "move")}
        onPointerMove={p.move}
        onPointerUp={p.up}
        onPointerCancel={p.up}
        onKeyDown={(e) => p.onKey(e, clip)}
      >
        {track.kind === "audio" ? <Waveform peaks={p.peaks} clip={clip} width={width} /> : <NoteBars clip={clip} />}
        {clip.fade_in_ms > 0 ? <span className="ae-clip__fade ae-clip__fade--in" style={{ width: (clip.fade_in_ms / clip.duration_ms) * 100 + "%" }} aria-hidden="true" /> : null}
        {clip.fade_out_ms > 0 ? <span className="ae-clip__fade ae-clip__fade--out" style={{ width: (clip.fade_out_ms / clip.duration_ms) * 100 + "%" }} aria-hidden="true" /> : null}
        <span className="ae-clip__name">{p.name}</span>
      </button>
      {p.canTrim ? (
        <>
          <span className="ae-clip__handle ae-clip__handle--start" aria-hidden="true" onPointerDown={(e) => p.down(e, clip, "start")} onPointerMove={p.move} onPointerUp={p.up} onPointerCancel={p.up} />
          <span className="ae-clip__handle ae-clip__handle--end" aria-hidden="true" onPointerDown={(e) => p.down(e, clip, "end")} onPointerMove={p.move} onPointerUp={p.up} onPointerCancel={p.up} />
        </>
      ) : null}
    </div>
  );
});

/** The timeline: a row per track on a bar-and-beat ruler, clips you can select, drag, trim by their ends, or move with the arrow keys. */
export function TimelinePanel({ timeline, selected, armed, playhead, zoom, onSelect, onArm, onSeek, onLive, onCommit, onEdit, onDrop, gridStep, snapping, addMode, peaksOf, recording }: Props) {
  const { config, t } = useEditor();
  const cx = useCx();
  const drag = useRef<Drag | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const f = config.features;
  const end = Math.max(30_000, ...timeline.tracks.flatMap((tr) => tr.clips.map(clipEnd)), playhead) + 10_000;
  const width = (end / 1000) * zoom;
  const px = (ms: number) => (ms / 1000) * zoom;
  const ms = (pixels: number) => (pixels / zoom) * 1000;
  const rows = timeline.tracks;
  const kindName = { audio: t("trackAudio"), midi: t("trackMidi") } as const;
  const nameOf = (clip: Clip) => clip.name || assetOf(timeline, clip)?.name || t("clipHeading");

  // Ruler: a mark for every bar, labelled when there is room, and for every beat when zoomed in.
  const bar = barMs(timeline);
  const beat = beatMs(timeline.tempo);
  const barPx = px(bar);
  const labelEvery = Math.max(1, Math.ceil(46 / barPx));
  const bars = Array.from({ length: Math.ceil(end / bar) + 1 }, (_, i) => i);
  const showBeats = px(beat) >= 12;

  // Zooming keeps the playhead in the middle of what can be seen.
  const zoomed = useRef(zoom);
  useLayoutEffect(() => {
    if (zoomed.current === zoom) return;
    zoomed.current = zoom;
    const el = scroller.current;
    if (el) el.scrollLeft = Math.max(0, (playhead / 1000) * zoom - (el.clientWidth - LABEL_WIDTH) / 2);
  }, [zoom, playhead]);

  const [target, setTarget] = useState<{ trackId: string; at: number; clipId: string | null } | null>(null);

  /** A time under the pointer, snapped to the clips' edges and the grid when snapping is on (else exactly where it is). */
  const settle = (value: number, ignoreId: string | null, against = playhead) => (snapping ? snap(timeline, value, against, ignoreId, ms(8), gridStep) : Math.max(0, Math.round(value)));
  const timeAt = (clientX: number) => {
    const rect = scroller.current?.getBoundingClientRect();
    return rect ? ms(clientX - rect.left - LABEL_WIDTH + (scroller.current?.scrollLeft ?? 0)) : 0;
  };

  function placeOf(event: DragEvent<HTMLElement>, trackId: string) {
    const lane = event.currentTarget.getBoundingClientRect();
    const at = settle(Math.max(0, ms(event.clientX - lane.left)), null);
    const clipId = (event.target as HTMLElement).closest<HTMLElement>("[data-clip-id]")?.dataset.clipId ?? null;
    return { trackId, at: Math.round(at), clipId };
  }

  function dragOver(event: DragEvent<HTMLElement>, track: Track) {
    if (!isMediaDrag(event)) return;
    if (track.kind !== "audio") { event.dataTransfer.dropEffect = "none"; setTarget(null); return; }
    const place = placeOf(event, track.id);
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    if (!target || target.trackId !== place.trackId || target.clipId !== place.clipId || Math.abs(target.at - place.at) > 20) setTarget(place);
  }

  function drop(event: DragEvent<HTMLElement>, track: Track) {
    const payload = readDrag(event);
    setTarget(null);
    if (!payload || track.kind !== "audio") return;
    event.preventDefault();
    onDrop(payload, placeOf(event, track.id));
  }

  function seekFrom(event: { clientX: number }) {
    const at = Math.max(0, timeAt(event.clientX));
    const edge = snapping ? nearestEdge(timeline, at, ms(10)) : null;
    onSeek(edge ?? (snapping && gridStep ? Math.round(at / gridStep) * gridStep : Math.round(at)));
  }

  // Dragging the playhead (from the ruler or the line): one seek per frame, so it follows smoothly.
  const [scrubbing, setScrubbing] = useState(false);
  const scrub = useRef<{ x: number; frame: number } | null>(null);
  function scrubDown(event: PointerEvent<HTMLElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    scrub.current = { x: event.clientX, frame: 0 };
    setScrubbing(true);
    seekFrom(event);
  }
  function scrubMove(event: PointerEvent<HTMLElement>) {
    const s = scrub.current;
    if (!s) return;
    s.x = event.clientX;
    if (s.frame) return;
    s.frame = requestAnimationFrame(() => {
      s.frame = 0;
      if (scrub.current) seekFrom({ clientX: scrub.current.x });
    });
  }
  function scrubUp() {
    if (scrub.current?.frame) cancelAnimationFrame(scrub.current.frame);
    if (scrub.current) seekFrom({ clientX: scrub.current.x });
    scrub.current = null;
    setScrubbing(false);
  }
  function playheadKey(event: KeyboardEvent<HTMLElement>) {
    const edges = [0, ...timeline.tracks.flatMap((tr) => tr.clips.flatMap((c) => [c.start_ms, clipEnd(c)]))].sort((a, b) => a - b);
    const step = event.shiftKey ? bar : beat / 4;
    let to: number | null = null;
    if (event.key === "ArrowLeft") to = playhead - step;
    else if (event.key === "ArrowRight") to = playhead + step;
    else if (event.key === "PageUp") to = [...edges].reverse().find((e) => e < playhead - 1) ?? 0; // previous edge
    else if (event.key === "PageDown") to = edges.find((e) => e > playhead + 1) ?? playhead; // next edge
    else if (event.key === "Home") to = 0;
    else if (event.key === "End") to = edges[edges.length - 1] ?? 0;
    if (to === null) return;
    event.preventDefault();
    event.stopPropagation();
    onSeek(Math.max(0, Math.round(to)));
  }

  function down(event: PointerEvent<HTMLElement>, clip: Clip, mode: Drag["mode"]) {
    if (event.button !== 0) return;
    event.stopPropagation();
    onSelect(clip.id);
    drag.current = { mode, clipId: clip.id, originX: event.clientX, before: timeline, start: clip.start_ms, end: clipEnd(clip), moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveEvent(event: PointerEvent<HTMLElement>) {
    const d = drag.current;
    if (!d || (!d.moved && Math.abs(event.clientX - d.originX) < 3)) return;
    d.moved = true;
    const delta = ms(event.clientX - d.originX);
    const base = d.before;
    if (d.mode === "move") {
      const at = settle(d.start + delta, d.clipId);
      const atEnd = settle(d.end + delta, d.clipId);
      const chosen = Math.abs(at - (d.start + delta)) <= Math.abs(atEnd - (d.end + delta)) ? at : atEnd - (d.end - d.start);
      const over = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-track-id]")?.dataset.trackId;
      onLive(moveClip(base, d.clipId, chosen, over));
    } else if (d.mode === "start") onLive(trimStart(base, d.clipId, settle(d.start + delta, d.clipId)));
    else onLive(trimEnd(base, d.clipId, settle(d.end + delta, d.clipId)));
  }

  function up() {
    const d = drag.current;
    drag.current = null;
    if (d?.moved) onCommit(d.before);
  }

  function clipKey(event: KeyboardEvent<HTMLElement>, clip: Clip) {
    const nudge = event.shiftKey ? bar : gridStep || 100;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      onEdit(moveClip(timeline, clip.id, clip.start_ms + (event.key === "ArrowLeft" ? -nudge : nudge)));
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      onEdit(removeClip(timeline, clip.id), null);
    }
  }

  const btn2 = cx("buttonSecondary", "ae-button ae-button--secondary ae-track__btn");
  const where = barBeat(timeline, playhead);
  return (
    <div className={cx("timeline", "ae-timeline")} ref={scroller} role="group" aria-label={t("timeline")} style={{ ["--ae-label" as string]: `${LABEL_WIDTH}px`, ["--ae-row" as string]: `${ROW_HEIGHT}px` }}>
      <div className="ae-timeline__inner" style={{ width: width + LABEL_WIDTH }}>
        <div className="ae-timeline__ruler" onPointerDown={scrubDown} onPointerMove={scrubMove} onPointerUp={scrubUp} onPointerCancel={scrubUp} aria-hidden="true">
          <span className="ae-timeline__corner" />
          {bars.map((i) => (
            <span key={i} className="ae-tick ae-tick--bar" style={{ left: LABEL_WIDTH + px(i * bar) }}>
              {i % labelEvery === 0 ? <span className="ae-tick__label">{i + 1}</span> : null}
            </span>
          ))}
          {showBeats ? bars.flatMap((i) => Array.from({ length: timeline.beats_per_bar - 1 }, (_, b) => <span key={`${i}.${b}`} className="ae-tick ae-tick--beat" style={{ left: LABEL_WIDTH + px(i * bar + (b + 1) * beat) }} />)) : null}
        </div>
        {rows.map((track: Track) => {
          const isArmed = armed === track.id;
          const recordingHere = recording?.trackId === track.id;
          return (
            <div key={track.id} className="ae-track" data-kind={track.kind} data-armed={isArmed || undefined} data-track-id={track.id} style={{ height: ROW_HEIGHT }}>
              <div className="ae-track__label">
                <span className="ae-track__name" title={track.name}>{track.name || kindName[track.kind]}</span>
                <span className="ae-track__buttons">
                  {config.features.record ? (
                    <button type="button" className={btn2} aria-pressed={isArmed} data-role="arm" onClick={() => onArm(track.id)} title={t("armTrack")}>
                      {t("armShort")}<span className="ae-visually-hidden"> {t("armTrackNamed", { name: track.name })}</span>
                    </button>
                  ) : null}
                  {f.mixer ? (
                    <>
                      <button type="button" className={btn2} aria-pressed={track.muted} data-role="mute" onClick={() => onEdit(updateTrack(timeline, track.id, { muted: !track.muted }))} title={track.muted ? t("unmute") : t("mute")}>
                        {t("muteShort")}<span className="ae-visually-hidden"> {track.muted ? t("unmute") : t("mute")} {track.name}</span>
                      </button>
                      <button type="button" className={btn2} aria-pressed={track.solo} data-role="solo" onClick={() => onEdit(updateTrack(timeline, track.id, { solo: !track.solo }))} title={track.solo ? t("unsolo") : t("solo")}>
                        {t("soloShort")}<span className="ae-visually-hidden"> {track.solo ? t("unsolo") : t("solo")} {track.name}</span>
                      </button>
                    </>
                  ) : null}
                  {f.tracks && track.clips.length === 0 && timeline.tracks.length > 1 ? (
                    <button type="button" className={btn2} onClick={() => onEdit(removeTrack(timeline, track.id))} title={t("removeTrack")}>
                      ✕<span className="ae-visually-hidden"> {t("removeTrack")} {track.name}</span>
                    </button>
                  ) : null}
                </span>
              </div>
              <div className="ae-track__lane" style={{ width, ["--ae-step" as string]: `${px(beat)}px` }} onClick={(e) => { onSelect(null); seekFrom(e); }}
                data-drop={target?.trackId === track.id || undefined}
                onDragOver={(e) => dragOver(e, track)} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setTarget(null); }} onDrop={(e) => drop(e, track)}>
                {target?.trackId === track.id ? (
                  <span className="ae-drop-marker" style={{ left: px(target.at) }} aria-hidden="true">
                    <span className="ae-drop-marker__time">{formatTime(target.at)}</span>
                  </span>
                ) : null}
                {track.clips.map((clip) => (
                  <ClipView
                    key={clip.id}
                    clip={clip}
                    track={track}
                    name={nameOf(clip)}
                    description={t("clipDescription", { name: nameOf(clip), kind: kindName[track.kind].toLowerCase(), track: track.name, start: spokenDuration(clip.start_ms), length: spokenDuration(clip.duration_ms) })}
                    peaks={clip.asset_id ? peaksOf(clip.asset_id) : null}
                    selected={selected === clip.id}
                    zoom={zoom}
                    canTrim={f.trim}
                    dropOutline={addMode === "replace" && target?.clipId === clip.id}
                    className={cx("clip", "ae-clip")}
                    onSelect={onSelect}
                    down={down}
                    move={moveEvent}
                    up={up}
                    onKey={clipKey}
                  />
                ))}
                {recordingHere ? (
                  <div className="ae-clip-wrap ae-clip-wrap--live" style={{ left: px(recording!.startMs), width: Math.max(6, px(Math.max(0, playhead - recording!.startMs))) }} aria-hidden="true">
                    <div className="ae-clip ae-clip--live" data-kind={track.kind}>
                      {track.kind === "midi" ? <NoteBars live clip={{ id: "live", start_ms: 0, duration_ms: Math.max(1, playhead - recording!.startMs), fade_in_ms: 0, fade_out_ms: 0, notes: recording!.notes }} /> : null}
                      <span className="ae-clip__name">{t("recordingNow")}</span>
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
        <div className="ae-timeline__playhead" data-scrubbing={scrubbing || undefined} style={{ left: LABEL_WIDTH + px(playhead), height: ROW_HEIGHT * rows.length + 28 }}
          role="slider" tabIndex={0} aria-label={t("playhead")} aria-valuemin={0} aria-valuemax={Math.round(end)} aria-valuenow={Math.round(playhead)}
          aria-valuetext={t("playheadAt", { time: formatTime(playhead), bar: where.bar, beat: where.beat })}
          onPointerDown={scrubDown} onPointerMove={scrubMove} onPointerUp={scrubUp} onPointerCancel={scrubUp} onKeyDown={playheadKey}>
          <span className="ae-timeline__playhead-grip" aria-hidden="true" />
          {scrubbing ? <span className="ae-timeline__playhead-time" aria-hidden="true">{formatTime(playhead)}</span> : null}
        </div>
      </div>
    </div>
  );
}
