# Wildweb art guide

Wildweb's look is **cosy 16-bit pixel art**: SNES-era creature-collector sprites with
chunky pixels, a dark outline, warm saturated colours and soft biome palettes. The
reference concepts Mikey chose are a row of six isometric biome dioramas, each with
its native creature, on a deep navy background.

All art ships inside the extension (`extension/public/art/`, copied to `dist/art/` by
Vite). Nothing is fetched at runtime (ADR-0008, ADR-0029).

## Asset set

| Kind     | Path                                  | Native size | Palette             | Background  |
| -------- | ------------------------------------- | ----------- | ------------------- | ----------- |
| Creature | `art/creatures/<speciesId>.png`       | 48 × 48     | ≤ 24 colours        | transparent |
| Tribe    | `art/tribes/<tribeId>.png`            | 32 × 32     | ≤ 16 colours        | transparent |
| Biome    | `art/biomes/<biomeId>.png`            | 192 × 64    | ≤ 32 colours        | opaque 3:1  |
| World icon | `art/world/<phase-id or icon>.png`  | 16 × 16     | small fixed palette | transparent |
| Type     | `art/types/<typeId>.png`              | 16 × 16     | ≤ 8 colours         | transparent |
| Material | `art/materials/<materialId>.png`      | 16 × 16     | four-tone ramps     | transparent |

Ids are exactly the ids in `shared/` (`SPECIES_IDS`, `BIOMES`, `TRIBE_IDS`, and for types
`TYPE_IDS` plus `plain` and `blight`, ADR-0035).
`extension/src/art.ts` is the typed manifest (`CREATURE_ART`, `BIOME_ART`,
`TRIBE_ART`, `TYPE_ART`, `ART_SIZES`, `pixelArt()`); because each map is a
`Record<Id, string>`, adding an id to `shared/` without art fails `pnpm typecheck`,
and `extension/test/art.test.ts` fails if a file is missing, the wrong size, not a
PNG, unreferenced, or if `art/` grows past **600 KB** (it is about 92 KB today).

### Palette anchors

Each asset has its own quantised palette, but keep new art near these anchors so the
set stays coherent:

- Outline / shadow: near-black navy `#1a1626`, panel backdrop navy `#1a2238`
- Tribes: Mossborn `#3fa35c`, Emberclaw `#e0552b`, Tidewalkers `#2f8fd8` (from `TRIBES`)
- Swamp murky greens and teal mist; Bazaar amber, terracotta and striped awnings;
  Caverns slate grey with cyan `#4fe3ff` crystal glow; Reef turquoise with coral pinks;
  Jungle deep leaf greens and bark browns; Highlands sage grass, grey crag, pale sky.

## Display rules

- Always `image-rendering: pixelated` (the `.pixel-art` class does this).
- Sprites and emblems are shown at integer multiples only: emblems 1× (32 px) beside
  text, creature card 2× (96 px), hatch reveal 3× (144 px). `pixelArt(src, kind, scale)`
  rounds the scale to an integer.
- The biome banner is the header of the site card and stretches to the card width
  (`object-fit: cover`, 3:1).
- Art is decorative: it always sits next to text naming the thing, so images get
  `alt=""` and `aria-hidden="true"`.
- Use transparency rather than baked backgrounds so sprites work in light and dark mode.

## Regenerating or adding art

1. **Generate a high-res source** with Hark's image tool (or any in-house generator):
   - Creatures and emblems: square framing, one subject filling most of the frame, on a
     solid flat `#00FF00` chroma background keyed to transparency. For a *green*
     subject (e.g. the Mossborn emblem) use a magenta `#FF00FF` background and key it
     out with a corner flood-fill instead, or the keyer eats the subject.
   - Biomes: wide 3:1 side-view landscape, edge to edge, no creatures or text.
   - Always say: "cosy 16-bit pixel art, chunky clean pixels, bold dark outline, limited
     palette, SNES-era style", plus "no text, no watermark, no frame, no ground/shadow".
     Pass the concept image as a style reference where the tool allows. Ask for *simple,
     large shapes* for anything shown at 32 px.
   - Prompts used for v1 are listed below.
