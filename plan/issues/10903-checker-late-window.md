---
id: 10903
title: Report late TypeScript checker performance beside the eight-call score
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: easy
task_type: testing
area: ir
goal: npm-library-support
related: [10832, 10838]
---

## Problem

The TypeScript checker measures twelve calls per process. Calls 5–12 include
the period when V8 can still improve relative to the native program. A single
warm mean hides whether the advantage survives those last calls.

## Change

Keep the score for calls 5–12. From the same samples compute the arithmetic
mean of calls 9–12 and the median of the ratios within matched groups.
Use the same calculation for Node, Bun AOT and all native variants.
Do not start more processes, change warmup, or trim slow calls.

## Verification

- `tests/issue-10903.test.ts` makes the ranking reverse within a process.
  It also distinguishes paired ratios from a ratio of medians.
- `benchmarks/typescript-check-emit/run.test.mjs` covers the exact windows,
  all twelve calls in the total, incomplete groups and wrong answers.
- Recomputed both windows from archived TypeScript 5.9.3 check-and-emit
  times on Darwin ARM64 on 2027-01-01. In 32 groups with Node 25.9.0,
  Bun 1.5.0 and fixed Wasm from fa140b988e28, the trained native variant
  with the isolated 493845330f60 change measured 0.876× V8 over calls
  5–12 and 0.813× over 9–12. Against Bun the ratios were 0.447× and
  0.459×. These figures describe the archived binaries only.
