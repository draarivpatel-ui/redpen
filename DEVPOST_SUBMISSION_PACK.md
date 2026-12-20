# Redpen ConstructEd 2026 submission pack

This file prepares the submission copy only. It does not submit anything. Aariv reviews, edits, ticks every required box, and presses submit himself.

## Project name

Redpen

## One-line summary

Redpen turns students into graders by training them to catch, classify, and repair realistic hidden errors in STEM and writing solutions.

## Inspiration

Students are increasingly handed polished answers before they have built the verification skill needed to judge those answers. A fluent response can hide a sign error, a broken unit conversion, an invented citation, or a conclusion that does not follow from the evidence.

Redpen came from a simple inversion. What if the student is not the person receiving the answer, but the person grading it? That shift makes skepticism active. The learner has to point to exact evidence, name the failure mode, and write the repair.

## What it does

Redpen presents short realistic solutions that already contain carefully seeded mistakes. The student inspects the answer step by step with a digital red pen.

For each suspected mistake the student performs four actions.

1. Select the exact faulty step.
2. Classify the error as a sign or algebra error, unit mismatch, logical leap, citation hallucination, or boundary error.
3. Write the correction in plain language.
4. Rate confidence in the detection.

The app then returns immediate deterministic feedback. It separates correct catches from false alarms, checks whether the error type was right, compares the written correction with a concept rubric, and measures whether the confidence rating given to each mark matches how that mark turned out. Once feedback is released the attempt locks as measured evidence. The number and types of seeded faults stay hidden until the case is revealed. Once case answers are revealed, new marks in that case are locked as well.

Over a set of cases the student receives an Error-Catch Calibration score. The dashboard shows precision, recall, correction quality, false alarm rate, confidence calibration, and a blind-spot radar across the five error types. A student can therefore see not only how many mistakes they caught, but also which error types they miss most often and where their false alarms fall.

The app includes nine practice cases spanning algebra, physics, chemistry, calculus, statistics, writing, computer science, and geometry. The cases contain twenty seven seeded faults in total.

## Why it fits ConstructEd

Redpen is built around understanding and diagnosis rather than answer completion. It treats error detection as a measurable learning skill. Students explain repairs in their own words, and the feedback is tied to exact steps rather than a vague correctness score.

The writing cases extend the same verification habits beyond calculation. Students practice catching invented or misattributed evidence and unsupported argumentative jumps.

## How it was built

Redpen is a zero-dependency offline web application built with HTML, CSS, and vanilla JavaScript ES modules. It can be opened directly as a local file or served as a static site. It uses no external runtime service, no analytics, no CDN, and no network API.

The scoring engine is deterministic. Case data defines each seeded fault, its type, a reference correction, an explanation, and a concept rubric. The app compares student corrections with those local rubrics and calculates precision, recall, type accuracy, correction quality, confidence calibration, false alarm rate, and blind spots. Portfolio rates are pooled across annotated or finished cases using their natural denominators rather than hidden case averages. Recall and false-alarm avoidance are pooled across revealed cases only, because their denominators come from the answer key of a case, which stays hidden until the case is revealed. A finished grading pass counts even when the student honestly marks nothing. The overall calibration score is measured from revealed cases only and stays unmeasured until the first reveal, because a numeric running value could be solved for hidden answer-key counts. It combines detection F1, coverage-weighted type and correction quality, confidence calibration, and false-alarm avoidance. Coverage weighting prevents one careful catch from hiding many missed faults.

The interface includes dark and light themes, keyboard access, local JSON, CSV, and Markdown exports, a service worker for offline use over static HTTP, and a guided one-click judge demo. The demo uses the same scoring path as student work and intentionally includes one false alarm so judges can see that the system measures more than perfect detection.

## AI use disclosure

AI coding assistants were used substantially to design, implement, test, and document this prototype for ConstructEd 2026. The contest rules explicitly permit AI assistants and coding agents, and this disclosure is provided in that spirit.

The finished app does not send student work to an AI service. Its runtime scoring is deterministic local logic. The practice cases, correction rubrics, interface, tests, documentation, and verification scripts were produced with substantial AI assistance and checked through automated tests plus headless browser verification.

No classroom pilot, human usability study, teacher endorsement, school adoption, or human subject testing is claimed. Automated browser checks and deterministic test cases were used. The guided demo is scripted and deterministic.

## Challenges

The central design challenge was making feedback rigorous without pretending that a local rubric can fully understand every possible student correction. Redpen handles this by being transparent. It tells the student which rubric concepts were found or missing and shows the reference repair for comparison.

A second challenge was preventing ordinary feedback from turning into hindsight editing. Precision, recall, false alarm rate, and confidence calibration make indiscriminate marking costly. First-attempt locking then keeps post-feedback edits and post-reveal marks out of the measured evidence. This is still a local practice prototype rather than a proctored assessment, and the reset control is explicit.

A third challenge was offline reliability. The app needed to work as a static artifact without build tooling or dependencies. The solution uses plain ES modules over HTTP and a generated classic-script fallback for direct file opening.

## Accomplishments

The prototype contains a complete end-to-end learning loop rather than a static mockup. A student can select cases, annotate exact steps, receive feedback, finish a case, reveal missed faults, inspect blind spots, follow a practice recommendation, reset local evidence, and export reports.

The app is also built as a durable artifact. It has deterministic tests, static checks, offline caching, keyboard support, responsive layouts, and no external service dependency.

## What was learned

Error catching is richer than correctness. A strong verifier needs recall, but also restraint. Precision and false alarm rate matter because skepticism without discrimination becomes noise. Confidence calibration adds another dimension because a student should know when they are guessing and when they have evidence.

The project also showed that error type matters pedagogically. A student who misses boundary conditions needs different practice from a student who misses citation hallucinations or unit mismatches.

## What is next

A future version could add teacher-authored case creation, importable classroom case packs, spaced repetition for weak error types, richer natural-language correction review, and anonymized opt-in classroom analytics. Those features would need their own privacy design and human evaluation before any real classroom claim could be made.

## Technical proof points for judges

- Runs offline as a static web app.
- Uses zero runtime dependencies.
- Uses a strict local Content Security Policy for scripts.
- Stores annotations only in browser local storage.
- Includes a deterministic guided judge demo.
- Includes JSON, CSV, and Markdown exports with spreadsheet formula-injection escaping.
- Includes dark and light modes.
- Includes keyboard navigation and reduced-motion support.
- Includes a deterministic automated test suite and static validation checks.
- Is verified in headless Chrome across desktop, laptop, tablet, small-tablet, mobile, and direct file opening.
- Keeps the seeded fault count and error types of a case hidden until the student reveals it.
- Serves the stored copy of the app when the site is offline, returns an error, or stops responding.

## Suggested links and materials

Use the local project folder as the source artifact. If a public repository or hosted demo is created later, verify that it contains the same commit before linking it. Do not submit on Aariv's behalf.
