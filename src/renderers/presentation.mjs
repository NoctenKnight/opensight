import fs from 'node:fs';
import path from 'node:path';
import { CDPBrowser } from '../cdp.mjs';
import { startStaticServer } from '../server.mjs';
import { renderPdfPages } from './document.mjs';
import { readZipEntries } from '../zip.mjs';
import { execCmd, fileExists, isDirectory, openInDefaultApp } from '../utils.mjs';

function pptxToHtmlSlides(pptxPath, maxSlides) {
  const entries = readZipEntries(pptxPath);
  const slideNames = Array.from(entries.keys())
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] || 0);
      const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] || 0);
      return na - nb;
    });

  const slides = slideNames.slice(0, maxSlides).map((name, idx) => {
    const xml = entries.get(name)().toString('utf8');
    const texts = [];
    const re = /<a:t[^>]*>([\s\S]*?)<\/a:t>/g;
    let m;
    while ((m = re.exec(xml)) !== null) {
      const t = m[1].trim();
      if (t) texts.push(t);
    }
    const title = texts[0] || `Slide ${idx + 1}`;
    const bullets = texts.slice(1).map((t) => `<li>${t.replace(/</g, '&lt;')}</li>`).join('');
    return `<section class="slide ${idx === 0 ? 'active' : ''}"><h1>${title.replace(/</g, '&lt;')}</h1>${bullets ? `<ul>${bullets}</ul>` : ''}</section>`;
  });

  return {
    total: slideNames.length,
    html: `<!doctype html><html><head><meta charset="utf-8"><style>
      body { margin:0; font-family:system-ui,-apple-system,sans-serif; background:#0f172a; color:#f8fafc; }
      .slide { display:none; width:100vw; height:100vh; box-sizing:border-box; padding:72px 88px; }
      .slide.active { display:flex; flex-direction:column; justify-content:center; }
      h1 { font-size:48px; color:#38bdf8; margin:0 0 24px; }
      ul { font-size:26px; line-height:1.5; color:#e2e8f0; }
    </style></head><body>${slides.join('\n') || '<section class="slide active"><h1>Empty Deck</h1></section>'}
    <script>
      const s = Array.from(document.querySelectorAll('.slide'));
      let i = 0;
      window.addEventListener('keydown', e => {
        if (e.key === 'ArrowRight' && i + 1 < s.length) {
          s[i].classList.remove('active'); i++; s[i].classList.add('active');
        }
      });
    </script></body></html>`,
  };
}

export async function inspectPresentation(target, ctx, opts = {}) {
  const abs = path.resolve(target);
  const ext = isDirectory(abs) ? '.html' : path.extname(abs).toLowerCase();
  const maxSlides = Number(opts.slides || 20);
  const captures = [];
  const issues = [];
  let metadata = { format: ext.replace('.', '') };

  if (ext === '.pdf') {
    const info = await renderPdfPages(abs, ctx.runDir, maxSlides, 'slide');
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
      if (fileExists(pdfPath)) {
        const info = await renderPdfPages(pdfPath, ctx.runDir, maxSlides, 'slide');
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
    } else if (ext === '.pptx') {
      const deck = pptxToHtmlSlides(abs, maxSlides);
      metadata.slideCount = deck.total;
      const server = await startStaticServer(path.dirname(abs), {
        '/deck.html': { contentType: 'text/html; charset=utf-8', body: deck.html },
      });
      const browser = await CDPBrowser.launch({ headless: true, width: 1280, height: 720 });
      try {
        await browser.navigate(`${server.url}/deck.html`, 300);
        const count = Math.min(maxSlides, Math.max(1, deck.total));
        for (let i = 0; i < count; i++) {
          if (i > 0) {
            await browser.pressKey('ArrowRight', 100);
            await new Promise((r) => setTimeout(r, 200));
          }
          const outPath = path.join(ctx.runDir, `slide_${String(i + 1).padStart(2, '0')}.png`);
          await browser.screenshot(outPath);
          captures.push({ label: `slide_${String(i + 1).padStart(2, '0')}`, path: outPath, width: 1280, height: 720, slide: i + 1 });
        }
      } finally {
        await browser.close();
        await server.close();
      }
    } else if (process.platform === 'darwin') {
      await execCmd('qlmanage', ['-t', '-s', '1600', '-o', ctx.runDir, abs]);
      const expected = path.join(ctx.runDir, `${path.basename(abs)}.png`);
      if (fileExists(expected)) {
        const outPath = path.join(ctx.runDir, 'slide_01_preview.png');
        fs.renameSync(expected, outPath);
        captures.push({ label: 'slide_01_preview', path: outPath, slide: 1 });
      }
      issues.push('Install LibreOffice (soffice) for full multi-slide KEY/ODP extraction; QuickLook thumbnail captured.');
    } else {
      issues.push(`${ext} presentation rendering requires LibreOffice (soffice) on this OS.`);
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
