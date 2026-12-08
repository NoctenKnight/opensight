import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { inspect } from './index.mjs';
import { findFreePort, isDirectory, openInDefaultApp } from './utils.mjs';

function renderDashboardHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Opensight Live Watch</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #0b1120; color: #e2e8f0; }
    header { display: flex; align-items: center; justify-content: space-between; padding: 14px 24px; background: #0f172a; border-bottom: 1px solid #1e293b; }
    .brand { font-weight: 700; font-size: 16px; color: #38bdf8; }
    .badge { padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; }
    .pass { background: #064e3b; color: #6ee7b7; }
    .warn { background: #78350f; color: #fcd34d; }
    main { padding: 20px 24px; display: grid; grid-template-columns: 1fr 360px; gap: 20px; }
    @media (max-width: 960px) { main { grid-template-columns: 1fr; } }
    .panel { background: #0f172a; border: 1px solid #1e293b; border-radius: 12px; padding: 16px; }
    h2 { margin: 0 0 12px; font-size: 14px; text-transform: uppercase; letter-spacing: 0.05em; color: #94a3b8; }
    img { max-width: 100%; border-radius: 8px; border: 1px solid #1e293b; display: block; }
    ul { margin: 0; padding-left: 18px; font-size: 13px; line-height: 1.55; }
    li { margin-bottom: 6px; }
    .meta { font-size: 12px; color: #94a3b8; margin-bottom: 12px; }
    .thumbs { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 10px; margin-top: 14px; }
    .thumb-label { font-size: 11px; color: #94a3b8; margin-top: 4px; }
  </style>
</head>
<body>
  <header>
    <div><span class="brand">OPENSIGHT</span> <span id="target" style="margin-left:10px;color:#94a3b8;font-size:13px">Starting...</span></div>
    <span id="status" class="badge pass">READY</span>
  </header>
  <main>
    <section class="panel">
      <h2>Visual Overview</h2>
      <div id="meta" class="meta">Waiting for first capture...</div>
      <div id="overview-wrap"></div>
      <div id="thumbs" class="thumbs"></div>
    </section>
    <aside class="panel">
      <h2>Detected Issues</h2>
      <ul id="issues"><li>None yet</li></ul>
    </aside>
  </main>
  <script>
    function applyReport(r) {
      document.getElementById('target').textContent = r.target + ' (' + r.type + ')';
      const st = document.getElementById('status');
      st.textContent = (r.status || 'pass').toUpperCase();
      st.className = 'badge ' + (r.status === 'warn' ? 'warn' : 'pass');
      document.getElementById('meta').textContent = r.summary + ' · ' + new Date(r.timestamp).toLocaleTimeString();

      const ovWrap = document.getElementById('overview-wrap');
      if (r.overviewPath) {
        ovWrap.innerHTML = '<img src="/file?p=' + encodeURIComponent(r.overviewPath) + '&t=' + Date.now() + '" />';
      }

      const thumbs = document.getElementById('thumbs');
      thumbs.innerHTML = (r.captures || []).map(c =>
        '<div><img src="/file?p=' + encodeURIComponent(c.path) + '&t=' + Date.now() + '" /><div class="thumb-label">' + c.label + '</div></div>'
      ).join('');

      const iss = document.getElementById('issues');
      if (r.issues && r.issues.length) {
        iss.innerHTML = r.issues.map(i => '<li>' + i.replace(/</g, '&lt;') + '</li>').join('');
      } else {
        iss.innerHTML = '<li style="color:#6ee7b7">No visual or runtime issues detected.</li>';
      }
    }

    fetch('/latest.json').then(r => r.json()).then(d => { if (d && d.type) applyReport(d); }).catch(() => {});
    const es = new EventSource('/events');
    es.onmessage = (e) => applyReport(JSON.parse(e.data));
  </script>
</body>
</html>`;
}

export async function startWatchMode(target, opts = {}) {
  const absTarget = /^https?:\/\//i.test(target) ? target : path.resolve(target);
  const watchRoot = /^https?:\/\//i.test(target)
    ? null
    : isDirectory(absTarget) ? absTarget : path.dirname(absTarget);

  const port = await findFreePort();
  const clients = new Set();
  let latestReport = null;
  let running = false;
  let queued = false;

  const server = http.createServer((req, res) => {
    const u = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    if (u.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderDashboardHtml());
      return;
    }
    if (u.pathname === '/latest.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(latestReport || {}));
      return;
    }
    if (u.pathname === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(':\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (u.pathname === '/file') {
      const p = u.searchParams.get('p');
      if (p && fs.existsSync(p)) {
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
        fs.createReadStream(p).pipe(res);
        return;
      }
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const dashboardUrl = `http://127.0.0.1:${port}`;
  console.log(`[opensight watch] Live dashboard: ${dashboardUrl}`);
  if (opts.open) {
    await openInDefaultApp(dashboardUrl);
  }

  async function runOnce(compareLast = false) {
    if (running) {
      queued = true;
      return;
    }
    running = true;
    try {
      const report = await inspect(target, { ...opts, brief: false, compareLast });
      latestReport = report;
      console.log(`[opensight watch] ${report.status.toUpperCase()} — ${report.summary}`);
      if (report.issues?.length) {
        for (const iss of report.issues) console.log(`  ! ${iss}`);
      }
      const payload = `data: ${JSON.stringify(report)}\n\n`;
      for (const c of clients) {
        try { c.write(payload); } catch {}
      }
    } catch (err) {
      console.error(`[opensight watch error] ${err.message}`);
    } finally {
      running = false;
      if (queued) {
        queued = false;
        runOnce(true);
      }
    }
  }

  await runOnce(false);

  let timer = null;
  if (watchRoot) {
    console.log(`[opensight watch] Watching ${watchRoot} for changes... (Ctrl+C to stop)`);
    fs.watch(watchRoot, { recursive: true }, (eventType, filename) => {
      if (!filename) return;
      if (/(\.opensight|node_modules|\.git|\.godot|_godot_movie)/i.test(filename)) return;
      clearTimeout(timer);
      timer = setTimeout(() => runOnce(true), 450);
    });
  } else {
    const interval = Number(opts.interval || 5000);
    console.log(`[opensight watch] Polling ${target} every ${interval}ms... (Ctrl+C to stop)`);
    setInterval(() => runOnce(true), interval);
  }
}
