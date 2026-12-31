---
id: 10665
title: Bound repeated inlining in large native translation units
status: done
completed: 2026-12-31
created: 2026-12-31
updated: 2026-12-31
sprint: current
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [10549, 10633, 10656]
---

## Motivation

A single caller in the TypeScript 5.9.3 transpileModule experiment
contained 18,233 fastcc and 24,061 tailcc direct calls to two local
helpers that call other functions. Clang could inline both, duplicating
tens of thousands of memory operations. An attribute on the helper
itself would also prevent useful inlining in smaller callers.

## Implementation Plan

- Keep partitioning, function definitions and the training budget intact.
  Put the policy in one text assembly helper shared by the split LLVM
  output paths in `src/native/module-to-llvm.ts`. Preserve the existing
  join for units without a large hidden function.
- Only consider generated direct calls without explicit attributes in
  a single caller of at least 1 MiB. Add `noinline` at 4,096 or more
  such calls per local non-leaf target. Keep leaf helpers, declarations,
  sibling callers, indirect calls and tail transfers unchanged.
- Compare archived LLVM text with the measured input and check the
  full checker separately. Test both calling conventions, a one-call
  shortfall, whole modules, split modules and the actual LLVM syntax.

## Verification

Replayed the emitted definitions from 21 archived LLVM inputs for
transpileModule (382) and 21 for the full TypeScript checker (418).
Checked the source digests before each replay. Only program-16.ll of
382 changed. Its 42,294 new call attributes reproduce the measured
424 input, SHA-256
`817a881f2760dd3dba0ff16d6d376e907f50a0ef6f156f54dba0299ccdf9d612`.

For that single unit the archived Apple M4 runs used the same LLVM
profile, native CPU and -O3 settings. Verified the input, profile and
output hashes. Each duration is one clang invocation under varying load.

| Guarded calls   | Clang object build | Object bytes |
| --------------- | -----------------: | -----------: |
| fastcc          |         3,623.02 s |   13,828,664 |
| fastcc + tailcc |            72.27 s |    2,905,488 |

The full checker had 48 functions of at least 1 MiB. The largest
number of eligible calls to one non-leaf in one function was 4,026.
Only two leaf targets crossed 4,096. All 21 inputs stayed byte-identical.
There is no full-checker speedup established here.

The bounded join does cost time. For program-16.ll the median of eight
alternating pairs went from 3.2 to 35.4 ms on 382 and from 2.2 to 9.8 ms
on 418. These timings cover text assembly only. The rule leaves the
original join in place when no large split function is present.

A separate small LLVM program with 4,096 calls per convention passed
llvm-as and ran correctly after a clang -O0 build. The focused regression
failed before the change, then passed, including a sibling caller, an
indirect call, a tail transfer, an explicit inline hint and the 4,095 case.

Across seven focused suites, 31 tests passed and the two tests that
exclude macOS in #10145 were skipped. Type checking and lint passed.
