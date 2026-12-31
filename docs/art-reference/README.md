# Art reference images

Small, compressed reference images for the graphics agent (see
[docs/GRAPHICS-AGENT-BRIEF.md](../GRAPHICS-AGENT-BRIEF.md), "Owner taste and feedback log").
They show what the owner, Mikey, approved and what he rejected on 2026-12-30.
They are **references, not targets to copy pixel for pixel**, and never ship in the extension.

## Good (approved, match this)

| File | What it shows |
|---|---|
| `good-base-creatures-100-random.png` | 100 random wild creatures from the cut base parts (ADR-0047 coherence work). Mikey likes the base sprites: this is the art style every other drawn thing must match. Rows/columns map to `randomGenome("wildweb:N")`, N = (row-1)*10 + (col-1). The same grid today is `procedural-preview.png` from `scripts/art/preview-creatures.ts` (snapshot taken during ADR-0047, so later variety work changes individual cells). |
| `good-map-world.png` | Hub map, World view, real built extension (ADR-0044). Approved. |
| `good-map-region.png` | Hub map, Region view, real built extension. Approved. |

## Bad (owner complaints; never ship anything like these)

| File | The problem |
|---|---|
| `bad-feature-kinds-horns-ears-antlers-seams.png` | Code-drawn feature kinds (ADR-0045): skewer-like unicorn horns, slab long ears, "goggle" round ears, floating antlers, tail tips floating on thin tails, and the **vertical black bar** (a 1 px empty seam between head and body, or tail and body). |
| `bad-sabre-fangs-whiskers-barbels.png` | Sabre fangs drawn as red blobs / white blocks, whiskers floating off the face, barbels unreadable. |
| `bad-titanborn-crown-floating.png` | The Titanborn variant's crown floats above the head instead of sitting on it (ADR-0048 fixes). |
| `bad-mixed-animal-bug-legs-flat-cap.png` | Non-animal mix: frog/bug-like splayed legs on a furry body, a grey socket where parts meet, and cat ears cut into a flat "cap" on the head (`randomGenome("wildweb:55")` before ADR-0047). |
| `bad-closeview-jungle-trees-roads-logs.png` | Close (Den) view of the jungle: blob trees, flat roads, clip-art logs. Mikey: close-view buildings and graphics "look terrible" (also the earlier stilt huts and palace). ADR-0049 is the rework. |
| `old-panel-intro-art-overflow.png` | Screenshot Mikey sent of an earlier build's side-panel intro: the biome art spilled past the card. Fixed on main (compare `pnpm shots`), kept as a thing to check; the panel is still in the light theme awaiting the dark art pass. |
