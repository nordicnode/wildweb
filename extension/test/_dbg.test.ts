import { it } from "vitest";
import { WORLD_SEED, LANDMARKS } from "@wildweb/shared";
import { buildFeatures } from "../src/hub/atlas/features";
import { hamletLairs } from "../src/hub/atlas/places";
it("dbg", () => {
  const f = buildFeatures(WORLD_SEED);
  const L = LANDMARKS.find((l) => l.biome === "highlands")!;
  const s = (x:number,y:number)=>`(${Math.round(600+(x-L.x-0.5)*80)},${Math.round(470+(y-L.y-0.5)*80)})`;
  for (const n of ["Windtor","Eaglemoor","Cairnknoll","Windmoor","Old Frostpass"]) {
    const p = f.places.find((q) => q.name === n)!;
    console.log(n, "place", s(p.x,p.y), hamletLairs(p, f).map(l=>`${l.tier}${s(l.x,l.y)}`).join(" "));
  }
});
