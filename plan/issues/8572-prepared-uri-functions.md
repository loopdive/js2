---
id: 8572
title: "Prepared path: encodeURI, encodeURIComponent, decodeURI and decodeURIComponent, called and as values"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir, runtime
goal: ir-full-coverage
depends_on: [8400]
related: [2500, 3401, 7697, 8213, 8266, 8307, 8400]
# 2026-12-22: src/backend/wasmgc/resources/native-source-objects.ts: the four contract rows, their one row maker and
# its imports, in the table every realm contract row lives in. src/runtime/contracts/native-realm-catalog.ts: the four
# catalog rows (one map), their global object properties and their selectors; the catalog is one table by design.
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8572 — Prepared path: the four URI functions

`test/built-ins/{encodeURI,encodeURIComponent,decodeURI,decodeURIComponent}` holds 173 files. None passes on the
Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, standalone; full run of main `e5731fa4c2`, 2026-12-22).

| files | first refusal |
| ---: | --- |
| 132 | `direct call to "X" has no exact AST-site plan` |
| 28 | `identifier "X" is not in scope` (the function read as a value) |
| 4 | `unknown class "X"` (`new encodeURI()`) |
| 8 | run-time abort `unmodelled:%GlobalObject%` (`prop-desc.js`, `A5.5`: the property of the global object) |
| 1 | the direct call inside a closure |

The ordinary pipeline has a native codec (#2500, #3401) in `src/codegen/uri-encoding-native.ts`, bound to its own
context. #8400 moved the sibling pair `escape` / `unescape` into the shared runtime and gave the realm's functions of
a string one plan, one contract table and one lowering arm; this change adds the four names to it and, new, holds them
as function objects.

## Implementation Plan

One algorithm, one name list, one contract table. Nothing here asks for a single URI function by name outside them.

| layer | module | change |
| --- | --- | --- |
| runtime frame | new `src/runtime/wasmgc/values/string-scan.ts` | the code unit scan and the code unit set test of `escape-bodies.ts`, moved out so both pairs use them |
| runtime body | new `src/runtime/wasmgc/values/uri-bodies.ts` | Encode (§19.2.6.5) and Decode (§19.2.6.6), one body each: the reserved set is an operand (`keepsReserved`), the URIError a binding (`malformed`) |
| legacy native | `src/codegen/uri-encoding-native.ts` | registration only (`__uri_encode`, `__uri_decode`, same signatures); its two hand-written bodies are gone |
| names | `src/shared/contracts/realm-string-functions.ts` | `HELD_STRING_FUNCTION_NAMES`: the functions of a string the realm also holds as values |
| contracts | `manifest.ts`, `ordinary-object-callables.ts`, new `src/ir/program/realm-string-function-contracts.ts` | four contracts `(externref) -> externref`; the name to contract table leaves `realm-static-call.ts`, because the call through a value needs it too |
| backend | `native-source-objects.ts`, new `native-realm-error-throw.ts` | one row maker for the four; `realmRangeError` becomes `realmErrorThrow(name)`, which also replaces the JSON parser's own copy |
| catalog | `native-realm-catalog.ts` | four callable rows (length 1), their properties on the global object, their selectors at the end of the list |
| source walk | `source-plain-objects.ts` | the family `globalFunction`: held where the program reads one as a value, or holds the global object and spells a name |
| realm | `native-realm-requirements.ts` | the family with its contracts; it throws `%URIError%`, as the Array family throws `%RangeError%` |
| calls | `dynamic-prototype-methods.ts`, `builtin-method-algorithms.ts` | one rung per name, one algorithm: ToString of the first argument, then the contract |

A later function of a string becomes a value by moving its name into `HELD_STRING_FUNCTION_NAMES` (`escape` and
`unescape` are next). `parseInt`, `parseFloat`, `isNaN`, `isFinite` and `eval` as values are #8213's (PR 8298).

### Acceptance

1. Correctness: the 173 files before and after; no test that passes today is lost in the neighbour directories; a
   program that names no URI function keeps its bytes.
2. Run time: the files that decode every four-octet sequence stay far below the runner's limit.
3. Quality: no second implementation of the codec, of the scan or of the realm error throw is left; no URI name is
   spelled in the IR outside the contract table; no function of the change exceeds the function budget.
