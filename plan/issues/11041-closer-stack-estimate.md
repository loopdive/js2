---
id: 11041
title: "A deep recursion under a try gets most of the stack that the engine has"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: medium
reasoning_effort: high
task_type: bug
area: ir
goal: npm-library-support
parent: 10080
related: [11027]
sprint: Backlog
---

# #11041 — A deep recursion under a try gets most of the stack that the engine has

## Problem

brace-expansion allows 1,000 levels of nested braces. Six of its own tests ([#11027](11027-npm-own-tests.md)) fail
compiled by js2, each with `RangeError: Maximum call stack size exceeded`: js2's own count
([#10080](10080-catch-stack-overflow.md)) ends its recursion at 843 levels. V8 has room for 1,757 of them.

- `frameSizes` adds half a word for each object, for V8's second compiler. Frames of the first compiler have one word for
  each local, and those of the second are smaller than that in all programs that were measured.
- What takes more than the estimate was covered by that addition in some programs only: the arguments of a call, which
  lie on the stack up to three times, and the levels that `countStackDepth` keeps for each `try`. An endless recursion
  with 45 arguments or 15 nested `try` ended the program.
- So `LIMIT` was 640,000 of 1,007,616 bytes.

## Implementation Plan

- `frame-size.ts`: one word for each local and for each operand at a call, its arguments among them; one more for
  arguments beyond the registers; the levels that the count itself keeps. Nothing more for objects.
- `count-stack-depth.ts`: with that, `LIMIT` rises to 760,000.

How the limit was chosen: the 43 programs of `tests/issue-10080-catch-stack-overflow.test.ts`, compiled once, with other
limits written into the module, until the engine's end comes before the count's.

### Acceptance criteria

- The recursion of brace-expansion reaches its 1,000 levels.
- Every endless recursion of #10080 is still caught, on both backends.
- No loss in `benchmarks/speed-guard`.

### Code quality

- The estimate loses a special case for objects, and calls and new objects share one rule. No new module, no flag.

## Result

Measured 2027-01-01 on e565de3ebc plus this change, x64.

- Lowest limit at which V8's own end comes first, Node 22 and 24: above 1,040,000 on WasmGC, 909,000 on linear memory.
  So 760,000 leaves at least 149,000 bytes for a wrong estimate.
- Own tests of brace-expansion, compiled to WasmGC: the six that reached the limit pass, 50 of 52
  in all. The other two are a time limit of 2 s and `import.meta.resolve`.
- A recursion with 28 objects in each level reaches 1,100 levels; before, it ended at 970.
- `node benchmarks/speed-guard/run.mjs --base HEAD`: 8 of 8 timed, Acorn from 1.03 times as fast to 1.04 times as long in
  three runs, splay 1.04 to 1.07. Two runs of the same two builds differ as much.
- Test: `tests/issue-10080-catch-stack-overflow.test.ts`. Its four new rows fail without the change.

Still open: what the program uses of the stack before its first `try` is not counted. A `try` that comes after more than
about 240,000 bytes of it can still end with V8's own error.
