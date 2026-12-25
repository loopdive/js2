---
id: 9328
title: "Prepared path: new of a value tries the program's own functions last"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [8585, 9009]
related: [8585, 9009, 9117]
---

# #9328: the program's own constructors first

## Problem

`new X(a, b)` of an unknown `X` calls the shared function `__construct:2` (#8585). In Octane's earley-boyer, which makes nearly
all its data with `new sc_Pair(a, b)`, that function

- compares `X` with each of the realm's constructors the program holds (11) before it tries a function of the program,
- has about 100 locals, for the arguments of `new Date(a, b)` and the others, which every call clears,
- asks up to six questions of the prototype (string? number? Boolean? …) before it links an ordinary object,
- asks as many of what the constructor returned, which is nearly always nothing.

## Implementation Plan

- `dynamic-construct.ts`: the shared function tests for a source closure first and constructs it. Every other callee goes to a
  second shared function, `__construct_other:N`, with the tests of proxies and of the realm's constructors.
- `dynamic-function-operations.ts`: `constructSourceClosure`, [[Construct]] of a callee known to be a source closure, without
  the tests that this rules out, and `constructOther`, that of any other. `construction` is made of the same parts. A site
  with a named function (`candidate`) uses the first too.
- `record-construction.ts` reads the constructor's shape from the emitted code: it learns the test for an ordinary object.
- `ordinaryCreate` tests for an ordinary object first, `constructOn` for `undefined`.

Acceptance: the tests of `new` pass, earley-boyer is faster. Quality: the chain of tests is written once.

## Result

2026-12-25, Node 22, on #9310 and #9312, interleaved, least time of 18: earley-boyer 107.5 to 101.1 ms for two runs (6 %), its
module 600,889 to 602,360 bytes. raytrace is unchanged within the noise.

A review with fresh context found no wrong result (15 programs against Node), but the whole construction of a source function
in the second shared function, where it could never run. It is gone, and a test keeps the first function small.
