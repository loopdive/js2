---
id: 9809
title: "Keep both targets of a shared method in the Prepared analysis"
status: done
completed: 2026-12-26
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7682, 9779, 9806]
---

## Implementation Plan

The Prepared call plan currently identifies only the fallback unit on
65 shared method calls in standalone Acorn. Reuse its method index and
carrier checks in src/ir/analysis/prepared-call-plan.ts to identify the
guarded source edge too. Keep the fallback in the graph for recursion and
split estimates in prepared-call-frequency.ts without counting the same
site twice. Keep unconditional facts separate from guarded outcomes.
Reuse the existing lookup in the profile consumer. No extra body walk.

Test wrong arity, conflicting targets, recursion through the fallback,
missing parameters and the distinction between guarded and unconditional
facts. Check the number of source edges before and after the internal
passes. Compare the emitted standalone module and report any differences
separately from changes to the quality of the analysis.

## Result

Index each unique unit once in a full Prepared call plan. The escape
and return analyses reuse the resolved calls, eliminating two additional
unit indexes per plan. Unprofiled inlining retains its lazy return graph.
The guarded source edge takes the evaluated closure and the supplied
arguments. Its fallback takes the original receiver and operands.
Both targets participate in recursion analysis. Each receives only
its share of static traffic. The lowering keeps the evaluated callee's
profile key for shared sites, including zero-argument invocations.

Review found that ambiguous hints could still pass a fallback result to
integer analysis. The corrected planner keeps rejected hints out of the
fact map. The unprofiled return graph ignores a physical fallback edge
as well. The regression test reproduces an invalid constant fold on the
parent with and without the full plan. Both now preserve the number test.
Independent re-review approved. Typecheck and 157 focused tests passed.

## Standalone Acorn 8.16.0

Diagnostic counts before and after the middle end found 65 shared calls
to next. The plan previously saw only the helper. It now resolves both
targets on all 65 sites. Training with esbuild and Axios supplied usable
counts at 31 sites. The standard unprofiled binary remains byte identical
to the parent (1710941 bytes).

The guarded call profile needs the literal layout fix from PR #9548.
Without that fix the existing profiled build fails Wasm validation at a
literal constructor. In a separate integration tree with the fix, parent
and candidate produced identical profiled modules (1731607 raw bytes,
1535252 after O3, 1701380 with external branch hints). The matching corpus
passed 23 exact AST comparisons, 41890 tokens and two API cases raw and
after both O3 variants. The mutation driver passed 522 cases raw and
after O3. Each driver used its own source-matched profile.

A diagnostic variant copied a frequently shared wrapper into two hot
sites. Six alternating groups of the full warm self-parse showed +0.60%
elapsed time and +0.52% thread CPU against the matching profiled control.
The median absolute deviations were 0.86 and 0.77 percentage points.
The variant remains outside the patch. No runtime gain is claimed.
