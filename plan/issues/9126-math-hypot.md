---
id: 9126
title: "Prepared path: Math.hypot"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [8359, 8402]
---

# #9126 — Math.hypot

## Problem

`Math.hypot` is the one ES2015 `Math` function without an implementation on the Prepared path: a direct call is refused
("not in IR whitelist") and a call through its value aborts. Seven open files of `built-ins/Math/hypot` stop there.

## Implementation Plan

- `program/dynamic-math-hypot.ts` (new) holds the algorithm, a function of the realm like `Math.sumPrecise` (#8359): one
  body for a direct call, a call through the value, a spread and `apply`. It uses the shared argument visit
  (`callArguments`), list (`emptyArray`, `appendAt`) and loop (`indexLoop`).
- `shared/contracts/math-methods.ts` names it among the methods called as values, and `realmAnswersMathCall` sends its
  direct call there.
- The answer is implementation-approximated in the specification. The steps are V8's (scaled by the largest magnitude,
  Kahan's summation), so the results are Node's, bit for bit.

Acceptance criteria: the seven files pass and none is lost; results equal Node's; one body answers every form of call; no
new runtime helper, and no copy of one `src/ir/program` already has; `from-ast.ts` does not change.

## Result

The seven files pass; of 81 files about `Math` functions with several arguments none is lost. The 805 programs of
`scripts/prepared-byte-identity.mts` keep their bytes.
