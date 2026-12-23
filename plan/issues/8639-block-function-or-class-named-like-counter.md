---
id: 8639
title: "A class or function in a block with the name of the loop counter is read as the counter"
status: ready
sprint: Backlog
created: 2026-12-22
updated: 2026-12-22
priority: low
horizon: s
feasibility: medium
task_type: bugfix
area: ir
language_feature: loops
goal: correctness
related: [3760, 8416]
---

# A class or function in a block with the name of the loop counter is read as the counter

Measured on main bec22e0842 with `target: "standalone"`. "Ordinary" is `compile(...)`, "legacy" is the same with
`experimentalIR: false`, "Prepared" is `compilePreparedBenchmark(...)`.

## Problem

```js
let s = 0;
for (let i = 0; i < 3; i++) { { class i {} s += (i + 1) | 0; } }
return s;
```

JavaScript gives 0: inside the inner block `i` is the class, `i + 1` is a string, and `| 0` makes it 0. The ordinary and
the legacy path give 6, so they read the counter. The same with `function i() {}` instead of the class. With
`const i = 0.5` in the inner block both are right. Prepared refuses all three.

The place that decides whether a name means an int32 variable looks at variables only (#8416 made it look at the
declaration), so a class or a function that hides the counter goes unnoticed.

## Acceptance

- Both programs give 0 on the ordinary path, and a test holds them.
