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

Keep the private canonical recipe already produced and verified at admission.
On a later lookup compare the live symbolic inputs to that record and compare
the caller's entire plan to the same record. Its root can be shallowly frozen
while nested derived data changes. The live request snapshot, prefix evidence,
transaction identity, external tokens and physical coordinates continue to
be checked on both paths.

Exercise mutable caller plans with a frozen root and changed nested data,
and issued immutable plans whose physical input sequence changes. Use the
unmodified Test262 harness and deadlines, compare compiler CPU and wall time
in opposite process orders, and check valid module bytes and execution.

## Verification

The common preselected six inputs compiled in the normal standalone WasmGC
IR runner on unchanged main in both worker configurations. Five ran
successfully; one exposed an existing unsupported use of arguments inside a
closure. Each counterbalanced compiler-only pair emitted byte-identical Wasm
and executed the test. Observed wall times follow.

- defineProperty (main first), 18.27 → 14.38 s
- defineProperty (PR first), 19.14 → 12.63 s
- defineProperties (PR first), 19.19 → 14.82 s
- defineProperties (main first), 16.29 → 8.53 s

The separate #7844 overlap control measured 7.57→6.27 s, 10.80→10.63 s. Process CPU was 9.79→8.73 s, 10.36→9.36 s.
The repeated derivation went from 1347/5947 compiler samples on main to
0/6402. Harness assembly took less than 12 ms. Even an empty test with
propertyHelper.js costs 14.73/16.71 s to compile on main, compared with
2.63/2.42 s without it. Those diagnostic inputs carry no Test262 verdict.

Eight fixtures per JS-host/default, JS-host/direct and standalone/direct
lane emitted 24 byte-identical valid module pairs. Both new stale-data tests
also pass on #7777 under enabled and disabled Prepared validation.
The final candidate passed five of six in the one-worker run, with the same
arguments-object runtime failure. Four parallel workers under heavy local load
produced one pass, the same runtime failure and four timeouts. Paired compiler
timings and CPU results above use fresh processes in opposite orders; these
smaller runs are not an edition score.

## Tests

`tests/issue-3518-native-closure-staged-reservations.test.ts` holds the two stale-data tests named above: "still checks live requests when the issued immutable plan was authenticated at reservation" and "detects a nested change in a shallowly frozen caller plan".
