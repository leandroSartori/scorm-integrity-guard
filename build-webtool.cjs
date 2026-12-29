/*
 * Builds the self-contained web tool: dist/scorm-guard-injector.html
 * Everything (zip library + injector core + guard.js) is inlined so the page
 * works by double-clicking it offline, or hosted on GitHub Pages.
 *
 *   node build-webtool.cjs
 */
const fs = require('fs');
const path = require('path');

const root = __dirname;
const fflateUmd = fs.readFileSync(path.join(root, 'node_modules/fflate/umd/index.js'), 'utf8');
const coreSrc = fs.readFileSync(path.join(root, 'src/injector-core.js'), 'utf8');
const guardSrc = fs.readFileSync(path.join(root, 'src/guard.js'), 'utf8');
const version = (guardSrc.match(/VERSION\s*=\s*'([^']+)'/) || [null, '0'])[1];

// Safety: guard.js is embedded as raw text; it must not contain a closing
// script tag or the browser would end the element early.
if (/<\/script/i.test(guardSrc) || /<\/script/i.test(coreSrc)) {
  throw new Error('Embedded source contains </script>; cannot inline safely.');
}

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>SCORM Guard — protect a course from AI completion</title>
<style>
  :root { --blue:#2563eb; --ink:#111827; --muted:#6b7280; }
  * { box-sizing: border-box; }
  body { font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; margin: 0; background: #f3f4f6; color: var(--ink); }
  .page { max-width: 680px; margin: 0 auto; padding: 32px 20px 60px; }
  .brand { display:flex; align-items:center; gap:10px; }
  .brand .logo { font-size:26px; }
  h1 { font-size: 24px; margin: 0; }
  .sub { color: var(--muted); margin: 10px 0 26px; font-size: 15px; }
  .card { background: #fff; border-radius: 14px; padding: 24px; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
  .drop { border: 2px dashed #cbd5e1; border-radius: 12px; padding: 40px 20px; text-align: center; transition: .15s; cursor: pointer; background: #fafafa; }
  .drop.hot { border-color: var(--blue); background: #eff6ff; }
  .drop .big { font-size: 40px; }
  .drop p { margin: 10px 0 0; color: var(--muted); }
  .drop strong { color: var(--ink); }
  input[type=file] { display: none; }
  .sec { font-size: 12px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); margin: 26px 0 10px; }
  .opt { display: flex; gap: 12px; align-items: flex-start; padding: 14px; border: 1px solid #e5e7eb; border-radius: 11px; margin-bottom: 10px; cursor: pointer; transition: .12s; }
  .opt:hover { border-color: #c7d2fe; background: #fafbff; }
  .opt input { margin-top: 3px; width: 18px; height: 18px; flex: 0 0 auto; }
  .opt-body { display: flex; flex-direction: column; gap: 3px; }
  .opt-title { font-weight: 600; font-size: 15px; }
  .opt-desc { font-size: 13px; color: var(--muted); line-height: 1.45; }
  .tag { font-style: normal; font-size: 11px; font-weight: 700; color: #1d4ed8; background: #e0e7ff; padding: 1px 7px; border-radius: 999px; margin-left: 6px; vertical-align: middle; }
  .opt.testing { border-style: dashed; }
  .soon { margin-top: 14px; font-size: 13px; color: var(--muted); }
  .soon summary { cursor: pointer; }
  .soon ul { margin: 8px 0 0; padding-left: 18px; }
  .soon li { opacity: .7; margin-bottom: 2px; }
  .result { margin-top: 22px; display: none; }
  .result.show { display: block; }
  .ok { background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; border-radius: 10px; padding: 16px; }
  .err { background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; border-radius: 10px; padding: 16px; }
  .files { margin: 10px 0 0; padding-left: 18px; font-size: 13px; color: var(--muted); }
  .dl { display: inline-block; margin-top: 16px; background: var(--blue); color: #fff; text-decoration: none; padding: 12px 20px; border-radius: 9px; font-weight: 600; }
  .steps { margin: 30px 0 0; font-size: 14px; color: var(--muted); line-height: 1.7; }
  .steps b { color: var(--ink); }
  footer { margin-top: 28px; font-size: 12px; color: #9ca3af; text-align: center; }
</style>
</head>
<body>
<div class="page">
  <div class="brand"><span class="logo">&#128737;&#65039;</span><h1>SCORM Guard</h1></div>
  <p class="sub">Protect a SCORM course from AI / automated completion. Drop your course in,
     choose the protections you want, and download the guarded version &mdash; ready to upload
     to your LMS. Everything runs on your device; nothing is uploaded anywhere.</p>

  <div class="card">
    <div class="drop" id="drop">
      <div class="big">&#128230;</div>
      <p><strong>Drag your SCORM .zip here</strong><br>or click to choose a file</p>
    </div>
    <input type="file" id="file" accept=".zip,application/zip">

    <div class="sec">Security resources to add</div>
    <div id="options"></div>

    <details class="soon">
      <summary>More protections coming soon</summary>
      <ul id="coming"></ul>
    </details>

    <div class="result" id="result"></div>
  </div>

  <div class="steps">
    <b>Then:</b> upload the downloaded <b>&hellip;-protected.zip</b> to your LMS exactly
    like a normal course. No install, no setup for learners.
  </div>

  <footer>SCORM Guard v${version} &middot; scormguard.com &middot; runs entirely in your browser</footer>
</div>

<!-- guard.js source, read as raw text and injected into the course -->
<script id="sig-guard-source" type="text/plain">${guardSrc}</script>

<!-- bundled zip library -->
<script>${fflateUmd}</script>
<!-- bundled injection core -->
<script>${coreSrc}</script>

<script>
(function () {
  var core = window.SIGInjectorCore;
  var guardSource = document.getElementById('sig-guard-source').textContent;
  var drop = document.getElementById('drop');
  var fileInput = document.getElementById('file');
  var result = document.getElementById('result');

  // Declarative list of security resources. Add a new protection here and it
  // appears in the UI and flows into the guard config automatically.
  var OPTIONS = [
    { id: 'agent', label: 'AI / Agent detector', tag: 'Recommended', def: true,
      desc: 'Detects AI browser agents &amp; automation — bot fingerprints, clicking with no cursor movement, answers filled without typing, and robotic keystroke timing — then blocks the course and reports it incomplete to the LMS. (Unchecked = monitor only, never blocks.)',
      apply: function (cfg) { /* detection always runs; the mode toggle below handles block vs monitor */ } },
    { id: 'human', label: '“Are you human?” check', def: false,
      desc: 'Shows a quick “slide to verify you’re human” gate when the course opens.',
      apply: function (cfg) { cfg.humanCheck = { enabled: true }; } },
    { id: 'nopaste', label: 'Disallow pasting answers', def: false,
      desc: 'Treats pasting into answer fields as not allowed (stricter — may affect learners who legitimately paste).',
      apply: function (cfg) { cfg.pastePolicy = 'block'; } }
  ];
  var COMING_SOON = ['Time limit per lesson', 'Tamper / developer-tools protection', 'Screenshot &amp; print protection', 'Periodic re-verification', 'Webcam presence check'];

  // Render options + roadmap.
  var optWrap = document.getElementById('options');
  OPTIONS.forEach(function (o) {
    var card = document.createElement('label');
    card.className = 'opt' + (o.testing ? ' testing' : '');
    card.innerHTML =
      '<input type="checkbox" id="opt-' + o.id + '"' + (o.def ? ' checked' : '') + '>' +
      '<span class="opt-body"><span class="opt-title">' + o.label +
      (o.tag ? ' <em class="tag">' + o.tag + '</em>' : '') + '</span>' +
      '<span class="opt-desc">' + o.desc + '</span></span>';
    optWrap.appendChild(card);
  });
  document.getElementById('coming').innerHTML = COMING_SOON.map(function (x) { return '<li>' + x + '</li>'; }).join('');

  drop.addEventListener('click', function () { fileInput.click(); });
  drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('hot'); });
  drop.addEventListener('dragleave', function () { drop.classList.remove('hot'); });
  drop.addEventListener('drop', function (e) {
    e.preventDefault(); drop.classList.remove('hot');
    if (e.dataTransfer.files && e.dataTransfer.files[0]) handle(e.dataTransfer.files[0]);
  });
  fileInput.addEventListener('change', function () { if (fileInput.files[0]) handle(fileInput.files[0]); });

  function show(cls, html) { result.className = 'result show'; result.innerHTML = '<div class="' + cls + '">' + html + '</div>'; }

  function handle(file) {
    if (!/\\.zip$/i.test(file.name)) { show('err', 'That is not a .zip file. SCORM courses are exported as a .zip.'); return; }
    var reader = new FileReader();
    reader.onload = function () {
      try { protect(file.name, new Uint8Array(reader.result)); }
      catch (err) { show('err', 'Could not process this file: ' + (err && err.message ? err.message : err)); }
    };
    reader.readAsArrayBuffer(file);
  }

  function buildConfig() {
    var cfg = { mode: 'block' };
    OPTIONS.forEach(function (o) {
      if (document.getElementById('opt-' + o.id).checked) o.apply(cfg);
    });
    // If the agent detector is unchecked, run in monitor-only (never blocks).
    if (!document.getElementById('opt-agent').checked) cfg.mode = 'warn';
    return cfg;
  }

  function protect(name, bytes) {
    var files = fflate.unzipSync(bytes);
    var names = Object.keys(files);
    var manifestKey = names.find(function (k) { return /(^|\\/)imsmanifest\\.xml$/i.test(k); });
    if (!manifestKey) { show('err', 'This zip does not look like a SCORM package (no imsmanifest.xml inside).'); return; }

    var manifestText = fflate.strFromU8(files[manifestKey]);
    var targets = core.collectTargets(names, manifestText, false);
    if (!targets.length) { show('err', 'No HTML pages found to protect in this package.'); return; }

    var injection = core.buildInjection(guardSource, buildConfig());
    var done = [];
    targets.forEach(function (n) {
      var res = core.injectHtml(fflate.strFromU8(files[n]), injection);
      if (res.injected) { files[n] = fflate.strToU8(res.html); done.push(n); }
    });

    var out = fflate.zipSync(files, { level: 6 });
    var blob = new Blob([out], { type: 'application/zip' });
    var url = URL.createObjectURL(blob);
    var outName = name.replace(/\\.zip$/i, '') + '-protected.zip';

    show('ok',
      '<strong>&#10003; Protected.</strong> Added your chosen security resources to ' + done.length +
      ' page(s):<ul class="files">' + done.map(function (d) { return '<li>' + d + '</li>'; }).join('') + '</ul>' +
      '<a class="dl" href="' + url + '" download="' + outName + '">&#11015; Download ' + outName + '</a>');
  }
})();
</script>
</body>
</html>
`;

const kb = (Buffer.byteLength(html) / 1024).toFixed(0);
const outDir = path.join(root, 'dist');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'scorm-guard-injector.html');
fs.writeFileSync(outFile, html);
console.log('Wrote ' + outFile + '  (' + kb + ' KB, self-contained)');

// Also publish the tool into the website (docs/) so GitHub Pages serves the
// current build at scormguard.com.
const docsDir = path.join(root, 'docs');
fs.mkdirSync(docsDir, { recursive: true });
const docsFile = path.join(docsDir, 'scorm-guard.html');
fs.writeFileSync(docsFile, html);
console.log('Wrote ' + docsFile + '  (' + kb + ' KB)');
