---
id: 9819
title: "Share Prepared value flow across test folding and number specialization"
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
related: [7682, 9569]
---

## Implementation Plan

- In the Prepared middle end share a single value-flow solution between
  kind test folding and number unwrapping for each batch of guessed
  functions. Both decisions refer to the same original carrier values.
  Rewrite tests first so the numeric rewrite allocates fresh IDs after them.
- Build types and definitions together in the per-function visitor. Reuse
  definitions in number selection and avoid path analysis for readers of
  unconditional facts. Keep the bounded lifetime of each function index.
- Require one graph solve per batch, no duplicate numeric definition walk,
  no new cache across IR changes and no changes to fallback behavior.
  Check joins, slots, side effects, generated Wasm and the full Acorn build.

## Result

One solution now supplies predicate folding and numeric representation
selection for a batch of specialized functions. Only the original carrier
facts participate in selection. Folding may allocate new boolean IDs, so
the subsequent rewrite starts after those IDs. New IR still gets fresh
facts when the batch changes. Argument and result summaries skip the path
analysis entirely.

A nested test under a matching outer guard can fold away before a second
analysis sees it. The original graph retains its edge constraint, so a
numeric slot can now stay numeric. A different value on that edge keeps
the general representation.

On Acorn 8.16.0 the compiler invoked Prepared value flow 15 times before
and 10 after. Those batches covered 1,086 and 1,059 function visits.
Path analyses fell from 1,086 to 561 and separate definition walks from
2,692 to 493. These counts are for the observed internal analyses, not
counts of complete program passes.

The complete Acorn 8.16.0 runtime-input module was byte-identical on
the parent and branch before optimization (1,711,233 bytes), at O3
(1,517,561 bytes) and with an external branch profile (1,692,097 bytes).
No parser runtime gain is attributed to the change.

The two targeted suites passed 31 tests. The new proof-retention test
also ran against the old two-solve sequence, where the slot remained
externref. The guessed parameter suite passed three tests and failed
four on both versions. Those failures occur in initial IR construction
on a dynamic assignment to s. No assertion was weakened.

All 23 ASTs, 41,890 tokens including EOF and two API results matched
before optimization, at O3 and with an external profile. All 522
mutation cases matched before and after O3.

Four alternating pairs in fresh Node 26.15.1 ARM64 processes measured
thread CPU around value flow including visitors. Medians were 295.1 and
270.9 ms. Paired change was −8.22% with a 6.10 percentage point MAD.
The whole Prepared optimizer measured −0.84% CPU, MAD 3.86 points.
Full build wall was 9.680 and 9.572 s, paired −0.77%, MAD 1.06 points.
Build thread CPU was 9.520 and 9.440 s, paired −0.56%, MAD 1.14 points.
A separate warm experiment with both compiler bundles in a single process
showed +5.52% wall and +5.39% CPU in five pairs. The discrepancy remains
unresolved. No reliable whole-build speedup is claimed.
