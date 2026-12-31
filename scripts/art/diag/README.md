# Creature scan scripts (diagnostics)

Small text-mode tools for tracing a defect seen on a preview sheet back to its
genome and pixels. They are for investigation, not gates: the real gate is
`shared/src/creature-quality.ts` and `scripts/art/qa-creatures.ts`. Run them
from the **repo root** with the TS hooks (Node 24, ImageMagick 7 `magick` on PATH
because the parts atlas is decoded with it):

```sh
H="node --import ./scripts/art/ts-hooks.mjs"
$H scripts/art/diag/dump.ts 55              # wild creature randomGenome("wildweb:55"): genome, repairs, parts, ASCII sprite
$H scripts/art/diag/dump.ts 3 myseed        # same for randomGenome("myseed:3")
$H scripts/art/diag/slit.ts 2000            # "vertical black bar" scan over the first 2000 wild creatures
$H scripts/art/diag/diag.ts 100             # floating-feature island scan (prints nothing while all feature kinds are off)
$H scripts/art/diag/pick.ts plates          # genomes the new-parts sheet tries for one feature kind, kept/dropped by the gate
$H scripts/art/diag/dumpw.ts plates 1       # one of those as ASCII
```

| Script | What it does |
|---|---|
| `common.ts` | Shared: `atlas` (decoded parts atlas), `asciiSprite` (one char per pixel: `.` empty, `#` outline, `0-9A-J` the part slot index that drew it), `pick(kind)` (the new-parts sheet's genomes for a feature kind). |
| `dump.ts` | Print one wild creature. On the 100-random sheet (`preview-creatures.ts`), row r column c is index (r-1)*10 + (c-1). |
| `slit.ts` | Finds 1 px empty columns with creature on both sides running >= 4 rows (the head/body seam Mikey called a "vertical black bar"). Natural gaps between legs also match; `head|body` and `tail|body` pairs are the faults. ADR-0047 turned this into gate faults. |
| `diag.ts` | Joins solid 2x2 fill blocks into components and counts each feature's pixels in the main component vs another one (a visual island = floating). Flagged every bad tail tip on the old sheet, but also flags over-drawn side fins, so treat hits as "go look". |
| `pick.ts` / `dumpw.ts` | Trace a cell of the "new parts" sheet (one row per feature kind, five bodies, sizes 1,2,0,1,2) to its genome. `pick` is before the gate; the sheet shows only creatures that kept the feature, so the column matches when every row entry says `kept`. |

Slot indices in the ASCII come from `PART_SLOTS` / `FEATURE_SLOT_INDEX` in
`shared/src/creature-compose.ts`.
