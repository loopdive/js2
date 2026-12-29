---
id: 10455
title: Reuse checked dense elements across truth tests
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: medium
feasibility: medium
task_type: performance
area: compiler
goal: performance
---

## Problem

A loop that tests an element before handing it to a function pays for
two indexed reads. Removing the second Get unconditionally changes the
behaviour of getters and proxies.

## Implementation Plan

Match adjacent reads across a truth test in src/ir/program using the
loop and slot facts already supplied to dynamic-member-runs.ts. Share
only a successful dense element probe. Keep the original order of both
fallbacks. In one-step-access-bodies.ts check the exact index against
the populated prefix. Reuse the read probe builder in dynamic-read-probes.ts
and remove the duplicate branch in dynamic-own-data-groups.ts.

Require one small recognizer separate from the generic member dispatch,
no new runtime helpers or budget grants, structural evidence and parity
on both backends including observable misses and intervening effects.
Measure native builds before and after against Node and Bun AOT.

## Verification

IR_VERIFY_ALLOC=1 passed all 77 tests for #10455, #10308, #10313,
#9074 and #8060. For every matched specialization in the new test,
both conditional reads use the same null check. Forced misses remove
the probe. TS7, Biome, function and file budgets and the architecture
inventory passed. The repository-wide migration remains incomplete.
