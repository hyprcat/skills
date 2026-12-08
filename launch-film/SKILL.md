---
name: launch-film
description: Direct, score, and render a 60s 1080p cinematic product launch film (Anthropic/A24 pacing, 65mm film optics, harmonically locked Hans Zimmer-style stereo score, real footage only) from a single project.json config. Use when asked to make a launch video, teaser, release film, or product announcement trailer.
---

# Launch Film

A launch film is cinema, not a product walkthrough. Tell one clear thesis through real moving 1080p footage, film-baked editorial typography, and a harmonically locked score. Everything is driven by one `project.json` file and the four tools in `scripts/`.

## Prerequisites

- `bun` (runs the TypeScript pipeline directly)
- `ffmpeg` and `ffprobe` (video verification, frame extraction, audio mastering, H.264 encode)
- Google Chrome or Chromium (headless GPU WebGL2 compositor via CDP; override with `CHROME_BIN`)

## Non-negotiable visual rules

- **100% real moving 1080p landscape footage.** Zero static images, zero Ken Burns slideshows, zero procedural Perlin/FBM noise backgrounds, zero fake curved mask overlays.
- **Zero clip repetition.** Every cut gets a unique `id` (`fetch_clips.ts prepare` fails loud on duplicates).
- **Zero corporate stock clichés.** No people typing at desks, no static code lines, no terminal windows, no laptop/monitor stock, no pasted rectangular UI screenshots. Tell the story with tactile physical macro hardware, analog optics, craft, light, fluid, fire, and cosmos.
- **Native `1920x1080` landscape gate.** Reject vertical (`1080x1920`), `< 1080p`, or truncated clips before rendering. `fetch_clips.ts` enforces `w >= 1920 && h >= 1080 && w > h` plus a mid-clip decode check.
- **Real brand vector paths.** Extract official `<path d="...">` strings and `viewBox` from the product's actual SVG logo files. Never substitute a generic icon or another brand's mark. If no SVG exists yet, omit `glyph`/`wordmark` and let `brand.name` render in editorial serif.
- **Film-baked, scene-adaptive typography.** Text and brand marks are drawn inside the WebGL2 pass *before* Kodak Vision3 grain, halation, chromatic aberration, flares, and lens dirt. Set `darkInk: 1` on bright footage (obsidian ink + light lift) and `darkInk: 0` on dark/moody footage (warm ivory ink + optical contrast cushion). Never put text in solid pill boxes or heavy drop shadows.
- **Visual QC gate before full encode.** Always render the 3-second 20-frame `--preview` contact sheet and inspect every single frame before committing to the full `-crf 18` encode.

## Workflow

Let `SKILL_DIR` be the folder containing this file and `WORK=/tmp/<slug>-film`.

### 1. Write the narrative arc first

Do not pick clips until the script fits on an index card. Aim for 60 seconds across 8 acts (41 unique clips works well):

| Act | Window | Pacing | Role |
|---|---|---|---|
| I | `0.0 - 7.5s` | 3 slow cuts (2.5s each) | Pure text-free moving cinema. Establish texture and era. |
| II | `7.5 - 13.5s` | 3 cuts (2.0s each) | Opening premise phrase held rock-steady across all 3 cuts. |
| III | `13.5 - 19.5s` | 3 cuts (2.0s each) | Tension rises (brass BRAAAM + 16th-note ostinato). Second phrase. |
| IV | `19.5 - 25.5s` | 3 cuts (2.0s each) | Capability / shift phrase #1. Strings enter. |
| V | `25.5 - 31.5s` | 3 cuts (2.0s each) | Capability / shift phrase #2. Heroic IV -> V lift. |
| VI | `31.5 - 42.5s` | 24 accelerating cuts (0.60s -> 0.36s) | Three climax phrases (6 + 6 + 12 cuts) building into the thesis. |
| VII | `42.5 - 44.3s` | 1 quiet dark clip (1.8s) | Vacuum silence drop (single high harmonic + two ticks). No text. |
| VIII | `44.3 - 60.0s` | 1 wide slow-drift cosmos/horizon clip | Prelude line -> brand logo center-stage -> glides up for 3-4 film-baked release credit lines. |

Copy rules: short sentences, plain concrete nouns and verbs, no buzzwords, no em-dashes, no exclamation marks.

### 2. Source and visually audition unique 1080p footage

