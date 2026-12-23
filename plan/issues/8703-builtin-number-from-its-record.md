---
id: 8703
title: "The number of a built-in function comes from its record, not from a type index"
status: in-progress
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
feasibility: easy
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
parent: 8374
related: [8374, 8635, 8584]
---

# The number of a built-in function comes from its record

Found by the measurement of issue 8635 (2026-12-23): two bodies of the native realm differed between the Temporal library
alone and the library with a test, in 3 of 21 test files. The only differences were 305 constants, each moved by one.

## Problem

Every built-in function object stores a number, and the realm compares it when it asks which built-in a value is.
`reserveNativeClosureResources` took the index of the metadata type for it. That index depends on how many types the
program reserved before, so one closure type more changes the number of every built-in.

## Implementation Plan

- `src/backend/wasmgc/resources/native-closures.ts`: the number is the record's place among the metadata records of its
  reservation, given in one place. It moves from `metadata` to a field `ordinal` of the binding, because `metadata` repeats
  what was requested and the number is not requested.
- Three checks compare `metadata` with the request and derived the number from the type index a second time
  (`native-builtin-functions.ts`, `native-object-realm.ts`, `native-promises.ts`). Each loses that line.
- Readers on this path, both compare the number in a value with the number of a record:
  `buildBuiltinFunctionMatchDefinition` (`builtin-function-bodies.ts`) and `buildMixedObjectClassify`
  (`mixed-object-access-bodies.ts`). Both also compare the realm and the function object itself, so a number that a
  record of another reservation has too cannot give a wrong match.
- The ordinary pipeline numbers its built-ins in `src/codegen/builtin-fn-meta.ts` and does not use this function.

Acceptance: a test shows that the numbers do not depend on the types reserved before. Verdicts of a sample stay the same.
Quality: no new function and no new branch; the number is computed in one place instead of four.
