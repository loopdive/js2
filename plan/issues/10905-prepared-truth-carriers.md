---
id: 10905
title: Return truth directly for Prepared undefined and ordinary objects
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: easy
task_type: optimization
area: ir
goal: npm-library-support
related: [7354, 9722, 10702, 10854]
---

## Problem

The archived TypeScript 5.9.3 check and emit on fa140b988e28 (Truth589)
counted 2,021,773 general truth tests per warm invocation, including
417,778 undefined and 410,789 ordinary objects. The helper loads the tag
of the immutable undefined singleton and tests ordinary objects against
the remaining primitive types.

## Change

Pass Prepared's existing singleton fact and the physical ordinary object
type to the Boolean-first helper. Constant arms need neither a cast nor a
payload read. Preserve the tag read for a general AnyValue. When the realm
supports HTMLDDA, keep the identity test even for ordinary objects.
String and numeric misses can pay for one additional type test.

## Verification

- `tests/issue-10905.test.ts` checks the constant arms, general tag access
  and HTMLDDA with function index zero.
- On 913ed6c94efa, 2027-01-01, the mixed probe kept 80,017 truth calls
  on both Wasm targets with the same results. Linear grew by 8 bytes,
  WasmGC shrank by 5 and native arm64 text shrank by 84. Both Octane
  smoke programs and Acorn self-parse retained their checks.
- In a separate experiment on the archived LLVM input, extracting the
  same helper in control and variants and training each independently
  yielded a paired median 2.53% lower warm checker time for the two
  early returns combined (13 of 16 groups). This estimates the value of
  the two decisions under load. It does not time the current compiler.
