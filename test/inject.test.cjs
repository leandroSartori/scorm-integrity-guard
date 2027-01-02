/*
 * Tests for the injector. Builds a fake SCORM package in memory, injects, and
 * checks the result — no real LMS or files needed.
 *
 *   node test/inject.test.cjs
 */
const assert = require('assert');
const { zipSync, unzipSync, strFromU8, strToU8 } = require('fflate');
const { injectIntoZip, injectHtml } = require('../inject.js');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ok   - ' + name); }
  catch (e) { failed++; console.log('  FAIL - ' + name + '\n         ' + e.message); }
}

const MANIFEST =
  '<?xml version="1.0"?><manifest><resources>' +
  '<resource identifier="R1" adlcp:scormtype="sco" href="index.html"/>' +
  '</resources></manifest>';
const INDEX = '<!doctype html><html><head><title>Course</title></head><body>Q1</body></html>';
const PAGE1 = '<!doctype html><html><head></head><body>Page 1</body></html>';

function fixtureZip() {
  return Buffer.from(zipSync({
    'imsmanifest.xml': strToU8(MANIFEST),
    'index.html': strToU8(INDEX),
    'content/page1.html': strToU8(PAGE1),
    'assets/logo.png': new Uint8Array([1, 2, 3])
  }));
}

// --- injectHtml unit -------------------------------------------------------
test('injectHtml inserts right after <head>', () => {
  const r = injectHtml('<html><head><title>x</title></head><body></body></html>', '[[GUARD]]');
  assert.ok(r.injected);
  assert.ok(/<head>\s*\[\[GUARD\]\]/.test(r.html), 'guard not placed after <head>');
});
test('injectHtml falls back to prepend when no head/html', () => {
  const r = injectHtml('just a fragment', '[[GUARD]]');
  assert.ok(r.injected && r.html.indexOf('[[GUARD]]') === 0);
});
test('injectHtml is idempotent (marker already present)', () => {
  const once = injectHtml('<head></head>', '<!--SIG-INJECTED v0-->X');
  const twice = injectHtml(once.html, '<!--SIG-INJECTED v0-->X');
  assert.strictEqual(twice.injected, false);
});

// --- full zip injection ----------------------------------------------------
test('default mode injects into every HTML page and preserves other files', () => {
  const { output, report } = injectIntoZip(fixtureZip(), {});
  assert.deepStrictEqual(report.targets.sort(), ['content/page1.html', 'index.html']);
  const files = unzipSync(new Uint8Array(output));
  // non-HTML preserved byte-for-byte
  assert.deepStrictEqual(Array.from(files['assets/logo.png']), [1, 2, 3]);
  // guard really inlined
  const idx = strFromU8(files['index.html']);
  assert.ok(idx.indexOf('SIG-INJECTED') !== -1);
  assert.ok(idx.indexOf('__SCORM_GUARD_CONFIG') !== -1);
  assert.ok(idx.indexOf('SCORM Guard') !== -1);
  assert.ok(idx.indexOf('function createGuard') !== -1, 'guard source not inlined');
  // config carries mode
  assert.ok(/__SCORM_GUARD_CONFIG=\{"mode":"block"\}/.test(idx));
});

test('--manifest-only injects only the SCO launch file', () => {
  const { report } = injectIntoZip(fixtureZip(), { manifestOnly: true });
  assert.deepStrictEqual(report.targets, ['index.html']);
});

test('mode and threshold flow into the embedded config', () => {
  const { output } = injectIntoZip(fixtureZip(), { mode: 'warn', threshold: 0.7 });
  const idx = strFromU8(unzipSync(new Uint8Array(output))['index.html']);
  assert.ok(idx.indexOf('"mode":"warn"') !== -1);
  assert.ok(idx.indexOf('"blockThreshold":0.7') !== -1);
});

test('re-injecting an already-protected package UPDATES it (one guard, no duplication)', () => {
  const first = injectIntoZip(fixtureZip(), {}).output;
  const second = injectIntoZip(first, {});
  assert.ok(second.report.targets.length >= 1, 'should re-inject (update), not skip');
  assert.ok(second.report.updated >= 1, 'should report it as an update');
  const idx = strFromU8(unzipSync(new Uint8Array(second.output))['index.html']);
  assert.strictEqual((idx.match(/SIG-INJECTED/g) || []).length, 1, 'exactly one injected block');
  assert.strictEqual((idx.match(/function createGuard/g) || []).length, 1, 'exactly one guard copy');
});

test('output is a valid zip that round-trips', () => {
  const { output } = injectIntoZip(fixtureZip(), {});
  const files = unzipSync(new Uint8Array(output));
  assert.ok(files['imsmanifest.xml'] && files['index.html'] && files['assets/logo.png']);
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
