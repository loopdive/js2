---
id: 10742
title: "Linear memory: a global that nothing writes after the start is its value"
status: done
completed: 2026-12-31
sprint: current
created: 2026-12-31
updated: 2026-12-31
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: backend
goal: performance
related: [9024, 9617, 9698]
---

# #10742 — Globals that have settled

## Problem

The compiler runs the top-level code of a program while compiling (#9024). What it leaves in the globals stays there in
most cases: classes, prototypes, tables and functions with a name are written once. Nothing uses that:

- Each read of such a global is still a load. wasm-opt cannot turn it into a constant, because the collector writes every
  global that can hold a reference (`__collect_rest`), also with the address of an object that never moves.
- The collector and the regions (`__is_in_global`) ask all these globals for objects. In the Acorn of the website
  382 of the 782 globals that are left are written by the collector alone. With this change none is.

## Implementation Plan

- The scan for reachable code (`withoutUnreachableCode` in `evaluated-startup.ts`) already leaves out what only the
  collector names. It also notes which globals the code that is left **writes**; an exported one counts, the host can
  write it.
- New module `src/backend/linear/program-globals.ts`: the globals of the program with how code reads them, taken out of
  `module-lowering.ts`. `settle` gives those that nothing writes their value. It runs before the code is written anew
  with what the whole program shows (#9617), so `read` answers the constant, and `roots` no longer has the global.
- Collector and regions ask for the roots when they write their function, not once at the beginning. Both functions are
  written again after `settle`.
- Not for a program whose start stays at run time, and not for one on a compiled library, which has no start ahead of time.
- Correctness: a static object never moves and is never freed, so its address holds for as long as the program runs.
- Code quality: one definition of what a root is instead of two filters, and `module-lowering.ts` gets shorter.

## Result

Linear memory, wasm-opt as published, Node 25, both builds in turns and in both orders, 2026-12-31, against main 37fa9d6b47
unless a row says otherwise:

| | time | size |
| --- | --- | --- |
| mustache | 4 % faster | 0.6 % smaller |
| js-yaml | 4 to 5 % faster | 0.7 % smaller |
| fast-xml-parser | 4 % faster | 0.3 % smaller |
| Acorn on the website | 1 % faster | 1.1 % smaller |
| Acorn on the website, on the structs of #9698 (main 599077588c) | 1 to 3 % faster | 4 % smaller |
| uuid, three.js (math), esprima | the same (within 2 %) | up to 1 % smaller |

marked, semver and redux keep the same module: their start stays at run time.

Tests: `tests/issue-10742-settled-globals.test.ts` (which globals are read and visited), and a program in
`tests/helpers/evaluated-startup.ts` whose settled objects take in new ones while the memory is collected.

A review with fresh context ran 17 programs that try to change a settled global, move its object or let the collector miss
one: all agree with Node. Its findings on the code are applied (an immutable global is one that settled at the beginning).
`LiveCode.written` stays beside the new argument of its listener: it also counts the writes of the collector, and the
WasmGC backend asks for those.
