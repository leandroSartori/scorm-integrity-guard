# SCORM Guard

[scormguard.com](https://scormguard.com) · **Free private beta (non-commercial).**

A self-contained script you embed into a SCORM e-learning course to detect when
the course is being driven by an **AI browser agent / automation** instead of a
human, and — only when it is *confident* — stop the course and report it
incomplete to the LMS so the learner must restart and do it themselves.

Everything runs **on your machine** — courses are processed locally in your
browser and are never uploaded anywhere. Easiest way to use it: open the web tool
(`dist/scorm-guard-injector.html`, or the hosted site), drop in your SCORM `.zip`,
pick protections, download the guarded copy.

**License:** source-visible for transparency, but **not** open source — see
[`LICENSE`](LICENSE) (non-commercial beta). Commercial use needs a separate
license.

> **Honest scope.** Detection is probabilistic and an arms race. This raises the
> cost of cheating; it is not an absolute guarantee. A human who reads a question
> and pastes it into an AI in another window is invisible to any in-course
> script — that needs content design (randomised/timed/follow-up questions) or
> real proctoring. See *Limitations* below.

## How it works

One file, no dependencies, no network: [`src/guard.js`](src/guard.js). It runs a
**layered scoring engine** — many independent signals feed one combined score
(`score = 1 − Π(1 − weightᵢ)`), and it only acts above a high-confidence
threshold (**fail-open**, default `0.85`).

| Group | Examples | Catches |
|-------|----------|---------|
| **automation** | `navigator.webdriver`, Selenium/Puppeteer/Playwright globals, `HeadlessChrome` UA, CDP stack tell | headless & framework automation |
| **environment** | software WebGL (SwiftShader), empty plugins/languages, missing `window.chrome` | headless fingerprints |
| **extension** | optional probes for known AI-assistant extension IDs | real-browser AI extensions |
| **behavioral** | untrusted (synthetic) events, click with no cursor movement, programmatic field fill, paste into answers | OS-level computer-use & injected agents |

On high-confidence detection it (a) shows a full-screen block overlay telling the
learner to restart, and (b) via the SCORM bridge marks the attempt **incomplete**
(SCORM 1.2 `cmi.core.lesson_status` or 2004 `cmi.completion_status`) and leaves a
note in `suspend_data`. Everything is wrapped so a failure never breaks the course.

## Project roadmap

1. ✅ **Detection core + tests** — `guard.js`, Node logic tests, interactive harness.
2. ⬜ **"I am a human" active checks** — lightweight interaction challenges / honeypots.
3. ✅ **Injector tool** — `inject.js` embeds `guard.js` into any `.zip` SCORM package so non-developers can protect a course with one command.

## Easiest way: the web tool (no install, no terminal)

Open **`dist/scorm-guard-injector.html`** in any browser (double-click it, or
host it on GitHub Pages). Drag your SCORM `.zip` onto the page and a
`…-protected.zip` downloads. Upload that to your LMS. Everything runs locally in
the browser — nothing is uploaded anywhere, and it works offline.

The page is a single self-contained file (zip library + guard are bundled in).
Rebuild it after changing `guard.js` with `npm run build`.

## Advanced: the command-line injector

```bash
node inject.js path/to/course.zip
# -> writes path/to/course-protected.zip ; upload that to your LMS
```

Options: `--mode block|warn`, `--threshold 0.85`, `-o out.zip`, `--manifest-only`.

The injector unzips the package, **inlines** `guard.js` into the course's HTML
pages (default: every HTML page, so the guard also runs inside nested content
frames; `--manifest-only` restricts it to the SCO launch file named in
`imsmanifest.xml`), and re-zips. Nothing else about the course changes, and it's
idempotent — re-running on an already-protected package skips.

### On detection the embedded guard

- shows a **full-screen, inescapable** message (no close; it traps
  pointer/keyboard/scroll/focus and re-adds itself if the course removes it);
- the **Restart** button **resets the attempt to zero** — clears
  status/score/location/suspend_data and ends the session — then reloads so the
  LMS starts a clean attempt;
- reports the attempt **incomplete** to the LMS either way.

### Try it without an LMS first

```bash
npm run sample                              # writes examples/sample-course.zip
node inject.js examples/sample-course.zip   # -> examples/sample-course-protected.zip
```

### Testing in a real LMS

Any SCORM-conformant LMS works. The quickest is a free **SCORM Cloud**
(rustici) account: create a course, upload `*-protected.zip`, and launch it.
Drive it once as a human (completes normally); then drive it with a browser
automation / AI agent and the guard blocks and forces a reset.

## Testing

```bash
npm test          # 17 Node logic tests (scoring, detectors, SCORM bridge, e2e)
npm run harness   # opens test/harness.html — a mock course running the real guard
```

In the harness you get a live score panel and buttons to simulate an agent:
- **Reload as webdriver / automation global / HeadlessChrome** — static tells (set before load via URL flags).
- **Synthetic click / Programmatic fill** — behavioural tells that fire live and trip the block.
- Add `?mode=warn` to the URL to observe without the blocking overlay.

## Embedding (manual, until the injector exists)

Put this as early as possible in the course's launch HTML:

```html
<script>
  window.__SCORM_GUARD_CONFIG = { mode: 'block' };   // optional overrides
</script>
<script src="guard.js"></script>
```

### Config options (`window.__SCORM_GUARD_CONFIG`)

| Key | Default | Meaning |
|-----|---------|---------|
| `mode` | `'block'` | `'block'` (overlay + halt) or `'warn'` (event/log only) |
| `blockThreshold` | `0.85` | combined score at which to act |
| `warnThreshold` | `0.5` | score at which a `warn` event fires |
| `behavioralGraceMs` | `4000` | ignore behaviour-only score before this long |
| `groups` | all `true` | enable/disable `automation` / `environment` / `extension` / `behavioral` |
| `knownExtensionIds` | `[]` | optional `chrome-extension` IDs to probe |
| `scorm.*` | `true` | `report`, `setIncomplete`, `writeNote` |
| `messages.*` | — | `title`, `body`, `restart` overlay text |

Public API: `window.SIG.getScore()`, `.getSignals()`, `.getScormInfo()`,
`.on('detect'|'warn'|'score', cb)`.

## Limitations

- **Spoofable flags.** "Stealth" automation suppresses `navigator.webdriver` etc.
  That's why no single flag decides anything; behaviour backs it up.
- **OS-level computer-use** produces *trusted* events — only behavioural signals
  (cursor movement, timing) catch it, and those carry false-positive risk, so
  weights are tuned conservatively.
- **Human + AI on the side** (copy-paste out of the course) is undetectable here.
- **False positives**: assistive tech or unusual-but-human users can trip
  behavioural signals; fail-open + a high threshold keep this rare. Tune for your
  tolerance.
