// Label placement for the atlas (ADR-0044), in screen pixels. Labels are
// placed greedily by priority: each tries a few spots around its anchor and
// is left out when none is free, the way Google Maps declutters. Pure, so it
// is unit tested; the page rasterises the text with the bundled pixel font.

export type Box = readonly [number, number, number, number]; // x, y, w, h
export type LabelKind =
  "biome" | "biomeSub" | "sea" | "city" | "village" | "den" | "wild" | "pin" | "count";

export interface LabelReq {
  id: string;
  text: string;
  /** Second line (a landmark's domain). */
  sub?: string;
  kind: LabelKind;
  /** Anchor in screen px. */
  x: number;
  y: number;
  prio: number;
  /** Screen box of the icon the label belongs to: labels keep off it. */
  icon?: Box;
  /** Centred on the anchor, never moved or dropped (biome titles, the pin). */
  fixed?: boolean;
  /** Try centred under the icon first (Close-view names under lairs). */
  below?: boolean;
}

export interface Placement {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const overlaps = (a: Box, b: Box): boolean =>
  a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];

/**
 * Places labels without overlaps. `measure` gives each label's box size.
 * `blocked` are screen areas to keep clear (UI panels). Higher prio first.
 */
export function placeLabels(
  reqs: readonly LabelReq[],
  measure: (r: LabelReq) => { w: number; h: number },
  view: { w: number; h: number },
  blocked: readonly Box[] = [],
): Placement[] {
  const boxes: Box[] = [...blocked, ...reqs.flatMap((r) => (r.icon ? [r.icon] : []))];
  const out: Placement[] = [];
  const sorted = [...reqs].sort((a, b) => b.prio - a.prio || (a.id < b.id ? -1 : 1));
  for (const r of sorted) {
    const { w, h } = measure(r);
    const ic: Box = r.icon ?? [r.x, r.y, 0, 0];
    const cands: [number, number][] = r.fixed
      ? [[r.x - w / 2, r.y - h / 2]]
      : r.below
        ? [
            [r.x - w / 2, ic[1] + ic[3] + 2],
            [ic[0] + ic[2] + 2, ic[1] + ic[3] - h],
            [ic[0] - w - 2, ic[1] + ic[3] - h],
            [r.x - w / 2, ic[1] - h - 2],
          ]
        : [
            [ic[0] + ic[2] + 2, r.y - h / 2],
            [ic[0] - w - 2, r.y - h / 2],
            [r.x - w / 2, ic[1] + ic[3] + 2],
            [r.x - w / 2, ic[1] - h - 2],
            [ic[0] + ic[2] + 2, ic[1] - h + 4],
            [ic[0] - w - 2, ic[1] - h + 4],
          ];
    for (const [cx, cy] of cands) {
      const b: Box = [Math.round(cx), Math.round(cy), w, h];
      const inView = b[0] >= 2 && b[1] >= 2 && b[0] + w <= view.w - 2 && b[1] + h <= view.h - 2;
      if (!r.fixed && (!inView || boxes.some((o) => overlaps(b, o)))) continue;
      if (r.fixed && out.some((p) => overlaps(b, [p.x, p.y, p.w, p.h]))) break;
      out.push({ id: r.id, x: b[0], y: b[1], w, h });
      boxes.push([b[0] - 3, b[1] - 2, w + 6, h + 4]);
      break;
    }
  }
  return out;
}
