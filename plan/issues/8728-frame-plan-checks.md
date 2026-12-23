---
id: 8728
title: "Prepared IR path: the frame of a generator or async function is planned nine times"
status: done
assignee: ttraenkler/native-async-callable-lookup
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [7354, 7380, 7874, 7886, 8727]
---

# #8728: the frame of a generator or async function is planned nine times

## Problem

A generator's locals live in a frame object, which the compiler plans from the function and the program's ABI list. While
it fills the frame, `bindNativeFrame` checks several times that nothing has changed since the plan was made
(`assertCurrent`), and each check plans the whole frame again. One plan is slow as well: for every call it searches the
whole ABI list, and for every result all values of the function.

Measured 2026-12-23, Node 25.9.0, share of the CPU profile:

| Program | all frame planning | of that in `assertCurrent` |
|---|---:|---:|
| `function* g() { var u = new Uint8Array([1, 2]); yield u[0]; } print(g().next().value);`, main a8997cdcec | 34 % | 28 % |
| five async generator files, PR 8459 at bc9f1935c0 | 19 % | 14 % |

On main one generator frame is planned nine times (counted): in the setup, at its reservation and in seven checks.

## Implementation Plan

- `src/ir/program/prepared-frame-planning.ts`: `nativeFramePlanner` makes the planner of a frame kind and keeps its outcome
  by the existing mechanism for such checks (`settled-verdict.ts`), as `prepared-value-types.ts` does. Input that can no
  longer change is planned once. Input that can still change is planned again at every call, as before. The planners of
  generators and of async functions both use it. The check in the backend stays as it is and asks the planner.
- Tried first and dropped: keeping the verdict in `native-frame-resources.ts`. It adds three imports from the backend to
  the IR, which `check-import-cycles` refuses.
- `src/ir/program/async-frame-setup.ts` freezes the input record. Its parts are frozen already, so nothing is copied.
- `src/ir/program/prepared-async-frame-operations.ts`: a callee is resolved once per frame instead of at each call, in
  its own method `planCall`; the types of the values are looked up in a map.

**Quality criterion:** no new cache or index module; the long `call` method becomes two.

**Correctness criterion:** identical bytes; a frame whose ABI list changes after the reservation is still refused.

## Limit of the check

The shared mechanism trusts that a frozen record holds only frozen parts. The self-checks verify that and refuse to plan
such an input. They are on in vitest, but off in a production compile and in the test262 workers
(`scripts/compiler-pool.ts`). There a frozen record around a part that can still change would count as settled, and a later
change of that part would go unnoticed. The review found no real program that reaches this. The rule is the one of #7380 for
the whole path.

## Result

User CPU per compile, median of three alternating rounds, 2026-12-23, Node 25.9.0, self-checks off as in production:

| Program | before | after |
|---|---:|---:|
| the generator program above, main dfa39cd247 | 6.20 s | 3.94 s |
| `for-await-of/async-gen-decl-dstr-array-elem-init-assignment.js`, PR 8459 | 9.56 s | 7.37 s |
| `for-await-of/async-gen-dstr-const-ary-ptrn-elem-id-init-exhausted.js`, PR 8459 | 7.06 s | 5.38 s |
| `async-generator/yield-star-async-next.js`, PR 8459 | 9.34 s | 7.62 s |
| `AsyncGeneratorPrototype/next/request-queue-order.js`, PR 8459 | 3.22 s | 3.17 s |
| `AsyncGeneratorPrototype/return/return-suspendedYield-try-finally.js`, PR 8459 | 2.53 s | 2.54 s |

The five files of PR 8459 ran one after another in one process. The generator frame is now planned once instead of nine
times. The figures contain the cost of asking whether the input can still change.

The output is identical before and after for every fourth of the 805 shared proving programs (202; 183 compile, 19 stop with the same message), one TypedArray file,
five Promise files and three small generator and TypedArray programs on main, and for the five async generator files on
PR 8459.

`tests/issue-3527-native-frame-execution.test.ts` has three cases for the check: a list changed after the reservation, a
frozen record around an open list, and a compile of a real generator program, which plans its frame once. The last one
fails when the input record is not frozen in `async-frame-setup.ts` (two plans instead of one: the finished
setup is frozen as a whole with its input, so not all nine come back).
