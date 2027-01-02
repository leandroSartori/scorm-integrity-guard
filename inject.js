#!/usr/bin/env node
/*
 * SCORM Guard — injector
 * --------------------------------
 * Embeds guard.js into an existing SCORM package so it runs in the background
 * inside any LMS. It does NOT change how the course works; it only adds the
 * guard script to the course's HTML pages.
 *
 *   node inject.js <course.zip> [options]
 *
 * Options:
 *   -o, --out <file>        Output path (default: <name>-protected.zip)
 *   --mode <block|warn>     Response on detection (default: block)
 *   --threshold <0..1>      Block score threshold (default: guard default 0.85)
 *   --manifest-only         Inject only into SCO launch files named in the
 *                           manifest (default: inject into every HTML page, so
 *                           the guard also runs inside nested content frames).
 *
 * The guard source is INLINED into each page (no extra files, no relative-path
 * issues, nothing to register in imsmanifest.xml), which is the most robust way
 * to survive arbitrary LMS file-serving rules.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { unzipSync, zipSync, strFromU8, strToU8 } = require('fflate');
const core = require('./src/injector-core.js');

/**
 * Inject the guard into a SCORM zip buffer.
 * @returns {{ output: Buffer, report: object }}
 */
function injectIntoZip(zipBuffer, options) {
  options = options || {};
  const guardSource = options.guardSource != null
    ? options.guardSource
    : fs.readFileSync(path.join(__dirname, 'src', 'guard.js'), 'utf8');

  const cfg = { mode: options.mode || 'block' };
  if (options.threshold != null) cfg.blockThreshold = Number(options.threshold);
  const version = core.guardVersion(guardSource);
  const injection = core.asciiEscape(core.buildInjection(guardSource, cfg));

  const files = unzipSync(new Uint8Array(zipBuffer));
  const names = Object.keys(files);
  const manifestKey = names.find(k => /(^|\/)imsmanifest\.xml$/i.test(k));
  const manifestText = manifestKey ? strFromU8(files[manifestKey]) : null;
  const targets = core.collectTargets(names, manifestText, !!options.manifestOnly);

  const report = { version: version, mode: cfg.mode, targets: [], skipped: [], updated: 0, totalHtml: names.filter(n => /\.html?$/i.test(n)).length };
  targets.forEach(name => {
    const page = core.decodePage(files[name], strFromU8);
    if (!page) { report.skipped.push({ name: name, reason: 'unsupported encoding (UTF-16)' }); return; }
    const res = core.injectHtml(page.text, injection);
    if (res.injected) { files[name] = strToU8(res.html, page.latin1); report.targets.push(name); if (res.updated) report.updated++; }
    else report.skipped.push({ name: name, reason: res.reason });
  });

  const out = zipSync(files, { level: 6 });
  return { output: Buffer.from(out), report: report };
}

module.exports = { injectIntoZip, injectHtml: core.injectHtml, collectTargets: core.collectTargets, parseManifestHrefs: core.parseManifestHrefs };

// --- CLI -------------------------------------------------------------------
if (require.main === module) {
  const argv = process.argv.slice(2);
  if (!argv.length || argv.includes('-h') || argv.includes('--help')) {
    console.log('Usage: node inject.js <course.zip> [-o out.zip] [--mode block|warn] [--threshold 0.85] [--manifest-only]');
    process.exit(argv.length ? 0 : 1);
  }
  const opts = { manifestOnly: false };
  let input = null, out = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-o' || a === '--out') out = argv[++i];
    else if (a === '--mode') opts.mode = argv[++i];
    else if (a === '--threshold') opts.threshold = argv[++i];
    else if (a === '--manifest-only') opts.manifestOnly = true;
    else if (!input) input = a;
  }
  if (!input) { console.error('error: no input zip given'); process.exit(1); }
  if (!fs.existsSync(input)) { console.error('error: file not found: ' + input); process.exit(1); }
  if (!out) out = input.replace(/\.zip$/i, '').replace(/-protected$/i, '') + '-protected.zip';

  try {
    const { output, report } = injectIntoZip(fs.readFileSync(input), opts);
    fs.writeFileSync(out, output);
    console.log('SCORM Guard v' + report.version + ' — mode: ' + report.mode);
    if (report.updated) console.log('Found an existing SCORM Guard — updated it in ' + report.updated + ' page(s).');
    console.log('Injected into ' + report.targets.length + ' of ' + report.totalHtml + ' HTML page(s):');
    report.targets.forEach(t => console.log('  + ' + t));
    report.skipped.forEach(s => console.log('  - skipped ' + s.name + ' (' + s.reason + ')'));
    console.log('\nWrote ' + out + '  (' + (output.length / 1024).toFixed(0) + ' KB)');
    console.log('Upload that file to your LMS.');
  } catch (e) {
    console.error('Injection failed: ' + e.message);
    process.exit(1);
  }
}
