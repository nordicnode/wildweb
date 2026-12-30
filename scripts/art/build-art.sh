#!/usr/bin/env bash
# Turns high-resolution generated source images into Wildweb's low-res pixel-art
# assets. See docs/ART.md. Requires ImageMagick 7 (`magick`).
#
#   scripts/art/build-art.sh <source-dir>
#
# <source-dir> must contain, for every id in shared/:
#   creature-<speciesId>.png   transparent sprite (chroma green already keyed out)
#   biome-<biomeId>.png        wide landscape backdrop (about 3:1)
#   tribe-<tribeId>.png        transparent emblem
#   type-<typeId>.png          transparent type icon (12 types + plain + blight)
#
# Each group is optional, so one kind of art can be rebuilt on its own.
set -euo pipefail

SRC=${1:?usage: build-art.sh <source-dir>}
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
OUT="$ROOT/extension/public/art"
mkdir -p "$OUT/creatures" "$OUT/biomes" "$OUT/tribes" "$OUT/types"
shopt -s nullglob

SPRITE=48      # creature sprite edge, px
EMBLEM=32      # tribe emblem edge, px
ICON=16        # type icon edge, px
BIOME_W=192    # biome banner width, px
BIOME_H=64     # biome banner height, px

# Transparent sprite: drop chroma-green fringe, trim to content, pad to a square,
# box-downscale (averages each source "pixel" block), then snap alpha to 1-bit
# and reduce to a small palette without dithering so edges stay crisp.
sprite() {
  local in=$1 out=$2 size=$3 colours=$4
  magick "$in" -alpha set \
    -channel A -threshold 50% +channel \
    -fuzz 18% -transparent '#00FF00' \
    -trim +repage \
    -background none -gravity center \
    -extent "%[fx:max(w,h)*1.04]x%[fx:max(w,h)*1.04]" \
    -filter Box -resize "${size}x${size}" \
    -channel A -threshold 50% +channel \
    +dither -colors "$colours" \
    -define png:color-type=6 -strip "$out"
}

for f in "$SRC"/creature-*.png; do
  id=$(basename "$f" .png); id=${id#creature-}
  sprite "$f" "$OUT/creatures/$id.png" "$SPRITE" 24
done

for f in "$SRC"/tribe-*.png; do
  id=$(basename "$f" .png); id=${id#tribe-}
  sprite "$f" "$OUT/tribes/$id.png" "$EMBLEM" 16
done

for f in "$SRC"/type-*.png; do
  id=$(basename "$f" .png); id=${id#type-}
  sprite "$f" "$OUT/types/$id.png" "$ICON" 8
done

# Opaque banner: centre-crop to 3:1, box-downscale, 32-colour palette.
for f in "$SRC"/biome-*.png; do
  id=$(basename "$f" .png); id=${id#biome-}
  magick "$f" -alpha off -gravity center \
    -crop "%[fx:min(w,h*3)]x%[fx:min(w,h*3)/3]+0+0" +repage \
    -filter Box -resize "${BIOME_W}x${BIOME_H}!" \
    +dither -colors 32 -strip "$OUT/biomes/$id.png"
done

du -cb "$OUT"/*/*.png | tail -1
