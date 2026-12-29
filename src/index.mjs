import fs from 'node:fs';
import path from 'node:path';
import { detectOutputType } from './detect.mjs';
import { createRunContext, saveRunResult } from './utils.mjs';
import { buildOverviewAndCheckFrames } from './composite.mjs';
import { inspectWebsite } from './renderers/website.mjs';
import { inspectGame } from './renderers/game.mjs';
import { inspectImage, compareImagePairs, compareImagesWithBrowser } from './renderers/image.mjs';
import { inspectVideo } from './renderers/video.mjs';
import { inspectDocument } from './renderers/document.mjs';
import { inspectPresentation } from './renderers/presentation.mjs';
import { inspect3D } from './renderers/model3d.mjs';

const RENDERERS = {
  website: inspectWebsite,
  game: inspectGame,
  image: inspectImage,
  video: inspectVideo,
  document: inspectDocument,
  presentation: inspectPresentation,
  '3d': inspect3D,
};

// label -> path, numbering repeated labels and skipping generated diff images.
function captureMap(captures = []) {
  const map = new Map();
  for (const c of captures) {
    if (c.label === 'visual_diff' || c.label === 'side_by_side') continue;
    let key = c.label;
    for (let n = 2; map.has(key); n++) key = `${c.label} (${n})`;
    map.set(key, c.path);
  }
  return map;
}

export async function inspect(target, opts = {}) {
  const detection = detectOutputType(target, opts.type || null);
  const ctx = createRunContext(target, opts.out);
  const renderer = RENDERERS[detection.type];
  if (!renderer) {
    throw new Error(`No renderer available for type: ${detection.type}`);
  }

  const result = await renderer(target, ctx, opts);
  result.issues = result.issues || [];

  // Build single composite overview.png (or paginated 5x5 sheets for large runs) & check for blank/frozen frames
  if (result.captures?.length >= 2 && !opts.noOverview) {
    const overviewPath = path.join(ctx.runDir, 'overview.png');
    const { overviewPath: built, overviewPages, frameIssues } = await buildOverviewAndCheckFrames(
      result.captures,
      overviewPath
    );
    if (built) {
      result.overviewPath = built;
      if (overviewPages.length > 1) {
        result.overviewPages = overviewPages;
      }
    }
    if (frameIssues?.length) {
      result.issues.push(...frameIssues);
    }
  } else if (result.captures?.length === 1) {
    result.overviewPath = result.captures[0].path;
  }

  // --compare diffs the primary capture against one image; --compare-last diffs every capture
  // against the same-named capture from this target's previous run. Images do their own diff.
  const captures = result.captures || [];
  const previous = !opts.compare && opts.compareLast ? ctx.previousRun : null;
  if (detection.type !== 'image') {
    const before = opts.compare
      ? new Map([[captures[0]?.label, opts.compare]])
      : captureMap(previous?.captures);
    const after = captureMap(captures);
    const labels = [...after.keys()].filter((l) => before.has(l) && fs.existsSync(before.get(l)));
    if (labels.length) {
      const diffPath = path.join(ctx.runDir, 'diff.png');
      const sbsPath = path.join(ctx.runDir, 'side_by_side.png');
      const results = await compareImagePairs(
        labels.map((l) => [before.get(l), after.get(l)]),
        diffPath,
        sbsPath
      );
      // null marks captures that exist in only one run or could not be compared.
      const allLabels = opts.compare ? labels : [...new Set([...after.keys(), ...before.keys()])];
      const diffs = Object.fromEntries(allLabels.map((l) => [l, null]));
      labels.forEach((l, i) => (diffs[l] = results[i].diffPercent ?? null));
      const measured = results.filter((r) => !r.error);
      if (measured.length) {
        const worst = measured.reduce((w, r) => (r.diffPercent > w.diffPercent ? r : w));
        // complete: every capture was actually compared, so a 0 means nothing changed.
        const complete = [...after.keys()].every((l) => l in diffs) && !Object.values(diffs).includes(null);
        result.metadata = { ...result.metadata, comparison: { ...worst, diffs, complete } };
      }
      if (fs.existsSync(diffPath)) {
        captures.push({ label: 'visual_diff', path: diffPath });
        captures.push({ label: 'side_by_side', path: sbsPath });
      }
    }
  }
  const comparison = result.metadata?.comparison;
  if (opts.compareLast && !opts.compare) {
    if (comparison) comparison.comparedTo = previous?.runDir;
    else result.noBaseline = true;
  }

  const status = result.issues.length === 0 ? 'pass' : 'warn';
  const saved = saveRunResult(ctx, {
    status,
    ...result,
    detectedBy: detection.reason,
  });

  if (opts.brief) {
    const { diffPercent: diffPct, diffs, comparedTo, complete = true } = saved.metadata?.comparison || {};
    const buttonResults = saved.metadata?.buttonResults || saved.metadata?.clickResults;
    return {
      status: saved.status,
      type: saved.type,
      overview: saved.overviewPath || saved.captures?.[0]?.path || null,
      ...(saved.overviewPages ? { overviewPages: saved.overviewPages } : {}),
      ...(buttonResults?.length ? { buttonResults } : {}),
      issues: saved.issues,
      ...(diffPct !== undefined ? { diffPercent: diffPct } : {}),
      ...(diffs ? { diffs } : {}),
      ...(comparedTo ? { comparedTo } : {}),
      ...(saved.noBaseline ? { noBaseline: true } : {}),
      ...(diffPct === 0 && complete && saved.issues.length === 0 ? { skipVision: true } : {}),
      summary: saved.summary,
    };
  }

  return saved;
}

export { detectOutputType, compareImagesWithBrowser };
