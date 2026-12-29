<p align="center">
  <img src="docs/images/logo-badge.svg" alt="Opensight Logo" width="112" height="112" />
</p>

<h1 align="center">Opensight</h1>

<p align="center">
  <strong>One interface through which an AI agent can visually inspect whatever it is creating.</strong>
</p>

<p align="center">
  <a href="#how-it-works">How it works</a> ·
  <a href="#install">Install</a> ·
  <a href="#supported-output-types">Supported outputs</a> ·
  <a href="#examples">Examples</a> ·
  <a href="#what-opensight-catches">What it catches</a> ·
  <a href="#use">Use</a> ·
  <a href="#tests">Tests</a>
</p>

---

AI coding agents are normally blind after they write code, build a Godot scene, generate a 3D mesh, or render a video. **Opensight** turns Antigravity, Claude Code, Codex, Cursor, OpenCode — or any agent supporting `SKILL.md` — into an agent with eyes: one command detects what you built, opens the right visual renderer, captures the actual rendered output, runs automated visual and runtime audits, and returns a single token-efficient contact sheet (`overview.png`) so the agent can spot bugs, fix them, and verify the diff.

- **One skill, seven modalities** — Websites, Games (HTML5 & Godot 4), Videos, Images, 3D Models, Documents, and Presentations behind a single `opensight inspect <target>` interface.
- **Token-efficient by default (`--brief --json`)** — Packs up to 25 captures into a single labeled 5×5 `overview.png` contact sheet alongside a compact JSON summary (`status`, `overview`, `buttonResults`, `issues`, `skipVision`).
- **Automated visual & runtime auditing** — Flags clipped text, low WCAG contrast, overlapping buttons, off-screen elements, distorted images, stuck loading spinners, blank/frozen frames, JS/network errors, and Godot engine leaks before the agent even opens the image.

---

## How it works

```mermaid
flowchart LR
    A["Agent creates output"] --> B["Opensight detects type and opens renderer"]
    B --> C["Captures output and builds overview.png"]
    C --> D["Runs visual and runtime audit"]
    D --> E{"Agent inspects overview.png and issues"}
    E -- "bugs found" --> F["Agent fixes source"]
    F -- "re-render and diff" --> B
    E -- "clean and diff = 0%" --> G["Verified"]
```

1. **Detect & render** — Auto-detects the modality from URLs, extensions, `package.json`, `project.godot`, or HTML markers and launches Chrome CDP, Godot `--write-movie`, macOS `AVFoundation`, `PDFKit`, or the built-in WebGL2 3D viewer.
2. **Wait for stability & probe** — Websites wait for DOM stability before capture; `--click-all` clicks every visible button/tab (reloading back to the first screen if a click navigates away) and maps each button to its resulting capture.
3. **Audit & pack** — Runs DOM/pixel checks and stitches captures into a single `overview.png` (or paginated 5×5 sheets for long `--every` video/game runs).
4. **Verify fixes** — `--compare-last` compares every capture with the same target's previous run and generates `diff.png`, `side_by_side.png` (most-changed capture), `diffPercent`, and per-capture `diffs` so the agent knows whether its change actually fixed the pixels.

---

## Install

### `npx skills` (Agent Skills CLI)
```bash
npx skills add noctenknight/opensight
# Or from a local clone:
npx skills add ./opensight
```

### Local CLI + all agents (`install.sh` or `opensight install`)
Clone the repository and run the installer to link the `opensight` CLI and copy `SKILL.md` into your agent skill directories:

```bash
git clone https://github.com/noctenknight/opensight.git
cd opensight
./install.sh
# Or via Node:
node bin/opensight.mjs install
```

| Agent | Installed Skill Path |
| :--- | :--- |
| **Antigravity** | `~/.gemini/config/skills/opensight/SKILL.md` & `~/.agents/skills/opensight/SKILL.md` |
| **Claude Code** | `~/.claude/skills/opensight/SKILL.md` |
| **Codex** | `~/.codex/skills/opensight/SKILL.md` & `~/.agents/skills/opensight/SKILL.md` |
| **Cursor** | `~/.cursor/skills/opensight/SKILL.md` |
| **OpenCode** | `~/.config/opencode/skills/opensight/SKILL.md` |

Verify your local environment dependencies anytime:
```bash
opensight doctor
```

---

## Supported output types

