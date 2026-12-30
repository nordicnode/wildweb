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

Ids are exactly the ids in `shared/` (`SPECIES_IDS`, `BIOMES`, `TRIBE_IDS`).
`extension/src/art.ts` is the typed manifest (`CREATURE_ART`, `BIOME_ART`,
`TRIBE_ART`, `ART_SIZES`, `pixelArt()`); because each map is a
`Record<Id, string>`, adding an id to `shared/` without art fails `pnpm typecheck`,
and `extension/test/art.test.ts` fails if a file is missing, the wrong size, not a
PNG, unreferenced, or if `art/` grows past **600 KB** (it is about 87 KB today).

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
   `tribe-<tribeId>.png` in one folder (sources are not committed; they are large).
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

## Licensing

Every image in `extension/public/art/` (except `art/world/`, drawn by our own script) was generated in-house for Wildweb with Hark's
image-generation tool from original prompts (December 2026) and post-processed with
ImageMagick. No third-party sprites, tilesets or fonts were used or traced. They are
project-owned assets under the same terms as the rest of this repository; do not add
art from asset packs or the web without recording its licence here.
