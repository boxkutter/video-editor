/**
 * How the editor talks to the host application. The editor never knows where media or projects
 * live: the host supplies these functions. Only `mediaUrl` (and `uploadMedia`, to add sound) are
 * needed to edit; the rest are optional, and each missing one turns its feature off.
 */

import type { Asset, Timeline } from "./timeline";

/** A sound file the host already holds, offered by `pickMedia` or returned by an upload. */
export interface MediaRef {
  /** The host's own identifier: stored in the timeline and given back to `mediaUrl`. */
  ref: string;
  name?: string;
  kind: "audio";
  /** Known length in milliseconds, so the editor need not probe the file. */
  durationMs?: number;
  /** A URL to play this file directly, used instead of `mediaUrl` (for example a local object URL). */
  url?: string;
}

/** A file offered in the editor's own library tab (`listMedia`). */
export interface LibraryItem extends MediaRef {
  /** A heading the item is listed under (for example "Sound effects"). Items keep the order given. */
  group?: string;
  /** A line shown under the group's heading (taken from the group's first item). */
  groupNote?: string;
}

export interface Project {
  id?: string;
  title: string;
  timeline: Timeline;
}

export interface SaveResult {
  /** The host's version marker (for its own conflict checks). Opaque to the editor. */
  version?: string | number;
}

/** The finished files the editor can make. */
export type ExportFormat = "wav" | "midi";

export interface EditorAdapter {
  /** Store a sound file the person added or recorded; resolve with the host's reference to it. Throw to refuse; the message is shown. */
  uploadMedia?: (file: File, kind: "audio", onProgress: (fraction: number) => void) => Promise<MediaRef>;
  /** A URL the browser can fetch for an asset (it is decoded in memory, so Range requests are not needed). Same origin, or CORS-enabled. */
  mediaUrl: (asset: Pick<Asset, "ref" | "kind" | "name">) => string;
  /** List the host's media library, shown inside the editor (a Library tab). Takes precedence over `pickMedia`. */
  listMedia?: () => Promise<LibraryItem[]>;
  /** Choose from the host's own media library in the host's own window (used when there is no `listMedia`). */
  pickMedia?: () => Promise<MediaRef[]>;
  /** Save the project (called by autosave and Save). Throw to report a failure. */
  saveProject?: (project: Project) => Promise<SaveResult | void>;
  /**
   * Store a finished file (a WAV mix, or a .mid file of the MIDI tracks). Without this the person
   * can still download the file (`features.export.download`).
   */
  uploadExport?: (file: File, onProgress: (fraction: number) => void, project: Project, format: ExportFormat) => Promise<MediaRef | void>;
  /** Called after a successful export, with the stored file (when `uploadExport` returned one). */
  onExported?: (media: MediaRef | null, project: Project, format: ExportFormat) => void | Promise<void>;
  /** Called with every change to the project (after the editor's own state has updated). */
  onChange?: (project: Project) => void;
  /** Called with a problem the editor could not handle, for the host's own logging. */
  onError?: (error: Error) => void;
}
