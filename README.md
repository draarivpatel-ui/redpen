# Redpen

[Live app](https://aariv.xyz/redpen/) · [Source](https://github.com/draarivpatel-ui/redpen) · [Demo video](https://youtu.be/drDDGq0CKDo)

The demo video shows the student side. It was recorded before Author a case and Class insight were added.

## In the classroom

For a ConstructEd 2026 warm-up, project **Quadratic answer audit** and ask students to work independently. Which step would they challenge? Ask for a repair and a confidence rating before revealing the answer. Then have pairs explain why a correct final answer can hide a broken calculation.

Students can compare their own corrections with the reference repair and print the annotated worksheet. A teacher can use the error table to choose a follow-up exercise. The checklist counts rubric terms and leaves the judgment of a written explanation to the reader.

### Author a case

Under **For teachers**, **Author a case** turns any AI answer from your own unit into a warm-up. Give it a title, a subject, a prompt, and 3 to 10 steps. Mark the steps that hold an error and add the error type, an optional second type you would accept, a reference repair, and rubric terms. A case with no errors at all is valid too. Save it, then hand it out as a link or a `.json` file. There is no account and no server, because the link itself holds the case.

### Class insight

Students export a JSON report after they finish. **Class insight** reads those files together and shows, for each step, how many students flagged it, the catch rate or false-alarm rate, the mean confidence, and the overconfidence gap. It names the step to reteach tomorrow and exports a CSV or Markdown summary. **Load synthetic 24-student algebra cohort** shows the desk without any student files. That class is made up, and every view and export of it says "Synthetic sample class, not a real pilot".

**Tomorrow's Reteach Card** turns the top reteach step into a five-minute warm-up. The card shows the case prompt, the source packet and code needed to judge the claim, the exact flagged step, the catch or false-alarm rate, the mean confidence, and the overconfidence gap, all bound live to the class data. **Project for class** enters a genuinely blind projection mode: the keyed class table, class figures, catch rates, miss counts, fault labels, and reference repair are all hidden, and only the case prompt, source material, target step, discussion question "What would you challenge here, and why?", and synthetic disclosure remain on screen. **Copy discussion prompt** copies only that student-safe blind view while projecting, with zero answer-key content. **Reveal reference repair** brings the answer key, class stats, and full discussion prompt back during discussion. The printed class sheet includes the card, and print rules apply only to visible elements, so a cleared class never prints a previous cohort's rows.

## Why it matters

Students now receive polished answers before they have built the habit of checking them. Two lines of research describe why that matters.

- **Unguarded AI help can weaken later unaided work.** In a field experiment with nearly a thousand high school math students, access to an AI assistant raised performance while it was available. Students given the plain version then performed worse than students who never had access once it was taken away, and a version with learning safeguards largely avoided that harm (Bastani et al., 2025, first circulated in 2024 as *Generative AI Can Harm Learning*).
- **Reliance has to match reliability.** Lee and See's review of trust in automation argues that people often fail to rely on automation appropriately, and that trust guides reliance when a system is too complex to understand fully (Lee and See, 2004). A student reading a fluent AI solution is in that position.

Redpen trains the missing skill directly. The student decides which steps deserve trust, says how sure they are, and finds out. These studies motivate the design. They did not test Redpen.

## What is inside

- 10 practice cases with 68 segments across algebra, physics, chemistry, calculus, statistics, probability, writing, computer science, and geometry
- 27 seeded faults across six error types, with a fault count that varies by case and can be zero, so students also practice confirming correct work
- A second accepted error type on steps where a careful grader could defend either label
- Exact-step red pen annotations with confidence ratings and written corrections
- First-attempt integrity locks after feedback, with revealed cases closed to new scored marks
- The seeded fault count and error type mix for a case, shown only after that case is revealed
- Error types for sign or algebra mistakes, unit mismatches, logical leaps, citation hallucinations, boundary errors, and conceptual confusion
- A Key Concept Checklist that lists which rubric terms appear in a repair, unscored, beside the reference repair
- Error-Catch Calibration scoring from detection F1 gating error type accuracy and confidence calibration, pooled across revealed cases, plus per-case result summaries and a longitudinal score change across completed cases
- Signed calibration feedback after five graded marks, naming overconfidence, underconfidence, or an exact confidence-hit-rate match in plain language
- An optional local student code that appears in exported filenames and reports, sanitized for filename and spreadsheet safety
- Teacher-written cases that run on the same scoring engine, with local storage, multi-tab sync, `.json` files, and `#case=` links
- A class desk that combines student reports in one browser tab, with a step table, a reteach pick, and CSV and Markdown summaries
- A Tomorrow's Reteach Card that turns the top reteach step into a projectable five-minute warm-up with a blind-to-reveal answer key toggle and a one-click Markdown discussion prompt
- Classroom-ready CSV exports with per-case scores, recall, false alarms, and missed-fault rows for revealed cases only
- Explicit confidence selection from 50 to 100 before any grade is submitted, enforced in the scoring engine and storage normalization so legacy or edited values below 50 clamp to the floor
- A blind-spot radar chart plus an accessible evidence table, with blind spots requiring at least three seeded faults
- A Show me tour with a Catch first error instant-strike preview that uses the real scoring engine and scrolls to the results on completion
- JSON, CSV, and Markdown reports generated locally
- Dark and light themes that follow the OS color scheme until manually toggled
- Multi-tab storage sync so two open tabs never overwrite each other
- Keyboard-first interaction with skip links, visible focus, native controls, arrow movement through steps, and shortcuts for error types
- A compact native case switcher at the top of the phone layout, so every case stays one tap away without scrolling past the worksheet, with option labels that never reveal a fault count
- Offline service-worker caching when served over HTTPS or localhost, with the stored copy served whenever the origin errors, stalls, or is unreachable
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

When served over HTTPS or localhost, the service worker stores one copy of every app file. Each request tries the origin first but gives up after three seconds. When the origin answers with an error, stalls, or is unreachable, the worker serves the stored copy instead. For the next thirty seconds it then serves stored files before asking the origin again, so a stalled origin costs one short wait per page load rather than one wait per file. Opening `index.html` as a file uses the classic-script fallback and registers no worker.

## Verify it

```sh
npm test
npm run check
npm run verify:browser
```

Run the tests with Node 20 or newer. Browser verification uses Chrome for macOS in a temporary profile with downloads disabled.

- The Node suite passes 348 tests.
- The static check verifies the generated fallback, 35 JavaScript files and 20 runtime files, including local references, cache versions, manifest and icons.
- Headless Chrome passes 1123 browser assertions across 11 configurations. Desktop (1440x900) and mobile (390x844 at 2x) run the full grading flow over HTTP and `file://`. Layout checks cover 1280x800, 1366x768, 1024x900 and 768x900. The teacher tools run at 1280x800 and 390x844 over HTTP and at 1280x800 over `file://`.
- The teacher checks write, save, share, grade, export, import and delete a custom case, open and reject case links, sync two tabs, and build a class from both the synthetic cohort and a student report the app exported. They measure contrast in both themes, dialog overflow, and 44px touch targets on the phone.
- The browser checks neutral steps in every case, locked feedback, hidden totals in reports, keyboard navigation, the mobile case switcher, Escape to clear a selection, contrast in both themes, reduced motion, print styles, the guided tour and offline replay against unavailable and stalled origins. Six matching pairs of [screenshots](verification/) are compared byte for byte. The 1280x800 first view and four views of the teacher tools bring the total to 17 PNGs.

## How the score works

| Part | Weight | What it reads |
| --- | ---: | --- |
| Detection F1 | 50 percent, gates the whole score | Which steps were marked. A false alarm lowers precision and so lowers F1. |
| Error type accuracy | 30 percent, inside the F1 gate | Whether the type was the primary label or an accepted second label. |
| Confidence calibration | 20 percent, inside the F1 gate | One minus the mean squared gap between confidence and outcome over the marked steps. |

The whole score is multiplied by detection F1 and then by an anti-spam multiplier of 1 / (1 + false-alarm rate), where the false-alarm rate is false alarms divided by clean steps. False alarms lower precision, lower F1, and shrink the anti-spam multiplier; missed faults lower recall and so lower F1. Marks that catch nothing earn nothing because F1 is zero. An exhaustive regression test sweeps all 10 built-in cases across every error type and all 51 integer confidence settings from 50 to 100 (3,060 fixed-type trials) and proves that marking every step scores strictly below catching even one fault cleanly. The exact measured ceiling is 31.9 at 57 percent confidence on the statistics and computer science cases, strictly below the 40.0 that one careful catch earns there. Across all nine faulty cases pooled, the best mark-all portfolio scores 23.7 against 50.0 for one careful catch per case.

That proof covers the built-in library. A custom case uses the same formula, but a teacher chooses how many steps are wrong, and marking everything pays better as that share grows. Redpen therefore refuses a case where every step is wrong.

A case with no seeded fault has no F1. It is scored on the share of steps left unmarked, so finishing it without marks earns 100 percent and each false alarm lowers the score. In a pooled score a clean case counts only through its false alarms.

The written correction is not an input. The Key Concept Checklist is a word search, and keyword overlap cannot judge whether an explanation is correct. A wrong repair can match every term and a good paraphrase can match none. Regression tests hold the score fixed while the correction text changes from right to wrong to nonsense.

## How the class numbers work

Every class rate divides by the students who finished the case. An unfinished pass is counted beside the table. Catch rate applies to steps with a seeded error and false-alarm rate to correct steps. Mean confidence covers the students who flagged the step.

The overconfidence gap is mean confidence minus the share of those marks that were right, the same measure students see. On a step with a seeded error every flag is right, so the gap is zero or under. On a correct step every flag is wrong, so the gap is the full confidence. The class total pools every mark.

The step to reteach is the one the most students judged wrongly, by missing an error or by flagging correct work. Wrong error types break a tie, then the earlier step.

The class desk takes only the marks from a report. Which steps are wrong comes from the case library in the teacher's browser. One student code counts once, with the newest report winning, and a Show me tour export is refused.

## Classroom Pilot Evaluation Plan

This is a plan. No pilot has been run, and Redpen claims no classroom result.

**Question.** Does practice in Redpen improve error detection on new answers when Redpen is not available?

**Cohort.** About 60 students in grades 9 to 12 from algebra, chemistry, or introductory statistics classes, recruited through their teachers with school approval, parent permission, and student assent. Results are recorded under codes, not names.

**Design.** Students are randomly assigned within each class to two groups of about 30. Both groups get eight 20 minute sessions over four weeks. The Redpen group grades cases. The comparison group studies the same solutions with the faults already marked and explained.

**Transfer task.** Before and after the four weeks, every student grades six unfamiliar AI-style solutions on paper, without Redpen and without feedback. For each step the student writes the chance, from 0 to 100, that the step is faulty and circles the steps they would reject. Fault counts vary and at least one solution is fully correct. Two matched forms are used in counterbalanced order, and a third form repeats the task three weeks later as a secondary result. Scorers do not know the group.

| Measure | Definition | Success needs |
| --- | --- | --- |
| Recall | Faulty steps rejected, divided by all faulty steps | Gain at least 10 percentage points larger than the comparison group |
| False-alarm rate | Correct steps rejected, divided by all correct steps | Rise no more than 5 points larger than the comparison group |
| Calibration | Brier score, the mean squared gap between the stated chance and the truth over every step, where lower is better | Improves at least as much as in the comparison group |

**What would prove Redpen wrong.** The transfer claim fails if the recall gain over the comparison group is below 10 points, if the extra rise in false alarms is above 5 points, or if calibration improves less than in the comparison group. Better scores inside Redpen do not count as evidence of transfer. If the gain passes 10 points but its 95 percent confidence interval includes zero, the result is inconclusive and calls for a larger study. With about 30 students per group only a large effect would be clear, so the first pilot also serves to estimate how much scores vary.

## Privacy and evidence model

Annotations and custom cases are stored only in the browser's local storage. Reports are generated as local downloads. Nothing is transmitted by the app. Resetting local evidence removes the annotations stored in that browser and keeps custom cases, which are deleted one at a time with their marks. Class reports stay in the open tab and are never stored.

A `#case=` link holds the whole case, including its answers, in encoded form. The part after `#` is not sent to the web server. It is not encrypted, so a determined student could decode it, and a case file can be read as plain text. Links and files suit practice rather than graded tests. A link over 8,000 characters is not offered, and the case file is used instead. A damaged link or file is refused whole.

The number and types of seeded faults in a case stay hidden in the student view until the student finishes it and the answers are revealed. Class insight is a teacher view and shows the answer key of the chosen case, as the panel says. Until then the case list and the case results report how many faults were caught without the total. Recall, false-alarm avoidance, the blind-spot radar, and the error type table count revealed cases only, so the seeded total and type mix of a case still in progress reach neither the dashboard nor an export. A catch made in a case still in progress is listed without a total, and the marks waiting there are counted separately until the case is revealed, in the table and in the JSON report. The JSON report counts faults caught, false alarms, and wrong type marks in revealed cases. Precision, type accuracy, rubric term counts, and confidence calibration are pooled across annotated and finished cases. The overall calibration score is measured from revealed cases only. Before a reveal it is not measured, and the score of a case still in progress stays hidden, because even a numeric running score could be solved for the seeded fault count or clean step count.

Finishing a case always asks for confirmation first, because it locks the case and reveals its answers. When the case has no marks the confirmation records the verdict that every step is correct, which is perfect for a case with no seeded fault and scores zero for any other case. The question reads the same for every case, so it gives nothing away. Feedback for a locked annotation is recomputed from the stored annotation, so its checklist and reference repair are still shown after a reload.

The Show me tour is deliberately separate from stored student evidence. It can be replayed without contaminating the learner's own calibration record.

A scored annotation locks as soon as feedback is released. A finished case also closes to new scored annotations once missed answers are revealed. This makes the local report a first-attempt practice measure rather than an editable answer key. Because Redpen is a local prototype rather than a proctored assessment, a learner can still choose to reset local evidence and begin again honestly.

## Accessibility notes

The interface uses semantic landmarks, headings, buttons, radio inputs, labels, live-region feedback, skip links, visible focus indicators, and reduced-motion handling. Step cards can be moved through with arrow keys after focus enters the list. `Alt` plus the physical `1` through `6` digit keys selects an error type when the grading form is active, including on keyboard layouts where the key produces an alternate character. The shortcut is suppressed while editing the correction. `Control` plus `Enter` submits the correction from the textarea. Pressing `Escape` inside the grading form clears the current selection and returns focus to the step button, matching the Clear selection button. On a phone a labeled native select at the top of the workspace switches cases in one tap and stays in sync with the case list. Interactive elements are native HTML controls wherever possible.

## Project structure

```text
index.html                 application shell
styles.css                 responsive light and dark design system
sw.js                      offline service worker
manifest.webmanifest       install metadata
src/cases.js               seeded practice case library
src/taxonomy.js            shared error taxonomy
src/correction.js          unscored key concept checklist
src/scoring.js             case and portfolio calibration scoring
src/radar.js               radar geometry and blind-spot summaries
src/custom-cases.js        custom case rules, files, links, and saved library
src/class-insight.js       class totals, reteach pick, and synthetic cohort
src/author-panel.js        Author a case dialog
src/class-panel.js         Class insight dialog
src/panel-dom.js           text-only element builder for the dialogs
src/storage.js             local evidence normalization and persistence
src/exporters.js           JSON, CSV, and Markdown report generation
src/demo.js                deterministic Show me tour script
src/boot.js                protocol-aware local bootstrap
src/app.js                 browser interface and interaction logic
src/file-fallback.js       generated classic-script bundle for file opening
scripts/build-fallback.mjs fallback bundle builder
scripts/check.mjs          static verification checks
scripts/verify-browser.mjs Chrome interaction and screenshot checks
tests/                     deterministic Node test suite
```

## Content honesty

The practice answers are synthetic teaching artifacts. They are designed to look plausible, and most contain known faults. Every step is judged on its own against the problem and the source packet. The sample class is synthetic and labeled as such. Redpen does not claim classroom piloting, human usability study results, or institutional adoption. The checklist is a deterministic word search, not a live AI grading service and not a measure of understanding.

AI coding assistants contributed substantially to the design, code, practice cases, reference repairs, tests and documentation. Scoring runs locally without an AI service.

## References

- Bastani, H., Bastani, O., Sungu, A., Ge, H., Kabakcı, Ö., and Mariman, R. (2025). Generative AI without guardrails can harm learning: Evidence from high school mathematics. *Proceedings of the National Academy of Sciences*, 122(26), e2422633122. https://doi.org/10.1073/pnas.2422633122. A published correction is at https://doi.org/10.1073/pnas.2518204122. The 2024 working paper is *Generative AI Can Harm Learning*, https://doi.org/10.2139/ssrn.4895486.
- Lee, J. D., and See, K. A. (2004). Trust in Automation: Designing for Appropriate Reliance. *Human Factors*, 46(1), 50-80. https://doi.org/10.1518/hfes.46.1.50_30392.
- Brier, G. W. (1950). Verification of Forecasts Expressed in Terms of Probability. *Monthly Weather Review*, 78(1), 1-3.
