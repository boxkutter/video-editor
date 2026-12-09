import { useEffect, useMemo, useRef, useState } from "react";
import { KEYBOARD_KEYS } from "../core/capture";
import { isBlackKey, noteName } from "../core/midi";
import { useCx, useEditor } from "./context";

interface Props {
  pressed: ReadonlySet<number>;
  onKey: (pitch: number, on: boolean) => void;
  /** Whether the computer's keys play notes (a row of letters is a piano). */
  computerKeys: boolean;
}

/** An on-screen piano. Click or touch to play; the computer keyboard plays it too (A W S E D F T G Y H U J K), Z and X change the octave. */
export function Keyboard({ pressed, onKey, computerKeys }: Props) {
  const { t } = useEditor();
  const cx = useCx();
  const [octave, setOctave] = useState(4);
  const base = (octave + 1) * 12;
  const held = useRef(new Set<string>());
  const pointer = useRef(new Map<number, number>());

  useEffect(() => {
    if (!computerKeys) return;
    const down = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || target?.closest("input, textarea, select, [contenteditable]")) return;
      const k = e.key.toLowerCase();
      if (k === "z") { setOctave((o) => Math.max(0, o - 1)); return; }
      if (k === "x") { setOctave((o) => Math.min(8, o + 1)); return; }
      const offset = KEYBOARD_KEYS[k];
      if (offset === undefined || e.repeat || held.current.has(k)) return;
      held.current.add(k);
      onKey(Math.min(127, base + offset), true);
    };
    const up = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      const offset = KEYBOARD_KEYS[k];
      if (offset === undefined || !held.current.delete(k)) return;
      onKey(Math.min(127, base + offset), false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [computerKeys, base, onKey]);

  // two octaves and a note
  const keys = useMemo(() => Array.from({ length: 25 }, (_, i) => base + i).filter((p) => p <= 127), [base]);
  const whites = keys.filter((p) => !isBlackKey(p));
  const slot = 100 / whites.length;
  const left = (pitch: number) => {
    const before = keys.filter((p) => p < pitch && !isBlackKey(p)).length;
    return isBlackKey(pitch) ? before * slot - slot * 0.3 : before * slot;
  };
  const btn = cx("buttonSecondary", "ae-button ae-button--secondary");

  return (
    <div className="ae-keyboard" role="group" aria-label={t("keyboard")}>
      <div className="ae-keyboard__bar">
        <button type="button" className={btn} onClick={() => setOctave((o) => Math.max(0, o - 1))} aria-label={t("octaveDown")}>−</button>
        <span className="ae-keyboard__octave">{t("octave", { n: octave })}</span>
        <button type="button" className={btn} onClick={() => setOctave((o) => Math.min(8, o + 1))} aria-label={t("octaveUp")}>+</button>
        {computerKeys ? <span className="ae-hint">{t("keyboardHint")}</span> : null}
      </div>
      <div className="ae-keyboard__keys">
        {[...whites, ...keys.filter(isBlackKey)].map((pitch) => {
          const black = isBlackKey(pitch);
          return (
            <button
              key={pitch}
              type="button"
              className="ae-key"
              data-black={black || undefined}
              data-down={pressed.has(pitch) || undefined}
              style={{ left: `${left(pitch)}%`, width: `${black ? slot * 0.6 : slot}%` }}
              aria-label={noteName(pitch)}
              aria-pressed={pressed.has(pitch)}
              onPointerDown={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); pointer.current.set(e.pointerId, pitch); onKey(pitch, true); }}
              onPointerUp={(e) => { if (pointer.current.delete(e.pointerId)) onKey(pitch, false); }}
              onPointerCancel={(e) => { if (pointer.current.delete(e.pointerId)) onKey(pitch, false); }}
              onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && !e.repeat) { e.preventDefault(); onKey(pitch, true); } }}
              onKeyUp={(e) => { if (e.key === "Enter" || e.key === " ") onKey(pitch, false); }}
            >
              {!black && pitch % 12 === 0 ? <span className="ae-key__label" aria-hidden="true">{noteName(pitch)}</span> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}