2. **Name the sources** `creature-<speciesId>.png`, `biome-<biomeId>.png`,
   `tribe-<tribeId>.png`, `type-<typeId>.png` in one folder (sources are not committed; they are large).
3. **Run the pipeline** (ImageMagick 7):

   ```sh
   scripts/art/build-art.sh <source-dir>
   ```

   For sprites/emblems it thresholds alpha, removes any green fringe, trims to content,
   pads to a square, box-downscales to 48/32 px, re-thresholds alpha to 1-bit and
   quantises to 24/16 colours with no dither. Biomes are centre-cropped to 3:1,
   box-downscaled to 192 × 64 and quantised to 32 colours.
4. **Look at every result** at 1× and 4× on a dark and a light background. Regenerate any
   source that reads as mush at native size (busy textures and thin details are the
   usual culprits), has a frame or ground baked in, or drifts off-style.
5. Add the id to `extension/src/art.ts`, then `pnpm test`.

### v1 prompts (abridged)

- Creature: "Cosy 16-bit pixel art game sprite of a single *<Name>*: *<description>*,
  *<pose>*, three-quarter view, chunky clean pixels, bold dark outline, limited palette,
  SNES-era creature-collector style. Square framing, creature centred and filling most
  of the frame, on a solid flat pure chroma green #00FF00 background. No ground, no
  scenery, no shadow, no frame, no text, no watermark."
  Descriptions: Bognewt — chubby green swamp newt, pale yellow belly, curled tail;
  Gilded Magpie — black-and-white magpie with gold-trimmed feathers; Glowmoth — fuzzy
  round cave moth with glowing cyan wings; Reef Puffer — round coral-pink pufferfish,
  cream belly, small spikes; Canopy Howler — small orange howler monkey, dark face mask,
  mid-howl; Highland Ibex — sturdy brown mountain goat with large curved horns.
- Biome: "Cosy 16-bit pixel art wide landscape banner of a *<BIOME>* biome: *<scene>*.
  Side-view game backdrop … Wide 3:1 composition, edge to edge scenery, no creatures,
  no text, no UI, no watermark."
- Tribe: "Simple bold 16-bit pixel art tribe emblem: a heraldic shield in *<colour>*
  with a *<motif>* (Mossborn sprouting leaf pair, Emberclaw flame with three claw
  marks, Tidewalkers curling wave), bold dark outline … no letters, no text."

- Type icon (16 px, ADR-0035): "A single game type icon: *<symbol>*, very simple bold large
  shape, readable at 16x16 pixels. Cosy 16-bit pixel art, chunky clean pixels, bold dark
  navy outline, limited palette (3-4 colours) … on a solid flat pure chroma green #00FF00
  background. No text …". Symbols: Mire dripping mud blob with a toxic bubble; Storm
  yellow lightning bolt; Gilt gold coin with a star; Ember orange flame; Crystal cyan gem
  shard; Circuit grey microchip with a violet core; Tide blue droplet; Mind pink third eye;
  Verdant green leaf (magenta background, corner flood-fill keyed); Feral three claw
  marks; Gale pale feather; Frost six-armed snowflake; Plain beige token; Blight jagged
  purple-black blot. Chips sit on the type's colour, so the icons are shown at 1× next to
  the type name.

## Logo (ADR-0081)

The logo is **drawn in code** by `scripts/art/logo.ts` from hand-placed pixel grids, in
the creature sprites' style (four-tone ramps lit from the top left, dark tinted outline):

- **Emblem: the Sprout.** A small forest critter with two leaf ears and a seedling tuft,
  so its silhouette is a W. Otter-brown fur (no tribe colour, so no tribe owns the
  brand), cream muzzle, leaf greens. Two drawings, never a downscale: `EMBLEM_16`
  (toolbar) and `EMBLEM_32` (everything larger). Edit the grids directly: one
  character is one pixel, `EMBLEM_PALETTE` maps characters to colours.
