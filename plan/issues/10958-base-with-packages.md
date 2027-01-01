---
id: 10958
title: "The speed guard cannot build a base commit whose compiler imports from packages/"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: critical
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ci
goal: ci-hardening
related: [9322, 10787, 10820]
---

# The speed guard cannot build a base commit whose compiler imports from packages/

## Problem

PR 10664 (#10820) moves the C and Rust front ends to `packages/`. `src/compiler/python-kernels.ts` imports them from
there. The speed guard unpacks only `src/` of the base commit, so once the base contains PR 10664, esbuild stops with
`Could not resolve "../../packages/frontend-c/src/code.js"`.

Seen in merge-queue run 53127413787 (2027-01-01 10:45Z, PR 10639, parked with `hold`). The runs of PRs 10683 and 10685
failed in the same lane. PR 10664 itself passes, since its own base has no such import. Every later queue entry that runs the lane
would fail.

## Implementation Plan

- `benchmarks/speed-guard/compilers.mjs`: unpack `packages/` beside `src/`. The compile time report uses the same function.
- Test: bundle the compilers with `HEAD` as the base. It fails as soon as the compiler imports from a folder that is
  not unpacked.

## Result

Measured on 2027-01-01 with the base 3f74c31ce (a queue commit with PR 10664): the old script stops with the four errors
of the run, the new one builds both compilers in 2.3 s. With main 91ba0134e as the base both work.

## Acceptance criteria

- Both compilers are built with a base before and after PR 10664.
- Quality: no second way to unpack the base.
