import fs from 'node:fs';
import path from 'node:path';
import { CDPBrowser } from './cdp.mjs';
import { startStaticServer } from './server.mjs';
import { fileExists } from './utils.mjs';

/**
 * Combines capture PNGs into labeled contact-sheet PNGs (up to 25 per sheet, 5x5 grid)
 * and checks each frame for blank/solid-color renders or frozen duplicate frames.
 */
export async function buildOverviewAndCheckFrames(captures, outOverviewPath) {
  const valid = (captures || []).filter((c) => c.path && fileExists(c.path));
  if (valid.length === 0) return { overviewPath: null, overviewPages: [], frameIssues: [] };

  const perSheet = 25;
  const pageCount = Math.ceil(valid.length / perSheet);
  const overviewPages = [];
  const allStats = [];

  const routes = {
    '/sheet.html': {
      contentType: 'text/html; charset=utf-8',
      body: `<!doctype html><html><body style="margin:0;background:#0f172a">
        <canvas id="c"></canvas>
        <script>
          window.__buildSheet = async (items) => {
            const imgs = await Promise.all(items.map((it) => new Promise((res, rej) => {
              const img = new Image();
              img.onload = () => res({ img, label: it.label });
              img.onerror = rej;
              img.src = '/cap/' + it.globalIdx;
            })));

            const n = imgs.length;
            const cols = n <= 2 ? n : n <= 9 ? Math.min(3, Math.ceil(Math.sqrt(n))) : Math.min(5, Math.ceil(Math.sqrt(n)));
            const rows = Math.ceil(n / cols);
            const cellW = cols <= 3 ? 520 : 340;
            const cellH = cols <= 3 ? 340 : 210;
            const pad = 12;
            const headerH = 24;

            const canvas = document.getElementById('c');
            canvas.width = cols * (cellW + pad) + pad;
            canvas.height = rows * (cellH + headerH + pad) + pad;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = '#0f172a';
            ctx.fillRect(0, 0, canvas.width, canvas.height);

            const frameStats = [];
            for (let i = 0; i < n; i++) {
              const { img, label } = imgs[i];
              const col = i % cols;
              const row = Math.floor(i / cols);
              const x = pad + col * (cellW + pad);
              const y = pad + row * (cellH + headerH + pad);

              ctx.fillStyle = '#1e293b';
              ctx.fillRect(x, y, cellW, headerH);
              ctx.fillStyle = '#e2e8f0';
              ctx.font = 'bold 12px -apple-system, BlinkMacSystemFont, sans-serif';
              ctx.fillText(label, x + 8, y + 16);

              ctx.fillStyle = '#020617';
              ctx.fillRect(x, y + headerH, cellW, cellH);
              const scale = Math.min(cellW / img.naturalWidth, cellH / img.naturalHeight);
              const dw = Math.round(img.naturalWidth * scale);
              const dh = Math.round(img.naturalHeight * scale);
              const dx = x + Math.floor((cellW - dw) / 2);
              const dy = y + headerH + Math.floor((cellH - dh) / 2);
              ctx.drawImage(img, dx, dy, dw, dh);

              const sc = document.createElement('canvas');
              sc.width = 64; sc.height = 36;
              const sctx = sc.getContext('2d');
              sctx.drawImage(img, 0, 0, 64, 36);
              const data = sctx.getImageData(0, 0, 64, 36).data;
              let sum = 0, sumSq = 0;
              let hash = '';
              for (let p = 0; p < data.length; p += 4) {
                const lum = 0.299 * data[p] + 0.587 * data[p+1] + 0.114 * data[p+2];
                sum += lum;
                sumSq += lum * lum;
                if (p % 64 === 0) hash += Math.round(lum / 16).toString(16);
              }
              const pxCount = data.length / 4;
              const mean = sum / pxCount;
              const std = Math.sqrt(Math.max(0, sumSq / pxCount - mean * mean));
              frameStats.push({ label, std: Number(std.toFixed(2)), hash });
            }

            return { dataUrl: canvas.toDataURL('image/png'), frameStats };
          };
        </script>
      </body></html>`,
    },
  };

  valid.forEach((c, idx) => {
    routes[`/cap/${idx}`] = (req, res) => {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      fs.createReadStream(c.path).pipe(res);
    };
  });

  const server = await startStaticServer(path.dirname(valid[0].path), routes);
  const browser = await CDPBrowser.launch({ headless: true, width: 1400, height: 900 });
  try {
    await browser.navigate(`${server.url}/sheet.html`, 200);
    for (let p = 0; p < pageCount; p++) {
      const slice = valid.slice(p * perSheet, (p + 1) * perSheet).map((c, idx) => ({
        label: c.label,
        globalIdx: p * perSheet + idx,
      }));
      const res = await browser.evaluate(`window.__buildSheet(${JSON.stringify(slice)})`);
      const b64 = res.dataUrl.replace(/^data:image\/png;base64,/, '');
      const pagePath =
        p === 0
          ? outOverviewPath
          : outOverviewPath.replace(/\.png$/i, `_${String(p + 1).padStart(2, '0')}.png`);
      fs.writeFileSync(pagePath, Buffer.from(b64, 'base64'));
      overviewPages.push(pagePath);
      allStats.push(...res.frameStats);
    }

    const frameIssues = [];
    for (const fsStat of allStats) {
      if (fsStat.std < 2.0) {
        frameIssues.push(`Blank/solid-color capture detected in ${fsStat.label} (pixel stddev=${fsStat.std})`);
      }
    }
    if (allStats.length >= 3) {
      const uniqueHashes = new Set(allStats.map((f) => f.hash));
      if (uniqueHashes.size === 1) {
        frameIssues.push(`All ${allStats.length} captured frames are visually identical (possible frozen render/loop)`);
      }
    }
    return { overviewPath: overviewPages[0] || null, overviewPages, frameIssues };
  } finally {
    await browser.close();
    await server.close();
  }
}
