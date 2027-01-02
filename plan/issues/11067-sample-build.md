---
id: 11067
title: Verify native training on separate embedded text fixtures
status: done
completed: 2027-01-02
created: 2027-01-02
updated: 2027-01-02
priority: high
horizon: s
feasibility: high
task_type: performance
area: compiler
goal: performance
related: [10652, 10733, 10841]
assignee: ttraenkler/codex-astra-sample-build
---

## Implementation Plan

Some bundled commands embed the input text. Calling the program during
training would measure the evaluation input. Take a separate version with
text from package tests. Require distinct, pinned inputs and check both
answers before recording a result. Use one preparation per source, with
the same linear module for the ordinary and profile-guided commands.

Exercise the workflow with a parser and a renderer. Reject stale or
overlapping fixtures and profile diagnostics. Keep all package choices
outside the compiler. Compare the original commands on the held-out input.

## Verification

The example and six input tests passed. Checked both inputs for six
bundles. Built three of them from the original and the sample, checking
both results on every output. The parser used text from 26 test files,
the renderer used eight example segments and the validator changed five
generated field values. Only the selected inputs differ. The validator
keeps the schema and the same record generator.

Median milliseconds on arm64 for the second full call in each fresh
process. Each pair uses one original linear module at optimization level
3. The order rotates and reverses across twelve rounds.

| Program | Plain | Trained | Time change | Faster pairs |
| --- | ---: | ---: | ---: | ---: |
| Acorn | 161.0 | 127.5 | -20.81% | 12/12 |
| Marked | 277.5 | 218.5 | -21.26% | 12/12 |
| Zod | 583.0 | 383.5 | -34.22% | 12/12 |
