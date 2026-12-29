#!/usr/bin/env node
/*
 * Re-protect a SCORM zip with the CURRENT guard.js. Works whether the input is
 * an original course OR an already-protected one (it strips the old guard first,
 * then injects fresh). Useful after changing guard.js when you only have the
 * protected zip to hand.
 *
 *   node tools/reprotect.cjs <in.zip> [out.zip] [--badge] [--mode block|warn]
 */
const fs = require('fs');
const path = require('path');
const { unzipSync, zipSync, strFromU8, strToU8 } = require('fflate');
const core = require('../src/injector-core.js');

const guard = fs.readFileSync(path.join(__dirname, '..', 'src', 'guard.js'), 'utf8');

// Matches a whole previously-injected block: the marker comment, the config
// script, and the guard script (guard source has no closing tag, so the first
// closing tag after its banner is its own).
const OLD_BLOCK = /\n?<!--SIG-INJECTED[\s\S]*?\/\*! SCORM (?:Integrity )?Guard \*\/[\s\S]*?<\/script>\s*/ig;

const args = process.argv.slice(2);
const flags = { mode: 'block', badge: false, humanCheck: false, noPaste: false };
let input = null, output = null;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--badge') flags.badge = true;
  else if (a === '--human-check') flags.humanCheck = true;
  else if (a === '--no-paste') flags.noPaste = true;
  else if (a === '--mode') flags.mode = args[++i];
  else if (!input) input = a;
  else if (!output) output = a;
}
if (!input) { console.error('usage: node tools/reprotect.cjs <in.zip> [out.zip] [--badge] [--mode block|warn]'); process.exit(1); }
if (!output) output = input.replace(/\.zip$/i, '') + '-reprotected.zip';

const files = unzipSync(new Uint8Array(fs.readFileSync(input)));
const names = Object.keys(files);
const manifestKey = names.find(k => /(^|\/)imsmanifest\.xml$/i.test(k));
const manifestText = manifestKey ? strFromU8(files[manifestKey]) : null;
const targets = core.collectTargets(names, manifestText, false);

const cfg = { mode: flags.mode };
if (flags.badge) cfg.debugBadge = true;
if (flags.humanCheck) cfg.humanCheck = { enabled: true };
if (flags.noPaste) cfg.pastePolicy = 'block';
const injection = core.buildInjection(guard, cfg);

let stripped = 0, injected = 0;
targets.forEach(n => {
  let h = strFromU8(files[n]);
  const before = h;
  h = h.replace(OLD_BLOCK, '');
  if (h !== before) stripped++;
  const res = core.injectHtml(h, injection);
  if (res.injected) { files[n] = strToU8(res.html); injected++; }
});

fs.writeFileSync(output, Buffer.from(zipSync(files, { level: 6 })));
console.log('guard v' + core.guardVersion(guard) + '  config ' + JSON.stringify(cfg));
console.log('pages: ' + injected + ' injected, ' + stripped + ' had an old guard stripped first');
console.log('wrote ' + output);
