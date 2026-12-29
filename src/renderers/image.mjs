import fs from 'node:fs';
import path from 'node:path';
import { execCmd } from '../utils.mjs';
import { CDPBrowser } from '../cdp.mjs';
import { startStaticServer } from '../server.mjs';

async function getImageMetadataWithSips(imgPath) {
  const res = await execCmd('sips', [
    '-g', 'pixelWidth',
    '-g', 'pixelHeight',
    '-g', 'format',
    '-g', 'space',
    '-g', 'hasAlpha',
    imgPath,
  ]);
  if (!res.ok) return null;
  const meta = {};
  for (const line of res.stdout.split('\n')) {
    const m = line.match(/^\s*(\w+):\s*(.+)$/);
    if (m) meta[m[1]] = m[2].trim();
  }
  return {
    width: Number(meta.pixelWidth) || undefined,
    height: Number(meta.pixelHeight) || undefined,
    format: meta.format,
    colorSpace: meta.space,
    hasAlpha: meta.hasAlpha === 'yes',
  };
}

export async function compareImagesWithBrowser(imgA, imgB, outDiffPath, outSideBySidePath) {
  const [result] = await compareImagePairs([[imgA, imgB]], outDiffPath, outSideBySidePath);
  if (result.error) throw new Error(result.error);
  return result;
}

// Compares [before, after] pairs in one browser; writes diff images for the most-changed pair only.
// A pair that cannot be compared yields { error } instead of failing the others.
export async function compareImagePairs(pairs, outDiffPath, outSideBySidePath) {
  const server = await startStaticServer(path.dirname(path.resolve(pairs[0][0])), {
    '/img': (req, res, url) => {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      fs.createReadStream(pairs[url.searchParams.get('pair')][url.searchParams.get('side')]).pipe(res);
    },
    '/compare.html': {
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><body style="margin:0;background:#111;color:#eee;font-family:sans-serif">
        <canvas id="diff"></canvas>
        <canvas id="sbs"></canvas>
        <script>
          window.__runCompare = async (pair, withImages) => {
            const load = (src) => new Promise((res, rej) => {
              const i = new Image();
              i.onload = () => res(i);
              i.onerror = rej;
              i.src = src;
            });
            const [a, b] = await Promise.all([load('/img?side=0&pair=' + pair), load('/img?side=1&pair=' + pair)]);
            const w = Math.max(a.naturalWidth, b.naturalWidth);
            const h = Math.max(a.naturalHeight, b.naturalHeight);
            // Chrome silently returns blank canvases past these limits, which would read as "identical".
            const scale = withImages ? 3 : 1;
            if (w * scale > 65535 || h > 65535 || w * scale * h > 268435456) {
              throw new Error('Capture too large to diff (' + w + 'x' + h + ')');
            }
            const ca = document.createElement('canvas'); ca.width = w; ca.height = h;
            const cb = document.createElement('canvas'); cb.width = w; cb.height = h;
            const xa = ca.getContext('2d'); xa.drawImage(a, 0, 0);
            const xb = cb.getContext('2d'); xb.drawImage(b, 0, 0);
            const da = xa.getImageData(0, 0, w, h).data;
            const db = xb.getImageData(0, 0, w, h).data;

            const cdiff = document.getElementById('diff');
            cdiff.width = w; cdiff.height = h;
            const xdiff = cdiff.getContext('2d');
            const out = xdiff.createImageData(w, h);
            let diffPixels = 0;
            let totalAbs = 0;
            const totalPixels = w * h;
            for (let i = 0; i < da.length; i += 4) {
              const dr = Math.abs(da[i] - db[i]);
              const dg = Math.abs(da[i+1] - db[i+1]);
              const dbv = Math.abs(da[i+2] - db[i+2]);
              const delta = (dr + dg + dbv) / 3;
              totalAbs += delta;
              if (delta > 8) {
                diffPixels++;
                out.data[i] = 255;
                out.data[i+1] = 0;
                out.data[i+2] = 160;
                out.data[i+3] = 255;
              } else {
                out.data[i] = Math.floor(db[i] * 0.35);
                out.data[i+1] = Math.floor(db[i+1] * 0.35);
                out.data[i+2] = Math.floor(db[i+2] * 0.35);
                out.data[i+3] = 255;
              }
            }
            xdiff.putImageData(out, 0, 0);

            const resized = a.naturalWidth !== b.naturalWidth || a.naturalHeight !== b.naturalHeight;
            // Never round a real change down to 0.
            const diffPercent = diffPixels || resized
              ? Math.max(0.001, Number(((diffPixels / totalPixels) * 100).toFixed(3)))
              : 0;
            const metrics = {
              widthA: a.naturalWidth,
              heightA: a.naturalHeight,
              widthB: b.naturalWidth,
              heightB: b.naturalHeight,
              diffPercent,
              meanAbsError: Number((totalAbs / totalPixels).toFixed(3)),
            };
            if (!withImages) return metrics;

            const csbs = document.getElementById('sbs');
            csbs.width = w * 3; csbs.height = h;
            const xsbs = csbs.getContext('2d');
            xsbs.drawImage(ca, 0, 0);
            xsbs.drawImage(cb, w, 0);
            xsbs.drawImage(cdiff, w * 2, 0);

            return {
              ...metrics,
              diffDataUrl: cdiff.toDataURL('image/png'),
              sbsDataUrl: csbs.toDataURL('image/png'),
            };
          };
        </script>
      </body></html>`,
    },
  });

  const browser = await CDPBrowser.launch({ headless: true, width: 1200, height: 800 });
  try {
    await browser.navigate(`${server.url}/compare.html`, 300);
    const results = [];
    for (let i = 0; i < pairs.length; i++) {
      results.push(
        await browser
          .evaluate(`window.__runCompare(${i}, false)`)
          .catch((err) => ({ error: err.message.split('\n')[0] }))
      );
    }
    const pct = (r) => r.diffPercent ?? -1;
    const worst = results.reduce((w, r, i) => (pct(r) > pct(results[w]) ? i : w), 0);
    if (results[worst].error) return results;
    const res = await browser.evaluate(`window.__runCompare(${worst}, true)`).catch((err) => {
      if (/too large to diff/.test(err.message)) return null; // metrics fit, 3-up image does not
      throw err;
    });
    if (!res) return results;
    const diffB64 = res.diffDataUrl.replace(/^data:image\/png;base64,/, '');
    const sbsB64 = res.sbsDataUrl.replace(/^data:image\/png;base64,/, '');
    fs.writeFileSync(outDiffPath, Buffer.from(diffB64, 'base64'));
    fs.writeFileSync(outSideBySidePath, Buffer.from(sbsB64, 'base64'));
    return results;
  } finally {
    await browser.close();
    await server.close();
  }
}

async function inspectImageWithBrowser(imgPath, outPngPath) {
  const server = await startStaticServer(path.dirname(imgPath), {
    '/target': (req, res) => {
      res.writeHead(200);
      fs.createReadStream(imgPath).pipe(res);
    },
    '/probe.html': {
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><body><script>
        window.__probe = () => new Promise((res, rej) => {
          const i = new Image();
          i.onload = () => {
            const c = document.createElement('canvas');
            c.width = i.naturalWidth; c.height = i.naturalHeight;
            c.getContext('2d').drawImage(i, 0, 0);
            res({ width: i.naturalWidth, height: i.naturalHeight, dataUrl: c.toDataURL('image/png') });
          };
          i.onerror = () => rej(new Error('Failed to decode image in browser'));
          i.src = '/target';
        });
      </script></body></html>`,
    },
  });
  const browser = await CDPBrowser.launch({ headless: true, width: 1200, height: 800 });
  try {
    await browser.navigate(`${server.url}/probe.html`, 200);
    const info = await browser.evaluate('window.__probe()');
    if (outPngPath) {
      const b64 = info.dataUrl.replace(/^data:image\/png;base64,/, '');
      fs.writeFileSync(outPngPath, Buffer.from(b64, 'base64'));
    }
    return { width: info.width, height: info.height };
  } finally {
    await browser.close();
    await server.close();
  }
}

