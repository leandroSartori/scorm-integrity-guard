/*
 * Node automated tests for the detection logic. No browser required: we feed
 * mock environments and mock events straight into the pure-ish internals.
 *
 *   node test/guard.logic.test.cjs
 */
const assert = require('assert');
const SIG = require('../src/guard.js');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ok   - ' + name); }
  catch (e) { failed++; console.log('  FAIL - ' + name + '\n         ' + e.message); }
}

// --- mock helpers ----------------------------------------------------------
function fakeNode() {
  return {
    style: {}, children: [], innerHTML: '', _attrs: {},
    setAttribute(k, v) { this._attrs[k] = v; },
    appendChild(c) { this.children.push(c); return c; },
    set textContent(v) { this._text = v; }, get textContent() { return this._text; },
    pause() {}
  };
}
function fakeDocument() {
  const body = fakeNode();
  return {
    body,
    documentElement: fakeNode(),
    createElement: () => fakeNode(),
    getElementById: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {}
  };
}
function fakeWindow(extra) {
  const w = Object.assign({
    console: { log() {}, debug() {} },   // noop debug => no CDP false positive
    Error: Error,
    Image: function () {},
    location: { reload() {} }
  }, extra || {});
  w.parent = w; // top of the chain
  return w;
}
function cleanNavigator() {
  return {
    webdriver: false,
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17 Safari/605.1.15',
    languages: ['en-US', 'en'],
    plugins: { length: 3 }
  };
}
// Feed a mouse click at (x,100) pressed for `press` ms at time `ts` (ms).
function mouseClick(t, x, ts, press, pointerType) {
  t.handleEvent({ type: 'pointerdown', isTrusted: true, pointerType: pointerType || 'mouse', clientX: x, clientY: 100, timeStamp: ts });
  t.handleEvent({ type: 'pointerup', isTrusted: true, pointerType: pointerType || 'mouse', clientX: x, clientY: 100, timeStamp: ts + (press == null ? 50 : press) });
}
function wheel(t, ts, dy) {
  t.handleEvent({ type: 'wheel', isTrusted: true, deltaY: dy, deltaMode: 0, timeStamp: ts });
}
function moveMouse(t, x, y, ts) {
  t.handleEvent({ type: 'mousemove', isTrusted: true, clientX: x, clientY: y, timeStamp: ts });
}

// --- scoring ---------------------------------------------------------------
test('combineScore: none => 0', () => {
  assert.strictEqual(SIG.combineScore([]), 0);
});
test('combineScore: single strong', () => {
  assert.ok(Math.abs(SIG.combineScore([{ weight: 0.9 }]) - 0.9) < 1e-9);
});
test('combineScore: two weak reinforce (0.5,0.5 => 0.75)', () => {
  assert.ok(Math.abs(SIG.combineScore([{ weight: 0.5 }, { weight: 0.5 }]) - 0.75) < 1e-9);
});

// --- static detectors ------------------------------------------------------
test('clean human-like env produces no blocking score', () => {
  const env = { navigator: cleanNavigator(), window: fakeWindow(), document: fakeDocument() };
  const signals = SIG.runStaticDetectors(env, SIG.DEFAULTS.groups);
  const score = SIG.combineScore(signals);
  assert.ok(score < SIG.DEFAULTS.blockThreshold, 'clean score was ' + score + ' signals=' + JSON.stringify(signals.map(s => s.id)));
});
test('navigator.webdriver=true is caught and crosses block threshold', () => {
  const nav = cleanNavigator(); nav.webdriver = true;
  const env = { navigator: nav, window: fakeWindow(), document: fakeDocument() };
  const signals = SIG.runStaticDetectors(env, SIG.DEFAULTS.groups);
  assert.ok(signals.some(s => s.id === 'nav-webdriver'));
  assert.ok(SIG.combineScore(signals) >= SIG.DEFAULTS.blockThreshold);
});
test('automation globals (window.__playwright) are caught', () => {
  const env = { navigator: cleanNavigator(), window: fakeWindow({ __playwright: {} }), document: fakeDocument() };
  const signals = SIG.runStaticDetectors(env, SIG.DEFAULTS.groups);
  assert.ok(signals.some(s => s.id === 'automation-globals'));
});
test('HeadlessChrome UA is caught', () => {
  const nav = cleanNavigator();
  nav.userAgent = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120 Safari/537.36';
  const env = { navigator: nav, window: fakeWindow(), document: fakeDocument() };
  const signals = SIG.runStaticDetectors(env, SIG.DEFAULTS.groups);
  assert.ok(signals.some(s => s.id === 'headless-ua'));
  assert.ok(SIG.combineScore(signals) >= SIG.DEFAULTS.blockThreshold);
});
test('group toggles disable a family', () => {
  const nav = cleanNavigator(); nav.webdriver = true;
  const env = { navigator: nav, window: fakeWindow(), document: fakeDocument() };
  const signals = SIG.runStaticDetectors(env, { automation: false, environment: true, extension: true, behavioral: true });
  assert.ok(!signals.some(s => s.id === 'nav-webdriver'));
});

