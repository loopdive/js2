---
id: 9975
title: "Skip calls without a direct target before looking up constant operands"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
assignee: ttraenkler/codex
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: ir
goal: npm-library-support
language_feature: arithmetic
horizon: s
sprint: current
related: [9585, 9931, 9971]
---

# Only evaluate calls whose targets and operands are known

## Problem

The program-wide constant folder collects every operand of a call before asking whether
the evaluator knows its target. A miss can construct an error with a fresh stack even
though the evaluator immediately catches it and returns no answer. In windows 30–32 of
the Jest catalog compile on 2026-12-27, 318 of 400 samples in
the evaluator were in the top-level missing-target exception. These windows cover
7,097 samples of the compiler, including other passes. They do not measure a full build.

## Implementation Plan

- In `src/ir/passes/fold-program-constants.ts`, reuse the current round's `directTargets`
  query. Reject misses before reading operands. Replace `flatMap` and the length check
  with one ordered loop that stops at the first missing value.
- In `src/ir/analysis/evaluate-function.ts`, replace repeated construction of the
  evaluator's internal exception with one private sentinel. Catch only that identity.
  Keep all frame and step limits, the nested-call checks and the `finally` accounting.
- Preserve direct calls with constant arguments, including zero arguments. Keep
  calls in the IR for ambiguous targets, dispatchers, suspended code and unknown
  inner calls. Test the shortcut, numerical answers, unexpected exceptions and budget exhaustion.
- Quality criterion is a single definition of direct-call eligibility, no cache of
  targets across rounds, and no new dependency on the layout of packed instructions.
  The lifetime of completed functions is covered separately by #9931.

## Measurements

On 2026-12-27, Node 25.9.0, the two affected files matched main `eb07acfabd11e`
before the experiment. A synthetic benchmark ran the actual `foldProgramConstants`
and packed `cleanUp` on 32 callers with 192 operations each, plus the same two
callees. All six variants produced structurally identical IR for every input.
After three warm-up rounds, each group rotated the variants' order, reversing
it for later groups. CPU time is user plus system time in the Node process.
The ratio is the median of each group's candidate time divided by the baseline time.

| Workload | Median baseline CPU (ms) | Median candidate CPU (ms) | Paired ratio | Faster groups |
| --- | ---: | ---: | ---: | ---: |
| Mixed calls | 56.152 | 9.498 | 0.180 | 12 / 12 |
| Only unresolved targets | 38.044 | 1.187 | 0.033 | 12 / 12 |
| Only missing nested targets | 55.445 | 10.023 | 0.184 | 12 / 12 |
| Only foldable direct calls | 24.335 | 20.645 | 0.866 | 8 / 12 |
| Direct calls with an unknown operand | 3.620 | 3.573 | 0.891 | 8 / 12 |
| Sparse calls | 10.405 | 9.239 | 0.883 | 17 / 24 |
| Sparse calls with nested misses | 8.950 | 7.248 | 0.826 | 18 / 24 |

The mixed input includes missing, shared, runtime, direct and nested calls.
With only the target check it took 19.453 ms, with only the sentinel 13.364 ms,
and with both 10.244 ms. Direct calls with an unknown operand went from
3.620 ms to 4.509 ms with both changes alone. Stopping at the first missing
operand brought that control back to 3.573 ms. The sparse inputs have one
unresolved zero-argument call per 192 operations, interleaved with arithmetic
and calls using variables. In one variant every tenth caller also has a nested
miss. Host contention made wall times variable. None of these measurements
establishes an end-to-end speedup or a package pass.

## Validation

One Vitest worker passed all 21 focused tests on 2026-12-27.

- `tests/issue-9975-fold-known-targets.test.ts` (4) checks operand lookup counts
  for missing and ambiguous targets, arity mismatches, dispatchers, void results
  and a positive addition. It also checks missing operands, suspended functions,
  a nested miss followed by a zero-argument call returning negative zero, and
  propagation of a different error with the same message.
- `tests/issue-9853-packed-functions.test.ts` (9) checks the packed representation.
- `tests/issue-6941-constant-fold-scope.test.ts` (8) checks scope and branch folding.

A separate scratch check of the baseline and candidate ran 19 nonterminating
calls that hit the 50,000-step limit, then 1,000 unresolved calls. A direct sum
still folded to 17. After one more nonterminating call exhausted the program's
million-step limit the sum stayed unknown in both versions. No package suite,
full catalog compile or Test262 run was used for these numbers.

Typecheck and 47 tests passed on Node 25.9.0, including four direct regression tests,
17 packed and folding-scope controls and all 26 #9585 checks. The latter exercise the
shared step limit and compare both Wasm targets with Node on generated programs.
