// Automated visual bug detection evaluated inside the live rendered page (CDP Runtime.evaluate)

export const VISUAL_AUDIT_SCRIPT = `(() => {
  const issues = [];
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  function parseRgb(str) {
    const m = str && str.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);
    if (!m) return null;
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] !== undefined ? Number(m[4]) : 1 };
  }

  function luminance({ r, g, b }) {
    const [rs, gs, bs] = [r, g, b].map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * rs + 0.7152 * gs + 0.0722 * bs;
  }

  function contrastRatio(c1, c2) {
    const l1 = luminance(c1);
    const l2 = luminance(c2);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  function effectiveBg(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const bg = parseRgb(getComputedStyle(cur).backgroundColor);
      if (bg && bg.a > 0.15) return bg;
      cur = cur.parentElement;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  }

  function shortSel(el) {
    if (el.id) return '#' + el.id;
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2).join('.')
      : '';
    return el.tagName.toLowerCase() + (cls ? '.' + cls : '');
  }

  function isVisible(el) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  }

  // 1. Clipped text & off-screen elements
  const textEls = Array.from(document.querySelectorAll('h1,h2,h3,h4,p,a,button,span,label,li'));
  let clippedCount = 0;
  let lowContrastCount = 0;
  let offscreenCount = 0;

  for (const el of textEls) {
    if (!isVisible(el)) continue;
    const text = (el.innerText || '').trim();
    if (!text) continue;
    const cs = getComputedStyle(el);
    const rect = el.getBoundingClientRect();

    // Clipped text check
    if ((cs.overflowX === 'hidden' || cs.overflow === 'hidden') && el.scrollWidth > el.clientWidth + 2) {
      if (clippedCount < 5) {
        issues.push({
          kind: 'clipped-text',
          severity: 'warn',
          selector: shortSel(el),
          detail: \`Text clipped horizontally (\${el.scrollWidth}px > \${el.clientWidth}px): "\${text.slice(0, 32)}"\`,
        });
      }
      clippedCount++;
    }

    // Off-screen horizontal check
    if (rect.right > vw + 2 || rect.left < -2) {
      if (offscreenCount < 5) {
        issues.push({
          kind: 'offscreen-element',
          severity: 'error',
          selector: shortSel(el),
          detail: \`Element extends outside viewport (\${Math.round(rect.left)}..\${Math.round(rect.right)}px vs \${vw}px)\`,
        });
      }
      offscreenCount++;
    }

    // Low contrast check (only direct text-bearing elements)
    if (el.children.length === 0 && text.length > 0) {
      const fg = parseRgb(cs.color);
      const bg = effectiveBg(el);
      if (fg && bg && fg.a > 0.2) {
        const ratio = contrastRatio(fg, bg);
        const fontSize = parseFloat(cs.fontSize) || 14;
        const minRatio = fontSize >= 18 ? 3.0 : 4.5;
        if (ratio < minRatio) {
          if (lowContrastCount < 5) {
            issues.push({
              kind: 'low-contrast',
              severity: 'warn',
              selector: shortSel(el),
              detail: \`Contrast \${ratio.toFixed(2)}:1 (< \${minRatio}:1) on "\${text.slice(0, 28)}"\`,
            });
          }
          lowContrastCount++;
        }
      }
    }
  }

  // 2. Overlapping interactive elements (buttons, links, inputs)
  const interactives = Array.from(document.querySelectorAll('a,button,input,select,textarea,[role="button"]'))
    .filter(isVisible)
    .map((el) => ({ el, rect: el.getBoundingClientRect() }))
    .filter(({ rect }) => rect.top < vh * 2 && rect.bottom > 0);

  let overlapCount = 0;
  for (let i = 0; i < interactives.length; i++) {
    for (let j = i + 1; j < interactives.length; j++) {
      const a = interactives[i];
      const b = interactives[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const ix = Math.max(0, Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left));
      const iy = Math.max(0, Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top));
      if (ix > 4 && iy > 4) {
        if (overlapCount < 5) {
          issues.push({
            kind: 'overlapping-ui',
            severity: 'error',
            selector: \`\${shortSel(a.el)} <> \${shortSel(b.el)}\`,
            detail: \`Interactive elements overlap by \${Math.round(ix)}x\${Math.round(iy)}px\`,
          });
        }
        overlapCount++;
      }
    }
  }

  // 3. Distorted / stretched images
  for (const img of Array.from(document.images)) {
    if (!img.complete || img.naturalWidth === 0 || !isVisible(img)) continue;
    const r = img.getBoundingClientRect();
    const natRatio = img.naturalWidth / img.naturalHeight;
    const renRatio = r.width / r.height;
    const distortion = Math.max(natRatio / renRatio, renRatio / natRatio);
    if (distortion > 1.35) {
      issues.push({
        kind: 'distorted-image',
        severity: 'warn',
        selector: shortSel(img),
        detail: \`Aspect ratio distorted (\${img.naturalWidth}x\${img.naturalHeight} rendered at \${Math.round(r.width)}x\${Math.round(r.height)})\`,
      });
    }
  }

  // 4. Loading spinner / skeleton stuck check
  const spinnerLike = document.querySelectorAll('[class*="spinner" i],[class*="loading" i],[aria-busy="true"]').length;
  const visibleTextLen = (document.body?.innerText || '').trim().length;
  if (spinnerLike > 0 && visibleTextLen < 40) {
    issues.push({
      kind: 'stuck-loading',
      severity: 'warn',
      selector: 'body',
      detail: \`Page appears stuck in loading state (\${spinnerLike} spinner/loading element(s), \${visibleTextLen} text chars)\`,
    });
  }

  return issues;
})()`;
