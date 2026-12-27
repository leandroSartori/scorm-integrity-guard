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
<title>SCORM Integrity Guard — protect a course</title>
<style>
  :root { --blue:#2563eb; --ink:#111827; --muted:#6b7280; }
  * { box-sizing: border-box; }
  body { font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; margin: 0; background: #f3f4f6; color: var(--ink); }
  .page { max-width: 680px; margin: 0 auto; padding: 32px 20px 60px; }
  h1 { font-size: 24px; margin: 0 0 6px; }
  .sub { color: var(--muted); margin: 0 0 28px; font-size: 15px; }
  .card { background: #fff; border-radius: 14px; padding: 24px; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
  .drop { border: 2px dashed #cbd5e1; border-radius: 12px; padding: 44px 20px; text-align: center; transition: .15s; cursor: pointer; background: #fafafa; }
  .drop.hot { border-color: var(--blue); background: #eff6ff; }
  .drop .big { font-size: 40px; }
  .drop p { margin: 10px 0 0; color: var(--muted); }
  .drop strong { color: var(--ink); }
  input[type=file] { display: none; }
  .opts { display: flex; align-items: center; gap: 10px; margin: 18px 2px 0; font-size: 14px; color: var(--muted); }
  select { font: inherit; padding: 6px 8px; border: 1px solid #d1d5db; border-radius: 7px; }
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
  <h1>Protect a SCORM course</h1>
  <p class="sub">Drop your course file below. You'll get back the same course with
     AI / automation detection built in &mdash; ready to upload to your LMS.
     Everything happens on your device; nothing is uploaded anywhere.</p>

  <div class="card">
    <div class="drop" id="drop">
      <div class="big">&#128230;</div>
      <p><strong>Drag your SCORM .zip here</strong><br>or click to choose a file</p>
    </div>
    <input type="file" id="file" accept=".zip,application/zip">

    <div class="opts">
      <label>If AI is detected:</label>
      <select id="mode">
        <option value="block" selected>Block the course (recommended)</option>
        <option value="warn">Only warn (for testing)</option>
      </select>
    </div>
    <div class="opts">
      <label><input type="checkbox" id="humancheck"> Add a "slide to verify you're human" check when the course opens (extra protection)</label>
    </div>
    <div class="opts">
      <label><input type="checkbox" id="badge"> Show a live detection-score badge on screen (for testing)</label>
    </div>

    <div class="result" id="result"></div>
  </div>

  <div class="steps">
    <b>Then:</b> upload the downloaded <b>&hellip;-protected.zip</b> to your LMS exactly
    like a normal course. That's it &mdash; no install, no setup for learners.
  </div>

  <footer>SCORM Integrity Guard v${version} &middot; runs entirely in your browser</footer>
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
  var modeSel = document.getElementById('mode');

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

  function protect(name, bytes) {
    var files = fflate.unzipSync(bytes);
    var names = Object.keys(files);
    var manifestKey = names.find(function (k) { return /(^|\\/)imsmanifest\\.xml$/i.test(k); });
    if (!manifestKey) { show('err', 'This zip does not look like a SCORM package (no imsmanifest.xml inside).'); return; }

    var manifestText = fflate.strFromU8(files[manifestKey]);
    var targets = core.collectTargets(names, manifestText, false);
    if (!targets.length) { show('err', 'No HTML pages found to protect in this package.'); return; }

    var cfg = { mode: modeSel.value };
    if (document.getElementById('badge').checked) cfg.debugBadge = true;
    if (document.getElementById('humancheck').checked) cfg.humanCheck = { enabled: true };
    var injection = core.buildInjection(guardSource, cfg);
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
      '<strong>&#10003; Protected.</strong> Added detection to ' + done.length +
      ' page(s):<ul class="files">' + done.map(function (d) { return '<li>' + d + '</li>'; }).join('') + '</ul>' +
      '<a class="dl" href="' + url + '" download="' + outName + '">&#11015; Download ' + outName + '</a>');
  }
})();
</script>
</body>
</html>
`;

const outDir = path.join(root, 'dist');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, 'scorm-guard-injector.html');
fs.writeFileSync(outFile, html);
console.log('Wrote ' + outFile + '  (' + (Buffer.byteLength(html) / 1024).toFixed(0) + ' KB, self-contained)');
