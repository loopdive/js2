---
id: 8132
title: "Prepared IR path: a function whose result is a Generator<…> has no Prepared result contract (program-wide refusal)"
status: backlog
assignee: ttraenkler/claude
created: 2026-12-18
updated: 2026-12-18
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: generators
goal: ir-full-coverage
sprint: backlog
related: [8128]
---

# #8132 — Generator results of ordinary functions on the Prepared path

## Problem

Filed from the #8128 review; the refusal is already on main (`da995e6f7`), not introduced by #8128. A function whose
inferred result is a `Generator<…>` (for example a non-generator function that returns a generator object it calls)
reaches `propagatedResult` in `src/ir/source-dynamic-contracts.ts`, which throws `type-resolution-unsupported`:
`function f returns Generator<…>, which has no Prepared result contract`. The throw is at build time, so the whole
program fails to compile instead of one unit being refused.

## Direction

Give a generator-object result the dynamic carrier contract the generator call itself already uses, or, until then,
refuse the one function at select so the rest of the program still compiles. Measure the affected test262 rows on
current main first.