- **Wordmark.** `WILDWEB` in a custom pixel font: 12 px caps, 3 px stems, chiselled stem
  tops, the panel gold ramp (`--accent-lo` → `#fff3c4`) shaded by row, a 1 px `#1a1626`
  outline and a 2 px `#060b19` drop. The I grows the same two-leaf seedling as the emblem.
- **Lockup.** Emblem 32 + 3 px + wordmark, 114 × 32: `art/logo/lockup.png` (`LOGO_ART`).
- **Sizes.** `icon-16` = emblem 16; `icon-32` = emblem 32; `icon-48` = emblem 16 × 3;
  `icon-128` = emblem 32 × 3 with the store's 16 px margin; `docs/logo/store-300.png` =
  emblem 32 × 9. README banner `docs/logo/banner.png` is 276 × 116 art × 3 (lockup,
  tagline in a 3 × 5 caption font, the six founders on one pixel grid). `docs/logo/*.svg`
  are the same pixels as rects.
- **Display.** Integer scales only, `image-rendering: pixelated`: 1x in the side panel
  and Hub headers and the About section, 2x on the welcome step. Never place the logo
  at a different pixel scale from art beside it in one image (no mixels). The heading
  keeps "Wildweb" as hidden text for screen readers.

Re-run after editing: `node scripts/art/logo.ts`. `extension/test/logo.test.ts` fails if
the committed PNGs and the grids drift apart.

## Material icons

The 16 × 16 forage material icons (ADR-0068) are drawn in code by
`scripts/art/material-icons.ts` for every id in `data/materials.json`: four-tone ramps lit
from the top left and a 1 px outline tinted from the colour it touches. Re-run after
editing: `node scripts/art/material-icons.ts`. Lookup: `MATERIAL_ART` / `materialArt(id)`
in `extension/src/art.ts`.

## World icons (phases and weather)

The 16 × 16 phase and weather icons (ADR-0034) are **drawn in code**, not generated:
`scripts/art/world-icons.ts` paints each from a few shapes using the palette anchors
above, adds the shared `#1a1626` outline and writes RGBA PNGs with no dependencies:

```sh
node scripts/art/world-icons.ts
```

`PHASE_ART` and `WEATHER_ART` in `extension/src/art.ts` are keyed by `PHASE_IDS` and
`WEATHER_ICONS` from `shared/`, so a weather in `data/world.json` naming a new icon fails
the schema test until the icon is drawn. They are shown at 2× (32 px) beside text.

## Battle status icons (ADR-0065)

The 21 battle status icons are 16 × 16 like the type icons and are **drawn in code** at
runtime by `extension/src/status-icons.ts` (four-tone ramps, auto top-left light, shared
`#1a1626` outline). `STATUS_ICONS` is keyed by `STATUS_IDS` from `shared/`; draw one with
`iconCanvas` from `extension/src/pixel-icons.ts`. Preview every icon at 1x and 4x with:

```sh
node --import ./scripts/art/ts-hooks.mjs scripts/art/preview-status-icons.ts out.png
```

## Held item icons (ADR-0070)

The 31 held item icons (one per id in `data/items.json`) are 16 × 16 and **drawn in code**
at runtime by `extension/src/item-icons.ts`, in the material-icon style: masks with
four-tone ramps lit from the top left and a 1 px outline tinted from the colour it touches.
The twelve type totems share one carved post in the type's colours, crowned with the type's
emblem. `ITEM_ICONS` / `itemIcon(id)` return `PixelIcon` grids for `iconCanvas`. Preview:

```sh
node --import ./scripts/art/ts-hooks.mjs scripts/art/preview-item-icons.ts out.png
```

## Procedural creatures (ADR-0033)

Beyond the hand-made founders, creatures can carry a **genome** that is drawn by
snapping parts from 50 base creatures together at runtime.

### Pose and part skeleton (48 × 48)

Every base is a side view **facing right** with a slight three-quarter turn,
standing on the ground line (bottom of the feet on row 45). Canonical anchors
(`SKELETON_ANCHORS` in `shared/src/creature-skeleton.ts`):