| Type | Supported Inputs | Renderer & Capabilities |
| :--- | :--- | :--- |
| **Websites** | URLs, `.html`, directories | Chrome CDP: desktop (`1440×900`), full-page, and mobile (`390×844`) previews; DOM stability wait; `--click-all` first-screen button isolation; visual bug audit; JS/network errors |
| **Games** | Godot 4 (`project.godot`), HTML5/Canvas/WebGL | Godot `--write-movie` or Chrome CDP: gameplay frame sequences, `--every` / `--duration` interval sampling, `--click-all` UI button probing, engine/console errors |
| **Videos** | `.mp4`, `.mov`, `.webm`, `.mkv` | macOS `AVFoundation` (or `ffmpeg`/`ffprobe`): metadata (resolution, fps, duration), `--every` / `--start` / `--end` / `--timestamps` extraction, blank-frame detection |
| **Images** | `.png`, `.jpg`, `.webp`, `.svg`, `.heic`, `.tiff` | `sips` / Chrome: full-res PNG preview, dimensions/color metadata, pixel diff (`diff.png`) & `side_by_side.png` |
| **3D Models** | `.obj`, `.stl`, `.ply`, `.glb`, `.usdz` | Built-in WebGL2 viewer (or QuickLook): 6-angle captures (`iso`, `front`, `back`, `left`, `right`, `top`), triangle/bounds stats, `--open` orbit viewer |
| **Documents** | `.pdf`, `.md`, `.docx`, `.rtf`, `.txt` | macOS `PDFKit` / `textutil` / Chrome: page-by-page rendered PNG previews |
| **Presentations** | HTML (Reveal.js / Marp / slides), `.pdf`, `.pptx`, `.key` | Slide-by-slide PNG captures + runtime error checks |

---

## Examples

All examples below are generated directly from the self-contained fixtures in [`examples/`](examples):

### Website inspection + `--click-all` button testing
*Tests desktop, full-page, and mobile viewports, then clicks every button on the first screen in isolation and maps each button to its resulting capture.*

![Website click-all overview](docs/images/website-click-all.png)

### 3D model multi-angle inspection (`cube.obj`)
*Renders the model in a self-contained WebGL2 viewer across `iso`, `front`, `back`, `left`, `right`, and `top` angles with triangle and bounding-box stats.*

![3D multi-angle overview](docs/images/3d-multi-angle.png)

### HTML5 game session (`sample-game.html`)
*Launches the game, injects clicks and keystrokes, and captures frame transitions into a single sheet.*

![Game session overview](docs/images/game-session.png)

### Presentation slide-by-slide inspection (`sample-slides.html`)
*Steps through each slide and captures every frame for layout and legibility review.*

![Presentation slide overview](docs/images/presentation-slides.png)

---

## What Opensight catches

Before an agent even inspects `overview.png`, Opensight's automated audit flags:

- **Layout & readability** — `[clipped-text]` (`scrollWidth > clientWidth` on `overflow: hidden`), `[low-contrast]` (WCAG `< 4.5:1` / `< 3:1`), `[overlapping-ui]` (bounding-box collisions on interactive elements), `[offscreen-element]`, `[distorted-image]`, and horizontal mobile/desktop overflow.
- **Loading & render failures** — `[stuck-loading]` spinners with empty content, blank/solid-color captures (`pixel stddev < 2.0`), and frozen/identical frame sequences.
- **Runtime & engine errors** — Uncaught JS exceptions, `console.error`, failed `4xx`/`5xx` network requests, broken `<img>` tags, and Godot stderr/shader/resource errors.

---

## Use

```bash
# Token-efficient inspection (recommended default for AI agents)
opensight inspect ./my-site --brief --json

# Click every button on a local/test website's first screen and map results
# (Blocked on non-localhost URLs by default; use --deny to skip extra labels or --allow-live-clicks to override)
opensight inspect ./my-site --click-all --deny "archive,reset" --brief --json

# Test a Godot 4 project with UI button probing & interval sampling
opensight inspect ./my-godot-game --click-all --every 0.5s --duration 3s --brief --json

# Sample a 5-minute 30fps video every 2 seconds into 5x5 contact sheets
opensight inspect ./render.mp4 --every 2s --brief --json

# Inspect a specific time window of a long video
opensight inspect ./render.mp4 --start 60s --end 120s --every 2s --max-frames 40 --brief --json

# Re-inspect after a fix and diff against the previous capture
opensight inspect ./my-site --compare-last --brief --json

# Open interactive 3D model viewer in browser
opensight inspect ./examples/cube.obj --open

# Live watch mode with auto-refreshing browser dashboard
opensight watch ./my-site --open
```

---

## JSON Output & Exit Codes

With `--brief --json`, Opensight prints a compact JSON object designed for AI agents:

```json
{
  "status": "pass | warn",
  "type": "website | game | video | image | 3d | document | presentation",
  "overview": "/path/to/overview.png",
  "overviewPages": ["/path/to/overview.png", "/path/to/overview_02.png"],
  "buttonResults": [
    { "button": "Save", "result": "dom_changed", "capture": "click:Save", "previewText": "Saved", "errors": 0 }
  ],
  "issues": ["[low-contrast] p.hint: Contrast 2.1:1 (< 4.5:1)"],
  "diffPercent": 1.42,
  "diffs": { "desktop_viewport": 0, "desktop_full": 1.42, "mobile_viewport": 0.3 },
  "comparedTo": "/path/to/previous/run",
  "summary": "Captured 4 previews; 1 issue(s) detected."
}
```

