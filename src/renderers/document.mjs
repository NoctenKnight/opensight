import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CDPBrowser } from '../cdp.mjs';
import { startStaticServer } from '../server.mjs';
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

  if (ext === '.pdf' && process.platform === 'darwin') {
    const helper = await ensurePdfHelper();
    const res = await execCmd(helper, [abs, ctx.runDir, String(maxPages), 'page']);
    if (!res.ok) {
      throw new Error(`PDF render failed: ${res.stderr}`);
    }
    const info = JSON.parse(res.stdout);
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
    const conv = await execCmd('textutil', ['-convert', 'html', '-output', htmlTmp, abs]);
    if (!conv.ok) {
      throw new Error(`Document conversion failed: ${conv.stderr}`);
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
