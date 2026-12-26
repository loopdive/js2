---
id: 7759
title: "Finish checked Standalone ASCII prefix loops at a proved delimiter"
status: done
completed: 2026-12-25
created: 2026-12-03
updated: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
goal: ir-full-coverage
related: [3673, 7754, 7755]
depends_on: [7754]
sprint: current
loc-budget-allow:
  - src/ir/from-ast.ts
---

# Finish checked Standalone ASCII prefix loops at a proved delimiter

The checked ASCII prefix scanner in [PR 7787](https://github.com/loopdive/js2/pull/7787)
resumes the original loop at its first rejected code unit. If the rejected
unit makes the source evaluate a pure condition and immediately break, this
repeats property reads, method selection and character classification.

## Implementation Plan

On the existing checked prefix path, use the closed evaluator to classify a
rejected ASCII value only if the selected source branch reaches an unlabeled
break. Stop classifying when it encounters any unknown expression or an
observable statement. Preserve the existing closure identity, descriptor,
String builtin and integer-position guards. Pack the scan count and a
completion bit into one i32. Publish the cursor and update the loop's local
flag only after consuming input. Run the existing loop on a miss, an
unproved branch, Unicode or an escape. Use the existing semantics for other
source patterns and the older compilation lanes.

The [switch scanner in PR 7790](https://github.com/loopdive/js2/pull/7790) is a
separate sibling based on PR 7787. This change uses no switch-specific
admission and modifies only the prefix variant. The siblings share files
and need an explicit source merge check if the branch base changes.

## Evidence

On the integrated Acorn compiler, the 8.16.0 ES2025 self-parse enters this
region 16,199 times. Three instrumented parses recorded 16,199 completions,
103,737 consumed units and eight zero-consumption exits each. Both raw and
O4 artifacts produced 23/23 exact ASTs with zero imports. A separate
Required Prepared witness reused the original Acorn methods and lexical
predicates. The eight V8 comparisons covered a method override, a getter
returning the original method, accessor-backed cursor and input, Unicode,
EOF and an immediate delimiter.

The independently integrated compiler includes additional Acorn admission
work that the standalone prefix PR does not yet have. The first paired
full O4 run used both opposite orders with seven warmups and 31 timed parses
each, while the full ES5 run continued. It measured 5.16% lower paired wall
time and 5.11% lower process CPU (42/62 paired wall-time wins). An equivalent
switch-scanner control flow also changed bytes in that first bundle. The
cleaned source keeps the prior switch output byte-identical in both raw and
O4 focused checks. The cleaned full candidate has separate measurements below.

On the exact PR 7787 head `a646c2203571`, three focused tests passed. The
fourteen executable Required Prepared rows include four instrumented
completions and ten retained source continuations. The immediate delimiter
completed without consuming a code unit. The Unicode and escape rows
published the accepted prefix and continued in the original loop. Both
method replacements and getters retaining the original method preserved
their behavior. Old direct Standalone, JS-host and an unrelated Required
Prepared fixture retain the same bytes. The affected fixture changes bytes
and runs without imports. Both versions refuse whole Acorn at the existing
`TokenType` module storage boundary.

The 9,029-file frozen ES5 source roster had 143 files containing `while`
and none selected by the prefix planner. The same probe found the expected
site in the positive module fixture. This is a source inventory.


The clean full build changes only `readWord1` and the prefix helper in raw
Wasm. The switch helper is byte-identical to the matched control. Raw and
O4 each passed all 23 exact AST comparisons with zero imports and zero
unsupported bodies. O4 grew by 81 bytes. Across two clean 31-pair orders,
the pooled median paired change was 2.66% lower wall time and 2.77% lower
process CPU, with 34/62 wall-time wins. The individual wall ratios were
1.0293 and 0.8914, so the two orders disagree on direction.

A separate repeat used 15 warmups and 15 paired batches of three parses
per order, with the full ES5 run and another Binaryen job active. The
median paired wall ratios were 0.8665 and 0.9947 and the CPU ratios were
0.9500 and 0.9791. The pooled median was 3.05% lower wall time and 3.77%
lower process CPU, with 20/30 batch wins. The raw per-order lane medians in
milliseconds per parse were 404.562 to 338.709 and 411.616 to 423.924.
These are integrated comparison results, with load-related variation.
The candidate's offline compile and O4 costs were 569.698 s and 447.511 s,
separately from harness setup and warm parser time.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `6eaf237f09` (2026-12-03).
