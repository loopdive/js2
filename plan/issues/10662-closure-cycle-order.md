---
id: 10662
title: Share forward references within groups of mutually recursive closures
status: done
completed: 2026-12-31
sprint: current
assignee: ttraenkler/codex
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: performance
related: [10570, 10433, 10663]
---

## Implementation Plan

The archived TypeScript checker experiment 445 reduced the entry block of
createTypeChecker from 416 to 364 reference cells. Recheck this on the
current compiler by running shareDirectEnvironments against the same
3,424 recorded functions and verifying every resulting function.

In src/ir/passes/environment-order.ts keep the dominance test and ordering
between strongly connected components. Within a cycle, prefer a closure
whose dependencies need few additional forward cells. Reuse an existing
forward cell across multiple consumers of the same binding. Bound the
search and retain source order unless fewer cells are required without
more forward edges. Only move internal allocations. Preserve the order of
binding initialization, metadata, effects and publication.

Extend the captured-values suite with a recursive group whose members are
returned from distinct activations. Compare with Node on both backends and
inspect the WasmGC allocations. Check mutable captures, grouped functions,
the existing closure suites and targeted Test262 cases. Report static
counts separately from native end-to-end timings.

## Results

On the same replay of 3,424 recorded TypeScript functions, the parent
change for recursive self references (10663) reduced the entry block of
createTypeChecker from 507 cells on c8a0f60c659 to 416. Ordering cycles
reduced this to 364, leaving all 809 closures and the estimated environment
payload unchanged compared to 10663. Instructions fell from 10,000 to
9,740. Across the slice, refcell.get fell from 4,535 to 4,369 and
refcell.set from 634 to 573. All functions passed IR verification.
A separate heuristic prioritizing fewer edges for ties removed 28 more
reads but left nine more cells. Keep the simpler declaration-order tie
break and reject any proposal that adds forward edges.

In the historical 443 to 445 comparison the full trained native binary
shrank from 129,966,560 to 129,910,352 bytes and raw Wasm from 118,311,104
to 118,292,289 bytes. All 16 paired groups agreed on output. The median
speed ratio was 0.995 with a 95% interval of 0.937 to 1.087. This is
evidence for the archive only. No timing or memory claim for this PR.
