import fs from 'node:fs';
import path from 'node:path';
import { CDPBrowser } from '../cdp.mjs';
import { startStaticServer } from '../server.mjs';
import { ensurePdfHelper } from './document.mjs';
import { execCmd, fileExists, isDirectory, openInDefaultApp } from '../utils.mjs';

export async function inspectPresentation(target, ctx, opts = {}) {
  const abs = path.resolve(target);
  const ext = isDirectory(abs) ? '.html' : path.extname(abs).toLowerCase();
  const maxSlides = Number(opts.slides || 20);
  const captures = [];
  const issues = [];
  let metadata = { format: ext.replace('.', '') };

  if (ext === '.pdf' && process.platform === 'darwin') {
    const helper = await ensurePdfHelper();
    const res = await execCmd(helper, [abs, ctx.runDir, String(maxSlides), 'slide']);
    if (!res.ok) throw new Error(`Presentation PDF render failed: ${res.stderr}`);
    const info = JSON.parse(res.stdout);
    metadata.slideCount = info.pageCount;
    for (const p of info.renderedPages) {
      captures.push({
        label: `slide_${String(p.page).padStart(2, '0')}`,
        path: p.path,
        width: p.width,
        height: p.height,
        slide: p.page,
      });
    }
  } else if (ext === '.html' || ext === '.htm') {
    const rootDir = isDirectory(abs) ? abs : path.dirname(abs);
    const fileName = isDirectory(abs) ? '' : path.basename(abs);
    const server = await startStaticServer(rootDir);
    const targetUrl = fileName ? `${server.url}/${encodeURIComponent(fileName)}` : server.url;
    const browser = await CDPBrowser.launch({ headless: true, width: 1280, height: 720 });
    try {
      await browser.navigate(targetUrl, 600);
      const deckInfo = await browser.evaluate(`(() => {
        if (window.Reveal && typeof window.Reveal.getTotalSlides === 'function') {
          return { engine: 'reveal', total: window.Reveal.getTotalSlides() };
        }
        const slideEls = document.querySelectorAll('.slide, section[data-slide], [data-marpit-svg], .remark-slide-container');
        return { engine: 'generic', total: slideEls.length || 1 };
      })()`);

      const total = Math.min(maxSlides, Math.max(1, deckInfo.total));
      metadata.engine = deckInfo.engine;
      metadata.slideCount = deckInfo.total;

      for (let i = 0; i < total; i++) {
        if (deckInfo.engine === 'reveal') {
          await browser.evaluate(`window.Reveal.slide(${i}, 0)`);
          await new Promise((r) => setTimeout(r, 250));
        } else if (i > 0) {
          await browser.pressKey('ArrowRight', 100);
          await new Promise((r) => setTimeout(r, 250));
        }
        const outPath = path.join(ctx.runDir, `slide_${String(i + 1).padStart(2, '0')}.png`);
        await browser.screenshot(outPath);
        captures.push({
          label: `slide_${String(i + 1).padStart(2, '0')}`,
          path: outPath,
          width: 1280,
          height: 720,
          slide: i + 1,
        });
      }
      for (const exc of browser.exceptions) {
        issues.push(`Presentation JS exception: ${exc}`);
      }
    } finally {
      await browser.close();
      await server.close();
    }
  } else {
    // .pptx / .key / .odp
    const soffice = await execCmd('which', ['soffice']);
    if (soffice.ok && soffice.stdout.trim()) {
      await execCmd('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', ctx.runDir, abs]);
      const pdfName = path.basename(abs, ext) + '.pdf';
      const pdfPath = path.join(ctx.runDir, pdfName);
      if (fileExists(pdfPath) && process.platform === 'darwin') {
        const helper = await ensurePdfHelper();
        const res = await execCmd(helper, [pdfPath, ctx.runDir, String(maxSlides), 'slide']);
        if (res.ok) {
          const info = JSON.parse(res.stdout);
          metadata.slideCount = info.pageCount;
          for (const p of info.renderedPages) {
            captures.push({
              label: `slide_${String(p.page).padStart(2, '0')}`,
              path: p.path,
              width: p.width,
              height: p.height,
              slide: p.page,
            });
          }
        }
      }
    } else if (process.platform === 'darwin') {
      await execCmd('qlmanage', ['-t', '-s', '1600', '-o', ctx.runDir, abs]);
      const expected = path.join(ctx.runDir, `${path.basename(abs)}.png`);
      if (fileExists(expected)) {
        const outPath = path.join(ctx.runDir, 'slide_01_preview.png');
        fs.renameSync(expected, outPath);
        captures.push({ label: 'slide_01_preview', path: outPath, slide: 1 });
      }
      issues.push('Install LibreOffice (soffice) for full multi-slide PPTX/KEY extraction; QuickLook thumbnail captured.');
    }
  }

  if (captures.length === 0) {
    issues.push('No presentation slides could be rendered');
  }
  if (opts.open) {
    await openInDefaultApp(abs);
  }

  return {
    type: 'presentation',
    target: abs,
    captures,
    metadata,
    issues,
    summary: `Inspected ${captures.length} presentation slide(s)${metadata.slideCount ? ` of ${metadata.slideCount}` : ''}.`,
  };
}