// --- behavioural tracker ---------------------------------------------------
test('untrusted event is flagged but weak (course scripts dispatch these too)', () => {
  const t = new SIG.BehavioralTracker();
  t.handleEvent({ type: 'click', isTrusted: false, target: { tagName: 'BUTTON' } });
  const s = t.signals();
  assert.ok(s.some(x => x.id === 'untrusted-event'));
  assert.ok(SIG.combineScore(s) < 0.85, 'a single scripted event must not block');
});
test('a script-set value (untrusted input) is programmatic-fill and blocks alone', () => {
  const t = new SIG.BehavioralTracker();
  t.handleEvent({ type: 'input', isTrusted: false, target: { tagName: 'TEXTAREA' }, valueDelta: 20 });
  assert.ok(t.signals().some(x => x.id === 'programmatic-fill'));
  assert.ok(SIG.combineScore(t.signals()) >= 0.85, 'a scripted fill should block alone');
});
test('human paste is NOT flagged as programmatic-fill', () => {
  const t = new SIG.BehavioralTracker();
  t.handleEvent({ type: 'paste', isTrusted: true, target: { tagName: 'TEXTAREA' } });
  t.handleEvent({ type: 'input', isTrusted: true, target: { tagName: 'TEXTAREA' }, valueDelta: 20 });
  const ids = t.signals().map(s => s.id);
  assert.ok(ids.indexOf('programmatic-fill') === -1, 'human paste wrongly flagged');
  assert.ok(ids.indexOf('paste-field') !== -1);
});
test('pastePolicy "allow" (default): a paste is low-weight, never blocks', () => {
  const t = new SIG.BehavioralTracker();
  t.handleEvent({ type: 'paste', isTrusted: true, target: { tagName: 'TEXTAREA' } });
  assert.ok(SIG.combineScore(t.signals()) < 0.85);
});
test('pastePolicy "block": pasting an answer is flagged and blocks', () => {
  const t = new SIG.BehavioralTracker(null, undefined, 'block');
  t.handleEvent({ type: 'paste', isTrusted: true, target: { tagName: 'TEXTAREA' } });
  assert.ok(t.signals().some(s => s.id === 'paste-blocked'));
  assert.ok(SIG.combineScore(t.signals()) >= 0.85);
});
test('teleport clicks flag click-no-move — but only after three', () => {
  const t = new SIG.BehavioralTracker();
  mouseClick(t, 100, 1000, 50);
  assert.ok(!t.signals().some(x => x.id === 'click-no-move'), 'one click must not flag');
  mouseClick(t, 300, 2000, 50);
  mouseClick(t, 500, 3000, 50);
  assert.ok(t.signals().some(x => x.id === 'click-no-move'), 'three teleport clicks should flag');
});
test('normal typing after mouse movement is NOT flagged', () => {
  const t = new SIG.BehavioralTracker();
  for (let i = 0; i < 10; i++) t.handleEvent({ type: 'mousemove', isTrusted: true });
  t.handleEvent({ type: 'keydown', isTrusted: true, target: { tagName: 'INPUT' } });
  t.handleEvent({ type: 'input', isTrusted: true, target: { tagName: 'INPUT', value: 'h' }, valueDelta: 1 });
  t.handleEvent({ type: 'click', isTrusted: true, target: { tagName: 'BUTTON' } });
  assert.strictEqual(t.signals().length, 0);
});

