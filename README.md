# Redpen

Redpen is an offline grading studio for students who are learning to audit AI-style answers instead of passively trusting them.

The product reverses the normal tutor relationship. The student becomes the grader. Each practice case presents a realistic STEM or writing solution with seeded mistakes. The student selects the exact faulty step, classifies the error type, writes the correction, and receives deterministic feedback on detection, precision, recall, correction quality, confidence calibration, false alarms, and error-type blind spots.

## What is inside

- Nine short practice cases across algebra, physics, chemistry, calculus, statistics, writing, computer science, and geometry
- Twenty seven seeded faults across five error types
- Exact-step red pen annotations with confidence ratings and written corrections
- First-attempt integrity locks after feedback, with revealed cases closed to new scored marks
- The seeded fault count and error type mix for a case, shown only after that case is revealed
- Error types for sign or algebra mistakes, unit mismatches, logical leaps, citation hallucinations, and boundary errors
- Deterministic correction rubrics with concept-level feedback
- Error-Catch Calibration scoring pooled across annotated and finished cases, plus per-case result summaries
- A blind-spot radar chart plus an accessible evidence table
- A guided one-click judge demo that uses the real scoring engine
- JSON, CSV, and Markdown reports generated locally
- Dark and light themes
- Keyboard-first interaction with skip links, visible focus, native controls, arrow movement through steps, and shortcuts for error types
- Offline service-worker caching when served over HTTP or HTTPS, with the stored copy served whenever the origin errors, stalls, or is unreachable
- A classic-script fallback for direct `file://` opening where ES modules are blocked
- Strict local Content Security Policy for scripts, with no inline executable bootstrap code
- Zero runtime dependencies, zero external service calls, zero analytics, and no CDN assets

## Run it

Open `index.html` directly in a browser for the file-compatible version.

For the full offline install behavior, serve the folder with any static server and open the local address. One simple option is:

```sh
python3 -m http.server 8734
```

Then open `http://127.0.0.1:8734/`.

No install step is required. The repository has no runtime package dependencies.

## Offline behavior

When served over HTTP or HTTPS, the service worker stores one copy of every app file. Each request tries the origin first but gives up after three seconds. When the origin answers with an error, stalls, or is unreachable, the worker serves the stored copy instead. For the next thirty seconds it then serves stored files before asking the origin again, so a stalled origin costs one short wait per page load rather than one wait per file. Opening `index.html` as a file uses the classic-script fallback and registers no worker.

## Verify it

```sh
npm test
npm run check
npm run verify:browser
```

`npm test` runs the deterministic Node test suite. `npm run check` verifies that the file-protocol fallback is current, checks JavaScript syntax, validates local asset references, checks the service-worker inventory, cache-version consistency, and bounded origin wait, inspects manifest and icon structure, scans for external runtime URLs, and enforces the no em dash or en dash writing rule for authored files. `npm run verify:browser` runs the self-contained headless Chrome verification across desktop HTTP, laptop HTTP, tablet HTTP, small-tablet HTTP, mobile HTTP, and direct file opening, including interaction, hidden fault totals before a reveal and after a first mark in the table, the rates, and the exports, a Finish control that does nothing once a case is revealed, feedback restored after a reload, first-attempt locking, confirmation before an unmarked case is finished, zero-mark completion evidence, export, theme, guided demo, keyboard movement and layout-independent shortcuts, accessibility structure, rendered contrast, overflow, console-error, offline replay, and loading from the cache against a stalling or unavailable origin.

## Privacy and evidence model

Annotations are stored only in the browser's local storage. Reports are generated as local downloads. Nothing is transmitted by the app. Resetting local evidence removes the annotations stored in that browser.

The number and types of seeded faults in a case stay hidden until the student finishes it and the answers are revealed. Until then the case list and the case results report how many faults were caught without the total. Recall, false-alarm avoidance, the blind-spot radar, and the error type table count revealed cases only, so the seeded total and type mix of a case still in progress reach neither the dashboard nor an export. A catch made in a case still in progress is listed without a total, and the marks waiting there are counted separately until the case is revealed, in the table and in the JSON report. The JSON report counts faults caught, false alarms, and wrong type marks in revealed cases. Precision, type accuracy, correction quality, and confidence calibration are pooled across annotated and finished cases. The overall calibration score is measured from revealed cases only. Before a reveal it is not measured, and the score of a case still in progress stays hidden, because even a numeric running score could be solved for the seeded fault count or clean step count.

Finishing a case that has no marks asks for confirmation first, because the reveal locks the case, scores it at zero, and shows every seeded fault. Feedback for a locked annotation is recomputed from the stored annotation, so its rubric result and reference repair are still shown after a reload.

The guided judge demo is deliberately separate from stored student evidence. It can be replayed without contaminating the learner's own calibration record.

A scored annotation locks as soon as feedback is released. A finished case also closes to new scored annotations once missed answers are revealed. This makes the local report a first-attempt practice measure rather than an editable answer key. Because Redpen is a local prototype rather than a proctored assessment, a learner can still choose to reset local evidence and begin again honestly.

## Accessibility notes

The interface uses semantic landmarks, headings, buttons, radio inputs, labels, live-region feedback, skip links, visible focus indicators, and reduced-motion handling. Step cards can be moved through with arrow keys after focus enters the list. `Alt` plus the physical `1` through `5` digit keys selects an error type when the grading form is active, including on keyboard layouts where the key produces an alternate character. The shortcut is suppressed while editing the correction. `Control` plus `Enter` submits the correction from the textarea. Interactive elements are native HTML controls wherever possible.

## Project structure

```text
index.html                 application shell
styles.css                 responsive light and dark design system
sw.js                      offline service worker
manifest.webmanifest       install metadata
src/cases.js               seeded practice case library
src/taxonomy.js            shared error taxonomy
src/correction.js          deterministic correction rubric scoring
src/scoring.js             case and portfolio calibration scoring
src/radar.js               radar geometry and blind-spot summaries
src/storage.js             local evidence normalization and persistence
src/exporters.js           JSON, CSV, and Markdown report generation
src/demo.js                deterministic guided judge demo script
src/boot.js                protocol-aware local bootstrap
src/app.js                 browser interface and interaction logic
src/file-fallback.js       generated classic-script bundle for file opening
scripts/build-fallback.mjs fallback bundle builder
scripts/check.mjs          static verification checks
tests/                     deterministic Node test suite
```

## Content honesty

The practice answers are synthetic teaching artifacts. They are designed to look plausible while containing known faults. Redpen does not claim classroom piloting, human usability study results, or institutional adoption. The correction feedback is deterministic rubric matching, not a live AI grading service.
