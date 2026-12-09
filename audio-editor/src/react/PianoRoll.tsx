import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { DRUM_NAMES, DRUM_ROWS } from "../core/instruments";
import { addNote, clipNotes, isBlackKey, noteName, quantizeNotes, removeNotes, transposeNotes, updateNote } from "../core/midi";
import { beatMs, gridStep as stepOf, type Clip, type GridDivision, type Note, type Timeline, type Track } from "../core/timeline";
import { useCx, useEditor } from "./context";

interface Props {
  timeline: Timeline;
  clip: Clip;
  track: Track;
  /** The playhead on the timeline, in milliseconds. */
  playhead: number;
  grid: GridDivision;
  drums: boolean;
  /** Notes of the take being recorded into this clip's place, drawn on top. */
  onLive: (next: Timeline) => void;
  onCommit: (before?: Timeline) => void;
  onEdit: (next: Timeline) => void;
  /** Sound a note to hear it (when clicked or moved to). */
  onAudition: (pitch: number, velocity: number) => void;
}

const ROW = 16;
const KEY_WIDTH = 64;
type Gesture = { mode: "move" | "resize"; id: string; x: number; y: number; start: number; duration: number; pitch: number; before: Timeline; moved: boolean };

/** The piano roll: the notes of a MIDI clip on a grid you can click to add, drag to move, drag the right edge to lengthen, and Delete to remove. */
export function PianoRoll({ timeline, clip, track, playhead, grid, drums, onLive, onCommit, onEdit, onAudition }: Props) {
  const { t } = useEditor();
  const cx = useCx();
  const btn = cx("buttonSecondary", "ae-button ae-button--secondary");
  const [beatWidth, setBeatWidth] = useState(56);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const focusNext = useRef<string | null>(null);
  const beat = beatMs(timeline.tempo);
  const px = (ms: number) => (ms / beat) * beatWidth;
  const ms = (pixels: number) => (pixels / beatWidth) * beat;
  const step = stepOf(timeline, grid) || beat / 4;
  const notes = useMemo(() => clipNotes(clip), [clip]);
  const width = Math.max(px(clip.duration_ms), 40);

  // The rows shown: the drum kit's pieces, or from a little below the lowest note to a little above the highest.
  const pitches = useMemo(() => {
    if (drums) return [...DRUM_ROWS].reverse();
    let low = 55;
    let high = 79;
    for (const n of notes) { low = Math.min(low, n.pitch - 3); high = Math.max(high, n.pitch + 3); }
    low = Math.max(0, low - (low % 12 === 0 ? 0 : low % 12)); // start on a C
    high = Math.min(127, high);
    return Array.from({ length: high - low + 1 }, (_, i) => high - i);
  }, [drums, notes]);
  const rowOf = (pitch: number) => pitches.indexOf(pitch);
  const height = pitches.length * ROW;
  const selected = notes.find((n) => n.id === selectedId) ?? null;

  // Keep the notes in view: scroll to the middle of the notes on first showing this clip.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const mid = notes.length ? notes.reduce((s, n) => s + n.pitch, 0) / notes.length : 66;
    const row = Math.max(0, pitches.indexOf(Math.round(mid)));
    el.scrollTop = Math.max(0, row * ROW - el.clientHeight / 2);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id]);

  useEffect(() => { if (selectedId && !notes.some((n) => n.id === selectedId)) setSelectedId(null); }, [notes, selectedId]);
  useEffect(() => {
    const id = focusNext.current;
    if (!id) return;
    focusNext.current = null;
    scroller.current?.querySelector<HTMLElement>(`[data-note-id="${id}"]`)?.focus({ preventScroll: true });
  }, [notes]);

  const point = (event: { clientX: number; clientY: number }) => {
    const rect = scroller.current!.getBoundingClientRect();
    const x = event.clientX - rect.left - KEY_WIDTH + scroller.current!.scrollLeft;
    const y = event.clientY - rect.top + scroller.current!.scrollTop;
    return { at: ms(x), pitch: pitches[Math.min(pitches.length - 1, Math.max(0, Math.floor(y / ROW)))] ?? 60 };
  };
  const snapTo = (value: number) => (grid === "off" ? Math.round(value) : Math.round(value / step) * step);

  function gridDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || (event.target as HTMLElement).closest("[data-note]")) return;
    const p = point(event);
    const added = addNote(timeline, clip.id, { pitch: p.pitch, start_ms: Math.floor(Math.max(0, p.at) / step) * step, duration_ms: step, velocity: 96 });
    if (!added) return;
    onEdit(added.timeline);
    setSelectedId(added.noteId);
    focusNext.current = added.noteId; // so Delete and the arrow keys work on it at once
    onAudition(p.pitch, 96);
  }

  function noteDown(event: PointerEvent<HTMLElement>, n: Note, mode: Gesture["mode"]) {
    if (event.button !== 0) return;
    event.stopPropagation();
    setSelectedId(n.id);
    gesture.current = { mode, id: n.id, x: event.clientX, y: event.clientY, start: n.start_ms, duration: n.duration_ms, pitch: n.pitch, before: timeline, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
    if (mode === "move") onAudition(n.pitch, n.velocity);
  }

  function noteMove(event: PointerEvent<HTMLElement>) {
    const g = gesture.current;
    if (!g || (!g.moved && Math.abs(event.clientX - g.x) + Math.abs(event.clientY - g.y) < 3)) return;
    g.moved = true;
    const dx = ms(event.clientX - g.x);
    if (g.mode === "resize") {
      onLive(updateNote(g.before, clip.id, g.id, { duration_ms: Math.max(grid === "off" ? 20 : step, snapTo(g.start + g.duration + dx) - g.start) }));
    } else {
      const rows = Math.round((event.clientY - g.y) / ROW);
      const from = rowOf(g.pitch);
      const to = pitches[Math.min(pitches.length - 1, Math.max(0, from + rows))] ?? g.pitch;
      if (to !== g.pitch && Math.abs(to - g.pitch) <= 1 && gesture.current?.moved) onAudition(to, 90);
      onLive(updateNote(g.before, clip.id, g.id, { start_ms: Math.max(0, snapTo(g.start + dx)), pitch: to }));
    }
  }

  function noteUp() {
    const g = gesture.current;
    gesture.current = null;
    if (g?.moved) onCommit(g.before);
  }

  function noteKey(event: KeyboardEvent<HTMLElement>, n: Note) {
    if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); onEdit(removeNotes(timeline, clip.id, [n.id])); return; }
    const delta = event.key === "ArrowUp" ? 1 : event.key === "ArrowDown" ? -1 : 0;
    if (delta) { event.preventDefault(); const to = Math.max(0, Math.min(127, n.pitch + (event.shiftKey ? delta * 12 : delta))); onEdit(updateNote(timeline, clip.id, n.id, { pitch: to })); onAudition(to, n.velocity); return; }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      onEdit(updateNote(timeline, clip.id, n.id, { start_ms: Math.max(0, n.start_ms + (event.key === "ArrowLeft" ? -step : step)) }));
    }
  }

  const beats = Math.ceil(clip.duration_ms / beat);
  const label = (p: number) => (drums ? (DRUM_NAMES[p] ?? noteName(p)) : noteName(p));
  const playheadAt = playhead - clip.start_ms;

  return (
    <section className="ae-roll" aria-label={t("pianoRoll")} onKeyDown={(e) => {
      const target = e.target as HTMLElement;
      if (e.defaultPrevented || !selected || target.closest("input, select, textarea")) return;
      if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); onEdit(removeNotes(timeline, clip.id, [selected.id])); }
    }}>
      <div className="ae-roll__bar">
        <strong className="ae-roll__title">{clip.name || track.name}</strong>
        <button type="button" className={btn} onClick={() => onEdit(quantizeNotes(timeline, clip.id, step, selected ? [selected.id] : undefined))} disabled={!notes.length} title={t("quantizeHelp")}>
          {selected ? t("quantizeNote") : t("quantize")}
        </button>
        {!drums ? (
          <>
            <button type="button" className={btn} onClick={() => onEdit(transposeNotes(timeline, clip.id, 1, selected ? [selected.id] : undefined))} disabled={!notes.length} aria-label={t("transposeUp")}>+1</button>
            <button type="button" className={btn} onClick={() => onEdit(transposeNotes(timeline, clip.id, -1, selected ? [selected.id] : undefined))} disabled={!notes.length} aria-label={t("transposeDown")}>−1</button>
            <button type="button" className={btn} onClick={() => onEdit(transposeNotes(timeline, clip.id, 12, selected ? [selected.id] : undefined))} disabled={!notes.length} aria-label={t("octaveUp")}>+12</button>
            <button type="button" className={btn} onClick={() => onEdit(transposeNotes(timeline, clip.id, -12, selected ? [selected.id] : undefined))} disabled={!notes.length} aria-label={t("octaveDown")}>−12</button>
          </>
        ) : null}
        {selected ? (
          <>
            <label className="ae-roll__vel">{t("velocity")}
              <input className={cx("input", "ae-input")} type="range" min={1} max={127} value={selected.velocity} aria-valuetext={String(selected.velocity)}
                onChange={(e) => onLive(updateNote(timeline, clip.id, selected.id, { velocity: Number(e.target.value) }))}
                onPointerUp={() => onCommit()} onKeyUp={() => onCommit()} />
            </label>
            <button type="button" className={btn} onClick={() => onEdit(removeNotes(timeline, clip.id, [selected.id]))}>{t("deleteNote")}</button>
          </>
        ) : <span className="ae-hint">{t("pianoRollHint")}</span>}
        <span className="ae-roll__zoom">
          <button type="button" className={btn} onClick={() => setBeatWidth((w) => Math.max(16, w / 1.5))} aria-label={t("zoomOut")}>−</button>
          <button type="button" className={btn} onClick={() => setBeatWidth((w) => Math.min(240, w * 1.5))} aria-label={t("zoomIn")}>+</button>
        </span>
      </div>
      <div className="ae-roll__scroll" ref={scroller}>
        <div className="ae-roll__inner" style={{ width: width + KEY_WIDTH, height }}>
          <div className="ae-roll__keys" style={{ width: KEY_WIDTH, height }}>
            {pitches.map((p, i) => (
              <button key={p} type="button" className="ae-roll__key" data-black={(!drums && isBlackKey(p)) || undefined} style={{ top: i * ROW, height: ROW }}
                onPointerDown={() => onAudition(p, 100)} aria-label={label(p)}>
                {drums || p % 12 === 0 || pitches.length < 30 ? label(p) : ""}
              </button>
            ))}
          </div>
          <div className="ae-roll__grid" style={{ left: KEY_WIDTH, width, height }} onPointerDown={gridDown}>
            {pitches.map((p, i) => <span key={p} className="ae-roll__row" data-black={(!drums && isBlackKey(p)) || undefined} data-c={(!drums && p % 12 === 0) || undefined} style={{ top: i * ROW, height: ROW }} />)}
            {Array.from({ length: beats + 1 }, (_, b) => <span key={b} className="ae-roll__line" data-bar={b % timeline.beats_per_bar === 0 || undefined} style={{ left: b * beatWidth }} />)}
            {notes.map((n) => {
              const row = rowOf(n.pitch);
              if (row < 0) return null;
              return (
                <div key={n.id} data-note data-note-id={n.id} className="ae-note" data-selected={n.id === selectedId || undefined} role="button" tabIndex={0}
                  aria-label={t("noteDescription", { name: label(n.pitch), start: (n.start_ms / 1000).toFixed(2), length: (n.duration_ms / 1000).toFixed(2), velocity: n.velocity })}
                  aria-pressed={n.id === selectedId}
                  style={{ left: px(n.start_ms), top: row * ROW + 1, width: Math.max(4, px(n.duration_ms)), height: ROW - 2, opacity: 0.45 + (n.velocity / 127) * 0.55 }}
                  onPointerDown={(e) => noteDown(e, n, "move")} onPointerMove={noteMove} onPointerUp={noteUp} onPointerCancel={noteUp} onKeyDown={(e) => noteKey(e, n)} onFocus={() => setSelectedId(n.id)}>
                  <span className="ae-note__edge" onPointerDown={(e) => noteDown(e, n, "resize")} onPointerMove={noteMove} onPointerUp={noteUp} onPointerCancel={noteUp} aria-hidden="true" />
                </div>
              );
            })}
            {playheadAt >= 0 && playheadAt <= clip.duration_ms ? <span className="ae-roll__playhead" style={{ left: px(playheadAt) }} aria-hidden="true" /> : null}
          </div>
        </div>
      </div>
      <p className="ae-visually-hidden" role="status">{t("notesCount", { n: notes.length })}</p>
    </section>
  );
}
