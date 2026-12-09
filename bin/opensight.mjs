#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect, detectOutputType, compareImagesWithBrowser } from '../src/index.mjs';
import { startWatchMode } from '../src/watch.mjs';
import { createRunContext, ensureDir, execCmd, findChromeBinary, saveRunResult } from '../src/utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function printHelp() {
  console.log(`opensight - One interface through which an AI agent can inspect whatever it is creating.

Usage:
  opensight inspect <target> [options]
  opensight watch <target> [options]
  opensight <target> [options]
  opensight detect <target> [--type <type>]
  opensight compare <imageA> <imageB> [--out <dir>] [--json]
  opensight install
  opensight doctor [--json]

Supported output types:
  website       Live browser preview (URL, HTML file, or project directory)
  game          Gameplay screenshots and recorded input sessions
  video         Rendered playback metadata and frame inspection
  image         Full-resolution preview and pixel-diff comparison
  3d            Interactive model viewer and multi-angle captures
  document      Rendered page previews (PDF, Markdown, DOCX, TXT)
  presentation  Slide-by-slide inspection (HTML/Reveal, PDF, PPTX, KEY)

Options:
  --type <type>         Override auto-detected output type
  --out <dir>           Output directory (default: ./.opensight)
  --json                Print machine-readable JSON report
  --brief               Token-compact output (single overview.png + concise issues)
  --no-overview         Skip generating composite overview.png
  --open, --live        Open interactive/live preview in browser or default app
  --compare <path>      Compare primary capture against another PNG/image
  --compare-last        Compare primary capture against the previous run
  --frames <n>          Number of frames to capture (video/game)
  --every <dur>         Capture interval (e.g. 2s, 500ms, 1m) for video/game
  --start <dur>         Start time offset (e.g. 10s, 1m) for video
  --end <dur>           End time offset (e.g. 60s, 2m) for video
  --duration <dur>      Capture session duration (e.g. 5s) for games
  --max-frames <n>      Max frames cap when using --every (default: 120 video / 60 game)
  --click-all           Auto-click every visible button/tab (local/test builds only)
  --max-clicks <n>      Max buttons to click with --click-all (default: 12 website / 10 game)
  --deny <csv>          Extra button labels to skip during --click-all
  --allow-live-clicks   Allow --click-all on non-localhost URLs (use with caution)
  --timestamps <csv>    Specific video timestamps in seconds (e.g. 0,1.5,4)
  --actions <spec>      Game input script (e.g. wait:500,click:640:360,key:Space)
  --pages <n>           Max document pages to render (default: 12)
  --slides <n>          Max presentation slides to render (default: 20)
  --angles <csv>        3D camera angles (default: iso,front,back,left,right,top)
  --width <px>          Viewport width
  --height <px>         Viewport height
  --wait <ms>           Wait time after page load (ms)
  --no-mobile           Skip mobile viewport capture for websites
  -h, --help            Show help
`);
}

function parseArgs(argv) {
  const args = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === '-h' || tok === '--help') {
      opts.help = true;
    } else if (tok === '--json') {
      opts.json = true;
    } else if (tok === '--brief') {
      opts.brief = true;
    } else if (tok === '--no-overview') {
      opts.noOverview = true;
    } else if (tok === '--click-all' || tok === '--interactive') {
      opts.clickAll = true;
    } else if (tok === '--allow-live-clicks') {
      opts.allowLiveClicks = true;
    } else if (tok === '--open' || tok === '--live') {
      opts.open = true;
    } else if (tok === '--compare-last') {
      opts.compareLast = true;
    } else if (tok === '--no-mobile') {
      opts.noMobile = true;
    } else if (tok.startsWith('--')) {
      const key = tok.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      const val = argv[i + 1];
      if (val === undefined || val.startsWith('--')) {
        opts[key] = true;
      } else {
        opts[key] = val;
        i++;
      }
    } else {
      args.push(tok);
    }
  }
  return { args, opts };
}

