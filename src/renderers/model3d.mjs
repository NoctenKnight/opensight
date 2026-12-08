import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CDPBrowser } from '../cdp.mjs';
import { startStaticServer } from '../server.mjs';
import { execCmd, fileExists, openInDefaultApp } from '../utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function inspect3D(target, ctx, opts = {}) {
  const abs = path.resolve(target);
  const ext = path.extname(abs).toLowerCase();
  const captures = [];
  const issues = [];
  let metadata = { format: ext.replace('.', ''), bytes: fs.statSync(abs).size };

  if (['.obj', '.stl', '.ply', '.glb'].includes(ext)) {
    const viewerHtml = fs.readFileSync(path.resolve(__dirname, '../viewers/viewer3d.html'), 'utf8');
    const server = await startStaticServer(path.dirname(abs), {
      '/viewer.html': { contentType: 'text/html; charset=utf-8', body: viewerHtml },
      '/model': (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
        fs.createReadStream(abs).pipe(res);
      },
    });

    const browser = await CDPBrowser.launch({ headless: true, width: 1024, height: 768 });
    try {
      const viewerUrl = `${server.url}/viewer.html?model=/model&ext=${encodeURIComponent(ext)}`;
      await browser.navigate(viewerUrl, 500);
      await browser.evaluate(`new Promise((resolve, reject) => {
        const start = Date.now();
        const check = () => {
          if (window.__modelReady) return resolve(true);
          if (window.__modelError) return reject(new Error(window.__modelError));
          if (Date.now() - start > 10000) return reject(new Error('3D model load timeout'));
          setTimeout(check, 50);
        };
        check();
      })`);

      const stats = await browser.evaluate('window.__modelStats');
      metadata = { ...metadata, ...stats };

      const angles = opts.angles ? opts.angles.split(',') : ['iso', 'front', 'back', 'left', 'right', 'top'];
      for (const angle of angles) {
        await browser.evaluate(`window.__setView(${JSON.stringify(angle.trim())})`);
        await new Promise((r) => setTimeout(r, 120));
        const outPath = path.join(ctx.runDir, `view_${angle.trim()}.png`);
        await browser.screenshot(outPath);
        captures.push({ label: `view_${angle.trim()}`, path: outPath, width: 1024, height: 768 });
      }

      if (stats.triangles === 0) {
        issues.push('3D model has 0 triangles');
      }
      if (opts.open) {
        await openInDefaultApp(viewerUrl);
        await new Promise((r) => setTimeout(r, 1500));
      }
    } finally {
      await browser.close();
      if (!opts.open) await server.close();
    }
  } else if (process.platform === 'darwin') {
    await execCmd('qlmanage', ['-t', '-s', '1200', '-o', ctx.runDir, abs]);
    const expected = path.join(ctx.runDir, `${path.basename(abs)}.png`);
    if (fileExists(expected)) {
      const outPath = path.join(ctx.runDir, 'view_preview.png');
      fs.renameSync(expected, outPath);
      captures.push({ label: 'view_preview', path: outPath });
    } else {
      issues.push(`QuickLook could not thumbnail ${ext} model`);
    }
    if (opts.open) {
      await openInDefaultApp(abs);
    }
  }

  return {
    type: '3d',
    target: abs,
    captures,
    metadata,
    issues,
    summary: `Rendered ${captures.length} 3D inspection view(s)${metadata.triangles ? ` (${metadata.triangles.toLocaleString()} triangles)` : ''}.`,
  };
}
