---
id: 10596
title: Share the indexed-property check for String wrappers and arrays
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
goal: performance
area: ir
assignee: ttraenkler/codex
---

## Implementation Plan

A separate instrumented Linear build of the npm Acorn program counted
52,493 reads per parse through the String prototype at the AST walk. Every
one reached the general descriptor lookup. A virtual string property is
possible only for a canonical integer index, which the array check already
recognizes. Share that test in hinted-data-get and keep the live table,
realm, accessor, and parent checks on all other names.

Compare wrapper, parent, index, mutation and getter cases to Node. Count
remaining calls on a diagnostic copy. Build all three targets from a
single IR and compare the unmodified programs against control copies,
Bun AOT and Node.

## Results

The shared guard removes the unconditional rejection of a String wrapper.
The caller still checks storage, exotic properties and the live chain.
Separate counters on the Linear output counted 52,493 fewer general
lookups per parse with property base fusion on 3700aada43. Without fusion
the isolated change alone was neutral.

Warm npm Acorn, twenty parses and walks, Node 25.7.0, Apple M5 Max.

- Native 262.0 ± 8.0 → 243.5 ± 11.0 ms, paired 0.933, 10/10 faster, identical control 1.002.
- Linear 304.5 ± 13.5 → 285.5 ± 8.0 ms, paired 0.935, 10/10 faster, identical control 0.986.
- WasmGC 420.0 ± 14.0 → 387.5 ± 12.5 ms, paired 0.934, 9/10 faster, identical control 0.997.

TS7 and 16 focused tests passed. A separate integration with the direct array
reader passed 21 tests. The original issue-8399 abort expectation also fails
on a15157fce0 without this patch for a monomorphic argument.
