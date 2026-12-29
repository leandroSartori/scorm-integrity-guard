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
  :root{--bg:#060a16;--panel:#0b1223;--ink:#eaf0fb;--muted:#9aa7c2;--faint:#64718f;--cyan:#38bdf8;--cyan-bright:#7dd3fc;--blue:#4f7cff;--green:#34d399;--red:#fb7185;--line:rgba(255,255,255,.09)}
  *{box-sizing:border-box}
  body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;margin:0;background:var(--bg);color:var(--ink);-webkit-font-smoothing:antialiased;min-height:100vh}
  body::before{content:"";position:fixed;inset:0;z-index:-2;background:radial-gradient(900px 480px at 75% -10%,rgba(56,189,248,.18),transparent 60%),radial-gradient(700px 440px at 5% 0,rgba(79,124,255,.12),transparent 55%),var(--bg)}
  body::after{content:"";position:fixed;inset:0;z-index:-1;pointer-events:none;background-image:linear-gradient(rgba(255,255,255,.03) 1px,transparent 1px),linear-gradient(90deg,rgba(255,255,255,.03) 1px,transparent 1px);background-size:56px 56px;-webkit-mask-image:radial-gradient(ellipse 70% 50% at 50% 0,#000 35%,transparent 80%);mask-image:radial-gradient(ellipse 70% 50% at 50% 0,#000 35%,transparent 80%)}
  a{color:var(--cyan)}
  body{display:flex;flex-direction:column}
  .appbar{position:sticky;top:0;z-index:20;display:flex;align-items:center;justify-content:space-between;
    height:56px;padding:0 18px;background:rgba(6,10,22,.75);backdrop-filter:blur(14px);border-bottom:1px solid var(--line)}
  .brand{display:flex;align-items:center;gap:10px}
  .brand .mark{width:30px;height:30px;display:grid;place-items:center;border-radius:9px;background:linear-gradient(135deg,var(--cyan),var(--blue));box-shadow:0 0 22px rgba(56,189,248,.5)}
  .brand .title{font-weight:700;font-size:16px;letter-spacing:-.01em}
  .appmeta{font-size:12.5px;color:var(--faint)}
  .appmeta a{color:var(--muted)}
  .workspace{flex:1;display:flex;justify-content:center;align-items:flex-start;padding:44px 20px 60px}
  .card{width:100%;max-width:620px;background:linear-gradient(180deg,var(--panel),rgba(10,16,32,.5));border:1px solid var(--line);border-radius:18px;padding:22px;box-shadow:0 30px 60px -30px rgba(0,0,0,.7)}
  .card-h{font-size:17px;font-weight:700;margin:0 0 3px}
  .card-sub{font-size:13.5px;color:var(--muted);margin:0 0 16px}
  .drop{border:2px dashed rgba(125,211,252,.4);border-radius:14px;padding:44px 20px;text-align:center;transition:.15s;cursor:pointer;background:rgba(56,189,248,.04)}
  .drop:hover{border-color:rgba(125,211,252,.7);background:rgba(56,189,248,.08)}
  .drop.hot{border-color:var(--cyan);background:rgba(56,189,248,.14);box-shadow:inset 0 0 40px rgba(56,189,248,.12)}
  .drop .big{font-size:40px}
  .drop p{margin:10px 0 0;color:var(--muted)}
  .drop strong{color:var(--ink)}
  input[type=file]{display:none}
  .sec{font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:var(--faint);margin:26px 0 12px;font-weight:700}
  .opt{display:flex;gap:13px;align-items:flex-start;padding:15px;border:1px solid var(--line);border-radius:12px;margin-bottom:10px;cursor:pointer;transition:.14s;background:rgba(255,255,255,.015)}
  .opt:hover{border-color:rgba(56,189,248,.4);background:rgba(56,189,248,.05)}
  .opt input{margin-top:2px;width:18px;height:18px;flex:0 0 auto;accent-color:var(--cyan)}
  .opt-body{display:flex;flex-direction:column;gap:4px}
  .opt-title{font-weight:600;font-size:15px;color:var(--ink)}
  .opt-desc{font-size:13px;color:var(--muted);line-height:1.5}
  .tag{font-style:normal;font-size:10.5px;font-weight:700;color:#06121f;background:linear-gradient(135deg,var(--cyan),var(--blue));padding:2px 8px;border-radius:999px;margin-left:7px;vertical-align:middle}
  .opt.testing{border-style:dashed}
  .soon{margin-top:14px;font-size:13px;color:var(--muted)}
  .soon summary{cursor:pointer;color:var(--cyan)}
  .soon ul{margin:8px 0 0;padding-left:18px}
  .soon li{opacity:.65;margin-bottom:3px}
  .result{margin-top:22px;display:none}
  .result.show{display:block}
  .ok{background:rgba(52,211,153,.1);border:1px solid rgba(52,211,153,.35);color:#a7f3d0;border-radius:12px;padding:18px}
  .err{background:rgba(251,113,133,.1);border:1px solid rgba(251,113,133,.35);color:#fecdd3;border-radius:12px;padding:18px}
  .files{margin:10px 0 0;padding-left:18px;font-size:13px;color:var(--muted)}
  .dl{display:inline-block;margin-top:16px;background:linear-gradient(135deg,var(--cyan),var(--blue));color:#05101f;text-decoration:none;padding:13px 22px;border-radius:11px;font-weight:700;box-shadow:0 14px 34px -12px rgba(56,189,248,.7)}
  .dl:hover{filter:brightness(1.07)}
  .batchhead{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:12px;font-size:13.5px;color:var(--muted)}
  .batchnote{font-size:12.5px;color:var(--faint);margin-bottom:10px}
  .frow{display:flex;align-items:center;gap:12px;padding:11px 13px;border:1px solid var(--line);border-radius:10px;margin-bottom:8px;font-size:14px;background:rgba(255,255,255,.015)}
  .frow .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ink)}
  .frow .st{font-size:12px;color:var(--faint);white-space:nowrap}
  .frow.ok{border-color:rgba(52,211,153,.3)}.frow.ok .st{color:#6ee7b7}
  .frow.err{border-color:rgba(251,113,133,.3)}.frow.err .st{color:#fda4af}
  .mini{background:linear-gradient(135deg,var(--cyan),var(--blue));color:#05101f;text-decoration:none;padding:7px 13px;border-radius:8px;font-weight:700;font-size:12.5px;white-space:nowrap;cursor:pointer}
  .mini:hover{filter:brightness(1.07)}
  .steps{margin:28px 2px 0;font-size:14px;color:var(--muted);line-height:1.7}
  .steps b{color:var(--ink)}
  footer{margin-top:30px;font-size:12.5px;color:var(--faint);text-align:center}
  footer a{color:var(--muted)}
</style>
</head>
<body>
<header class="appbar">
  <div class="brand"><span class="mark"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#05101f" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/></svg></span><span class="title">SCORM Guard</span></div>
  <div class="appmeta">v${version} &middot; <a href="https://scormguard.com">scormguard.com</a></div>
</header>

<main class="workspace">
  <div class="card">
    <h2 class="card-h">Protect a course</h2>
    <p class="card-sub">Runs on your device &middot; nothing is uploaded.</p>

    <div class="drop" id="drop">
      <div class="big">&#128230;</div>
      <p><strong>Drag your SCORM .zip files here</strong><br>or click to choose &mdash; one or several</p>
    </div>
    <input type="file" id="file" accept=".zip,application/zip" multiple>

    <div class="sec">Protections</div>
    <div id="options"></div>

    <details class="soon">
      <summary>More protections coming soon</summary>
      <ul id="coming"></ul>
    </details>

    <div class="result" id="result"></div>
  </div>
</main>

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
    { id: 'agent', label: 'AI detector', tag: 'Recommended', def: true,
      desc: 'Spots when an AI or automated tool is doing the course — by how it clicks, types and fills in answers — then blocks it and tells your LMS the training was not completed. (Unchecked = watch only, never blocks.)',
      apply: function (cfg) { /* detection always runs; the mode toggle below handles block vs monitor */ } },
    { id: 'human', label: '“Are you human?” check', def: false,
      desc: 'Shows a quick “slide to verify you’re human” gate when the course opens.',
      apply: function (cfg) { cfg.humanCheck = { enabled: true }; } },
    { id: 'nopaste', label: 'Disallow pasting answers', def: false,
      desc: 'Treats pasting into answer fields as not allowed (stricter — may affect learners who legitimately paste).',
      apply: function (cfg) { cfg.pastePolicy = 'block'; } }
  ];
  var COMING_SOON = ['Time limit per lesson', 'Tamper protection', 'Screenshot &amp; print blocking', 'Repeat checks during a course', 'Webcam presence check'];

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
    if (e.dataTransfer.files && e.dataTransfer.files.length) handleFiles(e.dataTransfer.files);
  });
  fileInput.addEventListener('change', function () { if (fileInput.files.length) handleFiles(fileInput.files); });

  function buildConfig() {
    var cfg = { mode: 'block' };
    OPTIONS.forEach(function (o) { if (document.getElementById('opt-' + o.id).checked) o.apply(cfg); });
    // If the agent detector is unchecked, run in monitor-only (never blocks).
    if (!document.getElementById('opt-agent').checked) cfg.mode = 'warn';
    return cfg;
  }

  // --- batch limits (keep browser memory safe) ---
  var MAX_FILES = 25;        // process at most this many per batch
  var MAX_FILE_MB = 200;     // skip any single file larger than this
  var MAX_BUNDLE_MB = 150;   // only offer a single combined .zip under this
  var batchNote = '';

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function readBytes(file) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(new Uint8Array(r.result)); };
      r.onerror = function () { rej(new Error('could not read the file')); };
      r.readAsArrayBuffer(file);
    });
  }

  function protectBytes(name, bytes) {
    var files = fflate.unzipSync(bytes);
    var names = Object.keys(files);
    var manifestKey = names.find(function (k) { return /(^|\\/)imsmanifest\\.xml$/i.test(k); });
    if (!manifestKey) throw new Error('not a SCORM course file');
    var targets = core.collectTargets(names, fflate.strFromU8(files[manifestKey]), false);
    if (!targets.length) throw new Error('no course pages found inside');
    var injection = core.buildInjection(guardSource, buildConfig());
    var pages = 0;
    targets.forEach(function (n) {
      var r = core.injectHtml(fflate.strFromU8(files[n]), injection);
      if (r.injected) { files[n] = fflate.strToU8(r.html); pages++; }
    });
    return { out: fflate.zipSync(files, { level: 6 }), outName: name.replace(/\\.zip$/i, '') + '-protected.zip', pages: pages };
  }

  function triggerDownload(url, name) {
    var a = document.createElement('a'); a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
  }

  function render(items) {
    var done = 0, ok = 0, bundleBytes = 0;
    var rows = items.map(function (it) {
      var right = '', st, cls = '';
      if (it.state === 'queued') { st = 'Waiting…'; }
      else if (it.state === 'working') { st = 'Protecting…'; }
      else if (it.state === 'ok') {
        done++; ok++; bundleBytes += it.out.length; cls = 'ok';
        st = 'Protected · ' + it.pages + ' page' + (it.pages === 1 ? '' : 's');
        right = '<a class="mini" href="' + it.url + '" download="' + esc(it.outName) + '">Download</a>';
      } else { done++; cls = 'err'; st = 'Skipped · ' + esc(it.error); }
      return '<div class="frow ' + cls + '"><span class="nm">' + esc(it.name) + '</span><span class="st">' + st + '</span>' + right + '</div>';
    }).join('');
    var canBundle = ok > 1 && bundleBytes < MAX_BUNDLE_MB * 1024 * 1024;
    var head = '<div class="batchhead"><span>' + done + ' of ' + items.length + ' done' + (ok ? ' · ' + ok + ' protected' : '') + '</span>' +
      (canBundle ? '<a class="mini" id="dlall" href="#">&#11015; Download all (' + ok + ')</a>' : '') + '</div>';
    result.className = 'result show';
    result.innerHTML = (batchNote ? '<div class="batchnote">' + esc(batchNote) + '</div>' : '') + head + rows;
    var dlall = document.getElementById('dlall');
    if (dlall) dlall.addEventListener('click', function (e) { e.preventDefault(); downloadAll(items); });
  }

  function downloadAll(items) {
    var bundle = {};
    items.forEach(function (it) { if (it.state === 'ok') bundle[it.outName] = [it.out, { level: 0 }]; });
    triggerDownload(URL.createObjectURL(new Blob([fflate.zipSync(bundle, { level: 0 })], { type: 'application/zip' })), 'SCORM-Guard-protected.zip');
  }

  function showErr(msg) { result.className = 'result show'; result.innerHTML = '<div class="err">' + esc(msg) + '</div>'; }

  function handleFiles(fileList) {
    var zips = Array.prototype.slice.call(fileList).filter(function (f) { return /\\.zip$/i.test(f.name); });
    if (!zips.length) { showErr('Please choose SCORM course files (.zip).'); return; }
    batchNote = '';
    if (zips.length > MAX_FILES) { batchNote = 'Processing the first ' + MAX_FILES + ' files (the rest were skipped to keep things stable).'; zips = zips.slice(0, MAX_FILES); }

    var items = zips.map(function (f) { return { name: f.name, file: f, state: 'queued' }; });
    render(items);

    // Process strictly one at a time, yielding to the UI between files, so peak
    // memory stays at roughly a single course.
    (function next(i) {
      if (i >= items.length) return;
      var it = items[i];
      if (it.file.size > MAX_FILE_MB * 1024 * 1024) {
        it.state = 'err'; it.error = 'too large (over ' + MAX_FILE_MB + ' MB)'; render(items); return next(i + 1);
      }
      it.state = 'working'; render(items);
      setTimeout(function () {
        readBytes(it.file).then(function (bytes) {
          try {
            var r = protectBytes(it.name, bytes); bytes = null;
            it.state = 'ok'; it.out = r.out; it.pages = r.pages; it.outName = r.outName;
            it.url = URL.createObjectURL(new Blob([r.out], { type: 'application/zip' }));
          } catch (err) { it.state = 'err'; it.error = (err && err.message) ? err.message : 'could not process'; }
          render(items); next(i + 1);
        }, function () { it.state = 'err'; it.error = 'could not read the file'; render(items); next(i + 1); });
      }, 0);
    })(0);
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
