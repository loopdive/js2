---
id: 10636
title: Filter impossible ASCII starts in dynamic RegExp lookaheads
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: feature
area: runtime
goal: performance
assignee: ttraenkler/codex-astra-regexp-state
---

## Reproduction

A read-only assertion with several alternatives still calls the full
interpreter on characters whose low five bits collide with a possible
first unit. A space can cause the same recursive call as a backtick.
The top dynamic assertion in a full Markdown workload entered its
subprogram 542,000 times across two complete calls.

## Implementation

Use four words of the class table for the exact ASCII start set of
a proved forward assertion. Keep the bounded traversal, capture and
execution-budget proofs. Check the full workload on all three targets
and exercise the ordinary VM at the end of the subject, on non-ASCII
units and for unknown arm prefixes.

## Verification

Run the tests in tests/issue-10636-regexp-assertion-starts.test.ts.
The two counter tests observe one extra assertion entry on 444c9b162e.
With the index they observe zero on the miss and one on the hit.
The result tests include independent sets, table growth, end of input,
non-ASCII, captures, nested assertions and both assertion polarities.

In the 2026-12-30 local Markdown comparison against 444c9b162e,
the two calls ran 80 conversions. Counting the linear module separately
gave 729,600 recursive entries, down from 1,138,960. The same hot
subprogram was entered 268,800 times. The linear module grew by 244
bytes and the GC module by 240. Twelve groups of fresh processes
with alternating order, no counters and no training gave median warm
times of 333 to 325 ms for native, 443.5 to 435 ms for linear and
479 to 468 ms for GC. Both result checks agreed in all 132 processes.
This measures one workload. The filter can also add four class-table
words per indexed assertion and does no pruning for non-ASCII units.

## Single units

For a single character set its bit directly. Emit the interval loop
only for a class. In the 2026-12-30 follow-up against the same basis,
the module increases fell to 168 bytes for linear and 196 for GC.
Recursive entries remained at 729,600. All 24 Markdown pairs improved
across the three targets. Native, linear and GC warm medians in ms
were 331 to 325, 445 to 431.5 and 480.5 to 469 respectively.

The first version cost 1.05% on the native schema workload in 16
pairs. In eight new groups the single-unit version took 0.87% more
time than the baseline and 0.31% more than its byte-identical copy.
The copy itself took 0.69% longer than the baseline. This leaves a
possible small cost. None of the 852 assertions in the instrumented
linear control used the filter. All 216 processes in this follow-up
matched both reference results, including the parser control.
