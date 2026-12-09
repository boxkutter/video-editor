import type { DragEvent } from "react";
import type { MediaRef } from "../core/adapter";

/** What is dragged from the media panel onto the timeline: a project asset or a library file. */
export type DragPayload = { asset: string } | { media: MediaRef };

export const DRAG_TYPE = "application/x-boxkutter-audio";

export function setDrag(event: DragEvent, payload: DragPayload, label: string) {
  event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(payload));
  event.dataTransfer.setData("text/plain", label);
  event.dataTransfer.effectAllowed = "copy";
}

export function isMediaDrag(event: DragEvent): boolean {
  return Array.from(event.dataTransfer.types).includes(DRAG_TYPE);
}

export function readDrag(event: DragEvent): DragPayload | null {
  try {
    const raw = JSON.parse(event.dataTransfer.getData(DRAG_TYPE)) as DragPayload;
    if ("asset" in raw && typeof raw.asset === "string") return { asset: raw.asset };
    if ("media" in raw && raw.media && typeof raw.media.ref === "string" && raw.media.kind === "audio") return { media: raw.media };
  } catch {
    /* not ours */
  }
  return null;
}