// --- keystroke-timing ------------------------------------------------------
const TY = SIG.DEFAULTS.typing;
function times(start, gaps) { const t = [start]; let c = start; gaps.forEach(g => { c += g; t.push(c); }); return t; }

test('typing rhythm: human-like variable timing is NOT flagged', () => {
  const r = SIG.analyzeTypingRhythm(times(0, [120, 90, 180, 70, 240, 110, 150, 95, 200, 130]), TY);
  assert.ok(!r.fast && !r.uniform, JSON.stringify(r));
});
test('typing rhythm: inhumanly fast is flagged', () => {
  assert.ok(SIG.analyzeTypingRhythm(times(0, [8, 9, 7, 10, 8, 9, 8, 7, 9, 8]), TY).fast);
});
test('typing rhythm: metronomic uniform cadence is flagged', () => {
  assert.ok(SIG.analyzeTypingRhythm(times(0, [100, 100, 100, 100, 100, 100, 100, 100, 100, 100]), TY).uniform);
});
test('typing rhythm: too few samples => no verdict', () => {
  const r = SIG.analyzeTypingRhythm(times(0, [100, 100]), TY);
  assert.ok(!r.fast && !r.uniform);
});
test('tracker: robotic keydown burst flags typing', () => {
  const t = new SIG.BehavioralTracker();
  for (let i = 0; i < 10; i++) t.handleEvent({ type: 'keydown', isTrusted: true, key: 'a', repeat: false });
  const ids = t.signals().map(s => s.id);
  assert.ok(ids.indexOf('typing-too-fast') !== -1 || ids.indexOf('typing-robotic') !== -1);
  assert.ok(SIG.combineScore(t.signals()) >= 0.85, 'robotic typing should block');
});
test('tracker: held key (auto-repeat) is ignored', () => {
  const t = new SIG.BehavioralTracker();
  for (let i = 0; i < 10; i++) t.handleEvent({ type: 'keydown', isTrusted: true, key: 'a', repeat: true });
  const ids = t.signals().map(s => s.id);
  assert.ok(ids.indexOf('typing-too-fast') === -1 && ids.indexOf('typing-robotic') === -1);
});

// --- SCORM bridge ----------------------------------------------------------
test('SCORM 2004 API is discovered and reported to', () => {
  const calls = [];
  const win = fakeWindow({ API_1484_11: {
    SetValue: (k, v) => { calls.push(['set', k, v]); return 'true'; },
    Commit: () => { calls.push(['commit']); return 'true'; }
  }});
  const b = new SIG.ScormBridge(win);
  assert.strictEqual(b.version, '2004');
  b.reportIncomplete({ setIncomplete: true, writeNote: true }, 'note');
  assert.ok(calls.some(c => c[1] === 'cmi.completion_status' && c[2] === 'incomplete'));
  assert.ok(calls.some(c => c[0] === 'commit'));
});
test('SCORM 1.2 API is discovered and reported to', () => {
  const calls = [];
  const win = fakeWindow({ API: {
    LMSSetValue: (k, v) => { calls.push(['set', k, v]); return 'true'; },
    LMSCommit: () => { calls.push(['commit']); return 'true'; }
  }});
  const b = new SIG.ScormBridge(win);
  assert.strictEqual(b.version, '1.2');
  b.reportIncomplete({ setIncomplete: true, writeNote: false }, null);
  assert.ok(calls.some(c => c[1] === 'cmi.core.lesson_status' && c[2] === 'incomplete'));
});
test('no SCORM API present => bridge is harmless', () => {
  const b = new SIG.ScormBridge(fakeWindow());
  assert.strictEqual(b.api, null);
  assert.strictEqual(b.reportIncomplete({ setIncomplete: true }, null), false);
});