| Anchor     | x, y   | Joins                    |
| ---------- | ------ | ------------------------ |
| neck       | 33, 20 | head → body              |
| tail root  | 12, 26 | tail → body              |
| front hip  | 30, 36 | front limbs → body       |
| back hip   | 17, 36 | back limbs → body        |
| dorsal     | 22, 16 | wings / fins / spines → body |
| crest      | 37, 9  | ears / horns / frill → head |
| eye        | 39, 14 | procedural eye → head    |

Slots, back to front: `wings`, `tail`, `backLimbs`, `body`, `frontLimbs`, `head`,
`crest`, then eyes. Each part stores its **anchor** (centre of the seam where it
met its parent on its own base); each parent stores its **sockets**. A part is
placed with its anchor on the target socket. The measured sockets of a base win;
the table above is the fallback for a body that lacks a slot.

### Adding or changing a base

1. Generate the source with the creature prompt above plus: "Same pose, framing and
   pixel style as the reference sprite: strict side view facing RIGHT (head on the
   right side, tail on the left side) … Clearly separated readable body parts:
   distinct head, torso, front legs, back legs and tail, each with a bold dark
   outline." Pass `style-ref-ibex-right.png` (the ibex sprite flopped, on green,
   768 px square) as the reference image so the output stays square and on-pose.
   Green subjects go on magenta.
2. Key, trim and downscale like a creature sprite (the `sprite()` step of
   `build-art.sh`) and save the 48 px result as `scripts/art/creature-bases/<id>.png`.
3. Add its slicing guide to `data/creature-bases.json`: rects `[x0, y0, x1, y1)` for
   `head`, optional `crest`, `wings`, `tail`, `front`, `back`, a `legsY` row (pixels
   below it are limbs, split at `split` into front/back), the `eye` point, kinds for
   crest and wings, and three name syllables.
4. `node scripts/art/build-creature-parts.ts` (set `PARTS_DEBUG_DIR=<dir>` for a
   colour-coded slicing overlay per base) rewrites the atlas and
   `data/creature-parts.json`.
5. `node --import ./scripts/art/ts-hooks.mjs scripts/art/preview-creatures.ts <dir>`
   writes `procedural-preview.png` (10 × 10 wild creatures), `procedural-breeding.png`,
   `procedural-founders.png`, `procedural-variants.png` and `procedural-debug.png`, then
   rebuild the fit table and run the QA script (below). Look at every sheet; a founder should look like its
   base.

### Fit, ground line and quality gate (ADR-0039)

- **Ground line.** Every composed creature is fitted bottom-centre so its lowest
  opaque pixel sits on row 45 (`GROUND_ROW`), whatever parts it has.
- **Fit boxes.** Normal creatures fit 40 × 38 px (`NORMAL_FIT`), Giant 46 × 45
  (`GIANT_FIT`). The size gene scales 0.76–0.93 inside the box; the Giant variant
  is 1.35× and Tiny 0.6×, nearest-neighbour.
- **Fit table.** `node --import ./scripts/art/ts-hooks.mjs scripts/art/build-creature-fit.ts`
  renders every body with every allowed part per slot over nine body shapes and
  writes the combinations that fail the quality gate to `data/creature-fit.json`;
  `checkSlot` refuses them. Since ADR-0042 it also tries Chimera donors (parts the
  kind table refuses), so a Chimera part stays attached. Run it after
  `build-creature-parts.ts`, and after any composer or gate change.
- **Quality gate.** `resolveGenome` (`shared/src/creature-quality.ts`) repairs any
  genome that renders with a fault (island, detached, feet, overlap, margin, shape,
  head, shell-head, crescent, crest, neck, tail-low, and since ADR-0047 seam,
  family, split, head-size, tail-size, small, missing, and since ADR-0048 mark)
  before it is shown.
