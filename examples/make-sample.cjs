/*
 * Generates a minimal but REAL SCORM 2004 package (examples/sample-course.zip)
 * you can upload to an LMS to test the guard. It does genuine API discovery,
 * Initialize/Commit/Terminate, and a one-question check.
 *
 *   node examples/make-sample.cjs
 */
const fs = require('fs');
const path = require('path');
const { zipSync, strToU8 } = require('fflate');

const manifest = `<?xml version="1.0" encoding="UTF-8"?>
<manifest identifier="SIG_SAMPLE" version="1"
  xmlns="http://www.imsglobal.org/xsd/imscp_v1p1"
  xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_v1p3"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <metadata><schema>ADL SCORM</schema><schemaversion>2004 3rd Edition</schemaversion></metadata>
  <organizations default="ORG">
    <organization identifier="ORG">
      <title>Sample Course (Integrity Guard test)</title>
      <item identifier="I1" identifierref="R1"><title>Knowledge check</title></item>
    </organization>
  </organizations>
  <resources>
    <resource identifier="R1" type="webcontent" adlcp:scormType="sco" href="index.html">
      <file href="index.html"/>
    </resource>
  </resources>
</manifest>`;

const index = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Sample Course</title>
<style>
  body{font-family:system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 20px}
  button{font-size:15px;padding:10px 18px;border:0;border-radius:7px;background:#2563eb;color:#fff;cursor:pointer}
  #done{color:#15803d;font-weight:600}
</style>
</head>
<body>
<h1>Sample Course</h1>
<p>Module 1 of 1. Answer to complete.</p>
<p><strong>Q:</strong> Type the word <code>human</code> to continue.</p>
<input id="answer" placeholder="your answer">
<p><button id="submit">Submit &amp; complete</button></p>
<p id="status"></p>

<script>
// --- Minimal SCORM 2004 run-time wrapper ---
var API = null;
(function find(w){ var n=0; while(w&&n<15){ if(w.API_1484_11){API=w.API_1484_11;return;} if(w.parent&&w.parent!==w){w=w.parent;n++;}else break; } if(!API&&window.opener)find(window.opener); })(window);
function S(k,v){ return API?API.SetValue(k,v):''; }
function C(){ return API?API.Commit(''):''; }
if(API){ API.Initialize(''); S('cmi.completion_status','incomplete'); C(); }

document.getElementById('submit').addEventListener('click', function(){
  var ok = document.getElementById('answer').value.trim().toLowerCase()==='human';
  if(API){
    S('cmi.completion_status', ok?'completed':'incomplete');
    S('cmi.success_status', ok?'passed':'failed');
    S('cmi.score.scaled', ok?'1':'0');
    C();
    try{ API.Terminate(''); }catch(e){}
  }
  document.getElementById('status').innerHTML = ok
    ? '<span id="done">&#10003; Completed and recorded to the LMS.</span>'
    : 'Not quite — try again.';
});
</script>
</body>
</html>`;

const out = path.join(__dirname, 'sample-course.zip');
fs.writeFileSync(out, Buffer.from(zipSync({
  'imsmanifest.xml': strToU8(manifest),
  'index.html': strToU8(index)
})));
console.log('Wrote ' + out);
