---
id: 8638
title: "Prepared: `for (k in 5)` and `.constructor` of a computed number throw"
status: ready
sprint: Backlog
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
task_type: bugfix
area: ir
language_feature: for-in
goal: correctness
related: [7354, 7350]
---

# Prepared: `for (k in 5)` and `.constructor` of a computed number throw

Measured on main bec22e0842 with `target: "standalone"`. "Ordinary" is `compile(...)`, "legacy" is the same with
`experimentalIR: false`, "Prepared" is `compilePreparedBenchmark(...)`.

## Problem

| Program | JavaScript | Prepared | Ordinary, legacy |
| --- | --- | --- | --- |
| `for (const k in 5) r++;` | no iteration | **throws** | right with `5 as any` |
| `for (const k in true) r++;` | no iteration | **throws** | right with `true as any` |
| `for (const k in null) r++;`, and `undefined` | no iteration | right | right with `null as any` |
| `const n = [1].length; n.constructor === Number` | true | **throws** | **false** |
| `const n = 5; n.constructor === Number` | true | refuses the program | **false** |

TypeScript rejects `for…in` over a number, so the ordinary path needs the cast. Where type errors are let through and the
cast is missing, `for (const k in a.length) r++` runs 6 times, probably once for every member of TypeScript's `Number` type.

A number or a boolean has no own names to visit, and its other properties come from `Number.prototype` or
`Boolean.prototype`. Prepared must not throw at run time for a program it accepted: a refusal would be the right answer
while the feature is missing.

## Acceptance

- `for…in` over a number, a boolean, `null` and `undefined` runs no iteration on any path.
- `.constructor` of a number either gives `Number` or the program is refused when it is compiled.