- **QA.** `node --import ./scripts/art/ts-hooks.mjs scripts/art/qa-creatures.ts [10000] [2000]`
  must report 0 faults after the gate and 0 creatures off the ground line; watch the
  repair rate (about 8% since ADR-0048), founder fallbacks and near-duplicates
  (about 0.6% of 2,000, 1.1% of 4,000). Needs ImageMagick 7.
- **Previews.** `preview-creatures.ts` also writes `procedural-variants.png` (a plain
  reference row, then each of the 20 variants, labelled) and `procedural-debug.png`
  (part boxes, anchors and ground line for 16 creatures). Look at the preview,
  breeding, variants and debug sheets after any change.

### Creature polish rules (ADR-0042)

What the composer does so a creature reads clearly at 48 px:

- **Finishing pass on the 48 px sprite** (`finishSprite`, after scaling). Marks
  that must keep a fixed pixel weight are drawn here, not on the work canvas
  (where scaling thinned them):
  - *Stalks.* Hair-thin crest, tail and appendage stalks are widened to 2 px
    (`thickenStalks`): a one-pixel line gains an outline beside it, a one-pixel
    fill between two outlines gains a second fill column. Decided on the
    silhouette only, so a variant never changes the outline.
  - *Chimera.* Two animals fused down the middle: the back half of the coat and
    the foreign part wear a second coat (`palette.alt`, `chimeraRamp`: the main
    ramp turned 150°, at least moderate chroma, a lightness step), with a dashed
    outline seam down the split.
  - *Charged.* Two lightning-bolt glyphs (2 px thick, bright core, dark rim) on
    the flank.
  - *Nocturnal.* Deep indigo coat, glowing eyes and a row of 2 × 2 glowing
    spots along the back (`moonspots`).
  - *Spectral.* A glowing cyan outline and inner rim, a pale translucent fill
    that fades towards the ground (`ghost`).
  Melanistic (near-black, accent kept), Abyssal (deep teal with cyan specks),
  Nocturnal and Spectral must stay distinct from each other; the polish tests
  check their colour distance on the same creatures.
- **Shape rules.**
  - Flat, legged bodies (height < 0.65 × width) never get thinner (girth ≥ 0);
    flat bugs never get longer legs (no "table").
  - Squat, wide legs (width ≥ 1.5 × height: perching talons, stubby paws) never
    stretch; a long-legs gene deepens the body instead.
  - A foreign tail that reaches the bottom three rows among the feet is a
    `tail-low` fault (it reads as a strange leg).
  - Narrow beetle horns (`WIRY_CRESTS`: brass-beetle, bark-rhino-beetle,
    ember-drake) are donated only to bug heads.
  - Code-drawn horns and antlers stay 3 px thick for most of their length.
- **Chimera parts** prefer wings, tail and crest (never the head; limbs rarely).
- **Breeding** (`mixParentLooks`): a child whose head came from its body's
  parent takes an outline part (tail, wings, crest, then legs) from the other
  parent where one fits, wears the other's main colour and pattern, and if no
  part fits, the other's build (morph).
- **Seahorses** (upright bodies): the neck gene sets the snout length. Their
  back fin and spines (ADR-0042) broke into crumbs at 48 px and no longer
  grow (ADR-0047).

### One animal per creature (ADR-0047)

Every creature must read as one plausible animal. The rules live in
`shared/src/creature-families.ts` and hold wherever a part is chosen (wild
spawns, breeding, repair, mutations, the Chimera):

- **Families**: fur, scale, bird, insect, fish, stone. Heads, legs and tails
  come from the body's family; wings and crests from families that suit it.
- **Stances**: paw, hoof, bat, sprawl, pillar, drake, flipper, talon,
  arthropod, crab, fin, stone. Heads, both pairs of legs and tails share the
  body's stance (a horse takes a goat's head, never a cat's). Ears go on
  paws' heads, horns and antlers on hooves'.
