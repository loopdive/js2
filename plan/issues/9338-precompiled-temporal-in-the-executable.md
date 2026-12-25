---
id: 9338
title: "The js2 executable carries Temporal compiled, and starts on every machine"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
task_type: feature
area: cli
language_feature: temporal
goal: test262-conformance
sprint: current
related: [9316, 8759, 8635, 9188]
---

# The executable carries Temporal compiled

`js2 file.js` (#9316) compiled the Temporal polyfill from its text for every program that names `Temporal`: 12 s for a
small program. External runners such as test262.fyi stop a test after 10 s.

## Implementation Plan

- `scripts/js2-executable.mjs` compiles each realm library while the executable is built (`compileRealmLibrary`, #8759)
  and keeps the decoded library in the startup snapshot. No file and no cache folder is needed when it runs.
- A program can be on one compiled library only, without the timers or the console library. `demandedLibraries`
  therefore also answers the libraries as text, where a compiled supply has its text, and the entry compiles such a
  program from the texts, as before. No second path: it is the same `compileWith` with other sources.
- Without this change, the executable read the declarations of the built-ins from a TypeScript package on the machine.
  The build puts them into it and runs a program away from the checkout.

Acceptance: `tests/issue-9338-library-beside-another.test.ts`; the programs of #8759 keep their results in both forms.

## Result (2026-12-25, 4-core cloud container, Node 25.9)

Seconds per test262 file with the assembled harness, from the text and on the library: 12.3 and 9.2
(`Duration/prototype/total/options-wrong-type.js`); 32 and 21 to 23 for three files with `temporalHelpers.js`. A small
program without Temporal needs 2.0 in both. The build takes 2 minutes instead of 10 seconds, the file 237 MB instead of
222.

## What is left

- Files with `temporalHelpers.js` stay above 10 s, and above 1 GB of memory, which test262.fyi does not allow either.
  Their time is spread over the compiler: accepting and planning 6 s, the IR passes 6 s, emitting 5 s.
- Leaving out the IR passes (experiment, not here) brings these files to 15 to 16 s and the small one to 7.4 s.
