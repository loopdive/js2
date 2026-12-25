---
id: 8572
title: "Prepared path: encodeURI, encodeURIComponent, decodeURI and decodeURIComponent, called and as values"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-23
completed: 2026-12-23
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
# catalog rows (one map) and their selectors; the catalog is one table by design.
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
| catalog | `native-realm-catalog.ts` | four callable rows (length 1), their selectors after the second `%Object%` |
| source walk | `source-plain-objects.ts` | the family `globalFunction`: held where the program reads one other than to call it |
| realm | `native-realm-requirements.ts` | the family with its contracts; it throws `%URIError%`, as the Array family throws `%RangeError%` |
| calls | `dynamic-prototype-methods.ts`, `builtin-method-algorithms.ts` | one rung per name, one algorithm: ToString of the first argument, then the contract |

A later function of a string becomes a value by adding its name to `REALM_STRING_FUNCTION_NAMES` (#8928, which also made
values of `parseInt` and `parseFloat`). `isNaN`, `isFinite` and `eval` as values are #8213's (PR 8298).

### Acceptance

1. Correctness: the 173 files before and after; no test that passes today is lost in the neighbour directories; a
   program that names no URI function keeps its size and code (a selector constant may move).
2. Run time: the files that decode every four-octet sequence stay far below the runner's limit.
3. Quality: no second implementation of the codec, of the scan or of the realm error throw is left; no URI name is
   spelled in the IR outside the contract table; no function of the change exceeds the function budget.

## Result (2026-12-22, branch `claude/ir-uri-functions`)

Measured with #8400 (PR 8445, on main since `ce774dd13b`) and main `0c28e608c4` merged. Runs are local
(`scripts/ir-census/prepared-census.mts --harness real`, standalone).

| tree | files passing of 173 | how known |
| --- | ---: | --- |
| main `e5731fa4c2` | 0 | full IR run of 2026-12-22 |
| this branch | 103 | the review ran all 173 on `381520fcc3`: 107 pass, 66 stop in the harness function `decimalToPercentHexString` (`hex[n & 0xf]` on a string). The global object's properties left after it, which takes the 4 files below |
| `381520fcc3` with #8266 (PR 8358), which gives string receivers their element read | 173 | all 173 run; without the 4 files, 169 |

- **Waiting for #8679:** the 4 files `test/built-ins/{encodeURI,encodeURIComponent,decodeURI,decodeURIComponent}/prop-desc.js`,
  which read the property's descriptor from the global object. The four `A5.5` files (`propertyIsEnumerable`, for-in) pass.
  `globalThis.encodeURI` stays the named abort, as `globalThis.parseInt`, for a read, a write, a delete and a define:
  a bare name reads the intrinsic, so with the property modelled `globalThis.encodeURI = f; encodeURI(v)` answered
  wrongly (found by the review of PR 8563). #8679 makes a bare name follow the property.

- **Run time.** `decodeURI/S15.1.3.1_A2.5_T1.js` decodes about a million four-octet sequences: 0.3 s CPU for the run.
  The slowest of the seven loop files measured takes 0.5 s CPU (2 s wall clock at load 75).
- **Bytes.** Of 21 programs that name no URI function, 14 are byte-identical to main and 7 differ in one selector
  constant (by 4), at equal size (measured in the review of `381520fcc3`).
- **Test corrected.** `tests/issue-7354-t2-typeof-standard-globals.test.ts` pinned the refusal of `typeof` for names
  the realm holds by now (`Math`, `JSON`, `globalThis` already failed on main) and now checks node's answer.
- `tests/issue-2500-uri-encoding.test.ts`: the standalone rows pass on the shared bodies. Its "host mode" row expects
  imports of the target that left main with #8057 and fails there too.

Limits: `encodeURI` of a string of 67 million characters traps, as in the ordinary pipeline (its buffer is nine times
the input). A program that binds one of the names anywhere (`var encodeURI` in a function) loses the plan of the direct
calls of the global, as for `parseInt`; the refusal names the call.
