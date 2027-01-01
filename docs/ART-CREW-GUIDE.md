# Art and UI guide for code crews (strict)

Mikey, 2027-01-01: code crews may now take graphics and UI tasks **that Hark (the lead) assigns by name**, under these rules. Hark reviews every image at full size. If the work is below the quality bar, Hark takes the art side back. Read this whole file, then [ART.md](ART.md), then [GRAPHICS-AGENT-BRIEF.md](GRAPHICS-AGENT-BRIEF.md) sections "Owner taste and feedback log" and "Lessons learned", before touching any pixel.

## 0. Scope
- Only take an art/UI task Hark assigned to your crew in the Captain thread. Never start art on your own.
- Never touch `ui/muse-*` branches. Your branches are `art/<crew>-<topic>` (pixels, sprites, kits) or `ui/<crew>-<topic>` (panels, CSS, layout). Titles start `art:` or `ui:`.
- One visual change per PR. Open it as a **draft**; Hark marks it ready after the screenshot review.

## 1. The look (non-negotiable)
- **One art style: the creature sprites.** Every new pixel must look like the same artist drew the 48 px creatures (`docs/art-reference/good-base-creatures-100-random.png`). Study the approved map views `good-map-world.png` and `good-map-region.png`.
- **Pixel art only.** Integer pixels, no anti-aliasing, no blur, no gradients, no alpha edges, no sub-pixel scaling. Scale by whole multiples only.
- **Outline.** Every sprite has a 1 px dark outline (the creature outline colour family), closed all round. No floating pixels: every sprite is one connected piece (4-connectivity) unless it is a deliberate particle.
- **Light from the top left.** 3–4 tone ramps per material (shadow, base, light, highlight). No pillow shading (shading that follows the outline inward on all sides).
- **Palette.** Use the palette in `shared/src/creature-palette.ts` and the map style tokens in `extension/src/hub/atlas/style.ts`. At most 6 colours per small figure (≤ 8×8). No new hues without Hark's approval.
- **Scale.** Close-view art is drawn at the creature scale: 1 art pixel = 1 creature pixel. Never mix pixel densities in one view.
- **Procedural.** Everything is generated from a seed in code (see the lair kit in `extension/src/hub/atlas/lairs/`). There are no asset packs, no traced or downloaded images, no AI-generated images, and no hand-painted one-offs. Same seed, same pixels, always.

## 2. Things Mikey rejected (never ship these)
See `docs/art-reference/bad-*.png`: skewer horns, slab ears, floating antlers/whiskers/crowns, blob trees, flat straight roads, clip-art logs, vertical seams, mixed-animal bodies, brick-pattern overlays, stray sparkle dots outside a sprite. If your output resembles any `bad-*` image, it fails.

## 3. UI rules
- Reuse existing CSS tokens and components in `extension/src/sidepanel.css`, `extension/src/hub/hub.css` and the panel helpers. No new fonts, no new colours, no inline styles.
- Plain words from the onboarding-v2 glossary (`docs/design/onboarding-v2.md`): no ids, JSON, UTC, internal names, or "next pulse".
- Every state has visible feedback and an empty state that says what to do next.
- Must fit at 360 px wide (DPR 1) and 400 px wide (DPR 2) in the side panel, and 800×600, 1366×768 and 1920×1080 in the Hub. No horizontal scroll, overlap, clipping or text cut mid-word.
- Accessible: buttons have labels, contrast ≥ 4.5:1 for text, reduced-motion respected.

## 4. Proof in every PR (or Hark won't look at it)
1. A preview sheet at 1× and 4× of **every** variant the code can produce (every biome × tier × role, or 100 random seeds for generated content), committed to `docs/previews/<topic>/` only if under 300 KB, otherwise attached as PR artifacts.
2. Real-extension screenshots of every changed state at the sizes in §3, taken with `pnpm shots` (see `extension/shots/README.md`). Include a before shot from `main`.
3. Tests: determinism (same seed → identical pixels, hash pinned), connectivity/outline check (no floating pixels), size budget, and a DOM test for every UI state.
4. Performance numbers for anything on the map: p50/p95 frame time while panning, chunk settle time, heap growth over three zoom cycles, against `main`.
5. A self-review line for each image: "Looked at full size: ok / problem X". Lie here and the crew loses art tasks.

## 5. Desktop CPU
Run only the tests you touched, under `flock /tmp/wildweb-heavy.lock nice -n 19` with `vitest --maxWorkers=2`. Preview sheets and screenshots are heavy: run them under the same lock, one at a time.
