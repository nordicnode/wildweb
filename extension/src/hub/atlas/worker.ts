// Atlas paint worker (ADR-0044). Bundled with the extension (no eval, no blob
// URL), so it runs under the MV3 CSP. It owns the seed-derived features and
// the latest territory/fog fields, and paints one chunk or one lair per
// request. Results are transferred as ImageBitmaps when OffscreenCanvas is
// available, otherwise as raw pixels.
import type { InfluenceGrid } from "./datasource";
import { type AtlasFeatures, buildFeatures } from "./features";
import { buildWalkGraph, type WalkGraph, walkGraphKey } from "./folk/walkgraph";
import { composeLair } from "./lairs/kit";
import { composeLandmark } from "./lairs/landmarks";
import { type FogField, paintFog, paintRoads, paintTerrain, paintTerritory } from "./paint";
import type { FromWorker, ToWorker } from "./protocol";

let features: AtlasFeatures | null = null;
let territory: InfluenceGrid | null = null;
let fog: FogField | null = null;
/** Route networks built this session, least recently used first out (people.md 3.1: 48). */
const walkGraphs = new Map<string, WalkGraph>();
const WALKGRAPH_CACHE = 48;

const scope = self as unknown as {
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<ToWorker>) => void) | null;
};

async function send(
  id: number,
  w: number,
  h: number,
  data: Uint8ClampedArray,
  ms: number,
  extra: Partial<FromWorker & { type: "image" }> = {},
  wantBlob = false,
): Promise<void> {
  let empty = true;
  for (let i = 3; i < data.length; i += 4)
    if (data[i]) {
      empty = false;
      break;
    }
  if (empty) {
    scope.postMessage({ type: "image", id, bitmap: null, pixels: null, w, h, ms, ...extra });
    return;
  }
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.putImageData(new ImageData(new Uint8ClampedArray(data), w, h), 0, 0);
      const blob = wantBlob
        ? await canvas.convertToBlob({ type: "image/png" }).catch(() => null)
        : null;
      const bitmap = canvas.transferToImageBitmap();
      scope.postMessage({ type: "image", id, bitmap, pixels: null, blob, w, h, ms, ...extra }, [
        bitmap,
      ]);
      return;
    }
  }
  const copy = new Uint8ClampedArray(data);
  scope.postMessage({ type: "image", id, bitmap: null, pixels: copy, w, h, ms, ...extra }, [
    copy.buffer,
  ]);
}

scope.onmessage = (event) => {
  const msg = event.data;
  try {
    if (msg.type === "init") {
      const t0 = performance.now();
      features = msg.features ?? buildFeatures(msg.seed);
      if (!msg.features)
        scope.postMessage({ type: "features", features, ms: performance.now() - t0 });
      return;
    }
    if (msg.type === "territory") {
      territory = msg.grid;
      return;
    }
    if (msg.type === "fog") {
      fog = msg.field;
      return;
    }
    if (msg.type === "walkgraph") {
      if (!features) throw new Error("atlas worker is not initialised");
      const t0 = performance.now();
      const key = walkGraphKey(msg.cell, msg.dens, msg.layout);
      let graph = walkGraphs.get(key);
      if (graph) {
        walkGraphs.delete(key);
        walkGraphs.set(key, graph);
      } else {
        graph = buildWalkGraph(features, msg.cell, msg.dens, { layout: msg.layout });
        walkGraphs.set(key, graph);
        if (walkGraphs.size > WALKGRAPH_CACHE) {
          const oldest = walkGraphs.keys().next().value;
          if (oldest !== undefined) walkGraphs.delete(oldest);
        }
      }
      scope.postMessage({ type: "walkgraph", id: msg.id, graph, ms: performance.now() - t0 });
      return;
    }
    if (msg.type === "lair") {
      const t0 = performance.now();
      const art = msg.landmark
        ? composeLandmark(msg.key, msg.biome, msg.tribe)
        : composeLair(msg.key, msg.biome, msg.tier, msg.tribe, msg.unclaimed === true);
      void send(msg.id, art.w, art.h, art.data, performance.now() - t0, {
        anchorX: art.anchorX,
        anchorY: art.anchorY,
        body: art.body,
        ...(art.door ? { door: art.door } : {}),
      });
      return;
    }
    if (msg.type === "paint") {
      if (!features) throw new Error("atlas worker is not initialised");
      const t0 = performance.now();
      let buf: { w: number; h: number; data: Uint8ClampedArray };
      if (msg.layer === "terrain") buf = paintTerrain(features, msg.lod, msg.cx, msg.cy, msg.dens);
      else if (msg.layer === "roads") buf = paintRoads(features, msg.lod, msg.cx, msg.cy, msg.dens);
      else if (msg.layer === "territory") {
        if (!territory) throw new Error("no territory yet");
        buf = paintTerritory(territory, msg.lod, msg.cx, msg.cy);
      } else {
        if (!fog) throw new Error("no fog yet");
        buf = paintFog(fog, msg.lod, msg.cx, msg.cy);
      }
      void send(msg.id, buf.w, buf.h, buf.data, performance.now() - t0, {}, msg.blob);
    }
  } catch (error) {
    const id = "id" in msg ? msg.id : -1;
    scope.postMessage({
      type: "error",
      id,
      message: error instanceof Error ? error.message : String(error),
    });
  }
};