- **Size**: a foreign crest at most 1.1x its head's pixels; a foreign tail or
  wings within 2.5x of the body's own; on the sprite, a foreign head at most
  0.9 of the body (or 1.3x the founder's share), a foreign tail at most 1.0
  (or 1.3x); a creature at least 0.65 of its founder's pixels.
- **Shape-carrying parts** stay: a ray's or dragonfly's tail, a moth's, bat's
  or drake's wings (wings may trade for another animal's of the same kind).
- **Gate checks on the 48 px sprite**: `seam` (an empty slit or a 3-4 px
  outline band between a head or tail and the body, four lines or more),
  `split` (a code-drawn part outside the creature's solid 2x2-block area;
  areas joined across 1-2 outline pixels for 3+ pixels count as one), plus
  `family`, `head-size`, `tail-size`, `small` and `missing`. A plain double
  outline between a foreign or stretched head/tail and the body is merged to
  one line.
- **Review**: `procedural-300.png` (300 wild creatures). Look at every one:
  no gaps, splits, stray bits or legs from another kind of animal.

### Variety within families (ADR-0048)

Bodies with few compatible parts (moths, turtles, the golem, the bat, the
seal, the ray) get their variety from shape and colour, not foreign parts:

- **Shape genes** `length`, `span`, `curl` (-2..+2, optional on a stored
  morph, absent = 0). `length` repeats or drops the trunk's quietest column
  between the tail and head sockets (never on bodies that are mostly wings or
  tail); `span` grows wings, fins and humps through their middle, away from
  the seam; `curl` bends a lying tail's far end, one pixel per column at
  most, the tip moving rigidly (hair-thin whips one step, the ray's whip up
  one step at most, upright plumes and the seahorse never).
- **Kin fit**: a donor of the body's own family and stance gets 1.5x room on
  the up-front size ratios; the fit table and gate still judge the sprite.
  The hedgehog's head is never donated.
- **Colour**: 12 more biome swatches (two per biome); Spotted marks under
  half the cells and Rosettes half, so coats read calm.
- **Review**: `procedural-shape-genes.png` (every step of each gene on the
  few-part bodies) and `procedural-body-<id>.png` (40 wild creatures each).

### Features and variant marks (ADR-0045)

**Switched off (ADR-0046).** Every feature kind below is off: wild creatures and
breeding do not use them and the composer does not draw them, until a kind is
redrawn to base-part quality and passes its own 20-body sheet; then add it to
`ENABLED_FEATURE_KINDS`. `procedural-new-parts.png` still draws them all, marked "(off)".

Extra body parts are **drawn in code** and snapped to fixed anchors on the
composed creature (`shared/src/creature-features.ts` lists the kinds and
rules, `creature-feature-art.ts` draws them):

| Anchor | Where | Kinds |
| ------ | ----- | ----- |
| top    | head top, behind the eye (bare heads only) | ram, spike, bull horns; unicorn horn; pointed, round, long ears; stag, palm antlers |
| face   | the muzzle | boar tusks, sabre fangs, cat whiskers, barbels |
| neck   | behind the head | frill fan, feathery gills, mane |
| back   | top of the back (no wings) | sail fin, dorsal fin, back plates, spines, stub wings |
| side   | the flank | pectoral fin (aquatic, serpent) |
| tip    | the tail's far end, along the tail | club, spade, tuft, stinger |
| tail   | a body with no tail | whip, bushy, curly tail |

Style rules every feature follows, so it matches the cut parts:

- Built as a vector shape (tapered strokes, polygons, ellipses) at native
  sprite scale, rasterised, then **outlined in the creature's outline colour**
  and **shaded in four tones lit from the top left** (shadow, mid, light,
  highlight). Shadows drift violet through the ramps.
- Horns, tusks, antlers, spines, clubs and stingers use the **horn ramp**
  (palette channel 6, `hornRamp`): violet-brown shadow, tan mid, warm ivory
  light, nudged toward the creature's hue. Ears, manes, fins and frills use the
  coat's own ramps (ears have an accent inner ear; fins accent rays).
