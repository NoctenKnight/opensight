---
name: opensight
description: >-
  One interface through which an AI agent can visually inspect whatever it is creating.
  Use whenever you create or modify a website, game, video, image, 3D model, document,
  or presentation and need to visually verify the rendered output, catch layout/runtime bugs,
  compare before/after renders, and iterate until it looks right.
---

# Opensight — Visual Feedback Loop for AI Agents

Never assume what you created looks right—render it, capture it, inspect the actual pixels, fix any problems, and re-check.

## Core Closed-Loop Workflow

```text
Agent creates something
        |
        v
opensight inspect <target> --json   (auto-detects type & opens visual renderer)
        |
        v
Inspect captured PNGs (read_file / vision tool) + check report.issues
        |
        v
Identify visual, layout, or runtime problems
        |
        v
Make corrections
        |
        v
opensight inspect <target> --compare-last --json   (re-renders & diffs against previous)
```

## Supported Output Types

| Type | Inputs | What Opensight Captures & Checks |
| :--- | :--- | :--- |
| `website` | URL, `.html`, directory | Desktop (1440x900) + full-page + mobile (390x844) screenshots, horizontal overflow, broken images, JS exceptions, console/network errors |
| `game` | HTML5/Canvas/WebGL game URL/file/dir | Gameplay keyframe sequence with scripted inputs (`--actions`), canvas detection, JS/console errors |
| `video` | `.mp4`, `.mov`, `.webm`, `.mkv` | Metadata (resolution, duration, fps) + extracted keyframe PNGs (`--frames`, `--timestamps`) |
| `image` | `.png`, `.jpg`, `.webp`, `.svg`, `.heic`, etc. | Full-res PNG preview, dimensions/color metadata, pixel diff & side-by-side comparison (`--compare`) |
| `3d` | `.obj`, `.stl`, `.ply`, `.glb`, `.usdz` | Interactive WebGL2 3D viewer + 6-angle captures (`iso`, `front`, `back`, `left`, `right`, `top`), triangle/bounds stats |
| `document` | `.pdf`, `.md`, `.docx`, `.rtf`, `.txt` | Page-by-page rendered PNG previews (`--pages`) |
| `presentation` | `.html` (Reveal/Marp/slides), `.pdf`, `.pptx`, `.key` | Slide-by-slide PNG captures (`--slides`) |

## Commands

### 1. Inspect any output (token-efficient default)
```bash
opensight inspect <target> --brief --json
```
- `--brief --json` returns a compact payload with `status`, `overview` (a single composite `overview.png` contact sheet combining all views/frames), and `issues` (automated visual + runtime bug findings).
- **Read only `overview` first** (1 image instead of 3–6), and only open individual full-res captures if you need to zoom into a specific detail.
- Override type if needed: `opensight inspect deck.pdf --type presentation --brief --json`

### 2. Live Watch Mode (auto-re-inspects on save + live browser dashboard)
```bash
opensight watch <target> --open
```

### 3. Inspect and compare against the previous iteration
```bash
opensight inspect index.html --compare-last --brief --json
```
If `skipVision: true` is returned (`diffPercent === 0` and no issues), you do not need to re-read the image.

### 4. Type-specific options
- **Websites (interactive)**: `opensight inspect ./site --click-all --brief --json` (clicks every visible button/tab, captures changed states, flags click-triggered errors)
- **Games**: `opensight inspect game_dir --click-all --every 500ms --duration 3s --brief --json` or `--actions "wait:400,click:640:360,key:Space"`
- **Videos**:
  - Sample by interval (ideal for 5-min / 30fps videos): `opensight inspect render.mp4 --every 2s --brief --json`
  - Inspect a specific window: `opensight inspect render.mp4 --start 60s --end 120s --every 2s --max-frames 40 --brief --json`
  - Large frame counts are automatically packed into 5×5 tiled contact sheets (`overview.png`, `overview_02.png`, ...) so you inspect 25 frames per image.
- **3D Models**: `opensight inspect mesh.glb --angles iso,front,top --json`
- **Documents / Presentations**: `opensight inspect report.pdf --pages 10 --json`

## How to Act on the Output

1. Run `opensight inspect <target> --json`.
2. Check `issues` in the JSON output for runtime/layout errors (JS exceptions, broken images, horizontal overflow, 0-triangle meshes).
3. Open each image path in `captures` using your image-viewing / file-reading tool.
4. Visually inspect spacing, alignment, contrast, clipping, framing, and legibility.
5. Fix any issues in the source file, then re-run `opensight inspect <target> --compare-last --json` to verify the fix.