async function runDoctor(asJson) {
  const chrome = findChromeBinary();
  const swift = await execCmd('which', ['swiftc']);
  const sips = await execCmd('which', ['sips']);
  const ql = await execCmd('which', ['qlmanage']);
  const ffmpeg = await execCmd('which', ['ffmpeg']);
  const soffice = await execCmd('which', ['soffice']);

  const status = {
    node: process.version,
    platform: process.platform,
    chrome: chrome || null,
    swiftc: swift.ok ? swift.stdout.trim() : null,
    sips: sips.ok ? sips.stdout.trim() : null,
    qlmanage: ql.ok ? ql.stdout.trim() : null,
    ffmpeg: ffmpeg.ok ? ffmpeg.stdout.trim() : null,
    soffice: soffice.ok ? soffice.stdout.trim() : null,
  };

  if (asJson) {
    console.log(JSON.stringify(status, null, 2));
  } else {
    console.log('Opensight Environment Check:');
    for (const [k, v] of Object.entries(status)) {
      console.log(`  ${k.padEnd(10)}: ${v || 'not found (optional)'}`);
    }
  }
}

async function main() {
  const { args, opts } = parseArgs(process.argv.slice(2));
  if (opts.help || args.length === 0) {
    printHelp();
    process.exit(0);
  }

  const cmd = args[0];

  if (cmd === 'doctor') {
    await runDoctor(opts.json);
    return;
  }

  if (cmd === 'install') {
    const skillSrc = path.resolve(__dirname, '../SKILL.md');
    const home = os.homedir();
    const bases = [
      path.join(home, '.gemini/config/skills'),
      path.join(home, '.claude/skills'),
      path.join(home, '.codex/skills'),
      path.join(home, '.cursor/skills'),
      path.join(home, '.config/opencode/skills'),
      path.join(home, '.agents/skills'),
    ];
    for (const base of bases) {
      const dir = path.join(base, 'opensight');
      ensureDir(dir);
      const dest = path.join(dir, 'SKILL.md');
      fs.copyFileSync(skillSrc, dest);
      console.log(`Installed skill: ${dest}`);
    }
    return;
  }

  if (cmd === 'watch') {
    const target = args[1];
    if (!target) throw new Error('Usage: opensight watch <target>');
    await startWatchMode(target, opts);
    return;
  }

  if (cmd === 'detect') {
    const target = args[1];
    if (!target) throw new Error('Missing <target> for detect');
    const info = detectOutputType(target, opts.type || null);
    if (opts.json) console.log(JSON.stringify(info, null, 2));
    else console.log(`${info.type} (${info.reason})`);
    return;
  }

  if (cmd === 'compare') {
    const imgA = args[1];
    const imgB = args[2];
    if (!imgA || !imgB) throw new Error('Usage: opensight compare <imageA> <imageB>');
    const ctx = createRunContext(`${path.basename(imgA)}_vs_${path.basename(imgB)}`, opts.out);
    const diffPath = path.join(ctx.runDir, 'diff.png');
    const sbsPath = path.join(ctx.runDir, 'side_by_side.png');
    const cmp = await compareImagesWithBrowser(path.resolve(imgA), path.resolve(imgB), diffPath, sbsPath);
    const report = saveRunResult(ctx, {
      type: 'image',
      target: [path.resolve(imgA), path.resolve(imgB)],
      captures: [
        { label: 'visual_diff', path: diffPath },
        { label: 'side_by_side', path: sbsPath },
      ],
      metadata: cmp,
      issues: [],
      summary: `Comparison complete: ${cmp.diffPercent}% pixels changed (MAE ${cmp.meanAbsError}).`,
    });
    if (opts.json) console.log(JSON.stringify(report, null, 2));
    else {
      console.log(report.summary);
      console.log(`Diff: ${diffPath}`);
      console.log(`Side-by-side: ${sbsPath}`);
    }
    return;
  }

  const target = cmd === 'inspect' ? args[1] : cmd;
  if (!target) {
    printHelp();
    process.exit(1);
  }

  const report = await inspect(target, opts);
  if (opts.json) {
    console.log(JSON.stringify(report, opts.brief ? null : 0));
  } else {
    console.log(`[opensight] ${report.type.toUpperCase()} (${report.status || 'pass'}) — ${report.summary}`);
    if (report.overview || report.overviewPath) {
      console.log(`Overview: ${report.overview || report.overviewPath}`);
    }
    if (!opts.brief && report.reportPath) {
      console.log(`Report: ${report.reportPath}`);
    }
    if (!opts.brief && report.captures) {
      console.log('Captures:');
      for (const c of report.captures) {
        console.log(`  - ${c.label}: ${c.path}`);
      }
    }
    if (report.issues?.length) {
      console.log('Issues:');
      for (const iss of report.issues) {
        console.log(`  ! ${iss}`);
      }
    }
  }
}

main().catch((err) => {
  console.error(`[opensight error] ${err.message}`);
  process.exit(1);
});
