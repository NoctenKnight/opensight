import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { inspect } from '../src/index.mjs';

const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'opensight-demo-test-'));

async function check(name, target, opts = {}) {
  const res = await inspect(target, { ...opts, out: tmpOut });
  if (opts.brief) {
    assert.ok(res.overview && fs.existsSync(res.overview), `${name}: missing overview image`);
    console.log(`PASS [${res.type}] ${name} (status=${res.status}) -> ${res.summary}`);
    return res;
  }
  assert.ok(res.captures.length > 0, `${name}: expected at least 1 capture`);
  for (const c of res.captures) {
    assert.ok(fs.existsSync(c.path), `${name}: missing capture file ${c.path}`);
    assert.ok(fs.statSync(c.path).size > 0, `${name}: empty capture file ${c.path}`);
  }
  console.log(`PASS [${res.type}] ${name} -> ${res.captures.length} capture(s) (${res.summary})`);
  return res;
}

async function main() {
  // 1. Website preview + overview
  const siteRes = await check('demo-website', 'examples/sample-site.html');
  assert.ok(siteRes.overviewPath && fs.existsSync(siteRes.overviewPath), 'website overview.png missing');

  // 2. Website automated visual bug detection
  const auditRes = await check('demo-visual-audit', 'examples/buggy-site.html', { brief: true });
  assert.equal(auditRes.status, 'warn', 'buggy-site should report warn status');
  assert.ok(auditRes.issues.some((i) => i.includes('[clipped-text]')), 'expected clipped-text issue');
  assert.ok(auditRes.issues.some((i) => i.includes('[low-contrast]')), 'expected low-contrast issue');
  assert.ok(auditRes.issues.some((i) => i.includes('[overlapping-ui]')), 'expected overlapping-ui issue');

  // 3. Website first-screen --click-all isolation & buttonResults mapping
  const clickRes = await check('demo-click-all', 'examples/multi-btn-site.html', {
    clickAll: true,
    brief: true,
  });
  assert.equal(clickRes.buttonResults.length, 3, 'expected 3 tested first-screen buttons');
  assert.equal(clickRes.buttonResults[0].result, 'dom_changed');
  assert.equal(clickRes.buttonResults[1].result, 'dom_changed');
  assert.equal(clickRes.buttonResults[2].result, 'no_visible_change');

  // 4. HTML5 Game session
  await check('demo-game', 'examples/sample-game.html', { frames: 3 });

  // 5. 3D Model viewer & multi-angle captures
  await check('demo-3d', 'examples/cube.obj', { angles: 'iso,front,top' });

  // 6. Document rendering
  await check('demo-document', 'examples/sample-doc.md');

  // 7. Presentation slide-by-slide inspection
  await check('demo-presentation', 'examples/sample-slides.html');

  // 8. Image preview + comparison using generated capture
  const samplePng = siteRes.captures[0].path;
  await check('demo-image', samplePng);
  const cmpRes = await check('demo-image-compare', samplePng, { compare: samplePng });
  assert.equal(cmpRes.metadata.comparison.diffPercent, 0);

  fs.rmSync(tmpOut, { recursive: true, force: true });
  console.log('ALL OPENSIGHT DEMO TESTS PASSED');
}

main().catch((err) => {
  console.error('DEMO TEST FAILED:', err);
  process.exit(1);
});
