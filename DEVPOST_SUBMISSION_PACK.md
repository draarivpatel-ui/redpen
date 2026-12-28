# Redpen for ConstructEd 2026

[Live app](https://aariv.xyz/redpen/) · [Source](https://github.com/draarivpatel-ui/redpen) · [Demo video](https://youtu.be/YbeVNcNY2q0)

The demo video shows the student side. It was recorded before Author a case and Class insight were added.

## Project name

Redpen

## One-line summary

Redpen turns students into graders by training them to catch, classify, and repair hidden errors in STEM and writing solutions, and to confirm the work that is right.

## Inspiration

Students are increasingly handed polished answers before they have built the verification skill needed to judge those answers. A fluent response can hide a sign error, a broken unit conversion, an invented citation, or a conclusion that does not follow from the evidence.

Redpen came from a simple inversion. What if the student is not the person receiving the answer, but the person grading it? That shift makes skepticism active. The learner has to point to exact evidence, name the failure mode, and write the repair.

## The problem

Students now receive polished answers before they have built the habit of checking them. Two lines of research describe why that matters.

- **Unguarded AI help can weaken later unaided work.** In a field experiment with nearly a thousand high school math students, access to an AI assistant raised performance while it was available. Students given the plain version then performed worse than students who never had access once it was taken away, and a version with learning safeguards largely avoided that harm (Bastani et al., 2025, first circulated in 2024 as *Generative AI Can Harm Learning*).
- **Reliance has to match reliability.** Lee and See's review of trust in automation argues that people often fail to rely on automation appropriately, and that trust guides reliance when a system is too complex to understand fully (Lee and See, 2004). A student reading a fluent AI solution is in that position.

Redpen trains the missing skill directly. The student decides which steps deserve trust, says how sure they are, and finds out. These studies motivate the design. They did not test Redpen.

## What it does

Redpen presents short realistic solutions. Most contain carefully seeded mistakes, the number varies, and one solution is fully correct. The student inspects the answer step by step with a digital red pen.

For each suspected mistake the student performs four actions.

1. Select the exact faulty step.
2. Classify the error as a sign or algebra error, unit mismatch, logical leap, citation hallucination, boundary error, or conceptual confusion.
3. Write the correction in plain language.
4. Rate confidence in the detection.

The app then returns immediate deterministic feedback. It separates correct catches from false alarms, checks whether the error type was right or defensible, and measures whether the confidence rating given to each mark matches how that mark turned out. The written correction appears beside a reference repair with a Key Concept Checklist of rubric terms it contains. The checklist is unscored and says plainly that keyword overlap cannot judge an explanation, so the student makes that comparison. Once feedback is released the attempt locks as measured evidence. The number and types of seeded faults stay hidden until the case is revealed. Once case answers are revealed, new marks in that case are locked as well.

Over a set of cases the student receives an Error-Catch Calibration score. The dashboard shows precision, recall, error type accuracy, false-alarm avoidance, confidence calibration, and a blind-spot radar across the six error types. A student can therefore see not only how many mistakes they caught, but also which error types they miss most often and where their false alarms fall.

The app includes 10 practice cases with 68 segments spanning algebra, physics, chemistry, calculus, statistics, probability, writing, computer science, and geometry. They hold 27 seeded faults in total, spread unevenly so a student cannot count down to an expected number.

Teachers get two tools of their own.

- **Author a case** builds a custom warm-up in the browser from 3 to 10 steps, with or without seeded errors. The teacher shares it as one link or a `.json` file, with no account and no server. It runs on the same scoring engine as the built-in library, and the student view never shows how many errors it holds before the reveal.
- **Class insight** combines the JSON reports students export. For each step it shows how many students flagged it, the catch rate or false-alarm rate, mean confidence, and the overconfidence gap, then names the step to reteach tomorrow. A sample cohort of 24 invented students shows the desk working. It is labeled "Synthetic sample class, not a real pilot" on screen and in every export. **Tomorrow's Reteach Card** turns the top reteach step into a projectable five-minute warm-up. **Project for class** enters a genuinely blind projection mode: the keyed class table, catch rates, miss counts, fault labels, and reference repair are all hidden, and only the case prompt, source packet, target step, discussion question, and synthetic disclosure remain visible. **Copy discussion prompt** copies only that student-safe blind view while projecting, and includes the class blind-spot stat and reference repair only after **Reveal reference repair** is pressed. The printed class sheet includes the card, and print rules never resurrect a cleared class's stale rows.

## Why it fits ConstructEd

A teacher can project the quadratic case, let students mark it independently, and then ask pairs to defend one correction and one step they left alone. A correct final answer makes this a useful test of whether students checked the reasoning. The teacher can use the printable worksheet and the error table to plan the next lesson. With Author a case the same routine works on an answer from this week's unit, and Class insight turns the exported reports into one step to reteach.

The writing cases extend the same verification habits beyond calculation. Students practice catching invented or misattributed evidence and unsupported argumentative jumps.

## How it was built

Redpen is a zero-dependency offline web application built with HTML, CSS, and vanilla JavaScript ES modules. It can be opened directly as a local file or served as a static site. It uses no external runtime service, no analytics, no CDN, and no network API.

The scoring engine is deterministic. Case data defines each seeded fault, its primary type, any second type a careful grader could defend, a reference correction, an explanation, and a list of key terms. The app calculates precision, recall, type accuracy, confidence calibration, false alarm rate, and blind spots. Portfolio rates are pooled across annotated or finished cases using their natural denominators rather than hidden case averages. Recall and false-alarm avoidance are pooled across revealed cases only, because their denominators come from the answer key of a case, which stays hidden until the case is revealed. A finished grading pass counts even when the student honestly marks nothing. The overall calibration score is measured from revealed cases only and stays unmeasured until the first reveal, because a numeric running value could be solved for hidden answer-key counts. It combines detection F1 at 50 percent as a gate on the whole score, with error type accuracy at 30 percent and confidence calibration at 20 percent inside that gate. An anti-spam multiplier of 1 / (1 + false-alarm rate) scales the gate down as false alarms rise, so in the built-in library marking every step cannot outscore catching even one fault cleanly. A custom case can hold a larger share of errors, and there marking more steps can pay, so the app refuses a case where every step is wrong. An exhaustive regression test sweeps all 10 built-in cases across every error type and all 51 integer confidence settings from 50 to 100 (3,060 fixed-type trials): the exact measured ceiling is 31.9 at 57 percent confidence for the best mark-all attack against 40.0 for one careful catch on the statistics and computer science cases, and the pooled portfolio margin is 23.7 against 50.0. Confidence is clamped to the 50-100 domain in both the scoring engine and storage normalization, so legacy or hand-edited values below 50 cannot reach scoring. A fully correct case is scored on restraint, so finishing it without marks is a perfect result. Correction text never enters the score.

A custom case link stores the case after the `#`, which browsers do not send to the server. The case gets an id from its own content, so reports from different students line up and a changed answer key starts fresh. Files, links, and saved cases all pass one strict validator, and everything a person typed is added to the page as text. The link is encoded and not encrypted, and the app tells the teacher so.

The interface includes dark and light themes, keyboard access, local JSON, CSV, and Markdown exports, a service worker for offline use over HTTPS or localhost, and a Show me tour with a Catch first error preview. The tour uses the same scoring path as student work and intentionally includes one false alarm so judges can see that the system measures more than perfect detection.

## AI use disclosure

AI coding assistants contributed substantially to the design, code, practice cases, reference repairs, tests and documentation. Scoring runs locally without an AI service. The tour is scripted. Evaluation so far consists of automated checks. No classroom pilot or human usability study has been run.

## Challenges

The central design challenge was making feedback rigorous without pretending that a local rubric can fully understand every possible student correction. Redpen handles this by being transparent. An earlier version turned keyword matches into a correction score, which rewarded wrong answers that used the right words. That score is gone. The checklist now lists matched terms without grading them, and the student checks the meaning against the reference repair.

A second challenge was preventing ordinary feedback from turning into hindsight editing. Precision, recall, false alarm rate, and confidence calibration make indiscriminate marking costly, and an anti-spam multiplier scales the score gate down as the false-alarm rate rises. Confidence is clamped to the 50-100 domain in the engine and storage layers, so post-feedback edits to stored confidence values cannot push calibration to its maximum. First-attempt locking then keeps post-feedback edits and post-reveal marks out of the measured evidence. This is still a local practice prototype rather than a proctored assessment, and the reset control is explicit.

A third challenge was offline reliability. The app needed to work as a static artifact without build tooling or dependencies. The solution uses plain ES modules over HTTP and a generated classic-script fallback for direct file opening.

## Accomplishments

The prototype contains a complete end-to-end learning loop rather than a static mockup. A student can select cases, annotate exact steps, receive feedback, finish a case, reveal missed faults, inspect blind spots, follow a practice recommendation, reset local evidence, and export reports. A teacher can write a case, share it, and read the class results without leaving the page.

The app is also built as a durable artifact. It has deterministic tests, static checks, offline caching, keyboard support, responsive layouts, and no external service dependency.

## What was learned

Error catching is richer than correctness. A strong verifier needs recall, but also restraint. Precision and false alarm rate matter because skepticism without discrimination becomes noise. Confidence calibration adds another dimension because a student should know when they are guessing and when they have evidence.

The project also showed that error type matters pedagogically. A student who misses boundary conditions needs different practice from a student who misses citation hallucinations or unit mismatches.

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

## What is next

The pilot above comes first. A future version could add packs of several cases in one file, spaced repetition for weak error types, and richer natural-language correction review. Those features would need their own privacy design and human evaluation before any real classroom claim could be made.

## Technical proof points for judges

- Runs offline as a static web app.
- Uses zero runtime dependencies.
- Uses a strict local Content Security Policy for scripts.
- Stores annotations and custom cases only in browser local storage, and keeps class reports in the open tab.
- Lets a teacher write a case and share it as a link or a file with no backend.
- Combines student reports into a step table with a reteach pick, and labels its sample class as synthetic everywhere.
- Includes a deterministic Show me tour with an instant-strike first-error preview.
- Includes JSON, CSV, and Markdown exports with spreadsheet formula-injection escaping.
- Includes dark and light modes.
- Includes keyboard navigation and reduced-motion support.
- Includes a compact native case switcher on phone layouts and an Escape key that clears a grading selection.
- Passes 348 tests and a static check covering the fallback, 35 JavaScript files and 20 runtime files.
- Proves by regression test that keyword-stuffed wrong corrections never change the score.
- Includes a fully correct case, so false alarms and restraint are measured too.
- Passes 1123 browser assertions across 11 headless Chrome configurations. All 17 screenshots are regenerated, including six matching HTTP and direct-file pairs on desktop and mobile.
- Keeps the seeded fault count and error types of a case hidden in the student view until the student reveals it.
- Serves the stored copy of the app when the site is offline, returns an error, or stops responding.

## References

- Bastani, H., Bastani, O., Sungu, A., Ge, H., Kabakcı, Ö., and Mariman, R. (2025). Generative AI without guardrails can harm learning: Evidence from high school mathematics. *Proceedings of the National Academy of Sciences*, 122(26), e2422633122. https://doi.org/10.1073/pnas.2422633122. A published correction is at https://doi.org/10.1073/pnas.2518204122. The 2024 working paper is *Generative AI Can Harm Learning*, https://doi.org/10.2139/ssrn.4895486.
- Lee, J. D., and See, K. A. (2004). Trust in Automation: Designing for Appropriate Reliance. *Human Factors*, 46(1), 50-80. https://doi.org/10.1518/hfes.46.1.50_30392.
- Brier, G. W. (1950). Verification of Forecasts Expressed in Terms of Probability. *Monthly Weather Review*, 78(1), 1-3.
