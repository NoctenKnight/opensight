import fs from 'node:fs';
import path from 'node:path';
import { detectOutputType } from './detect.mjs';
import { createRunContext, saveRunResult } from './utils.mjs';
import { buildOverviewAndCheckFrames } from './composite.mjs';
import { inspectWebsite } from './renderers/website.mjs';
import { inspectGame } from './renderers/game.mjs';
import { inspectImage, compareImagesWithBrowser } from './renderers/image.mjs';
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

  // Optional --compare-last or --compare for non-image outputs (comparing primary capture)
  if (detection.type !== 'image') {
    const compareTarget = opts.compare || (opts.compareLast && ctx.previousRun?.captures?.[0]?.path);
    const currentPrimary = result.captures?.[0]?.path;
    if (compareTarget && currentPrimary && fs.existsSync(compareTarget) && fs.existsSync(currentPrimary)) {
      const diffPath = path.join(ctx.runDir, 'diff.png');
      const sbsPath = path.join(ctx.runDir, 'side_by_side.png');
      const cmp = await compareImagesWithBrowser(compareTarget, currentPrimary, diffPath, sbsPath);
      result.captures.push({ label: 'visual_diff', path: diffPath });
      result.captures.push({ label: 'side_by_side', path: sbsPath });
      result.metadata = { ...result.metadata, comparison: cmp };
    }
  }

  const status = result.issues.length === 0 ? 'pass' : 'warn';
  const saved = saveRunResult(ctx, {
    status,
    ...result,
    detectedBy: detection.reason,
  });

  if (opts.brief) {
    const diffPct = saved.metadata?.comparison?.diffPercent;
    const buttonResults = saved.metadata?.buttonResults || saved.metadata?.clickResults;
    return {
      status: saved.status,
      type: saved.type,
      overview: saved.overviewPath || saved.captures?.[0]?.path || null,
      ...(saved.overviewPages ? { overviewPages: saved.overviewPages } : {}),
      ...(buttonResults?.length ? { buttonResults } : {}),
      issues: saved.issues,
      ...(diffPct !== undefined ? { diffPercent: diffPct } : {}),
      ...(diffPct === 0 && saved.issues.length === 0 ? { skipVision: true } : {}),
      summary: saved.summary,
    };
  }

  return saved;
}

export { detectOutputType, compareImagesWithBrowser };
