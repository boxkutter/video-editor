import { memo, useMemo } from "react";
import type { Peaks } from "../core/wav";
import { peaksWindow } from "../core/wav";
import { clipNotes } from "../core/midi";
import type { Clip } from "../core/timeline";

/** An audio clip's waveform: the part of its file the clip plays, drawn as one filled shape that stretches to fit. */
export const Waveform = memo(function Waveform({ peaks, clip, width }: { peaks: Peaks | null; clip: Clip; width: number }) {
  const path = useMemo(() => {
    if (!peaks) return "";
    const n = Math.max(2, Math.min(6000, Math.ceil(width / 2)));
    const from = clip.in_ms ?? 0;
    const values = peaksWindow(peaks, from, from + clip.duration_ms * (clip.speed ?? 1), n);
    const gain = Math.min(1, clip.volume ?? 1);
    let top = "";
    let bottom = "";
    for (let i = 0; i < n; i += 1) {
      const h = Math.max(0.6, Math.min(1, values[i]! * gain)) * 46;
      top += `${i === 0 ? "M" : "L"}${i},${(50 - h).toFixed(1)}`;
      bottom = `L${i},${(50 + h).toFixed(1)}` + bottom;
    }
    return `${top}${bottom}Z`;
  }, [peaks, clip.in_ms, clip.duration_ms, clip.speed, clip.volume, width]);
  if (!path) return null;
  const n = Math.max(2, Math.min(6000, Math.ceil(width / 2)));
  return (
    <svg className="ae-wave" viewBox={`0 0 ${n - 1} 100`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <path d={path} />
    </svg>
  );
});

/** A MIDI clip's notes as small bars, scaled to the pitches it uses. */
export const NoteBars = memo(function NoteBars({ clip, live }: { clip: Clip; live?: boolean }) {
  const notes = useMemo(() => clipNotes(clip), [clip]);
  if (!notes.length) return null;
  let low = 127;
  let high = 0;
  for (const n of notes) { low = Math.min(low, n.pitch); high = Math.max(high, n.pitch); }
  const span = Math.max(11, high - low + 1);
  const mid = (low + high) / 2;
  const rows = span + 2;
  return (
    <svg className="ae-notes" data-live={live || undefined} viewBox={`0 0 ${clip.duration_ms} ${rows}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
      {notes.map((n) => (
        <rect key={n.id} x={n.start_ms} y={rows - 1 - (n.pitch - (mid - span / 2)) - 1} width={Math.max(n.duration_ms, 12)} height={0.9} />
      ))}
    </svg>
  );
});
