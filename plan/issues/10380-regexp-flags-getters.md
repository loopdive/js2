---
id: 10380
title: "Keep receiver getters called by RegExp.prototype.flags"
status: done
sprint: current
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: regexp
goal: npm-library-support
related: [9943, 9992, 10185]
---

# Keep receiver getters called by RegExp.prototype.flags

## Problem

On b40d99c3 under Node 25.9.0, the subclass case in `tests/issue-9992-regexp-flags-word.test.ts`
traps in `Mine_get_dotAll`. The control with plain RegExp objects passes. Object flow knows that
`flags` returns a string but misses the reads that produce it. It therefore discards the body of
a getter that the realm calls.

## Implementation Plan

- In `src/ir/analysis/object-flow/objects.ts`, pass the existing accessor runner to the built-in
  property lookup for both named and computed reads. Queries about property presence stay inert.
- In `src/ir/analysis/object-flow/built-ins.ts`, share the lookup for both key forms and reuse the
  getter function that a descriptor exposes. Model its eight reads on the actual receiver using
  `RE_FLAGS` and the existing call machinery. Keep the distinction between receiver and lookup
  base for `super`.
- Use `ProgramFlow.defineAccessor` in `src/ir/analysis/object-flow/program-flow.ts` to record
  which getters the program can supply. Avoid expanding reads of ordinary flags until a
  matching getter becomes possible. Put the reads with the other RegExp effects in
  `src/ir/analysis/object-flow/built-ins/strings.ts`.
- In `tests/issue-10380-regexp-flags-getters.test.ts`, compare observable getters and their
  effects with Node, including computed names, `super` and the borrowed getter. Show that
  unrelated getters can still be omitted. Run the existing flags tests as well.

Acceptance requires the original program to return `gs:gi:cbc`, including the overridden flag,
and the wrong answer to throw. Use the same flag list and receiver lookup for all callers.
Keep the runtime and the general rule for dropping unreachable functions unchanged.

## Result

The original program returned `gs:gi:cbc` and the wrong answer threw. Both WasmGC and Linear
ran the subclass test and omitted an unrelated getter. The seven new tests and all 13 existing
flags tests passed under Node 25.9.0. The 184 comparisons of reachable functions with Node and
seven selected checks for built-in getters and their effects also passed.

For `class Plain extends RegExp {}` with a read of `new Plain("x", "g").flags`, the executed
modules were byte-identical to b40d99c3 on both backends (114,961 and 220,678 bytes).
In a separate analysis of 32 reads of `r.flags` on a plain RegExp, the first version followed
64 extra calls. Tracking possible flag getters restored the original call count. The timings
on the shared machine varied too much to draw a conclusion about compiler speed.
