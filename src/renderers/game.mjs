import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { CDPBrowser } from '../cdp.mjs';
import { startStaticServer } from '../server.mjs';
import { isUrl } from '../detect.mjs';
import { ensureDir, execCmd, fileExists, findGodotBinary, isDirectory, openInDefaultApp, parseDurationSeconds } from '../utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function ensureWindowHelper() {
  const cacheDir = path.join(os.homedir(), '.cache', 'opensight');
  ensureDir(cacheDir);
  const binPath = path.join(cacheDir, 'window_capture');
  const srcPath = path.resolve(__dirname, '../native/window_capture.swift');
  if (!fileExists(binPath) || fs.statSync(srcPath).mtimeMs > fs.statSync(binPath).mtimeMs) {
    const res = await execCmd('swiftc', ['-O', srcPath, '-o', binPath]);
    if (!res.ok) return null;
  }
  return binPath;
}

async function inspectGodotGame(target, ctx, opts = {}) {
  const abs = path.resolve(target);
  const projectDir = isDirectory(abs) ? abs : path.dirname(abs);
  const godotBin = findGodotBinary();
  if (!godotBin) {
    throw new Error('Godot binary not found. Install Godot or set OPENSIGHT_GODOT.');
  }

  const width = Number(opts.width || 1280);
  const height = Number(opts.height || 720);
  const everySec = parseDurationSeconds(opts.every, 0);
  const durationSec = parseDurationSeconds(opts.duration, 0);
  const maxFrames = Number(opts.maxFrames || 60);
  const fixedFps = 10;
  const requestedFrames = everySec > 0 && durationSec > 0
    ? Math.min(maxFrames, Math.max(1, Math.floor(durationSec / everySec) + 1))
    : Math.min(maxFrames, Math.max(1, Number(opts.frames || 4)));
  const totalSimFrames = durationSec > 0
    ? Math.max(10, Math.round(durationSec * fixedFps))
    : Math.max(requestedFrames * Math.max(2, Math.round((everySec || 0.5) * fixedFps)), 25);
  const frameCount = requestedFrames;
  const movieDir = path.join(ctx.runDir, '_godot_movie');
  ensureDir(movieDir);
  const moviePrefix = path.join(movieDir, 'frame.png');

  const captures = [];
  const issues = [];
  const logs = [];
  const clickedButtons = [];
  let probeScriptPath = null;

  const args = [
    '--path', projectDir,
    '--resolution', `${width}x${height}`,
    '--write-movie', moviePrefix,
    '--fixed-fps', String(fixedFps),
    '--quit-after', String(totalSimFrames),
  ];

  if (opts.clickAll) {
    probeScriptPath = path.join(ctx.runDir, '_opensight_probe.gd');
    const maxClicks = Number(opts.maxClicks || 10);
    const probeCode = `extends SceneTree

var _tick := 0
var _clicked := {}
var _click_count := 0
var _max_clicks := ${maxClicks}

func _initialize() -> void:
\tvar main_scene_path: String = ProjectSettings.get_setting("application/run/main_scene", "")
\tif main_scene_path != "":
\t\tvar packed := load(main_scene_path)
\t\tif packed is PackedScene:
\t\t\tvar inst = packed.instantiate()
\t\t\troot.add_child(inst)

func _collect_buttons(node: Node, out: Array) -> void:
\tif node is BaseButton and node.visible and not node.disabled:
\t\tout.append(node)
\tfor child in node.get_children():
\t\t_collect_buttons(child, out)

func _process(_delta: float) -> bool:
\t_tick += 1
\tif _tick % 8 == 0 and _click_count < _max_clicks:
\t\tvar buttons: Array = []
\t\t_collect_buttons(root, buttons)
\t\tvar clicked_now := false
\t\tfor btn in buttons:
\t\t\tvar bid: int = (btn as Object).get_instance_id()
\t\t\tif not _clicked.has(bid):
\t\t\t\t_clicked[bid] = true
\t\t\t\t_click_count += 1
\t\t\t\tvar label: String = str(btn.get("text")) if "text" in btn and str(btn.get("text")) != "" else str(btn.name)
\t\t\t\tprint("[opensight-click@" + str(_tick) + "] " + str(label))
\t\t\t\tif btn is Control:
\t\t\t\t\tvar center: Vector2 = btn.get_global_rect().get_center()
\t\t\t\t\tvar ev := InputEventMouseButton.new()
\t\t\t\t\tev.button_index = MOUSE_BUTTON_LEFT
\t\t\t\t\tev.position = center
\t\t\t\t\tev.global_position = center
\t\t\t\t\tev.pressed = true
\t\t\t\t\tInput.parse_input_event(ev)
\t\t\t\t\tvar ev_up := ev.duplicate()
\t\t\t\t\tev_up.pressed = false
\t\t\t\t\tInput.parse_input_event(ev_up)
\t\t\t\tbtn.pressed.emit()
\t\t\t\tclicked_now = true
\t\t\t\tbreak
\t\tif not clicked_now and _tick == 16:
\t\t\tInput.action_press("ui_accept")
\t\t\tInput.action_release("ui_accept")
\treturn false
`;
    fs.writeFileSync(probeScriptPath, probeCode);
    args.push('--script', probeScriptPath);
  }

  const clickEvents = [];
  await new Promise((resolve) => {
    const proc = spawn(godotBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      try { proc.kill('SIGTERM'); } catch {}
    }, 30000);

    proc.stdout.on('data', (d) => {
      for (const line of d.toString().split(/\r?\n/).filter(Boolean)) {
        logs.push(line);
        const m = line.match(/^\[opensight-click@(\d+)\]\s*(.+)$/);
        if (m) {
          const tick = Number(m[1]);
          const label = m[2].trim();
          clickedButtons.push(label);
          clickEvents.push({ button: label, tick });
        }
      }
    });
    proc.stderr.on('data', (d) => {
      for (const line of d.toString().split(/\r?\n/).filter(Boolean)) {
        logs.push(`[stderr] ${line}`);
        if (/error|failed|script error/i.test(line)) {
          issues.push(`Godot error: ${line}`);
        }
      }
    });
    proc.on('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });

  const renderedFiles = fs
    .readdirSync(movieDir)
    .filter((f) => /^frame\d+\.png$/i.test(f))
    .sort();

  const buttonResults = [];
  if (renderedFiles.length > 0) {
    const selectedIndices = new Map();
    const pickCount = Math.min(frameCount, renderedFiles.length);
    for (let i = 0; i < pickCount; i++) {
      const srcIdx = pickCount === 1
        ? Math.floor(renderedFiles.length / 2)
        : Math.round((i / (pickCount - 1)) * (renderedFiles.length - 1));
      selectedIndices.set(srcIdx, `godot_frame_${String(selectedIndices.size + 1).padStart(2, '0')}`);
    }

    for (const ce of clickEvents) {
      const targetIdx = Math.min(renderedFiles.length - 1, ce.tick + 2);
      const lbl = `after:${ce.button}`;
      selectedIndices.set(targetIdx, lbl);
      buttonResults.push({ button: ce.button, simFrame: ce.tick, capture: lbl });
    }

    const sorted = Array.from(selectedIndices.entries()).sort((a, b) => a[0] - b[0]);
    for (let i = 0; i < sorted.length; i++) {
      const [srcIdx, label] = sorted[i];
      const srcFile = path.join(movieDir, renderedFiles[srcIdx]);
      const destFile = path.join(ctx.runDir, `godot_frame_${String(i + 1).padStart(2, '0')}.png`);
      fs.copyFileSync(srcFile, destFile);
      captures.push({
        label,
        path: destFile,
        width,
        height,
        simFrame: srcIdx,
      });
    }
  } else {
    issues.push('No Godot gameplay frames could be captured via --write-movie');
  }

  fs.rmSync(movieDir, { recursive: true, force: true });
  if (probeScriptPath && fileExists(probeScriptPath)) {
    fs.rmSync(probeScriptPath, { force: true });
  }

  if (opts.open) {
    spawn(godotBin, ['--path', projectDir], { detached: true, stdio: 'ignore' }).unref();
  }

  return {
    type: 'game',
    engine: 'godot',
    target: projectDir,
    captures,
    metadata: {
      godotBinary: godotBin,
      projectDir,
      renderedSimFrames: renderedFiles.length,
      fixedFps,
      clickedButtons,
      buttonResults,
      logLines: logs.length,
    },
    issues,
    consoleLogs: logs.slice(0, 60),
    summary: `Captured ${captures.length} Godot gameplay frame(s) (from ${renderedFiles.length} rendered frames) for ${path.basename(projectDir)}; ${issues.length} issue(s) detected.`,
  };
}

function parseActions(actionsStr) {
  if (!actionsStr) {
    return [
      { kind: 'wait', ms: 600 },
      { kind: 'clickCenter' },
      { kind: 'wait', ms: 400 },
      { kind: 'key', key: 'Space' },
      { kind: 'wait', ms: 500 },
      { kind: 'key', key: 'ArrowRight' },
      { kind: 'wait', ms: 500 },
    ];
  }
  return actionsStr.split(',').map((token) => {
    const parts = token.trim().split(':');
    const kind = parts[0];
    if (kind === 'wait') return { kind: 'wait', ms: Number(parts[1] || 500) };
    if (kind === 'key') return { kind: 'key', key: parts[1] || 'Space', holdMs: Number(parts[2] || 140) };
    if (kind === 'click') return { kind: 'click', x: Number(parts[1] || 640), y: Number(parts[2] || 360) };
    if (kind === 'clickCenter') return { kind: 'clickCenter' };
    return { kind: 'wait', ms: 300 };
  });
}

export async function inspectGame(target, ctx, opts = {}) {
  if (!isUrl(target)) {
    const abs = path.resolve(target);
    if (
      path.basename(abs) === 'project.godot' ||
      (isDirectory(abs) && fileExists(path.join(abs, 'project.godot')))
    ) {
      return inspectGodotGame(target, ctx, opts);
    }
  }

  let server = null;
  let targetUrl = target;

  if (!isUrl(target)) {
    const abs = path.resolve(target);
    const rootDir = isDirectory(abs) ? abs : path.dirname(abs);
    const fileName = isDirectory(abs) ? '' : path.basename(abs);
    server = await startStaticServer(rootDir);
    targetUrl = fileName ? `${server.url}/${encodeURIComponent(fileName)}` : server.url;
  }

  const width = Number(opts.width || 1280);
  const height = Number(opts.height || 720);
  const everySec = parseDurationSeconds(opts.every, 0);
  const durationSec = parseDurationSeconds(opts.duration, 0);
  const maxFrames = Number(opts.maxFrames || 60);
  const intervalMs = everySec > 0 ? Math.round(everySec * 1000) : Number(opts.interval || 450);
  const frameCount = everySec > 0 && durationSec > 0
    ? Math.min(maxFrames, Math.max(1, Math.floor(durationSec / everySec) + 1))
    : Math.min(maxFrames, Number(opts.frames || 5));

  const browser = await CDPBrowser.launch({ headless: true, width, height });
  const captures = [];
  const issues = [];

  try {
    await browser.navigate(targetUrl, 800);

    const gameInfo = await browser.evaluate(`(() => {
      const canvases = Array.from(document.querySelectorAll('canvas')).map(c => ({
        width: c.width,
        height: c.height,
        clientWidth: c.clientWidth,
        clientHeight: c.clientHeight,
      }));
      return {
        title: document.title || '',
        canvasCount: canvases.length,
        canvases,
      };
    })()`);

    if (gameInfo.canvasCount === 0) {
      issues.push('No <canvas> element found on game page');
    }

    const initialPath = path.join(ctx.runDir, 'frame_00_initial.png');
    await browser.screenshot(initialPath);
    captures.push({ label: 'frame_00_initial', path: initialPath, width, height });

    const actions = opts.clickAll
      ? [
          { kind: 'clickAllButtons' },
          { kind: 'wait', ms: 300 },
          { kind: 'clickCenter' },
          { kind: 'wait', ms: 300 },
          { kind: 'key', key: 'Enter' },
          { kind: 'wait', ms: 300 },
          { kind: 'key', key: 'Space' },
          { kind: 'wait', ms: 300 },
          { kind: 'key', key: 'ArrowRight' },
          { kind: 'wait', ms: 300 },
        ]
      : parseActions(opts.actions);
    let stepIdx = 1;
    const clickedButtons = [];
    for (const act of actions) {
      if (act.kind === 'clickAllButtons') {
        const btns = await browser.evaluate(`(() => {
          const els = Array.from(document.querySelectorAll('button,[role="button"],input[type="button"],a'));
          return els.slice(0, ${Number(opts.maxClicks || 10)}).map((el, i) => {
            const r = el.getBoundingClientRect();
            return r.width > 2 && r.height > 2
              ? { label: (el.innerText || el.value || 'btn_' + i).trim().slice(0, 24), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
              : null;
          }).filter(Boolean);
        })()`);
        for (const b of btns || []) {
          await browser.click(b.x, b.y);
          clickedButtons.push(b.label);
          await new Promise((r) => setTimeout(r, 250));
          const fp = path.join(ctx.runDir, `frame_${String(stepIdx).padStart(2, '0')}_click_${b.label.replace(/[^a-z0-9]+/gi, '_')}.png`);
          await browser.screenshot(fp);
          captures.push({ label: `click:${b.label}`, path: fp, width, height });
          stepIdx++;
        }
        continue;
      }
      if (act.kind === 'wait') {
        await new Promise((r) => setTimeout(r, act.ms));
      } else if (act.kind === 'clickCenter') {
        await browser.click(Math.floor(width / 2), Math.floor(height / 2));
      } else if (act.kind === 'click') {
        await browser.click(act.x, act.y);
      } else if (act.kind === 'key') {
        await browser.pressKey(act.key, act.holdMs || 140);
      }

      if (stepIdx <= frameCount && act.kind !== 'wait') {
        await new Promise((r) => setTimeout(r, 150));
        const fp = path.join(ctx.runDir, `frame_${String(stepIdx).padStart(2, '0')}_${act.kind}.png`);
        await browser.screenshot(fp);
        captures.push({ label: `frame_${String(stepIdx).padStart(2, '0')}_${act.kind}`, path: fp, width, height });
        stepIdx++;
      }
    }

    while (stepIdx <= frameCount) {
      await new Promise((r) => setTimeout(r, intervalMs));
      const fp = path.join(ctx.runDir, `frame_${String(stepIdx).padStart(2, '0')}_session.png`);
      await browser.screenshot(fp);
      captures.push({ label: `frame_${String(stepIdx).padStart(2, '0')}_session`, path: fp, width, height });
      stepIdx++;
    }

    for (const exc of browser.exceptions) {
      issues.push(`Game JS exception: ${exc}`);
    }
    const consoleErrors = browser.consoleLogs.filter((l) => l.type === 'error');
    for (const ce of consoleErrors) {
      issues.push(`Console error: ${ce.text}`);
    }

    if (opts.open) {
      await openInDefaultApp(targetUrl);
    }

    return {
      type: 'game',
      target,
      url: targetUrl,
      captures,
      metadata: {
        ...gameInfo,
        clickedButtons,
      },
      issues,
      consoleLogs: browser.consoleLogs.slice(0, 50),
      summary: `Captured ${captures.length} gameplay session frames (${gameInfo.canvasCount} canvas element(s)); ${issues.length} issue(s) detected.`,
    };
  } finally {
    await browser.close();
    if (server && !opts.open) {
      await server.close();
    }
  }
}
