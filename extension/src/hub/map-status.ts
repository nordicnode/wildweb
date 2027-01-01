// Status line under the map legend (ADR-0250): says what the current zoom
// shows and what to do next, instead of asking a player already up close to
// zoom in.
import type { LodName } from "./atlas/lod";

export interface MapStatusInput {
  /** Dens held on the whole map. */
  held: number;
  detail: LodName;
  /** Dens drawn in the current Close view. */
  densInView: number;
}

export function mapStatusText({ held, detail, densInView }: MapStatusInput): string {
  const heldLine =
    held === 0 ? "No dens claimed yet." : `${held} ${held === 1 ? "den" : "dens"} held.`;
  if (detail === "close") {
    if (densInView > 0) {
      return held === 0
        ? "No dens claimed yet. Click a den to scout it for your tribe."
        : `${heldLine} Click a den to open it.`;
    }
    return held === 0
      ? "No dens claimed yet. Pan to find a den to scout for your tribe."
      : `${heldLine} No dens in view — pan to find one.`;
  }
  if (held === 0) return "No dens claimed yet. Zoom in to explore.";
  return `${heldLine} Zoom in to see each den.`;
}
