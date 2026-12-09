import { createContext, useContext, type ReactNode } from "react";
import type { EditorAdapter } from "../core/adapter";
import type { EditorConfig } from "../core/config";
import type { Translate } from "../core/labels";

/** Extra class names a host can add to the parts of the editor, to fit its own styles. */
export type ClassNames = Partial<Record<"root" | "panel" | "heading" | "button" | "buttonSecondary" | "field" | "input" | "actions" | "alert" | "timeline" | "clip", string>>;

export interface EditorContextValue {
  config: EditorConfig;
  adapter: EditorAdapter;
  t: Translate;
  classNames: ClassNames;
}

const Context = createContext<EditorContextValue | null>(null);

export function EditorProvider({ value, children }: { value: EditorContextValue; children: ReactNode }) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useEditor(): EditorContextValue {
  const value = useContext(Context);
  if (!value) throw new Error("Editor parts must be used inside <AudioEditor>");
  return value;
}

/** Joins the editor's own class with any the host added for that part. */
export function useCx() {
  const { classNames } = useEditor();
  return (part: keyof ClassNames, own: string) => [own, classNames[part]].filter(Boolean).join(" ");
}

export function Icon({ d }: { d: string }) {
  return (
    <svg className="ae-icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={d} />
    </svg>
  );
}

export const ICONS = {
  toStart: "M6 5v14M18 6l-9 6 9 6z",
  back: "M11 6l-7 6 7 6zM20 6l-7 6 7 6z",
  forward: "M13 6l7 6-7 6zM4 6l7 6-7 6z",
  soundOn: "M4 9h4l5-4v14l-5-4H4zM16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12",
  soundOff: "M4 9h4l5-4v14l-5-4H4zM16 9l5 6M21 9l-5 6",
  undo: "M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3",
  redo: "M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3",
  metronome: "M9 3h6l3 18H6zM12 17L16 7M10 12h4",
  mic: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM6 11a6 6 0 0 0 12 0M12 17v4",
  keys: "M3 5h18v14H3zM8 5v14M13 5v14M18 5v14",
} as const;
