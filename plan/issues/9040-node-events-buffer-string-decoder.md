---
id: 9040
title: "Node's own events, buffer, querystring and string_decoder on the Prepared path"
status: done
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: classes
goal: node-compatibility
sprint: current
parent: 9038
related: [8802, 8167, 8593, 8976]
---

# #9040 — the modules of Node that need no new binding

## Problem

Step 1 of #9038. Whole programs of the four modules, on the tree of #9029 (2026-12-24):

- `querystring` ran at once.
- `string_decoder` loaded; `decode` and `flush` of its binding were absent.
- An error with a code (`path.join(1)`) threw "js2 does not provide the module 'internal/v8/startup_snapshot'". Only
  the program of `assert` held that file, which `internal/errors` loads at its first error.
- `events` aborted at an error of the class `TypeError`: Node makes its error classes with
  `makeNodeErrorWithCode(Base, key)`, a `class … extends Base` whose `Base` is a parameter. `super(…)` constructs only
  the built-ins that some class or `Reflect.construct` spells.

## Implementation Plan

- `src/ir/objects/new-target-survey.ts` (split from `source-plain-objects.ts`, which had 1,214 lines): where a
  parameter is the heritage or the target, each built-in that the program reads as a value is constructed with a
  newTarget. Programs without such a class keep their bytes.
- `runtime/bindings/string_decoder.js`: `decode` and `flush` over the binding `buffer`.
- `program.mts`: what an ordinary call loads at its first use goes by the file that loads it, so each program with
  `internal/errors` holds `startup_snapshot`.

Acceptance:

- The test's programs agree with node; the 805 programs of `prepared-byte-identity` compile to the same bytes.
- `string_decoder` gives Node's answers for random chunks in all seven encodings.
- Code quality: the survey is one module with one question; no name of a Node class in the compiler.
