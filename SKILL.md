---
name: opensight
description: >-
  Render and visually inspect websites, Godot 4 and HTML5 games, videos, images,
  3D models, documents, and presentations using the opensight CLI. Use when you
  need to verify rendered visual output, catch layout or runtime bugs, or
  compare before/after renders. Skip for trivial text-only or non-visual edits.
---

# Opensight — Visual Feedback Loop for AI Agents

Render what you built, inspect `overview.png`, fix any issues, and verify the diff.
If `opensight` is missing or fails to launch a renderer, run `opensight doctor`.

## Core Closed-Loop Workflow

```text
Agent builds visual output
        |
        v
opensight inspect <target> --brief --json   (auto-detects type & packs overview.png)
        |
        v
Read overview.png + check issues & buttonResults
        |
        v
Fix problems in source
        |
        v
opensight inspect <target> --compare-last --brief --json   (re-render & pixel diff)
```

**Stop condition:** Stop when `issues` is empty and `overview.png` looks right, or after **3 fix attempts** (and report any remaining issues to the user).
**Reading the diff:** `--compare-last` compares every capture with the previous run of the *same target* (`comparedTo`).
- `diffs` gives the change per capture, e.g. `{"desktop_viewport": 0, "desktop_full": 12.1, "mobile_viewport": 3.4}` `diffPercent` is the largest. `null` means no counterpart in the other run (added or removed slide, frame or button) or not comparable: look at that capture yourself.
- Your fix should change the capture that shows the bug. If that capture is `0` after your edit, the edit had **no visible effect** there: investigate, do not treat it as a pass.
- `noBaseline: true` means there was nothing to compare with; inspect again after your next edit.
- `skipVision: true` means every capture is unchanged and `issues` is empty. It only applies when you intentionally made no visual change.
- Mobile is captured for the first screen only, so mobile changes further down do not show up in `diffs`.

## Supported Output Types

| Type | Inputs | What Opensight Captures & Checks |
| :--- | :--- | :--- |
| `website` | URL, `.html`, directory | Desktop (`1440×900`), full-page, mobile (`390×844`), `--click-all` button states, layout/contrast/overlap audit, JS/network errors |
| `game` | Godot 4 (`project.godot`), HTML5/Canvas/WebGL URL/file/dir | Gameplay keyframe sequence (`--frames`, `--every`, `--duration`), `--click-all` UI probing, `--actions` input script, JS/Godot errors |
| `video` | `.mp4`, `.mov`, `.webm`, `.mkv` | Resolution/fps/duration metadata + keyframe extraction (`--frames`, `--every`, `--start`, `--end`, `--timestamps`), blank-frame detection |
| `image` | `.png`, `.jpg`, `.webp`, `.svg`, `.heic`, `.tiff` | Full-res PNG preview, dimensions/color metadata, pixel diff & side-by-side comparison (`--compare`, `--compare-last`) |
| `3d` | `.obj`, `.stl`, `.ply`, `.glb`, `.usdz` | Built-in WebGL2 viewer (`--angles iso,front,back,left,right,top`), triangle/bounds stats, `--open` orbit viewer |
| `document` | `.pdf`, `.md`, `.docx`, `.rtf`, `.txt` | Page-by-page rendered PNG previews (`--pages`) |
| `presentation` | HTML (Reveal/Marp/slides), `.pdf`, `.pptx`, `.key` | Slide-by-slide PNG captures (`--slides`) |

## Commands

### 1. Inspect any output (default)
```bash
opensight inspect <target> --brief --json
```
Override type when needed (e.g., PDF slide deck):
```bash
opensight inspect deck.pdf --type presentation --brief --json
```

### 2. Re-inspect and diff after a fix
```bash
opensight inspect <target> --compare-last --brief --json
```

### 3. Type-specific flags (verified against CLI)
- **Websites (interactive)**: `opensight inspect ./site --click-all --brief --json` (optional `--max-clicks 12`, `--deny "reset,archive"`).
  > **Safety:** Only use `--click-all` on **local or test builds**—never on live production URLs where clicking buttons could trigger purchases, deletions, or logouts. Opensight blocks `--click-all` on non-localhost URLs by default unless `--allow-live-clicks` is passed.
- **Godot 4 & HTML5 Games**:
  - `opensight inspect ./my-godot-game --click-all --every 0.5s --duration 3s --brief --json`
  - `opensight inspect game.html --frames 6 --actions "wait:400,click:640:360,key:Space" --brief --json`
- **Videos**:
  - Interval sampling: `opensight inspect render.mp4 --every 2s --max-frames 60 --brief --json`
  - Time window: `opensight inspect render.mp4 --start 60s --end 120s --every 2s --brief --json`
  - Specific timestamps or fixed count: `--timestamps 0.5,2.0,5.5` or `--frames 8`
- **3D Models**: `opensight inspect mesh.glb --angles iso,front,top --brief --json` (or `--open` for interactive orbit)
- **Documents / Presentations**: `--pages 10` / `--slides 20`
- **Live Watch Dashboard**: `opensight watch <target> --open`

## How to Act on the Output

1. Run `opensight inspect <target> --brief --json`.
2. Triage `issues` first—automated tags include `[clipped-text]`, `[low-contrast]`, `[overlapping-ui]`, `[offscreen-element]`, `[distorted-image]`, and `[stuck-loading]` (prefixed `[mobile]` when found only at 390px wide), plus blank/frozen frames, JS/network errors, and Godot stderr leaks.
3. Open `overview` (`overview.png`, or `overviewPages` if >25 frames) with your image-reading tool first. Only inspect individual full-res PNGs from the run directory if you need to zoom into a specific detail.
4. Fix the root cause, re-run with `--compare-last --brief --json`, and stop once `issues` is empty and `overview.png` looks right (or after 3 attempts).
