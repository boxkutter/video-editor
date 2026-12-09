/**
 * The editor's state with undo and redo. Pure, so it is unit-tested (tests/state.test.ts). A drag
 * or a slider produces many small changes: `live` shows each without touching the history, and
 * `commit` records the state from before the gesture as one undo step. A plain `edit` is one step.
 */

import type { Timeline } from "./timeline";

export interface EditorState {
  timeline: Timeline;
  past: Timeline[];
  future: Timeline[];
  selected: string | null;
  /** Bumped by every change to the timeline, so autosave knows there is something to save. */
  revision: number;
}

export type EditorAction =
  | { type: "edit"; timeline: Timeline; select?: string | null }
  | { type: "live"; timeline: Timeline }
  | { type: "commit"; before: Timeline }
  | { type: "select"; id: string | null }
  | { type: "undo" }
  | { type: "redo" };

export const HISTORY_LIMIT = 100;

export function initialState(timeline: Timeline): EditorState {
  return { timeline, past: [], future: [], selected: null, revision: 0 };
}

function stillThere(timeline: Timeline, id: string | null): string | null {
  if (!id) return null;
  return timeline.tracks.some((t) => t.clips.some((c) => c.id === id)) ? id : null;
}

export function reduce(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case "edit":
      if (action.timeline === state.timeline) return state;
      return {
        timeline: action.timeline,
        past: [...state.past, state.timeline].slice(-HISTORY_LIMIT),
        future: [],
        selected: action.select === undefined ? stillThere(action.timeline, state.selected) : action.select,
        revision: state.revision + 1,
      };
    case "live":
      return { ...state, timeline: action.timeline, selected: stillThere(action.timeline, state.selected), revision: state.revision + 1 };
    case "commit":
      if (action.before === state.timeline) return state;
      return { ...state, past: [...state.past, action.before].slice(-HISTORY_LIMIT), future: [] };
    case "select":
      return { ...state, selected: action.id };
    case "undo": {
      const previous = state.past[state.past.length - 1];
      if (!previous) return state;
      return { timeline: previous, past: state.past.slice(0, -1), future: [state.timeline, ...state.future], selected: stillThere(previous, state.selected), revision: state.revision + 1 };
    }
    case "redo": {
      const next = state.future[0];
      if (!next) return state;
      return { timeline: next, past: [...state.past, state.timeline], future: state.future.slice(1), selected: stillThere(next, state.selected), revision: state.revision + 1 };
    }
  }
}
