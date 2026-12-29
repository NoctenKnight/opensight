import path from 'node:path';
import { CDPBrowser } from '../cdp.mjs';
import { startStaticServer } from '../server.mjs';
import { isUrl } from '../detect.mjs';
import { VISUAL_AUDIT_SCRIPT } from '../audit.mjs';
import { isDirectory, openInDefaultApp } from '../utils.mjs';

export async function inspectWebsite(target, ctx, opts = {}) {
  let server = null;
  let targetUrl = target;

  if (!isUrl(target)) {
    const abs = path.resolve(target);
    const rootDir = isDirectory(abs) ? abs : path.dirname(abs);
    const fileName = isDirectory(abs) ? '' : path.basename(abs);
    server = await startStaticServer(rootDir);
    targetUrl = fileName ? `${server.url}/${encodeURIComponent(fileName)}` : server.url;
  }

  const width = Number(opts.width || 1440);
  const height = Number(opts.height || 900);
  const waitMs = Number(opts.wait || 1000);

  const browser = await CDPBrowser.launch({ headless: true, width, height });
  const captures = [];
  const issues = [];

  try {
    await browser.navigate(targetUrl, Math.min(waitMs, 400));
    await browser.waitForStability({ maxWaitMs: Math.max(waitMs, 3000), settleMs: 450 });

    const desktopPath = path.join(ctx.runDir, 'desktop_viewport.png');
    await browser.screenshot(desktopPath, { fullPage: false });
    captures.push({ label: 'desktop_viewport', path: desktopPath, width, height });

    const auditFindings = await browser.evaluate(VISUAL_AUDIT_SCRIPT).catch(() => []);
    for (const f of auditFindings || []) {
      issues.push(`[${f.kind}] ${f.selector}: ${f.detail}`);
    }

    const fullPath = path.join(ctx.runDir, 'desktop_full.png');
    await browser.screenshot(fullPath, { fullPage: true });
    captures.push({ label: 'desktop_full', path: fullPath, width });

    const domHealth = await browser.evaluate(`(() => {
      const docEl = document.documentElement;
      const body = document.body;
      const brokenImages = Array.from(document.images)
        .filter(img => img.complete && img.naturalWidth === 0)
        .map(img => img.src || img.getAttribute('src') || '(no src)');
      const textLen = (body?.innerText || '').trim().length;
      const horizontalOverflow = docEl.scrollWidth > window.innerWidth + 1;
      return {
        title: document.title || '',
        url: location.href,
        scrollWidth: docEl.scrollWidth,
        innerWidth: window.innerWidth,
        scrollHeight: docEl.scrollHeight,
        horizontalOverflow,
        imageCount: document.images.length,
        brokenImages,
        textLength: textLen,
        headingCount: document.querySelectorAll('h1,h2,h3').length,
      };
    })()`);

    if (domHealth.horizontalOverflow) {
      issues.push(
        `Horizontal overflow detected on desktop (${domHealth.scrollWidth}px > ${domHealth.innerWidth}px)`
      );
    }
    if (domHealth.brokenImages.length > 0) {
      issues.push(`Broken images (${domHealth.brokenImages.length}): ${domHealth.brokenImages.slice(0, 5).join(', ')}`);
    }
    if (domHealth.textLength === 0) {
      issues.push('Page body has 0 visible text characters (possible blank render)');
    }

    if (!opts.noMobile) {
      await browser.setViewport(390, 844, 2, true);
      await new Promise((r) => setTimeout(r, 400));
      const mobilePath = path.join(ctx.runDir, 'mobile_viewport.png');
      await browser.screenshot(mobilePath, { fullPage: false });
      captures.push({ label: 'mobile_viewport', path: mobilePath, width: 390, height: 844 });

      const mobileOverflow = await browser.evaluate(
        `document.documentElement.scrollWidth > window.innerWidth + 1`
      );
      if (mobileOverflow) {
        issues.push('Horizontal overflow detected on mobile viewport (390px)');
      }

      // Report only what the desktop audit did not already flag.
      const seen = new Set((auditFindings || []).map((f) => `${f.kind} ${f.selector}`));
      const mobileFindings = await browser.evaluate(VISUAL_AUDIT_SCRIPT).catch(() => []);
      for (const f of mobileFindings || []) {
        if (!seen.has(`${f.kind} ${f.selector}`)) {
          issues.push(`[mobile] [${f.kind}] ${f.selector}: ${f.detail}`);
        }
      }
      await browser.setViewport(width, height, 1, false);
    }

    const clickResults = [];
    if (opts.clickAll) {
      const isLiveRemote = isUrl(targetUrl) && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/i.test(targetUrl);
      if (isLiveRemote && !opts.allowLiveClicks) {
        issues.push(
          `Skipped --click-all on live remote URL (${targetUrl}); --click-all is meant for local/test builds (pass --allow-live-clicks to override).`
        );
      } else {
        const maxClicks = Number(opts.maxClicks || 12);
        const clickWait = Number(opts.clickWait || 350);
        const extraDeny = opts.deny
          ? String(opts.deny).split(',').map((s) => s.trim()).filter(Boolean)
          : [];
        const denyWords = [
          'delete', 'remove', 'logout', 'log out', 'sign out',
          'buy', 'purchase', 'checkout', 'pay', 'subscribe',
          'unsubscribe', 'destroy', 'wipe', 'deactivate', 'close account',
          ...extraDeny,
        ];
        const denyRegexSrc = denyWords.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');

        const collectButtonsScript = `(() => {
          const denyRe = new RegExp(${JSON.stringify(denyRegexSrc)}, 'i');
          const els = Array.from(document.querySelectorAll('button,[role="button"],input[type="button"],input[type="submit"],[role="tab"],a[href^="#"]'));
          const out = [];
          for (let i = 0; i < els.length; i++) {
            const el = els[i];
            const cs = getComputedStyle(el);
            if (cs.display === 'none' || cs.visibility === 'hidden' || el.disabled) continue;
            const r = el.getBoundingClientRect();
            if (r.width < 2 || r.height < 2) continue;
            const label = (el.innerText || el.value || el.getAttribute('aria-label') || el.id || el.tagName).trim().replace(/\\s+/g, ' ').slice(0, 28);
            if (denyRe.test(label)) continue;
            out.push({ idx: out.length, label: label || ('btn_' + out.length) });
            if (out.length >= ${maxClicks}) break;
          }
          return out;
        })()`;

        const initialButtons = (await browser.evaluate(collectButtonsScript)) || [];

        for (const btn of initialButtons) {
          // Ensure we are back on the first screen if a previous click navigated away or hid this button
          const canClickDirectly = await browser.evaluate(`(() => {
            const els = Array.from(document.querySelectorAll('button,[role="button"],input[type="button"],input[type="submit"],[role="tab"],a[href^="#"]'))
              .filter(el => {
                const cs = getComputedStyle(el);
                const r = el.getBoundingClientRect();
                return cs.display !== 'none' && cs.visibility !== 'hidden' && !el.disabled && r.width >= 2 && r.height >= 2;
              });
            const match = els.find(el => (el.innerText || el.value || el.getAttribute('aria-label') || el.id || el.tagName).trim().replace(/\\s+/g, ' ').slice(0, 28) === ${JSON.stringify(btn.label)});
            return Boolean(match);
          })()`);

          if (!canClickDirectly) {
            await browser.navigate(targetUrl, 300);
            await browser.waitForStability({ maxWaitMs: 2000, settleMs: 300 });
          }

          const errBefore = browser.exceptions.length + browser.networkErrors.length;
          const stateBefore = await browser.evaluate(`({
            url: location.href,
            text: (document.body?.innerText || '').trim(),
            nodeCount: document.querySelectorAll('*').length,
          })`);

          const rect = await browser.evaluate(`(() => {
            const els = Array.from(document.querySelectorAll('button,[role="button"],input[type="button"],input[type="submit"],[role="tab"],a[href^="#"]'))
              .filter(el => {
                const cs = getComputedStyle(el);
                const r = el.getBoundingClientRect();
                return cs.display !== 'none' && cs.visibility !== 'hidden' && !el.disabled && r.width >= 2 && r.height >= 2;
              });
            const el = els.find(e => (e.innerText || e.value || e.getAttribute('aria-label') || e.id || e.tagName).trim().replace(/\\s+/g, ' ').slice(0, 28) === ${JSON.stringify(btn.label)});
            if (!el) return null;
            el.scrollIntoView({ block: 'center', inline: 'center' });
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
          })()`);

          if (!rect) {
            clickResults.push({ button: btn.label, result: 'not_found', capture: null, errors: 0 });
            continue;
          }

          await browser.click(rect.x, rect.y);
          await new Promise((r) => setTimeout(r, clickWait));

          const errAfter = browser.exceptions.length + browser.networkErrors.length;
          const stateAfter = await browser.evaluate(`({
            url: location.href,
            text: (document.body?.innerText || '').trim(),
            nodeCount: document.querySelectorAll('*').length,
          })`);

          const urlChanged = stateAfter.url !== stateBefore.url;
          const domChanged = stateAfter.text !== stateBefore.text || stateAfter.nodeCount !== stateBefore.nodeCount;
          const newErrors = errAfter - errBefore;

          let captureLabel = null;
          if (urlChanged || domChanged || newErrors > 0) {
            captureLabel = `click:${btn.label}`;
            const slug = btn.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || `btn_${btn.idx}`;
            const shotPath = path.join(ctx.runDir, `click_${String(btn.idx + 1).padStart(2, '0')}_${slug}.png`);
            await browser.screenshot(shotPath);
            captures.push({ label: captureLabel, path: shotPath, width, height });
          }

          const resultKind = newErrors > 0
            ? 'error'
            : urlChanged
              ? 'navigated'
              : domChanged
                ? 'dom_changed'
                : 'no_visible_change';

          const textSnippet = stateAfter.text
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 2)
            .join(' | ')
            .slice(0, 80);

          clickResults.push({
            button: btn.label,
            result: resultKind,
            capture: captureLabel,
            previewText: textSnippet || undefined,
            errors: newErrors,
          });

          if (newErrors > 0) {
            issues.push(`Clicking "${btn.label}" triggered ${newErrors} runtime/network error(s)`);
          }
        }
        domHealth.clickResults = clickResults;
      }
    }

    for (const exc of browser.exceptions) {
      issues.push(`JS exception: ${exc}`);
    }
    for (const err of browser.networkErrors) {
      issues.push(`Network error: ${err.status || err.errorText} (${err.url})`);
    }
    const consoleErrors = browser.consoleLogs.filter((l) => l.type === 'error');
    for (const ce of consoleErrors) {
      issues.push(`Console error: ${ce.text}`);
    }

    if (opts.open) {
      await openInDefaultApp(targetUrl);
    }

    return {
      type: 'website',
      target,
      url: targetUrl,
      captures,
      metadata: domHealth,
      issues,
      consoleLogs: browser.consoleLogs.slice(0, 50),
      summary: `Captured ${captures.length} website previews (${domHealth.title || targetUrl}); ${issues.length} issue(s) detected.`,
    };
  } finally {
    await browser.close();
    if (server && !opts.open) {
      await server.close();
    }
  }
}