Search Mixkit (or point `shots[].source` to local `.mp4` files / direct URLs) and build a visual audition contact sheet before locking clips into `project.json`:

```bash
bun "$SKILL_DIR/scripts/fetch_clips.ts" search "macro clockwork gears" 20
bun "$SKILL_DIR/scripts/fetch_clips.ts" audition "$WORK" 2561 2250 28889 43374 424 1140
```

Open `$WORK/audition.jpg` with your image viewer. Keep only crisp, full-frame, people-free, monitor-free shots, and note which clips are bright (`darkInk: 1`) vs dark (`darkInk: 0`). For a complete working reference, inspect [examples/alma-v3.json](examples/alma-v3.json).

### 3. Author `project.json`

Copy [examples/alma-v3.json](examples/alma-v3.json) to `$WORK/project.json` and customize:

- `title`, `duration` (default `60.0`), `fps` (`30`), `fadeIn`, `fadeOut`, `chapterLeaks` (timestamps for 35mm warm edge light-leaks).
- `brand`: `name`, `tagline`, optional `glyph` (`{ viewBox: [x,y,w,h], fillRule, paths }`), optional `wordmark` (`{ viewBox, fillRule, paths }`).
- `phrases`: `[{ t0, t1, text, size, fadeIn?, yPx?, zoom? }]`. Hold each phrase steady across 3+ cuts.
- `finale`: `{ start, prelude?, logoHold, glideDuration, fps, horizonBloom, coda: [{ text, delay, accent? }] }`. Omit `coda` for a logo-only ending.
- `score`: `{ ostinatoStart, ostinatoEnd, climaxStart, dropStart, revealStart, blocks, openingPiano, codaPiano }`. Every voice reads from `blocks` (`Dm`, `Bb`, `C`, `Asus4`, `F`, `Am`) so instruments never clash.
- `shots`: sorted by timestamp `t`, each with unique `id`, `source` (`"mixkit:<id>"`, `"https://..."`, or local `.mp4` path), `darkInk` (`0` or `1`), `flareAmt` (`0.0 - 0.4`), `fCol` (`[r,g,b]`), `fPos` (`[x,y]`), `exp`, `sat`.

### 4. Prepare clips, synthesize score, and pass the visual QC gate

```bash
bun "$SKILL_DIR/scripts/fetch_clips.ts" prepare "$WORK/project.json" "$WORK"
bun "$SKILL_DIR/scripts/compose_score.ts" "$WORK/project.json" "$WORK"
bun "$SKILL_DIR/scripts/render.ts" "$WORK/project.json" "$WORK" --preview "$WORK/preview_sheet.jpg"
```

Open `$WORK/preview_sheet.jpg` and check every one of the 20 keyframes:
1. Is every phrase crisp and effortlessly readable? If not, flip `darkInk` (`0` <-> `1`) or adjust `exp` on that shot.
2. Any accidental faces, laptops, terminals, watermarks, or blurry upscales? Swap that shot ID and re-run `prepare` + `--preview`.
3. Does the brand logo align cleanly, and do the extended coda lines sit with balanced breathing room?

### 5. Render the master and clean up

```bash
bun "$SKILL_DIR/scripts/render.ts" "$WORK/project.json" "$WORK" "$OUT_MP4"
```

Verify the final file with `ffprobe` (`1920x1080`, `30 fps`, `h264`, `aac 48000 Hz stereo`, exact duration, ~12-15 Mbps). Remove `$WORK` temporary sequences once the user approves the final MP4.

## Traps (checked 2026-12-08)

- **FFmpeg `flags=lanczos` belongs on `scale=`, never `crop=`.** Putting it on `crop=` errors out.
- **Full-range JPEG extraction requires `,format=yuvj420p` and `-strict -1`.** Without them, `ffmpeg` rejects MJPEG frames from certain MP4 color ranges.
- **FFmpeg `loudnorm` upsamples audio to 96/192 kHz.** Always pass `-ar 48000` on the AAC output so QuickTime and web players never choke.
- **Do not download 16 clips in parallel.** Mixkit/CDNs drop connections and leave silently truncated MP4s. Keep concurrency at 4 with `--retry 2` and run the mid-clip decode check (`fetch_clips.ts` handles both).
- **Never decouple arpeggio notes from chord blocks.** Writing an independent ostinato pitch table creates jarring harmonic clashes on chord changes. Keep all voices locked to `score.blocks`.
