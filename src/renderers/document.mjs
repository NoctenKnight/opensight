import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CDPBrowser } from '../cdp.mjs';
import { startStaticServer } from '../server.mjs';
import { readZipEntries } from '../zip.mjs';
import { ensureDir, execCmd, fileExists, openInDefaultApp } from '../utils.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export async function ensurePdfHelper() {
  const cacheDir = path.join(os.homedir(), '.cache', 'opensight');
  ensureDir(cacheDir);
  const binPath = path.join(cacheDir, 'pdf_render');
  const srcPath = path.resolve(__dirname, '../native/pdf_render.swift');
  if (!fileExists(binPath) || fs.statSync(srcPath).mtimeMs > fs.statSync(binPath).mtimeMs) {
    const res = await execCmd('swiftc', ['-O', srcPath, '-o', binPath]);
    if (!res.ok) {
      throw new Error(`Failed to compile pdf_render.swift: ${res.stderr}`);
    }
  }
  return binPath;
}

export async function renderPdfPages(pdfPath, outDir, maxPages = 12, prefix = 'page') {
  if (process.platform === 'darwin') {
    const helper = await ensurePdfHelper();
    const res = await execCmd(helper, [pdfPath, outDir, String(maxPages), prefix]);
    if (!res.ok) throw new Error(`PDF render failed: ${res.stderr}`);
    return JSON.parse(res.stdout);
  }

  const outPrefix = path.join(outDir, prefix);
  const ppm = await execCmd('pdftoppm', ['-png', '-r', '150', '-f', '1', '-l', String(maxPages), pdfPath, outPrefix]);
  if (ppm.ok) {
    const files = fs
      .readdirSync(outDir)
      .filter((f) => f.startsWith(`${prefix}-`) && f.endsWith('.png'))
      .sort();
    return {
      pageCount: files.length,
      renderedPages: files.map((f, idx) => ({
        page: idx + 1,
        path: path.join(outDir, f),
      })),
    };
  }

  // Fallback: render PDF via Chrome's built-in PDF viewer
  const server = await startStaticServer(path.dirname(pdfPath), {
    '/doc.pdf': (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      fs.createReadStream(pdfPath).pipe(res);
    },
  });
  const browser = await CDPBrowser.launch({ headless: true, width: 1100, height: 1400 });
  try {
    await browser.navigate(`${server.url}/doc.pdf#page=1&toolbar=0&navpanes=0`, 1000);
    const outPath = path.join(outDir, `${prefix}_01.png`);
    await browser.screenshot(outPath);
    return {
      pageCount: 1,
      renderedPages: [{ page: 1, width: 1100, height: 1400, path: outPath }],
    };
  } finally {
    await browser.close();
    await server.close();
  }
}

function docxToHtml(docxPath) {
  const entries = readZipEntries(docxPath);
  const docEntry = entries.get('word/document.xml');
  if (!docEntry) throw new Error('word/document.xml not found in DOCX');
  const xml = docEntry().toString('utf8');
  const paras = xml.match(/<w:p[\s\S]*?<\/w:p>/g) || [];
  const lines = paras.map((p) => {
    const texts = [];
    const re = /<w:t[^>]*>([\s\S]*?)<\/w:t>/g;
    let m;
    while ((m = re.exec(p)) !== null) texts.push(m[1]);
    const joined = texts.join('').trim();
    if (!joined) return '';
    const isHeading = /<w:pStyle\s+w:val="Heading[1-3]/i.test(p);
    return isHeading ? `<h2>${escapeHtml(joined)}</h2>` : `<p>${escapeHtml(joined)}</p>`;
  }).filter(Boolean);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 820px; margin: 48px auto; padding: 0 32px; line-height: 1.6; color: #111; background: #fff; }
  </style></head><body>${lines.join('\n') || '<p>(Empty document)</p>'}</body></html>`;
}

function rtfToHtml(rtfPath) {
  const raw = fs.readFileSync(rtfPath, 'utf8');
  const text = raw
    .replace(/\\par[d]?/g, '\n')
    .replace(/\{\\[^{}]*\}/g, '')
    .replace(/\\[a-z]+\d*\s?/gi, '')
    .replace(/[{}]/g, '')
    .trim();
  return `<!doctype html><html><body style="font-family:system-ui,sans-serif;white-space:pre-wrap;max-width:820px;margin:48px auto;padding:0 32px;background:#fff;color:#111">${escapeHtml(text)}</body></html>`;
}

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function markdownToSimpleHtml(mdText, title) {
  const lines = mdText.split(/\r?\n/);
  const htmlLines = [];
  let inCode = false;
  for (const line of lines) {
    if (line.startsWith('```')) {
      inCode = !inCode;
      htmlLines.push(inCode ? '<pre><code>' : '</code></pre>');
      continue;
    }
    if (inCode) {
      htmlLines.push(escapeHtml(line));
      continue;
    }
    if (line.startsWith('### ')) htmlLines.push(`<h3>${escapeHtml(line.slice(4))}</h3>`);
    else if (line.startsWith('## ')) htmlLines.push(`<h2>${escapeHtml(line.slice(3))}</h2>`);
    else if (line.startsWith('# ')) htmlLines.push(`<h1>${escapeHtml(line.slice(2))}</h1>`);
    else if (line.startsWith('- ') || line.startsWith('* ')) htmlLines.push(`<li>${escapeHtml(line.slice(2))}</li>`);
    else if (line.trim() === '') htmlLines.push('<br/>');
    else htmlLines.push(`<p>${escapeHtml(line)}</p>`);
  }
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; max-width: 820px; margin: 48px auto; padding: 0 32px; line-height: 1.65; color: #1a1a1a; background: #fff; }
    h1, h2, h3 { margin-top: 1.4em; line-height: 1.25; }
    pre { background: #f4f5f7; padding: 14px; border-radius: 8px; overflow-x: auto; font-size: 13px; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  </style></head><body>${htmlLines.join('\n')}</body></html>`;
}

