---
id: 9622
title: "js2wasm types and a language server: show which types the compiler can tell while a file is written"
status: in-progress
sprint: current
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: compiler, cli, tooling
language_feature: n/a
goal: performance
related: [9476, 9513, 8839, 8944]
origin: "Project lead, 2026-12-25: a type checker for JavaScript that shows while a file is written where our compiler can recognize the types and marks those it cannot, as a language server for VS Code and as a command that agents can run"
---

# #9622 — Show the types that the compiler can tell, without a compile

## Problem

The performance report (#9476) says what the compiled code does not know, after a compile that takes 45 s for Acorn. The
types view (#8839) needs three preparations of the program and is a script of this repository. Neither helps while a file
is written, and neither says where to begin.

## Implementation Plan

- The analysis on the source (`src/ir/analysis/object-flow/`, #8944) needs only the front end. No second analysis.
- `src/type-check/check-types.ts`: one file in, all places with their types out. `unknown-causes.ts` groups the unknown ones
  by origin, `unused-types.ts` joins them with the measured times of a performance report.
- `type-report.ts` and `cli-types.ts`: `js2wasm types`. `language-server/`: `js2wasm lsp`, with the check in a thread that
  gives up once the text has changed (`knownTypesWhile`).
- `packages/vscode`: the extension. It only starts the server, which is bundled with it.
- Duplicates removed: `typeName`, `withoutInt32` and `closingParenthesis` of the types view move to `src/` and are shared.

Acceptance: the same types as the compiler's own front end gives; an answer while typing in small files; no module of the
compiler's output changes.

## Result (2026-12-25, main d281d98a, 4 cores)

- Server, text changed to diagnostics, with a pause of 0.15 s included: 34 lines 0.16 s, picomatch `parse.js` (27 kB)
  0.4 s, Acorn (230 kB) 3 s.
- Tried in VS Code 1.117 (code-server) with the packaged extension.
- Acorn as a program (`run()` parses its own source), WasmGC, 200 runs: of 19,384 expressions that run, 83 % have one
  type, 17 % one of several, 29 are unknown. The slow operations of the compiled code whose report names a value stand for
  56 % of the time; at those with 36 % the source shows exactly one type, with another 13 % one type besides null and
  undefined. So for Acorn the types are found but not used.

## Limits

- One file at a time. Types from imports are unknown.
- A value with several unknown sources names the first.
- The time of a function is split evenly among its slow operations.
