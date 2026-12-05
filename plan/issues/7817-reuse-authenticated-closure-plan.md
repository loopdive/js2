---
id: 7817
title: Reuse authenticated immutable native closure declarations
status: done
completed: 2026-12-05
created: 2026-12-05
updated: 2026-12-05
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 3518
---

# Reuse authenticated native closure declarations

## Evidence

All 264 ES5 Object.defineProperty/defineProperties files that passed the frozen
checkpoint and hit the compile limit on public main `1ba9fbbc6dbf` include
`propertyHelper.js`. Choose the first and third quartiles of the sorted timeout
paths in each family, excluding the previous deadline sample. Include the
median previously passing propertyHelper input in each family as a control.
This fixes a six-file set before measuring the candidate.

Current main `7488b2fed49f` has the same compiler and Test262 runner sources.
In the first defineProperty witness, 1,347 of 5,947 on-CPU compiler samples
landed in declaration reconstruction below `requireClosureOwner`. On each
use of a closure pack this generated and froze the full plan again even
though the exact inputs and the compiler-issued immutable plan had already
been authenticated.

## Implementation Plan

Keep the initial complete derivation and the exact plan comparison at
reservation. On subsequent lookups compare the current symbolic inputs to
the admitted plan's inputs if the Prepared data owner certifies its deep
immutability. Retain the full re-derivation for a caller-owned mutable plan.
The live request snapshot, prefix evidence, transaction identity, external
tokens and physical coordinates are checked on both paths.

Exercise mutable caller plans with a frozen root and changed nested data,
and issued immutable plans whose physical input sequence changes. Use the
unmodified Test262 harness and deadlines, compare compiler CPU and wall time
in opposite process orders, and check valid module bytes and execution.

## Verification

The exact six paths recorded five actual standalone IR/WasmGC passes and the
same arguments-object runtime failure on each compiler with both single- and
four-worker pools. The default deadlines and retry were unchanged. In a
single worker, the six compile times decreased from 6.91–7.80 s to 4.37–4.69 s.
Four workers gave 11.07–16.47 s on main and 5.61–7.00 s on the change. These
are compile-time results for the six paths, not an edition score.

Two fresh reciprocal-order pairs per family retained identical emitted bytes
and ran both positive modules. For the defineProperty witness, main wall time
was 7.66/9.36 s versus 4.99/5.65 s; the defineProperties witness measured
10.44/9.10 s versus 8.32/4.82 s. On top of the existing #7844 alias fix, it
still reduced wall time from 4.63/5.01 s to 3.94/4.23 s on the first input.
Repeated derivation accounted for zero of the final 4,272 compiler samples.

Eight compatibility fixtures per JS-host/default, JS-host/direct and
standalone/direct lane produced 24 byte-identical valid module pairs.
Typecheck and the boundary inventory passed. Five related suites recorded
142 passes and seven failures. The same seven pre-existing physical ledger
audit expectations also fail on unchanged main, including under explicit
Prepared validation. Both new stale-input regression tests passed.