export async function inspectDocument(target, ctx, opts = {}) {
  const abs = path.resolve(target);
  const ext = path.extname(abs).toLowerCase();
  const maxPages = Number(opts.pages || 12);
  const captures = [];
  const issues = [];
  let metadata = { format: ext.replace('.', ''), bytes: fs.statSync(abs).size };

  if (ext === '.pdf') {
    const info = await renderPdfPages(abs, ctx.runDir, maxPages, 'page');
    metadata.pageCount = info.pageCount;
    for (const p of info.renderedPages) {
      captures.push({
        label: `page_${String(p.page).padStart(2, '0')}`,
        path: p.path,
        width: p.width,
        height: p.height,
        page: p.page,
      });
    }
  } else if (ext === '.docx' || ext === '.doc' || ext === '.rtf') {
    const htmlTmp = path.join(ctx.runDir, '_doc.html');
    if (process.platform === 'darwin') {
      const conv = await execCmd('textutil', ['-convert', 'html', '-output', htmlTmp, abs]);
      if (!conv.ok) throw new Error(`Document conversion failed: ${conv.stderr}`);
    } else {
      const conv = await execCmd('soffice', ['--headless', '--convert-to', 'html', '--outdir', ctx.runDir, abs]);
      const genHtml = path.join(ctx.runDir, `${path.basename(abs, ext)}.html`);
      if (conv.ok && fileExists(genHtml)) {
        fs.renameSync(genHtml, htmlTmp);
      } else if (ext === '.docx') {
        fs.writeFileSync(htmlTmp, docxToHtml(abs));
      } else if (ext === '.rtf') {
        fs.writeFileSync(htmlTmp, rtfToHtml(abs));
      } else {
        throw new Error(`Legacy ${ext} rendering on Linux/Windows requires LibreOffice (soffice).`);
      }
    }
    const server = await startStaticServer(ctx.runDir);
    const browser = await CDPBrowser.launch({ headless: true, width: 1000, height: 1200 });
    try {
      await browser.navigate(`${server.url}/_doc.html`, 400);
      const outPath = path.join(ctx.runDir, 'page_01.png');
      await browser.screenshot(outPath, { fullPage: true });
      captures.push({ label: 'page_01', path: outPath, page: 1 });
    } finally {
      await browser.close();
      await server.close();
    }
  } else {
    const raw = fs.readFileSync(abs, 'utf8');
    const html = ext === '.txt'
      ? `<!doctype html><html><body style="font-family:ui-monospace,monospace;white-space:pre-wrap;padding:40px;max-width:900px;margin:0 auto;background:#fff;color:#111">${escapeHtml(raw)}</body></html>`
      : markdownToSimpleHtml(raw, path.basename(abs));
    const server = await startStaticServer(path.dirname(abs), {
      '/doc.html': { contentType: 'text/html; charset=utf-8', body: html },
    });
    const browser = await CDPBrowser.launch({ headless: true, width: 1000, height: 1200 });
    try {
      await browser.navigate(`${server.url}/doc.html`, 400);
      const outPath = path.join(ctx.runDir, 'page_01.png');
      await browser.screenshot(outPath, { fullPage: true });
      captures.push({ label: 'page_01', path: outPath, page: 1 });
    } finally {
      await browser.close();
      await server.close();
    }
  }

  if (captures.length === 0) {
    issues.push('No document pages could be rendered');
  }
  if (opts.open) {
    await openInDefaultApp(abs);
  }

  return {
    type: 'document',
    target: abs,
    captures,
    metadata,
    issues,
    summary: `Rendered ${captures.length} document page preview(s)${metadata.pageCount ? ` (total ${metadata.pageCount} pages)` : ''}.`,
  };
}
