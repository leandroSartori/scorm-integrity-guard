/*!
 * SCORM Guard  (guard.js)
 * -----------------------
 * A single self-contained script you embed into a SCORM course. It watches for
 * signs that the course is being driven by an AI browser agent / automation
 * rather than a human, and — only when it is *confident* — blocks the course
 * and reports an incomplete status back to the LMS.
 *
 * Design principles:
 *   - Fail OPEN. Weak hunches never block a real learner; we only act on a
 *     high-confidence combined score.
 *   - Layered. Many independent signals (automation flags, environment
 *     fingerprint, injected-extension probes, behaviour) feed one scoring
 *     engine. No single spoofable check decides anything on its own.
 *   - Self-contained. No dependencies, no network. Safe to inline into a
 *     SCORM package's HTML.
 *
 * It is deliberately testable: all detection logic is exposed as pure-ish
 * functions so it can be exercised from Node (see test/).
 *
 * NOTE: detection is probabilistic and an arms race. This raises the cost of
 * cheating; it is not an absolute guarantee. A human who reads a question and
 * pastes it into an AI in another window is invisible to in-course JS.
 */
(function (root) {
  'use strict';

  var VERSION = '0.6.0';

  // ---------------------------------------------------------------------------
  // Configuration
  // ---------------------------------------------------------------------------
  var DEFAULTS = {
    autostart: true,          // set false to construct manually (tests)
    mode: 'block',            // 'block' = overlay + halt; 'warn' = banner only
    blockThreshold: 0.85,     // combined score at/above which we act
    warnThreshold: 0.5,       // score at which we emit a 'warn' event / log
    behavioralGraceMs: 4000,  // ignore behaviour-only score before this much time
    debug: false,             // console logging + verbose signal detail
    debugBadge: false,        // show a small on-screen live score badge (for testing)
    humanCheck: {             // active "prove you're human" slide gate (opt-in)
      enabled: false,
      onStart: true,          // challenge once when the course opens
      periodicMs: 0,          // >0 => re-challenge every N ms
      minMoves: 12,           // continuous pointer movements required
      minDurationMs: 300,     // faster than this = not a human drag
      maxDurationMs: 20000    // slower than this = let them retry (not flagged)
    },
    typing: {                 // keystroke-rhythm analysis
      minSamples: 8,          // keystrokes needed before judging
      minHumanIntervalMs: 30, // median gap below this = inhumanly fast
      maxUniformCoV: 0.12,    // interval variation below this = robotic cadence
      window: 25              // rolling window of recent keystrokes
    },
    pointer: {                // click / scroll mechanics
      repeat: 3,              // occurrences needed before a pattern counts
      ratio: 0.6,             // ...and it must be this share of that action type
      jumpPx: 40,             // click this far from the last known pointer position
      moveWindowMs: 1000,     // ...with no movement in this window = teleport
      minPressMs: 5,          // pointerdown -> pointerup faster than this
      bigWheelPx: 400,        // one wheel event at least this large
      wheelGapMs: 150         // ...with no neighbouring wheel event
    },
    pastePolicy: 'allow',     // 'allow' (paste is human, low weight) | 'block' (disallow pasting answers)
    groups: {                 // toggle whole detector families
      automation: true,
      environment: true,
      extension: true,
      behavioral: true
    },
    knownExtensionIds: [],    // optional chrome-extension IDs to probe (fragile)
    scorm: {
      report: true,           // talk to the LMS at all
      setIncomplete: true,    // mark lesson incomplete so a re-attempt is needed
      writeNote: true         // leave a note in suspend_data / comments
    },
    messages: {
      title: 'Automated activity detected',
      body: 'This training must be completed by a person. Automated or AI-assisted ' +
            'completion is not permitted. Your attempt has been stopped and not ' +
            'recorded as complete. Please close this and restart the training yourself.',
      restart: 'Restart training',
      humanTitle: 'Quick human check',
      humanBody: 'Slide the button all the way to the right to continue the training.'
    }
  };

  function deepMerge(base, override) {
    var out = {}, k;
    for (k in base) if (Object.prototype.hasOwnProperty.call(base, k)) out[k] = base[k];
    if (!override) return out;
    for (k in override) {
      if (!Object.prototype.hasOwnProperty.call(override, k)) continue;
      if (out[k] && typeof out[k] === 'object' && !Array.isArray(out[k]) &&
          override[k] && typeof override[k] === 'object' && !Array.isArray(override[k])) {
        out[k] = deepMerge(out[k], override[k]);
      } else {
        out[k] = override[k];
      }
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Scoring
  // ---------------------------------------------------------------------------
  // We combine independent signals with a "probabilistic OR":
  //   score = 1 - Π(1 - weight_i)
  // Several weak signals reinforce each other, one strong signal dominates, and
  // the result stays in [0, 1). A signal's `weight` is roughly "if this alone
  // were true, how suspicious is it".
  function combineScore(signals) {
    var inv = 1;
    for (var i = 0; i < signals.length; i++) {
      var w = signals[i].weight;
      if (w < 0) w = 0; if (w > 0.999) w = 0.999;
      inv *= (1 - w);
    }
    return 1 - inv;
  }

  // Analyse keystroke timing. Pure: given an array of keydown timestamps, decide
  // whether the rhythm is inhumanly fast or unnaturally uniform. Human typing has
  // variable inter-key gaps (high coefficient of variation); agents typing
  // char-by-char are typically too fast or metronomic.
  function analyzeTypingRhythm(times, cfg) {
    var n = times.length;
    if (n < cfg.minSamples) return { fast: false, uniform: false, samples: n };
    var iv = [], i;
    for (i = 1; i < n; i++) iv.push(times[i] - times[i - 1]);
    var sorted = iv.slice().sort(function (a, b) { return a - b; });
    var mid = Math.floor(sorted.length / 2);
    var median = sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    var mean = 0; for (i = 0; i < iv.length; i++) mean += iv[i]; mean /= iv.length;
    var varc = 0; for (i = 0; i < iv.length; i++) { var d = iv[i] - mean; varc += d * d; } varc /= iv.length;
    var cov = mean > 0 ? Math.sqrt(varc) / mean : 0;
    return { fast: median < cfg.minHumanIntervalMs, uniform: cov < cfg.maxUniformCoV, median: median, cov: cov, mean: mean, samples: n };
  }

  // Judge a completed slide challenge. Pure: given the measured stats, decide
  // pass / human-retry / agent-fail. Only agent-characteristic completions flag.
  function evaluateChallenge(stats, cfg) {
    if (!stats.reachedEnd) return { pass: false, agent: false, reason: 'incomplete' };
    if (stats.allTrusted === false) return { pass: false, agent: true, reason: 'synthetic-input' };
    if (stats.moves < cfg.minMoves) return { pass: false, agent: true, reason: 'too-few-moves' };
    if (stats.durationMs < cfg.minDurationMs) return { pass: false, agent: true, reason: 'instant' };
    if (stats.durationMs > cfg.maxDurationMs) return { pass: false, agent: false, reason: 'too-slow' };
    return { pass: true, agent: false, reason: 'ok' };
  }

  // ---------------------------------------------------------------------------
  // Static detectors — evaluated once at load from the environment.
  // Each returns a signal object {id,label,group,weight,detail} or null.
  // Pure given `env` = { navigator, window, document }.
  // ---------------------------------------------------------------------------
  var AUTOMATION_GLOBALS = [
    '__webdriver_evaluate', '__selenium_evaluate', '__webdriver_script_function',
    '__webdriver_script_func', '__webdriver_script_fn', '__fxdriver_evaluate',
    '__driver_unwrapped', '__webdriver_unwrapped', '__driver_evaluate',
    '__selenium_unwrapped', '__fxdriver_unwrapped', '_Selenium_IDE_Recorder',
    '_selenium', 'callSelenium', 'callPhantom', '_phantom', '__nightmare',
    'domAutomation', 'domAutomationController', '__playwright', '__puppeteer',
    '__pw_manual', 'webdriver'
  ];

  function detectWebdriverFlag(env) {
    try {
      if (env.navigator && env.navigator.webdriver === true) {
        return sig('nav-webdriver', 'navigator.webdriver is true', 'automation', 0.9);
      }
    } catch (e) {}
    return null;
  }

  function detectAutomationGlobals(env) {
    var hits = [], w = env.window || {}, d = env.document || {};
    for (var i = 0; i < AUTOMATION_GLOBALS.length; i++) {
      var key = AUTOMATION_GLOBALS[i];
      try { if (key in w && w[key] !== undefined) hits.push(key); } catch (e) {}
    }
    // ChromeDriver injects a document property like $cdc_asdjflasutopfhvcZLmcfl_
    try {
      for (var p in d) { if (p.indexOf('$cdc_') === 0 || p.indexOf('$chrome_asyncScriptInfo') === 0) hits.push(p); }
    } catch (e) {}
    if (hits.length) {
      return sig('automation-globals', 'Automation framework globals present', 'automation', 0.85,
        { found: hits });
    }
    return null;
  }

  function detectHeadlessUA(env) {
    try {
      var ua = (env.navigator && env.navigator.userAgent) || '';
      if (/Headless/i.test(ua)) return sig('headless-ua', 'HeadlessChrome in user agent', 'automation', 0.9, { ua: ua });
    } catch (e) {}
    return null;
  }

  // Agents that name themselves in the user agent. Trivial to fake, so this is a
  // bonus signal only: behaviour must be able to catch the same agent without it.
  function detectAgentUA(env) {
    try {
      var ua = (env.navigator && env.navigator.userAgent) || '';
      var m = ua.match(/\bClaude\/[\d.]+/i);
      if (m) return sig('agent-ua', 'AI agent named in user agent', 'automation', 0.9, { found: m[0] });
    } catch (e) {}
    return null;
  }

  function detectEmptyPlugins(env) {
    try {
      var n = env.navigator;
      if (!n) return null;
      var ua = n.userAgent || '';
      // Only meaningful on desktop Chrome/Edge, where real browsers expose plugins.
      var looksDesktopChrome = /Chrome\//.test(ua) && !/Mobile|Android/i.test(ua);
      if (looksDesktopChrome && n.plugins && n.plugins.length === 0) {
        return sig('empty-plugins', 'No browser plugins on desktop Chrome', 'environment', 0.3);
      }
    } catch (e) {}
    return null;
  }

  function detectEmptyLanguages(env) {
    try {
      var n = env.navigator;
      if (n && (n.languages === undefined || (n.languages && n.languages.length === 0))) {
        return sig('empty-languages', 'navigator.languages empty', 'environment', 0.3);
      }
    } catch (e) {}
    return null;
  }

  function detectMissingChromeObject(env) {
    try {
      var n = env.navigator, w = env.window;
      var ua = (n && n.userAgent) || '';
      // Exclude Android WebViews ("; wv)"), which legitimately lack window.chrome
      // and are common in LMS mobile apps.
      if (/Chrome\//.test(ua) && !/Edg\/|; wv\)/.test(ua) && w && !w.chrome) {
        return sig('missing-chrome', 'window.chrome missing on Chrome UA', 'environment', 0.4);
      }
    } catch (e) {}
    return null;
  }

  function detectHeadlessWebGL(env) {
    try {
      var d = env.document;
      if (!d || !d.createElement) return null;
      var canvas = d.createElement('canvas');
      var gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
      if (!gl) return null;
      var ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (!ext) return null;
      var renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
      if (/SwiftShader|llvmpipe|Software|Mesa OffScreen/i.test(renderer)) {
        return sig('swiftshader', 'Software WebGL renderer (headless tell)', 'environment', 0.6, { renderer: renderer });
      }
    } catch (e) {}
    return null;
  }

  // CDP (Chrome DevTools Protocol) leaves a subtle tell: when a debugger is
  // attached, serialising an Error reads its `.stack`, so a getter on `.stack`
  // fires. Many automation agents attach via CDP.
  function detectCDP(env) {
    try {
      var w = env.window;
      if (!w || !w.Error) return null;
      var fired = false;
      var e = new w.Error();
      Object.defineProperty(e, 'stack', { configurable: true, get: function () { fired = true; return ''; } });
      // Some environments call console.* which triggers CDP serialisation.
      (w.console && w.console.debug ? w.console.debug : function () {})(e);
      if (fired) return sig('cdp-stack', 'DevTools/CDP stack serialisation detected', 'automation', 0.8);
    } catch (e) {}
    return null;
  }

  var STATIC_DETECTORS = [
    { fn: detectWebdriverFlag,      group: 'automation' },
    { fn: detectAutomationGlobals,  group: 'automation' },
    { fn: detectHeadlessUA,         group: 'automation' },
    { fn: detectAgentUA,            group: 'automation' },
    { fn: detectCDP,                group: 'automation' },
    { fn: detectEmptyPlugins,       group: 'environment' },
    { fn: detectEmptyLanguages,     group: 'environment' },
    { fn: detectMissingChromeObject,group: 'environment' },
    { fn: detectHeadlessWebGL,      group: 'environment' }
  ];

  function runStaticDetectors(env, groups) {
    var out = [];
    for (var i = 0; i < STATIC_DETECTORS.length; i++) {
      var d = STATIC_DETECTORS[i];
      if (groups && groups[d.group] === false) continue;
      var s = null;
      try { s = d.fn(env); } catch (e) {}
      if (s) out.push(s);
    }
    return out;
  }

  function sig(id, label, group, weight, detail) {
    return { id: id, label: label, group: group, weight: weight, detail: detail || null };
  }

  // ---------------------------------------------------------------------------
  // Extension probes — optional, fragile. If you know an AI assistant
  // extension's ID and a web-accessible resource, we can probe for it. IDs
  // change, so this is low-weight supporting evidence only.
  // ---------------------------------------------------------------------------
  function probeExtensions(env, ids, onSignal) {
    if (!ids || !ids.length || !env.document || typeof env.document.createElement !== 'function') return;
    ids.forEach(function (entry) {
      var id = typeof entry === 'string' ? entry : entry.id;
      var path = (typeof entry === 'object' && entry.resource) ? entry.resource : 'manifest.json';
      var url = 'chrome-extension://' + id + '/' + path;
      try {
        var img = new env.window.Image();
        img.onload = function () { onSignal(sig('ext-' + id, 'Known AI extension resource present', 'extension', 0.5, { id: id })); };
        img.onerror = function () {}; // absence proves nothing
        img.src = url;
      } catch (e) {}
    });
  }

  // ---------------------------------------------------------------------------
  // Behavioural tracker — continuous. Human input is noisy; agents are not.
  // Events are fed in via handleEvent() so this is testable without a DOM.
  // ---------------------------------------------------------------------------
  function BehavioralTracker(onChange, typingCfg, pastePolicy, pointerCfg) {
    this.onChange = onChange;
    this.active = {};             // id -> signal (sticky once set)
    this.mouseMoves = 0;
    this.lastKeyDownAt = 0;
    this.lastPasteAt = 0;
    this.keyTimes = [];           // recent printable-key timestamps
    this.typingCfg = typingCfg || { minSamples: 8, minHumanIntervalMs: 30, maxUniformCoV: 0.12, window: 25 };
    this.pastePolicy = pastePolicy || 'allow';
    this.pointerCfg = pointerCfg || DEFAULTS.pointer;
    this.pos = null;              // last known pointer position
    this.lastMoveAt = -Infinity;
    this.down = null;             // current press, until pointerup
    this.wheel = null;            // most recent wheel event, until judged
    this.n = { clicks: 0, teleport: 0, instant: 0, wheels: 0, block: 0 };
    this.firstInteractionAt = 0;
    this.startedAt = Date.now();
  }

  BehavioralTracker.prototype._set = function (s) {
    if (this.active[s.id]) return;      // already recorded (sticky)
    this.active[s.id] = s;
    if (this.onChange) this.onChange();
  };

  BehavioralTracker.prototype.signals = function () {
    var out = [], k;
    for (k in this.active) if (this.active[k]) out.push(this.active[k]);
    return out;
  };

  // A repeated-behaviour pattern only counts once it has happened enough times
  // AND makes up most of that action type (so the odd human quirk never fires).
  BehavioralTracker.prototype._pattern = function (hits, total, s) {
    if (hits >= this.pointerCfg.repeat && hits / total > this.pointerCfg.ratio) this._set(s);
  };

  // Judge the last wheel event once we know no neighbour followed it. Humans
  // produce a burst of small events; agents one large isolated event.
  BehavioralTracker.prototype._settleWheel = function (ts) {
    var w = this.wheel, p = this.pointerCfg;
    if (!w || ts - w.ts < p.wheelGapMs) return;
    this.wheel = null;
    this.n.wheels++;
    if (!w.burst && w.px >= p.bigWheelPx) this.n.block++;
    this._pattern(this.n.block, this.n.wheels,
      sig('block-scroll', 'Scrolling in single large jumps', 'behavioral', 0.72, { count: this.n.block }));
  };

  // `evt` is a real or mock event: { type, isTrusted, target, clientX, clientY }
  BehavioralTracker.prototype.handleEvent = function (evt) {
    var now = Date.now();
    if (!this.firstInteractionAt && /click|keydown|input|pointerdown|mousedown/.test(evt.type)) {
      this.firstInteractionAt = now;
    }

    // Untrusted events = events synthesised by page-level JS injection. Ordinary
    // course code dispatches these too (e.g. .click()), so it's weak evidence.
    if (evt.isTrusted === false) {
      this._set(sig('untrusted-event', 'Synthetic (untrusted) UI event', 'behavioral', 0.5, { type: evt.type }));
    }

    // Prefer the event's own high-resolution timeStamp (sub-ms, monotonic); only
    // fall back to Date.now() when it's genuinely absent (synthetic events).
    var ts = (typeof evt.timeStamp === 'number' && isFinite(evt.timeStamp)) ? evt.timeStamp : now;
    this._settleWheel(ts);

    switch (evt.type) {
      case 'mousemove':
      case 'pointermove':
        this.mouseMoves++;
        this.pos = [evt.clientX, evt.clientY];
        this.lastMoveAt = ts;
        break;

      case 'pointerdown':
        // Touch and pen have no hover path, so only a mouse can "teleport".
        if (evt.pointerType && evt.pointerType !== 'mouse') { this.down = null; break; }
        var pd = this.pointerCfg;
        var jump = this.pos ? Math.hypot(evt.clientX - this.pos[0], evt.clientY - this.pos[1]) : Infinity;
        this.down = { ts: ts, teleport: jump > pd.jumpPx && ts - this.lastMoveAt > pd.moveWindowMs };
        this.pos = [evt.clientX, evt.clientY];
        break;

      case 'pointerup':
        if (!this.down) break;
        this.n.clicks++;
        if (this.down.teleport) this.n.teleport++;
        if (ts - this.down.ts < this.pointerCfg.minPressMs) this.n.instant++;
        this.down = null;
        // Together these two reach 0.80, NOT enough to block on their own: voice
        // control and switch devices also click this way. Scrolling must agree.
        this._pattern(this.n.teleport, this.n.clicks,
          sig('click-no-move', 'Repeated clicks with no cursor movement', 'behavioral', 0.5, { count: this.n.teleport }));
        this._pattern(this.n.instant, this.n.clicks,
          sig('instant-press', 'Repeated clicks with no press duration', 'behavioral', 0.6, { count: this.n.instant }));
        break;

      case 'wheel':
        var px = Math.abs(evt.deltaY || 0) * (evt.deltaMode === 1 ? 16 : evt.deltaMode === 2 ? 800 : 1);
        // _settleWheel cleared any older event, so one still here is a neighbour.
        this.wheel = { ts: ts, px: px, burst: !!this.wheel };
        break;

      case 'keydown':
        this.lastKeyDownAt = now;
        // Printable, non-repeat, non-shortcut keys only — this is content typing.
        if (!evt.repeat && typeof evt.key === 'string' && evt.key.length === 1 && !evt.ctrlKey && !evt.metaKey) {
          this.keyTimes.push(now);
          if (this.keyTimes.length > this.typingCfg.window) this.keyTimes.shift();
          var rhythm = analyzeTypingRhythm(this.keyTimes, this.typingCfg);
          if (rhythm.fast) this._set(sig('typing-too-fast', 'Typing faster than humanly possible', 'behavioral', 0.9, { medianMs: rhythm.median }));
          if (rhythm.uniform) this._set(sig('typing-robotic', 'Unnaturally uniform typing rhythm', 'behavioral', 0.9, { cov: rhythm.cov }));
        }
        break;

      case 'paste':
        this.lastPasteAt = now;
        if (isFormField(evt.target)) {
          if (this.pastePolicy === 'block') {
            this._set(sig('paste-blocked', 'Pasting into answers is not allowed', 'behavioral', 0.9));
          } else {
            this._set(sig('paste-field', 'Pasted into an answer field', 'behavioral', 0.4));
          }
        }
        break;

      case 'input':
        // Value grew by many characters with no recent keystroke AND no recent
        // paste => set programmatically (element.value = '...'). This is the
        // strongest single agent tell: an agent must enter answers, and does so
        // without typing. A human paste fires a `paste` event first (0.4), so
        // this stays a near-certain automation signal and blocks on its own.
        // Radios, checkboxes, dropdowns, sliders etc. are never typed into, so an
        // `input` event from them is normal human use, not a programmatic fill.
        if (isChoiceControl(evt.target)) break;
        // Autocorrect, writing suggestions, drag-drop, dictation/IME and paste
        // put text in without typing, but are human — they carry an inputType a
        // programmatic value-set doesn't.
        if (evt.inputType && HUMAN_INPUT_TYPES[evt.inputType]) break;
        // Cutting, deleting and undo/redo are not answers being entered.
        if (/^(delete|history)/.test(evt.inputType || '')) break;
        var grew = typeof evt.valueDelta === 'number' ? evt.valueDelta : 0;
        var noType = (this.lastKeyDownAt === 0 || (now - this.lastKeyDownAt) > 300);
        var noPaste = (this.lastPasteAt === 0 || (now - this.lastPasteAt) > 500);
        if (grew > 1 && noType && noPaste) {
          if (evt.isTrusted !== true) {
            // A script set the value: near-certain automation — blocks alone.
            this._set(sig('programmatic-fill', 'Field filled without typing or pasting', 'behavioral', 0.9, { grew: grew }));
          } else if (!evt.inputType) {
            // Browser autofill looks like this, so it's weak evidence only.
            this._set(sig('autofill', 'Field filled by the browser', 'behavioral', 0.3, { grew: grew }));
          } else if (grew > 12) {
            // Agents insert whole answers this way, but so can dictation — needs
            // one more robotic signal. Short inserts (emoji picker) are ignored.
            this._set(sig('bulk-insert', 'Whole answer inserted at once', 'behavioral', 0.6, { grew: grew }));
          }
        }
        break;
    }
  };

  // InputEvent.inputType values that mean text appeared without key-by-key
  // typing but by a genuine human action — autocorrect / writing suggestions,
  // drag-drop, IME or dictation composition, and paste. A programmatic value-set
  // has an empty/absent inputType, so these are safe to exempt.
  var HUMAN_INPUT_TYPES = {
    insertReplacementText: 1, insertFromDrop: 1, insertFromYank: 1,
    insertFromPaste: 1, insertFromPasteAsQuotation: 1, insertCompositionText: 1
  };

  // Controls you pick/toggle rather than type into — their `input` events are
  // normal human use and must never count as a "programmatic fill".
  function isChoiceControl(t) {
    if (!t || !t.tagName) return false;
    var tag = String(t.tagName).toLowerCase();
    if (tag === 'select') return true;
    return tag === 'input' &&
      /^(radio|checkbox|range|color|file|date|time|month|week|datetime-local|button|submit|reset|image|hidden)$/i.test(t.type || '');
  }

  function isFormField(t) {
    if (!t || !t.tagName) return false;
    var tag = String(t.tagName).toLowerCase();
    return tag === 'input' || tag === 'textarea' || t.isContentEditable === true;
  }

  // ---------------------------------------------------------------------------
  // SCORM bridge — find the LMS API (1.2 or 2004) and report incomplete.
  // All calls are wrapped: a failure here must never break the course.
  // ---------------------------------------------------------------------------
  function ScormBridge(win) {
    this.win = win;
    this.version = null;        // '1.2' | '2004' | null
    this.api = this._find(win);
  }

  ScormBridge.prototype._find = function (win) {
    // Standard discovery: walk up parents (and opener) looking for the API.
    var tries = 0, w = win;
    try {
      while (w && tries < 20) {
        if (w.API_1484_11) { this.version = '2004'; return w.API_1484_11; }
        if (w.API)         { this.version = '1.2';  return w.API; }
        if (w.parent && w.parent !== w) { w = w.parent; tries++; continue; }
        break;
      }
      // Try the opener chain too (some LMSs launch in a new window).
      if (win.opener) {
        w = win.opener; tries = 0;
        while (w && tries < 20) {
          if (w.API_1484_11) { this.version = '2004'; return w.API_1484_11; }
          if (w.API)         { this.version = '1.2';  return w.API; }
          if (w.parent && w.parent !== w) { w = w.parent; tries++; continue; }
          break;
        }
      }
    } catch (e) { /* cross-origin parent; give up quietly */ }
    return null;
  };

  ScormBridge.prototype._set = function (el, val) {
    try {
      if (!this.api) return false;
      return this.version === '2004' ? this.api.SetValue(el, val) : this.api.LMSSetValue(el, val);
    } catch (e) { return false; }
  };

  ScormBridge.prototype._commit = function () {
    try {
      if (!this.api) return false;
      return this.version === '2004' ? this.api.Commit('') : this.api.LMSCommit('');
    } catch (e) { return false; }
  };

  ScormBridge.prototype._lastError = function () {
    try {
      if (!this.api) return '0';
      return String(this.version === '2004' ? this.api.GetLastError() : this.api.LMSGetLastError());
    } catch (e) { return '0'; }
  };

  // Reset the whole attempt back to zero and end the session, so the next
  // launch (after the forced reload) is a clean, fresh attempt.
  ScormBridge.prototype.resetAttempt = function (opts) {
    if (!this.api) return false;
    try {
      if (this.version === '2004') {
        this._set('cmi.completion_status', 'not attempted');
        this._set('cmi.success_status', 'unknown');
        this._set('cmi.score.raw', '');
        this._set('cmi.score.scaled', '');
        this._set('cmi.progress_measure', '');
        this._set('cmi.location', '');       // clear bookmark
        this._set('cmi.suspend_data', '');   // clear saved progress
        this._set('cmi.exit', '');           // '' => normal exit, new attempt next time
      } else {
        // SCORM 1.2: some LMSs reject content writing 'not attempted'; fall back.
        this._set('cmi.core.lesson_status', 'not attempted');
        if (this._lastError() !== '0') this._set('cmi.core.lesson_status', 'incomplete');
        this._set('cmi.core.score.raw', '');
        this._set('cmi.core.lesson_location', '');
        this._set('cmi.suspend_data', '');
        this._set('cmi.core.exit', '');
      }
      this._commit();
      // End the session so the LMS doesn't resume this attempt on reload.
      try { this.version === '2004' ? this.api.Terminate('') : this.api.LMSFinish(''); } catch (e) {}
      return true;
    } catch (e) { return false; }
  };

  ScormBridge.prototype.reportIncomplete = function (opts, note) {
    if (!this.api) return false;
    opts = opts || {};
    if (opts.setIncomplete) {
      if (this.version === '2004') {
        this._set('cmi.completion_status', 'incomplete');
        this._set('cmi.success_status', 'unknown');
      } else {
        this._set('cmi.core.lesson_status', 'incomplete');
      }
    }
    if (opts.writeNote && note) {
      // Don't write the note into suspend_data — courses parse that field on
      // launch and may fail on unexpected text. Clear it and use the comments
      // field instead (not every LMS keeps comments, so the note may be lost).
      this._set('cmi.suspend_data', '');
      this._set(this.version === '2004' ? 'cmi.comments_from_learner.0.comment' : 'cmi.comments', note);
    }
    this._commit();
    return true;
  };

  // ---------------------------------------------------------------------------
  // Block UI — the inescapable overlay.
  // The learner cannot close it or interact with the course behind it: it traps
  // pointer/keyboard/scroll/focus and re-asserts itself if the course removes
  // it. The ONLY way out is the restart button, which resets the attempt.
  // ---------------------------------------------------------------------------
  function showBlock(env, messages, onRestart) {
    var doc = env.document, win = env.window;
    if (!doc || !doc.createElement || doc.getElementById('sig-overlay')) return;

    var overlay = doc.createElement('div');
    overlay.id = 'sig-overlay';
    overlay.setAttribute('role', 'alertdialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.style.cssText = [
      'position:fixed', 'inset:0', 'top:0', 'left:0', 'right:0', 'bottom:0',
      'width:100%', 'height:100%', 'z-index:2147483647',
      'background:rgba(15,17,21,0.98)', 'color:#f5f5f5',
      'display:flex', 'align-items:center', 'justify-content:center',
      'font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif',
      'padding:24px', 'text-align:center'
    ].join(';');
    var card = doc.createElement('div');
    card.style.cssText = 'max-width:520px';
    card.innerHTML =
      '<div style="font-size:48px;line-height:1;margin-bottom:16px">&#9940;</div>' +
      '<h1 style="font-size:22px;margin:0 0 12px">' + esc(messages.title) + '</h1>' +
      '<p style="font-size:15px;line-height:1.5;opacity:.9;margin:0 0 24px">' + esc(messages.body) + '</p>';
    var btn = doc.createElement('button');
    btn.id = 'sig-restart';
    btn.type = 'button';
    btn.textContent = messages.restart;
    btn.style.cssText = 'font-size:15px;padding:10px 20px;border:0;border-radius:8px;cursor:pointer;background:#e0b341;color:#1a1a1a;font-weight:600';
    btn.onclick = function () { if (onRestart) onRestart(); };
    card.appendChild(btn);
    overlay.appendChild(card);
    (doc.body || doc.documentElement).appendChild(overlay);

    try { if (doc.body) doc.body.style.overflow = 'hidden'; } catch (e) {}

    // Best-effort: pause any playing media behind the overlay.
    try {
      var media = doc.querySelectorAll('video,audio');
      for (var i = 0; i < media.length; i++) { try { media[i].pause(); } catch (e) {} }
    } catch (e) {}

    function inOverlay(node) { try { return overlay.contains(node); } catch (e) { return false; } }

    // Swallow every interaction that isn't aimed at our overlay/button.
    function blockEvt(e) {
      if (inOverlay(e.target)) return;
      try { e.stopImmediatePropagation(); } catch (_) {}
      try { e.preventDefault(); } catch (_) {}
    }
    if (win && win.addEventListener) {
      var types = ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup',
                   'keydown', 'keyup', 'keypress', 'wheel', 'touchstart', 'touchmove',
                   'submit', 'contextmenu', 'scroll'];
      types.forEach(function (t) {
        try { win.addEventListener(t, blockEvt, { capture: true, passive: false }); }
        catch (e) { try { win.addEventListener(t, blockEvt, true); } catch (_) {} }
      });
      // Focus trap: pull focus back to the button if it escapes the overlay.
      try {
        win.addEventListener('focusin', function (e) {
          if (!inOverlay(e.target)) { try { e.stopPropagation(); btn.focus(); } catch (_) {} }
        }, true);
      } catch (e) {}
    }

    // Re-assert: if course JS removes the overlay, put it straight back.
    function reassert() {
      try { if (!doc.getElementById('sig-overlay')) (doc.body || doc.documentElement).appendChild(overlay); } catch (e) {}
    }
    try {
      if (win && win.MutationObserver && doc.documentElement) {
        new win.MutationObserver(reassert).observe(doc.documentElement, { childList: true, subtree: true });
      }
    } catch (e) {}
    try { if (win && win.setInterval) win.setInterval(reassert, 500); } catch (e) {}

    try { btn.focus(); } catch (e) {}
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  // ---------------------------------------------------------------------------
  // Active human check — a "slide to verify" gate. A human drags with many
  // trusted, jittery pointer movements over a human time span; an agent either
  // sets the value, teleports, or dispatches synthetic events. Covers the course
  // until passed. Agent-style completion calls onFail; a slow/partial human drag
  // just resets so they can retry.
  // ---------------------------------------------------------------------------
  function showHumanCheck(env, hc, messages, onPass, onFail) {
    var doc = env.document, win = env.window;
    if (!doc || !doc.createElement || doc.getElementById('sig-humancheck')) return;

    var overlay = doc.createElement('div');
    overlay.id = 'sig-humancheck';
    overlay.style.cssText = 'position:fixed;inset:0;top:0;left:0;right:0;bottom:0;width:100%;height:100%;' +
      'z-index:2147483646;background:rgba(15,17,21,0.98);color:#f5f5f5;display:flex;align-items:center;' +
      'justify-content:center;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:24px;text-align:center';

    var card = doc.createElement('div');
    card.style.cssText = 'max-width:380px;width:100%';
    var h = doc.createElement('h1');
    h.textContent = (messages && messages.humanTitle) || 'Quick human check';
    h.style.cssText = 'font-size:20px;margin:0 0 8px';
    var p = doc.createElement('p');
    p.textContent = (messages && messages.humanBody) || 'Slide the button all the way to the right to continue.';
    p.style.cssText = 'font-size:14px;opacity:.85;margin:0 0 22px';
    card.appendChild(h); card.appendChild(p);

    var track = doc.createElement('div');
    track.style.cssText = 'position:relative;height:58px;border-radius:29px;background:#374151;overflow:hidden;user-select:none;touch-action:none';
    var fill = doc.createElement('div');
    fill.style.cssText = 'position:absolute;left:0;top:0;bottom:0;width:0;background:#15803d;opacity:.55';
    var label = doc.createElement('div');
    label.textContent = 'Slide to verify  →';
    label.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:14px;color:#cbd5e1;pointer-events:none';
    var handle = doc.createElement('div');
    handle.style.cssText = 'position:absolute;left:0;top:0;height:58px;width:58px;border-radius:29px;background:#e0b341;' +
      'cursor:grab;display:flex;align-items:center;justify-content:center;color:#1a1a1a;font-weight:700;font-size:20px;touch-action:none';
    handle.textContent = '→';
    track.appendChild(fill); track.appendChild(label); track.appendChild(handle);
    card.appendChild(track);
    overlay.appendChild(card);
    (doc.body || doc.documentElement).appendChild(overlay);

    var dragging = false, startX = 0, startLeft = 0, startTime = 0, moves = 0, trusted = true, fastFails = 0;
    function W() { return track.offsetWidth || 300; }
    function HW() { return handle.offsetWidth || 58; }
    function maxX() { return Math.max(0, W() - HW()); }
    function pointX(e) { return (e.touches && e.touches[0] ? e.touches[0].clientX : e.clientX) || 0; }
    function setLeft(x) { x = Math.max(0, Math.min(maxX(), x)); handle.style.left = x + 'px'; fill.style.width = (x + HW()) + 'px'; }
    function curLeft() { return parseFloat(handle.style.left) || 0; }

    function down(e) {
      dragging = true; startX = pointX(e); startLeft = curLeft();
      startTime = Date.now(); moves = 0; trusted = (e.isTrusted !== false);
    }
    function move(e) {
      if (!dragging) return;
      moves++; if (e.isTrusted === false) trusted = false;
      setLeft(startLeft + (pointX(e) - startX));
    }
    function up(e) {
      if (!dragging) return;
      dragging = false;
      if (e && e.isTrusted === false) trusted = false;
      var stats = { reachedEnd: curLeft() >= maxX() - 4, moves: moves, allTrusted: trusted, durationMs: Date.now() - startTime };
      var res = evaluateChallenge(stats, hc);
      if (res.pass) { cleanup(); if (onPass) onPass(); }
      // People flick quickly too: give real input two retries; only synthetic
      // (untrusted) input is blocked on the first try.
      else if (res.agent && res.reason !== 'synthetic-input' && ++fastFails < 3) { setLeft(0); label.textContent = 'A little slower, please  →'; }
      else if (res.agent) { cleanup(); if (onFail) onFail(res); }
      else { setLeft(0); label.textContent = res.reason === 'too-slow' ? 'Try again — one smooth slide  →' : 'Slide ALL the way  →'; }
    }
    function cleanup() {
      try { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); } catch (e) {}
      try { handle.removeEventListener('pointerdown', down); } catch (e) {}
      try { win.removeEventListener('pointermove', move, true); } catch (e) {}
      try { win.removeEventListener('pointerup', up, true); } catch (e) {}
    }

    try {
      handle.addEventListener('pointerdown', down);
      win.addEventListener('pointermove', move, true);
      win.addEventListener('pointerup', up, true);
    } catch (e) {}
  }

  // ---------------------------------------------------------------------------
  // The guard instance
  // ---------------------------------------------------------------------------
  function createGuard(env, userConfig) {
    var config = deepMerge(DEFAULTS, userConfig || {});
    var listeners = { detect: [], warn: [], score: [] };
    var staticSignals = [];
    var tracker = null;
    var scorm = null;
    var acted = false;

    function log() {
      if (config.debug && env.window && env.window.console) {
        try { env.window.console.log.apply(env.window.console, ['[SIG]'].concat([].slice.call(arguments))); } catch (e) {}
      }
    }

    function emit(name, payload) {
      (listeners[name] || []).forEach(function (cb) { try { cb(payload); } catch (e) {} });
    }

    function allSignals() {
      var b = tracker ? tracker.signals() : [];
      return staticSignals.concat(b);
    }

    function currentScore() {
      // Behaviour-only suspicion is ignored during the grace window so a quick,
      // genuine learner isn't flagged before we've seen enough.
      var sigs = allSignals();
      if (tracker && (Date.now() - tracker.startedAt) < config.behavioralGraceMs) {
        // During the grace window, suppress only weak/noisy behavioural signals
        // (e.g. click-no-move). Strong deterministic ones (synthetic events,
        // programmatic fills) are near-certain and act immediately.
        sigs = sigs.filter(function (s) { return s.group !== 'behavioral' || s.weight >= 0.6; });
      }
      return combineScore(sigs);
    }

    var badgeEl = null;
    function updateBadge(score, signals) {
      if (!(config.debug || config.debugBadge)) return;
      var doc = env.document;
      if (!doc || !doc.createElement || !(doc.body || doc.documentElement)) return;
      try {
        if (!badgeEl || badgeEl.isConnected === false) {
          badgeEl = doc.createElement('div');
          badgeEl.id = 'sig-badge';
          badgeEl.style.cssText = 'position:fixed !important;left:8px !important;bottom:8px !important;' +
            'z-index:2147483646 !important;display:block !important;visibility:visible !important;opacity:1 !important;' +
            'background:rgba(15,17,21,.92);color:#fff;font:12px/1.45 ui-monospace,Menlo,monospace;' +
            'padding:8px 10px;border-radius:8px;max-width:340px;pointer-events:none';
          (doc.body || doc.documentElement).appendChild(badgeEl);
        }
        var color = score >= config.blockThreshold ? '#ef4444' : score >= config.warnThreshold ? '#f59e0b' : '#22c55e';
        var ids = signals.map(function (s) { return s.id; }).join(', ') || 'none';
        badgeEl.innerHTML = '<div style="color:' + color + ';font-weight:700">SIG score ' +
          score.toFixed(2) + '</div><div style="opacity:.8">' + ids + '</div>';
      } catch (e) {}
    }

    function evaluate() {
      var score = currentScore();
      emit('score', { score: score, signals: allSignals() });
      updateBadge(score, allSignals());
      log('score', score.toFixed(3), allSignals().map(function (s) { return s.id; }));
      if (score >= config.blockThreshold) {
        act(score);
      } else if (score >= config.warnThreshold) {
        emit('warn', { score: score, signals: allSignals() });
      }
    }

    function act(score) {
      if (acted) return;
      acted = true;
      var detail = { score: score, signals: allSignals(), mode: config.mode };
      log('ACT', config.mode, detail);
      emit('detect', detail);

      // Watch-only ('warn') mode must never touch the LMS — no incomplete status,
      // no suspend_data overwrite. Only 'block' mode reports.
      if (config.mode === 'block' && config.scorm.report && scorm) {
        var note = 'SIG:' + VERSION + ' blocked score=' + score.toFixed(2) +
                   ' ids=' + allSignals().map(function (s) { return s.id; }).join(',');
        try { scorm.reportIncomplete(config.scorm, config.scorm.writeNote ? note : null); } catch (e) {}
      }

      if (config.mode === 'block') {
        showBlock(env, config.messages, function () {
          // Reset the attempt to zero, then force a fresh launch.
          try { if (scorm) scorm.resetAttempt(config.scorm); } catch (e) {}
          try { env.window.location.reload(); } catch (e) {}
        });
      }
    }

    function runHumanCheck() {
      try {
        if (env.document && env.document.getElementById && env.document.getElementById('sig-humancheck')) return;
        showHumanCheck(env, config.humanCheck, config.messages,
          function () { log('human-check: passed'); },
          function (res) {
            log('human-check: failed', res);
            // Group 'automation' so the behavioural grace window doesn't suppress it.
            staticSignals.push(sig('human-check-failed', 'Failed active human verification', 'automation', 0.96, res));
            evaluate();
          });
      } catch (e) {}
    }

    function start() {
      // 1. Static pass.
      if (config.groups) {
        staticSignals = runStaticDetectors(env, config.groups);
      } else {
        staticSignals = runStaticDetectors(env, null);
      }

      // 2. SCORM discovery (safe if absent).
      try { scorm = new ScormBridge(env.window); } catch (e) { scorm = null; }

      // 3. Extension probes (async, optional).
      if (config.groups.extension !== false) {
        probeExtensions(env, config.knownExtensionIds, function (s) {
          staticSignals.push(s); evaluate();
        });
      }

      // 4. Behavioural monitoring.
      if (config.groups.behavioral !== false && env.document && env.document.addEventListener) {
        tracker = new BehavioralTracker(evaluate, config.typing, config.pastePolicy, config.pointer);
        wireDomEvents(env.document, tracker);
      } else if (config.groups.behavioral !== false) {
        tracker = new BehavioralTracker(evaluate, config.typing, config.pastePolicy, config.pointer); // headless/test: feed manually
      }

      // 5. First evaluation (static signals can block immediately).
      evaluate();
      // Signals raised during the grace window are sticky and would otherwise not
      // be scored again until some other signal appeared — re-check once it ends.
      try { env.window.setTimeout(evaluate, config.behavioralGraceMs + 50); } catch (e) {}

      // Keep the debug badge visible/current even if the course rebuilds the DOM
      // or no events fire.
      if (config.debug || config.debugBadge) {
        try {
          if (env.window && env.window.console) {
            env.window.console.log('%c● SCORM Guard v' + VERSION + ' running',
              'background:#111;color:#4ade80;padding:3px 8px;border-radius:4px;font-weight:bold');
          }
        } catch (e) {}
        function reassertBadge() {
          try { if (badgeEl && badgeEl.isConnected === false && env.document) (env.document.body || env.document.documentElement).appendChild(badgeEl); } catch (e) {}
        }
        if (env.window && env.window.setInterval) {
          try { env.window.setInterval(function () { updateBadge(currentScore(), allSignals()); }, 1000); } catch (e) {}
        }
        if (env.window && env.window.MutationObserver && env.document && env.document.documentElement) {
          try { new env.window.MutationObserver(reassertBadge).observe(env.document.documentElement, { childList: true, subtree: true }); } catch (e) {}
        }
      }

      // 6. Active human check (opt-in).
      if (config.humanCheck && config.humanCheck.enabled && !acted) {
        if (config.humanCheck.onStart) runHumanCheck();
        if (config.humanCheck.periodicMs > 0 && env.window && env.window.setInterval) {
          try { env.window.setInterval(runHumanCheck, config.humanCheck.periodicMs); } catch (e) {}
        }
      }
      return instance;
    }

    var instance = {
      version: VERSION,
      start: start,
      getScore: currentScore,
      getSignals: allSignals,
      getConfig: function () { return config; },
      getScormInfo: function () { return scorm ? { found: !!scorm.api, version: scorm.version } : null; },
      on: function (name, cb) { if (listeners[name]) listeners[name].push(cb); return instance; },
      // test / manual hooks:
      _tracker: function () { return tracker; },
      _evaluate: evaluate,
      _pushSignal: function (s) { staticSignals.push(s); evaluate(); }
    };

    if (config.autostart) start();
    return instance;
  }

  function wireDomEvents(doc, tracker) {
    var types = ['mousemove', 'pointermove', 'click', 'pointerdown', 'pointerup', 'mousedown', 'keydown', 'paste'];
    types.forEach(function (t) {
      doc.addEventListener(t, function (e) { tracker.handleEvent(e); }, true);
    });
    doc.addEventListener('wheel', function (e) { tracker.handleEvent(e); }, { capture: true, passive: true });
    // `input` needs a value delta we compute from the previous value.
    var prev = new WeakMap ? new WeakMap() : null;
    // Start from whatever is already in the field (e.g. a restored answer), not
    // from zero — otherwise cutting/editing looks like a big "fill".
    doc.addEventListener('focusin', function (e) {
      var t = e.target;
      if (prev && t && typeof t.value === 'string' && !prev.has(t)) prev.set(t, t.value.length);
    }, true);
    doc.addEventListener('input', function (e) {
      var tgt = e.target, cur = (tgt && typeof tgt.value === 'string') ? tgt.value.length : 0, before = 0;
      if (prev) { before = prev.get(tgt) || 0; prev.set(tgt, cur); }
      tracker.handleEvent({ type: 'input', isTrusted: e.isTrusted, target: tgt, valueDelta: cur - before, timeStamp: e.timeStamp, inputType: e.inputType });
    }, true);
  }

  // ---------------------------------------------------------------------------
  // Exports / autostart
  // ---------------------------------------------------------------------------
  var lib = {
    version: VERSION,
    DEFAULTS: DEFAULTS,
    createGuard: createGuard,
    combineScore: combineScore,
    evaluateChallenge: evaluateChallenge,
    analyzeTypingRhythm: analyzeTypingRhythm,
    runStaticDetectors: runStaticDetectors,
    BehavioralTracker: BehavioralTracker,
    ScormBridge: ScormBridge,
    _detectors: STATIC_DETECTORS
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = lib;
  }

  if (typeof window !== 'undefined') {
    var cfg = window.__SCORM_GUARD_CONFIG || {};
    window.SIGLib = lib;
    if (cfg.autostart !== false) {
      window.SIG = createGuard({ window: window, navigator: window.navigator, document: window.document }, cfg);
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