- Shapes start inside their parent (always attached), fill only empty pixels
  behind the creature (a side fin, a mane and tusks lie over their part with
  their own outline) and never go below the ground line. Sizes 0-2 scale the
  shape (1.1x, 1.3x, 1.5x); nothing thinner than 2 px survives except
  whiskers, which are drawn on the finished 48 px sprite as pale 1 px lines.
- At most two features on a wild creature; the gate drops a feature that
  faults (`feature:<anchor>`).

Variant **signature marks** are drawn on the 48 px sprite (`creature-marks.ts`):
Runed rune glyphs, Blighted dark patches and veins, Titanborn a gold rim
(ADR-0050: the first two coat rows under the upper outline of body, head, tail
and crest recoloured to the gold ramp, 7/6 on lit pixels and 5/4 under them,
so it follows the creature's own shading; never on legs, bellies, faces or
wings, and no plates) with a gold outline and a crown seated on the head's
flat top, none where the head has no such spot (and 1.2x size), Frost frosted tips and ice shards, Ember embers
and smoke-dark tips, Abyssal a glowing back edge and lateral line, Verdant
leaf sprouts. Aquatic bodies rest in a small **pool of water** drawn into the
pixels only (the ground line and bounds are unchanged), and **dark coats**
(primary mid-shades below OKLab L 0.42) get a lifted outline and a light top-left
rim so they read on the `#0b1329` panel. Every mark that adds pixels
(crown, shards, sprouts) rests on the creature along at least two pixel edges;
the gate's `mark` fault catches one that floats. **Shiny** shows up to three
small glints set into the coat just under the upper outline (ADR-0050); every
glint pixel sits on a coat pixel, so nothing is drawn detached in empty space
(the old corner sparkle frame is gone). `procedural-titanborn.png` shows the
crown and gold rim on every body. Look at `procedural-new-parts.png` and
`procedural-review.png` after any change here.

### Atlas encoding and palettes

The atlas stores no colours: each opaque pixel's grey value is
`channel * 64 + shade * 8` (channel 0 outline, 1 primary, 2 secondary, 3 accent;
shade 0–7 by OKLab lightness 0.24–0.94). Colours come from the genome's three
swatches: biome swatches in `creature-palette.ts` (near the palette anchors above),
four shiny swatches, or a base's natural ramps. Ramps are hand-shaded (shadows drift
to violet, highlights to warm) and the outline is a dark tint of the primary. No
dithering; at most 4 × 8 + 2 colours per creature.

Budget: the atlas and parts data stay under 400 KB together (`extension/test/art.test.ts`).

## Map art style (ADR-0044)

The Hub atlas paints its scenery, lairs, landmarks and icons in code (`extension/src/hub/atlas/`). Mikey's rule: anything drawn next to a creature must look like the same artist made it. The rules below are measured from the bundled creature sprites (`public/art/creatures/*.png`, 48x48, 18-22 colours each) and enforced by `atlas/style.ts` and `atlas/lairs/sketch.ts`:

- **Outline:** one pixel, all round, in a very dark tint of the material it surrounds (creature outlines are `#081008`, `#181611`, `#142226`, never pure black). `outlineOf(colour)`: hue pulled 25° toward blue, saturation ≤ 0.45, lightness 0.085.
- **Inner contours:** where two parts meet (a cap on a dome, a door frame on a mound), the lower part's edge takes a darker shade of the upper part (`innerLineOf`), like the creatures' selective outlines.
- **Ramps:** each material is four tones: highlight (warmer, hue toward yellow), base, shadow (cooler, toward blue), deep shadow (cooler still). `ramp4(base)` builds them; creatures do the same (the howler's oranges fall to red-brown, the newt's greens to blue-green).
- **Light:** from the top left on everything: the top-left rim of a part takes the highlight, the bottom-right rim the shadow, and parts darken toward the ground.
- **Fills:** flat tone areas with hard breaks. Large parts (over ~14 px) get soft clumped tone breaks (value noise, not dither) so they read as painted texture. Ordered dither is only for big ground areas (terrain).
- **Scale and density:** in the Close view one art pixel equals one creature-sprite pixel; a creature is 48 px tall, a small lair about 40 px wide, a large one about 70, a landmark 150-300. Silhouettes stay chunky; details are 1-3 px marks (stones, reeds, strata, rings) in the ramp's own tones.
- **Banners:** a wooden pole planted on the highest point of the structure and a swallow-tail flag in the tribe colour with a 5x5 emblem (leaf, flame, wave) in a light tint. Unheld dens and hamlets have no banner.