// --- end-to-end (headless) -------------------------------------------------
test('createGuard: automation env fires detect, blocks, reports incomplete', () => {
  const calls = [];
  const nav = cleanNavigator(); nav.webdriver = true;
  const win = fakeWindow({ API_1484_11: {
    SetValue: (k, v) => { calls.push([k, v]); return 'true'; },
    Commit: () => { calls.push(['commit']); return 'true'; }
  }});
  const env = { navigator: nav, window: win, document: fakeDocument() };
  let detected = null;
  const g = SIG.createGuard(env, { autostart: false, debug: false });
  g.on('detect', d => { detected = d; });
  g.start();
  assert.ok(detected, 'detect did not fire');
  assert.ok(detected.score >= SIG.DEFAULTS.blockThreshold);
  assert.ok(calls.some(c => c[0] === 'cmi.completion_status' && c[1] === 'incomplete'), 'LMS not told incomplete');
});
test('createGuard: clean env does NOT fire detect', () => {
  const env = { navigator: cleanNavigator(), window: fakeWindow(), document: fakeDocument() };
  let detected = false;
  const g = SIG.createGuard(env, { autostart: false });
  g.on('detect', () => { detected = true; });
  g.start();
  assert.strictEqual(detected, false, 'false positive on clean env, score=' + g.getScore());
});

// --- active human check (slide challenge) ----------------------------------
const HC = SIG.DEFAULTS.humanCheck;
test('challenge: genuine human slide passes', () => {
  const r = SIG.evaluateChallenge({ reachedEnd: true, moves: 30, allTrusted: true, durationMs: 1400 }, HC);
  assert.strictEqual(r.pass, true);
});
test('challenge: synthetic (untrusted) slide => agent fail', () => {
  const r = SIG.evaluateChallenge({ reachedEnd: true, moves: 30, allTrusted: false, durationMs: 1400 }, HC);
  assert.ok(!r.pass && r.agent && r.reason === 'synthetic-input');
});
test('challenge: teleport / too few moves => agent fail', () => {
  const r = SIG.evaluateChallenge({ reachedEnd: true, moves: 1, allTrusted: true, durationMs: 1400 }, HC);
  assert.ok(!r.pass && r.agent && r.reason === 'too-few-moves');
});
test('challenge: instant completion => agent fail', () => {
  const r = SIG.evaluateChallenge({ reachedEnd: true, moves: 30, allTrusted: true, durationMs: 50 }, HC);
  assert.ok(!r.pass && r.agent && r.reason === 'instant');
});
test('challenge: incomplete slide => retry, NOT flagged as agent', () => {
  const r = SIG.evaluateChallenge({ reachedEnd: false, moves: 10, allTrusted: true, durationMs: 800 }, HC);
  assert.ok(!r.pass && !r.agent && r.reason === 'incomplete');
});
test('challenge: very slow human => retry, NOT flagged as agent', () => {
  const r = SIG.evaluateChallenge({ reachedEnd: true, moves: 40, allTrusted: true, durationMs: 30000 }, HC);
  assert.ok(!r.pass && !r.agent && r.reason === 'too-slow');
});
test('createGuard: failed human check blocks + reports incomplete', () => {
  const calls = [];
  const win = fakeWindow({ API_1484_11: {
    SetValue: (k, v) => { calls.push([k, v]); return 'true'; }, Commit: () => 'true'
  }});
  // minimal getElementById so runHumanCheck's guard + overlay path is safe
  const doc = fakeDocument();
  const env = { navigator: cleanNavigator(), window: win, document: doc };
  let detected = false;
  const g = SIG.createGuard(env, { autostart: false, humanCheck: { enabled: true, onStart: false } });
  g.on('detect', () => { detected = true; });
  g.start();
  // simulate the overlay reporting an agent-style completion:
  g._pushSignal({ id: 'human-check-failed', label: 'x', group: 'automation', weight: 0.96 });
  assert.ok(detected, 'failed human-check did not block');
});

// --- v0.5.0: false-block fixes + early pointer/scroll detection ------------

test('choosing radio/checkbox/select/range adds NO score (critical false-block fix)', () => {
  const t = new SIG.BehavioralTracker();
  t.handleEvent({ type: 'input', isTrusted: true, target: { tagName: 'INPUT', type: 'radio' }, valueDelta: 2 });
  t.handleEvent({ type: 'input', isTrusted: true, target: { tagName: 'INPUT', type: 'checkbox' }, valueDelta: 2 });
  t.handleEvent({ type: 'input', isTrusted: true, target: { tagName: 'SELECT' }, valueDelta: 6 });
  t.handleEvent({ type: 'input', isTrusted: true, target: { tagName: 'INPUT', type: 'range' }, valueDelta: 2 });
  assert.strictEqual(t.signals().length, 0);
  assert.strictEqual(SIG.combineScore(t.signals()), 0);
});