export async function inspectImage(target, ctx, opts = {}) {
  const abs = path.resolve(target);
  const ext = path.extname(abs).toLowerCase();
  const stat = fs.statSync(abs);
  const captures = [];
  const issues = [];

  let meta = (process.platform === 'darwin' ? await getImageMetadataWithSips(abs) : null) || {};
  meta.bytes = stat.size;

  const previewPath = path.join(ctx.runDir, 'preview.png');
  if (ext === '.svg') {
    const server = await startStaticServer(path.dirname(abs));
    const browser = await CDPBrowser.launch({ headless: true, width: 1200, height: 900 });
    try {
      await browser.navigate(`${server.url}/${encodeURIComponent(path.basename(abs))}`, 400);
      await browser.screenshot(previewPath, { fullPage: true });
      if (!meta.width) {
        const dims = await browser.evaluate('({ width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight })');
        meta.width = dims.width;
        meta.height = dims.height;
      }
    } finally {
      await browser.close();
      await server.close();
    }
  } else if (process.platform === 'darwin') {
    if (ext === '.png') {
      fs.copyFileSync(abs, previewPath);
    } else {
      const conv = await execCmd('sips', ['-s', 'format', 'png', abs, '--out', previewPath]);
      if (!conv.ok) fs.copyFileSync(abs, previewPath);
    }
  } else {
    const probed = await inspectImageWithBrowser(abs, previewPath);
    meta.width = meta.width || probed.width;
    meta.height = meta.height || probed.height;
    meta.format = ext.replace('.', '');
  }

  captures.push({
    label: 'full_resolution_preview',
    path: previewPath,
    width: meta.width,
    height: meta.height,
  });

  if (stat.size === 0) {
    issues.push('Image file is 0 bytes');
  }

  let comparison = null;
  const compareTarget = opts.compare || (opts.compareLast && ctx.previousRun?.captures?.[0]?.path);
  if (compareTarget && fs.existsSync(compareTarget)) {
    const diffPath = path.join(ctx.runDir, 'diff.png');
    const sbsPath = path.join(ctx.runDir, 'side_by_side.png');
    comparison = await compareImagesWithBrowser(compareTarget, previewPath, diffPath, sbsPath);
    captures.push({ label: 'visual_diff', path: diffPath });
    captures.push({ label: 'side_by_side', path: sbsPath });
    if (comparison.widthA !== comparison.widthB || comparison.heightA !== comparison.heightB) {
      issues.push(
        `Image dimensions changed: ${comparison.widthA}x${comparison.heightA} -> ${comparison.widthB}x${comparison.heightB}`
      );
    }
  }

  return {
    type: 'image',
    target: abs,
    captures,
    metadata: { ...meta, comparison },
    issues,
    summary: `Inspected image (${meta.width || '?'}x${meta.height || '?'}, ${meta.bytes} bytes)${
      comparison ? `; diff=${comparison.diffPercent}%` : ''
    }.`,
  };
}