**Close view (ADR-0049).** `atlas/close/` paints the Close view at this density: autotiled ground classes with dark edges and one-pixel cast shadows, stepped water depth with foam, wide rivers with banks, meandering outlined roads with bridges, and scenery sprites (`flora.ts`) built with `spr.ts` from the same rules (4-tone ramps, top-left light, hue-tinted outline, contours between leaf clusters, attach-or-drop). Den lairs are 64-112 px wide by tier; landmarks larger.

**Lair kit (v2).** `lairs/kit.ts` composes a lair from its den key: ground skirt, one of three base structures per biome, entrance (round, arch, slit, or the base's own opening), 1-2 top growths, side props standing on the ground line, tribe trims and the banner. Every part either touches what is already drawn (or the ground line) or is dropped, so nothing floats. Size tiers 0-2 scale the parts. `LAIR_KIT_VERSION` must be bumped when the kit changes (it keys the on-device chunk cache). Preview: `/workspace/work/ww-previews/map-built/lairs.png` (60 lairs) and `lair-vs-creature.png`.

**Village buildings (art kit trial B, first set: the bazaar).** `atlas/buildings/kit.ts` composes the first six settlement pieces for `BUILDING_BIOME` (bazaar) from a seed: `house` (the seed picks a small cottage, a house or a tall two-storey home), `market-stall`, `well`, `wall` (a segment that tiles end to end), `shrine` and `tavern` (`BuildingKind`). Every piece is built from the same primitives as the lairs (plaster walls, timber beams, terracotta tile roofs with scalloped eaves, stone door surrounds with a warm lit interior, striped awnings, lit windows with cross mullions, a stone plinth, clay jars, barrels, crates, baskets of wares), uses the biome's own ramps (four tones, light from the top left), gets the 1 px hue-tinted outline, attaches every part (nothing floats, including the ground props, which lean on the wall) and casts a flat contact shadow offset bottom-right. Sizes stay in the creature close view's range (about 39-61 px wide, 28-61 px tall) and pieces are anchored bottom-centre on the ground line. `BUILDING_KIT_VERSION` must be bumped when the kit changes. Preview sheets:
```sh
BUILDING_PREVIEW_DIR=<out-dir> pnpm --filter @wildweb/extension exec vitest run test/buildings-preview.test.ts
```
writes `buildings-1x.png`, `buildings-4x.png`, `buildings-1x-grass.png` (rows are the pieces in `BUILDING_KINDS` order, columns are four seeds) and `buildings-wall-1x.png` / `buildings-wall-4x.png` (three wall segments butted end to end). `extension/test/buildings.test.ts` checks determinism, seed variety, one connected piece, a closed dark outline, the shadow alpha, size budgets, the ground line, wall tiling, compose time (< 60 ms p95) and pins the six bazaar pixel hashes. The kit is not wired into the map yet (no player-facing change).

**Landmarks.** `lairs/landmarks.ts` hand-composes one grand lair per biome from the same parts (jungle ancient tree with a lair in its roots, swamp mud warren under a drowned willow, bazaar sandstone warren with awnings and a palm, caverns crystal cave, reef giant conch among coral, highlands great cairn with standing stones). `lairs/icons.ts` draws their small World/Region icons.

## Licensing

Every image in `extension/public/art/` (except `art/world/`, drawn by our own script) was generated in-house for Wildweb with Hark's
image-generation tool from original prompts (December 2026) and post-processed with
ImageMagick. No third-party sprites, tilesets or fonts were used or traced. They are
project-owned assets under the same terms as the rest of this repository; do not add
art from asset packs or the web without recording its licence here.
