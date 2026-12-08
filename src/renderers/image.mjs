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
  const dirA = path.dirname(path.resolve(imgA));
  const server = await startStaticServer(dirA, {
    '/img-a': (req, res) => {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      fs.createReadStream(imgA).pipe(res);
    },
    '/img-b': (req, res) => {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      fs.createReadStream(imgB).pipe(res);
    },
    '/compare.html': {
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><body style="margin:0;background:#111;color:#eee;font-family:sans-serif">
        <canvas id="diff"></canvas>
        <canvas id="sbs"></canvas>
        <script>
          window.__runCompare = async () => {
            const load = (src) => new Promise((res, rej) => {
              const i = new Image();
              i.onload = () => res(i);
              i.onerror = rej;
              i.src = src;
            });
            const [a, b] = await Promise.all([load('/img-a'), load('/img-b')]);
            const w = Math.max(a.naturalWidth, b.naturalWidth);
            const h = Math.max(a.naturalHeight, b.naturalHeight);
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

            const csbs = document.getElementById('sbs');
            csbs.width = w * 3; csbs.height = h;
            const xsbs = csbs.getContext('2d');
            xsbs.drawImage(ca, 0, 0);
            xsbs.drawImage(cb, w, 0);
            xsbs.drawImage(cdiff, w * 2, 0);

            return {
              widthA: a.naturalWidth,
              heightA: a.naturalHeight,
              widthB: b.naturalWidth,
              heightB: b.naturalHeight,
              diffPercent: Number(((diffPixels / totalPixels) * 100).toFixed(3)),
              meanAbsError: Number((totalAbs / totalPixels).toFixed(3)),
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
    const res = await browser.evaluate('window.__runCompare()');
    const diffB64 = res.diffDataUrl.replace(/^data:image\/png;base64,/, '');
    const sbsB64 = res.sbsDataUrl.replace(/^data:image\/png;base64,/, '');
    fs.writeFileSync(outDiffPath, Buffer.from(diffB64, 'base64'));
    fs.writeFileSync(outSideBySidePath, Buffer.from(sbsB64, 'base64'));
    return {
      widthA: res.widthA,
      heightA: res.heightA,
      widthB: res.widthB,
      heightB: res.heightB,
      diffPercent: res.diffPercent,
      meanAbsError: res.meanAbsError,
    };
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