test('browser autofill (trusted, no inputType) is weak and never blocks alone', () => {
  const t = new SIG.BehavioralTracker();
  t.handleEvent({ type: 'input', isTrusted: true, target: { tagName: 'INPUT', type: 'text' }, valueDelta: 20 });
  assert.ok(t.signals().some(s => s.id === 'autofill'));
  assert.ok(SIG.combineScore(t.signals()) < 0.85);
});
test('a whole answer inserted at once (bulk-insert) needs another signal', () => {
  const t = new SIG.BehavioralTracker();
  t.handleEvent({ type: 'input', isTrusted: true, target: { tagName: 'INPUT', type: 'text' }, valueDelta: 30, inputType: 'insertText' });
  assert.ok(t.signals().some(s => s.id === 'bulk-insert'));
  assert.ok(SIG.combineScore(t.signals()) < 0.85, 'bulk-insert alone must not block');
});

test('autocorrect / suggestions / drag / dictation (inputType) are NOT programmatic-fill', () => {
  ['insertReplacementText', 'insertFromDrop', 'insertFromYank', 'insertCompositionText', 'insertFromPaste'].forEach(function (it) {
    const t = new SIG.BehavioralTracker();
    t.handleEvent({ type: 'input', isTrusted: true, target: { tagName: 'INPUT', type: 'text' }, valueDelta: 20, inputType: it });
    assert.strictEqual(t.signals().length, 0, it + ' should not be flagged');
  });
});

test('emoji picker / cut / undo never add a blocking signal (v0.6.0)', () => {
  const emoji = new SIG.BehavioralTracker();
  emoji.handleEvent({ type: 'input', isTrusted: true, target: { tagName: 'INPUT', type: 'text' }, valueDelta: 2, inputType: 'insertText' });
  assert.strictEqual(emoji.signals().length, 0, 'a short trusted insert (emoji) should not flag');
  const cut = new SIG.BehavioralTracker();
  cut.handleEvent({ type: 'input', isTrusted: true, target: { tagName: 'INPUT', type: 'text' }, valueDelta: 8, inputType: 'deleteByCut' });
  assert.strictEqual(cut.signals().length, 0, 'a cut should not flag');
  const undo = new SIG.BehavioralTracker();
  undo.handleEvent({ type: 'input', isTrusted: true, target: { tagName: 'INPUT', type: 'text' }, valueDelta: 8, inputType: 'historyUndo' });
  assert.strictEqual(undo.signals().length, 0, 'an undo should not flag');
});
test('bulk-insert + robotic scrolling together do block', () => {
  const t = new SIG.BehavioralTracker();
  t.handleEvent({ type: 'input', isTrusted: true, target: { tagName: 'INPUT', type: 'text' }, valueDelta: 30, inputType: 'insertText' });
  wheel(t, 0, 600); wheel(t, 400, 600); wheel(t, 800, 600); moveMouse(t, 0, 0, 1000);
  assert.ok(SIG.combineScore(t.signals()) >= 0.85);
});
test('one scripted (untrusted) click + a paste stays below the block threshold', () => {
  const t = new SIG.BehavioralTracker();
  t.handleEvent({ type: 'click', isTrusted: false, target: { tagName: 'BUTTON' } });
  t.handleEvent({ type: 'paste', isTrusted: true, target: { tagName: 'TEXTAREA' } });
  assert.ok(SIG.combineScore(t.signals()) < 0.85, 'course-script click + paste must not block');
});
test('Android WebView scores 0 on load (missing-chrome excluded)', () => {
  const nav = cleanNavigator();
  nav.userAgent = 'Mozilla/5.0 (Linux; Android 13; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36';
  const env = { navigator: nav, window: fakeWindow(), document: fakeDocument() };  // fakeWindow has no .chrome
  const signals = SIG.runStaticDetectors(env, SIG.DEFAULTS.groups);
  assert.strictEqual(SIG.combineScore(signals), 0, 'WebView flagged: ' + JSON.stringify(signals.map(s => s.id)));
});
test('reportIncomplete writes the note to comments, NOT suspend_data', () => {
  const calls = [];
  const win = fakeWindow({ API_1484_11: { SetValue: (k, v) => { calls.push([k, v]); return 'true'; }, Commit: () => 'true' } });
  const b = new SIG.ScormBridge(win);
  b.reportIncomplete({ setIncomplete: true, writeNote: true }, 'SIG:0.6.0 blocked');
  assert.ok(!calls.some(c => c[0] === 'cmi.suspend_data' && /SIG:/.test(c[1])), 'note must NOT go to suspend_data');
  assert.ok(calls.some(c => c[0] === 'cmi.suspend_data' && c[1] === ''), 'suspend_data should be cleared');
  assert.ok(calls.some(c => /comments/.test(c[0]) && /SIG:/.test(c[1])), 'note should go to the comments field');
});

