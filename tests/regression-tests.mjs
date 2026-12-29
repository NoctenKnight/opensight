// Regression tests for the signals agents act on: diffs, baselines, false-positive issues, mobile audit.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from '../src/index.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'opensight-regression-'));
const out = path.join(tmp, 'out');
const pageA = path.join(tmp, 'a.html');
const pageB = path.join(tmp, 'b.html');

// No favicon link on purpose: Chrome then requests /favicon.ico by itself.
const page = ({ footer = '#fff', mobileHeading = '#000' } = {}) => `<!doctype html><html><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>t</title><style>
body{margin:0;font:20px sans-serif;color:#000;background:#fff}
@media(max-width:500px){h1{color:${mobileHeading}}}
</style></head><body><h1>Hello heading</h1><div style="height:1200px">Top</div>
<div style="height:400px;background:${footer}">Footer</div></body></html>`;

let failures = 0;
function expect(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
  } catch (err) {
    failures++;
    console.log(`FAIL ${name}: ${err.message.split('\n')[0]}`);
  }
}

const run = (target, compareLast) => inspect(target, { out, brief: true, compareLast });

fs.writeFileSync(pageA, page());
fs.writeFileSync(pageB, page().replace('Hello', 'Other'));

const a1 = await run(pageA, false);
const b1 = await run(pageB, true);

// Edit only things the desktop viewport capture cannot see.
fs.writeFileSync(pageA, page({ footer: '#f80', mobileHeading: '#eee' }));
const [a2, b2] = await Promise.all([run(pageA, true), run(pageB, true)]);
const b3 = await inspect(pageB, { out, brief: true, compareLast: true, noMobile: true });

expect('automatic favicon 404 is not an issue', () => assert.deepEqual(a1.issues, []));
expect('another target is not used as baseline', () => {
  assert.equal(b1.noBaseline, true);
  assert.equal(b1.diffPercent, undefined);
});
expect('diff covers below-the-fold and mobile captures', () => {
  assert.equal(a2.diffs?.desktop_viewport, 0);
  assert.ok(a2.diffs.desktop_full > 0);
  assert.ok(a2.diffs.mobile_viewport > 0);
  assert.equal(a2.diffPercent, Math.max(...Object.values(a2.diffs)));
  assert.equal(a2.skipVision, undefined);
});
expect('baseline is the previous run of the same target', () => {
  assert.equal(a2.comparedTo, path.dirname(a1.overview));
});
expect('mobile-only contrast bug is reported and tagged', () => {
  assert.equal(a2.issues.length, 1);
  assert.match(a2.issues[0], /^\[mobile\] \[low-contrast\] h1/);
});
expect('unchanged page still reports skipVision', () => {
  assert.equal(b2.diffPercent, 0);
  assert.equal(b2.skipVision, true);
});
expect('capture missing from one run is null and blocks skipVision', () => {
  assert.deepEqual(b3.diffs, { desktop_viewport: 0, desktop_full: 0, mobile_viewport: null });
  assert.equal(b3.skipVision, undefined);
});

fs.rmSync(tmp, { recursive: true, force: true });
if (failures) {
  console.error(`${failures} REGRESSION TEST(S) FAILED`);
  process.exit(1);
}
console.log('ALL REGRESSION TESTS PASSED');
