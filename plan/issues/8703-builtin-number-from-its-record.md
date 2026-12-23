---
id: 8703
title: "The number of a built-in function comes from its record, not from a type index"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
related: [8584]
---

# The number of a built-in function comes from its record

Found by the measurement of the Temporal library as an image (issue 8635, 2026-12-23): two bodies of the native realm differed between the Temporal library
alone and the library with a test, in 3 of 21 test files. The only differences were 305 constants, each moved by one.

## Problem

Every built-in function object stores a number, and the realm compares it when it asks which built-in a value is.
`reserveNativeClosureResources` took the index of the metadata type for it. That index depends on how many types the
program reserved before, so one closure type more changes the number of every built-in.

## Implementation Plan

- `src/backend/wasmgc/resources/native-closures.ts`: the number is the record's place among the metadata records of its
  reservation. It moves from `metadata` to a field `metadataOrdinal` of the binding, because `metadata` repeats what was
  requested and the number is not requested.
- Three checks compared `metadata` with the request and derived the number from the type index a second time
  (`native-builtin-functions.ts`, `native-object-realm.ts`, `native-promises.ts`). Each loses that line.
- The settle functions of a Promise store the number too (`buildPromiseSettleClosureValue`). `native-promises.ts` passes the
  ordinal now. The operand was called `capMetaTypeIdx` and is used for nothing else, so it is `capMetadataId`. The ordinary
  pipeline passes the same value as before.
- Readers on this path, both compare the number in a value with the number of a record:
  `buildBuiltinFunctionMatchDefinition` (`builtin-function-bodies.ts`) and `buildMixedObjectClassify`
  (`mixed-object-access-bodies.ts`). Both also compare the realm and the function object itself, so a number that a
  record of another reservation has too cannot give a wrong match.
- The ordinary pipeline numbers its built-ins in `src/codegen/builtin-fn-meta.ts` and does not use this function.

Acceptance: a test shows that the numbers do not depend on the types reserved before. Verdicts of a sample stay the same.
Ordinary output keeps its bytes. Quality: no new function and no new branch; one place gives the number.

## Result

2026-12-23, dc5fa76363 compared with main c8eb8bc8eb:

- Prepared path, 57 test262 files (every 60th of nine directories): the same verdicts. 52 modules differ, together 1,818 bytes
  smaller, because a small number needs fewer bytes than a type index.
- Ordinary pipeline, standalone, 40 files (every 90th): the same bytes.
- `tests/issue-3518-native-builtin-functions.test.ts` checks the numbers with and without other types before them. It fails
  with the old code.

Not covered: `fillNativePromiseResources` has no caller in `src` yet, and no test reads the number it stores.