test('warn (watch-only) mode makes NO LMS calls', () => {
  const calls = [];
  const win = fakeWindow({ API_1484_11: {
    SetValue: (k, v) => { calls.push([k, v]); return 'true'; },
    Commit: () => { calls.push(['commit']); return 'true'; }
  }});
  const env = { navigator: cleanNavigator(), window: win, document: fakeDocument() };
  const g = SIG.createGuard(env, { autostart: false, mode: 'warn' });
  g.start();
  g._pushSignal({ id: 'x', label: 'x', group: 'automation', weight: 0.99 });   // force a detection
  assert.strictEqual(calls.length, 0, 'warn mode must not write to the LMS');
});

test('robotic scroll + instant presses reach the block threshold', () => {
  const t = new SIG.BehavioralTracker();
  wheel(t, 0, 600); wheel(t, 400, 600); wheel(t, 800, 600);   // 3 isolated big scrolls
  moveMouse(t, 0, 0, 1000);                                    // settles the 3rd wheel
  mouseClick(t, 100, 2000, 1); mouseClick(t, 300, 3000, 1); mouseClick(t, 500, 4000, 1); // 3 instant
  const ids = t.signals().map(s => s.id);
  assert.ok(ids.indexOf('block-scroll') !== -1, 'block-scroll should fire');
  assert.ok(ids.indexOf('instant-press') !== -1, 'instant-press should fire');
  assert.ok(SIG.combineScore(t.signals()) >= 0.85);
});

test('instant + teleport clicks ALONE stay below the block threshold', () => {
  const t = new SIG.BehavioralTracker();
  mouseClick(t, 100, 1000, 1); mouseClick(t, 300, 2000, 1); mouseClick(t, 500, 3000, 1);
  const ids = t.signals().map(s => s.id);
  assert.ok(ids.indexOf('click-no-move') !== -1 && ids.indexOf('instant-press') !== -1);
  assert.ok(SIG.combineScore(t.signals()) < 0.85, 'must not block without robotic scrolling too');
});

test('a burst of large wheel events adds no score', () => {
  const t = new SIG.BehavioralTracker();
  for (let i = 0; i < 6; i++) wheel(t, i * 50, 600);   // 50ms apart = a human burst
  moveMouse(t, 0, 0, 1000);                            // settle
  assert.strictEqual(t.signals().length, 0);
});

test('touch taps and keyboard clicks add no score', () => {
  const t = new SIG.BehavioralTracker();
  for (let i = 0; i < 5; i++) mouseClick(t, i * 100, 1000 + i * 500, 1, 'touch');
  for (let i = 0; i < 5; i++) t.handleEvent({ type: 'click', isTrusted: true, target: { tagName: 'BUTTON' } });
  assert.strictEqual(t.signals().length, 0);
});

test('one real mouse movement does NOT permanently disable click-no-move', () => {
  const t = new SIG.BehavioralTracker();
  moveMouse(t, 10, 10, 0);
  mouseClick(t, 400, 2000, 50); mouseClick(t, 700, 3100, 50); mouseClick(t, 1000, 4200, 50);
  assert.ok(t.signals().some(s => s.id === 'click-no-move'), 'a single move must not switch it off');
});

test('agent user-agent (Claude) is detected', () => {
  const nav = cleanNavigator();
  nav.userAgent = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Claude/20.12914.0 Safari/537.36';
  const env = { navigator: nav, window: fakeWindow(), document: fakeDocument() };
  const signals = SIG.runStaticDetectors(env, SIG.DEFAULTS.groups);
  assert.ok(signals.some(s => s.id === 'agent-ua'));
  assert.ok(SIG.combineScore(signals) >= 0.85);
});

// --- summary ---------------------------------------------------------------
console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