- `overviewPages` is included only when >25 captures span multiple 5×5 sheets.
- `buttonResults` is included when `--click-all` runs.
- `diffPercent` (largest change across compared captures) and `diffs` (per capture; `null` when a capture exists in only one run or could not be compared) are included with `--compare-last`. `--compare <image>` compares the primary capture only.
- `comparedTo` is the previous run of the same target; `noBaseline: true` appears instead when `--compare-last` has nothing to compare with.
- `skipVision: true` appears only when every capture was compared and unchanged and `issues` is empty.
- Issues prefixed `[mobile]` were found only at the mobile viewport.
- **Exit codes:** `0` when the inspection completes (even if `status` is `"warn"` with `issues`), `1` on invalid arguments or fatal runtime/tool errors (e.g., missing Chrome).

---

## Tests

All demo tests in [`tests/run-tests.mjs`](tests/run-tests.mjs) run against self-contained fixtures in [`examples/`](examples) with zero external or private project dependencies. Tested and passing on **macOS** and **Linux** (and cross-platform compatible on **Windows**).

**Test requirements:** Only **Node.js `>= 20`** and **Google Chrome / Chromium / Edge** (runs on macOS, Linux, and Windows — no `ffmpeg`, `Godot`, or LibreOffice needed for `npm test`).

```bash
npm test
```

| Test | Fixture | What it verifies |
| :--- | :--- | :--- |
| `demo-website` | `examples/sample-site.html` | Desktop, full-page, and mobile captures + `overview.png` |
| `demo-visual-audit` | `examples/buggy-site.html` | Automated detection of `clipped-text`, `low-contrast`, and `overlapping-ui` |
| `demo-click-all` | `examples/multi-btn-site.html` | First-screen button isolation + `buttonResults` (`dom_changed` vs `no_visible_change`) |
| `demo-game` | `examples/sample-game.html` | HTML5 canvas gameplay session frames & input dispatch |
| `demo-3d` | `examples/cube.obj` | WebGL2 multi-angle 3D captures (`iso`, `front`, `top`) |
| `demo-document` | `examples/sample-doc.md` | Markdown document page preview |
| `demo-presentation` | `examples/sample-slides.html` | Slide-by-slide capture across 3 slides |
| `demo-image` & `demo-image-compare` | Generated PNG | Full-res preview + pixel-diff comparison (`diff=0%`) |

## Requirements & OS Support Matrix

### Core (required everywhere)
- **Node.js** `>= 20`
- **Google Chrome / Chromium / Microsoft Edge** (for browser rendering, contact sheets, pixel diffs, and WebGL2 3D)

### Modality Support by OS

| Modality | macOS | Linux | Windows |
| :--- | :--- | :--- | :--- |
| **Websites & HTML5 Games** | Needs Chrome/Edge | Needs Chrome/Edge | Needs Chrome/Edge |
| **3D (`.obj`, `.stl`, `.ply`, `.glb`)** | Needs Chrome/Edge | Needs Chrome/Edge | Needs Chrome/Edge |
| **3D (`.usdz`)** | Full (built-in `qlmanage`) | Not supported | Not supported |
| **Images & Pixel Diffing** | Full (`sips` + Chrome) | Needs Chrome/Edge | Needs Chrome/Edge |
| **Videos (`.mp4`, `.webm`, `.mov`)** | Full (`AVFoundation`) | Needs Chrome/Edge *(or `ffmpeg`)* | Needs Chrome/Edge *(or `ffmpeg`)* |
| **Documents (`.md`, `.txt`, `.docx`, `.rtf`)** | Full (`textutil` / Chrome) | Needs Chrome/Edge | Needs Chrome/Edge |
| **Documents (`.pdf`)** | Full (`PDFKit`) | Needs Chrome/Edge *(or `pdftoppm`)* | Needs Chrome/Edge *(or `pdftoppm`)* |
| **Presentations (HTML, `.pptx`)** | Needs Chrome/Edge | Needs Chrome/Edge | Needs Chrome/Edge |
| **Presentations (`.key`, `.odp`)** | Full (`qlmanage` / `soffice`) | Needs extra tool (`soffice`) | Needs extra tool (`soffice`) |
| **Godot 4 (`project.godot`)** | Needs extra tool (Godot 4) | Needs extra tool (Godot 4) | Needs extra tool (Godot 4) |

## Contact

Questions, feedback, or collaborations: [contact@kartikchandra.com](mailto:contact@kartikchandra.com)

## License

[MIT](LICENSE)
