---
id: 10738
title: "`--evaluate-start`: a program's whole start runs while compiling"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: codegen
language_feature: none
goal: performance
related: [9024, 9059, 9296, 10424]
---

# #10738 — The whole start while compiling

## Problem

js2 runs top-level code while compiling (#9024, #9059) if it takes a few seconds at most and leaves up to 1 MB. A program
that prepares more than that does it again at each start. TypeScript's compiler is one: `tsc` with `skipLibCheck` on a
small file spends 0.22 of 0.25 s on reading and binding the same library files (Node 25.9, `--extendedDiagnostics`).

## Implementation Plan

- `src/wasm/physical/started-module.ts`: the two limits become a value, `StartLimits`, with `USUAL_START` as before and
  `WHOLE_START` for a program that asks for it (1,000 times the steps, any size).
- How a module is started and what that may cost go to both backends together, as `ModuleStart`. `roomIn`, `MAX_STEPS`
  and `StartModule` go away.
- `evaluateStart` in `CompileOptions` and `--evaluate-start` choose the limits. A warning says if the code stays, from
  `startedWhileCompiling`, which the result has already.

Acceptance: without the option each module stays as it is. With it, programs over each limit start with their result, on
both backends, and answer as in Node. One place holds the limits.

## Result

TypeScript 5.9.3's checker, WasmGC, Node 25.9 on 4 cores, 2026-12-31 (limits lifted by hand on b0d805cce9, without
wasm-opt). The program reads and binds its library files at the top. All 14 answers are the same as in Node.

| library files | | js2, files ahead | js2 | Node |
| --- | --- | --- | --- | --- |
| ES2015, 0.3 MB, only read | new process, first program | 0.48 s | 0.60 s | 0.36 s |
| all that `tsc` loads, 2.2 MB, read and bound | new process, first program | 0.51 s | not measured | 0.51 s |
| the same | 7 programs, best of 6 rounds | 0.14 s | not measured | 1.10 s, or 0.07 s with the files kept |

- The module with all files holds 926,372 objects. It grows to 44 MB. Making them takes 0.22 s, nearly half of it in V8's
  collector.
- Reading what the start left takes 8 s of the 480 s compile.

## Open

- WASI commands and `--native` keep their start, as they can ask for arguments and files at any time.
- On linear memory a text made by `join` or `+=` keeps its parts: 200,000 characters joined one by one take 25 MB.
