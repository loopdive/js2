---
id: 8487
title: "Prepared IR path: an intermediate Number is packed into a dynamic value and unpacked by the next operator"
status: backlog
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: ir-full-coverage
sprint: Backlog
related: [7526, 8378, 8474]
---

# #8487 — packed intermediate Numbers

## Problem

An operator whose answer may be more than a Number (`+`; with a BigInt in the program also `-`, `*`, `&`, ...) answers a
dynamic value. Where the next operator reads it, the Number is packed (`__box_number`) and unpacked again.

```js
function f(a, b, n) { let r = 0; for (let i = 0; i < n; i++) r = r + b; return r; }
```

Measured 2026-12-22 on #8474's source, no BigInt in the program, CPU time of one iteration, best of 6: `r = r + b` 6.8 ns,
`r = r - (a + b)` 2.9 ns, `r = r - b` 1.2 ns. The loop body of the first is two unpackings, an `f64.add` and a packing. The
packing as the cause of the difference is an inference from that code and the loop's dependency on it, not a measurement.

## Direction

Not planned yet. Candidates: keep an accumulator that only Numbers have reached unpacked, with one exit to the dynamic
form; or prove that only Numbers reach an operand (a function's parameters from its call sites). First measure how much
of the time the packing takes, and how many operator sites of ordinary programs either would decide.
