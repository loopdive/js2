---
id: 8932
title: "runtime: exported functions of a standalone module take and return strings, arrays and objects"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: runtime
goal: npm-library-support
related: [8916, 8919, 7419]
loc-budget-allow:
  # 2026-12-24: the three compile entries append the bridge's text; the logic is in src/value-bridge-*.ts.
  - src/compiler.ts
  # 2026-12-24: one element arm next to its siblings; the record itself is built in record-from-host-object.ts.
  - src/codegen/type-coercion.ts
  # 2026-12-24: an import and one early return each, and the option's documentation.
  - src/codegen/declarations.ts
  - src/codegen/object-runtime.ts
  - src/index.ts
  # 2026-12-24: the compiler host that hands the entry file's text to TypeScript.
  - src/checker/index.ts
  # 2026-12-24: one documented field, the set of declared record names.
  - src/codegen/context/types.ts
func-budget-allow:
  # 2026-12-24: the initializer of that field.
  - src/codegen/context/create-context.ts::createCodegenContext
---

# #8932 — strings, arrays and objects through standalone exports

With the default target of `@loopdive/js2` 0.71.0, `up({ x: 4, name: "bo" })`
returned `{ name: "BO", x: 5 }`. On main at `93444e9a13` a string argument
throws a `TypeError` and a returned string, array or object is an opaque handle:
the default is now `standalone`, and the JS host mode that carried these values
has left main. Project-lead decision of 2026-12-24: 0.72.0 waits for this.

## Implementation Plan

The module keeps importing nothing. JavaScript copies a value through extra
exports that carry one number per call.

- `src/value-bridge-exports.ts` decides from the checker which exports of the
  entry file JavaScript cannot call as they are.
- `src/value-bridge-prelude.ts` writes one wrapper per such export, and
  `src/value-bridge-helpers.ts` the readers and builders they need, as source text
  that is appended to the entry file. They compile like user code, so there is no second marshalling
  implementation in codegen. When only strings, numbers and booleans cross and
  no source contains `throw`, the wrappers have typed parameters and the object
  runtime stays out.
- `src/runtime/value-bridge.ts` drives them from `wrapExports`.
  `src/shared/contracts/value-bridge-abi.ts` holds the names both sides use. It has no
  path to the compiler (#8919).
- `compileSource`, `compileMultiSource` and `compileFilesSource` append the text.
  Declarations, signatures and WIT leave the extra exports out.
- Only for `standalone` with `hostBridge: "auto"`, and not for a module whose
  exports Wasm consumes. Modules whose exports carry only numbers and booleans
  keep their bytes.

What the compiled code needed in shared modules, all of it wrong in plain
programs too:

- An untyped value read through a declared interface becomes that record, also
  for arrays of records, recursive types, optional numbers, unions and BigInt
  fields (`record-from-host-object.ts`, `type-coercion.ts`). This covers
  #8916. The old path is frozen for new semantics; this is the boundary
  conversion of the shipped pipeline, and the anonymous-record case existed.
- An untyped read of an array with mixed elements returned the internal box
  (`object-runtime.ts`).
- Binaryen prints a signaling NaN as a quiet one. A module that had to be printed
  and assembled again after `-O2` or `-O3` (#7168) read an optional number that is
  missing as NaN (`optimize-try-table-shape.ts`).
- `{ done: 0, value }` anywhere in a module could make it invalid: the iterator
  helper used a getter of the wrong type (`iterator-native.ts`). The check that
  one arm had now covers all of them, which removes a flag.

- An object typed with an `interface` or type alias had no own keys once it was
  behind `any`: `Object.keys`, `for…in` and spread saw none
  (`user-declared-structs.ts`). An optional property that is left out is not a
  key (`struct-optional-widen.ts`).
- An untyped parameter that receives a value declared `any` in JSDoc is no longer
  taken for a number because the body adds it: `add("a", "b")` was `NaN`. The
  question "does the body use it as a number" moved out of codegen to
  `checker/numeric-parameter-use.ts`. The bridge asks it too, so that exported
  JavaScript number functions keep their f64 parameters, as do those a `.d.ts` types (`fib(32)`: 11 ms, 14 ms
  before the bridge, 180 ms without this).
- An untyped JavaScript function whose body adds its parameters (`(a, b) => a + b`) takes `any` now, so a raw
  `instance.exports.add(1.5, 1e10)` returned an opaque object. The module also exports its number form under the public
  name (`plainNumbers`, `publishPlainNumberExports`), which is what such an export was before.
- `export const f = () => …` was no export of the module at all; the bridge gives it one.
- The generated `.imports.js` imports `@loopdive/js2/runtime`. It named the proxy package `js2wasm`, which a project
  with only `@loopdive/js2` does not have.

Acceptance: the table of calls in `tests/issue-8932-value-bridge.test.ts` gives
what Node gives, for TypeScript, JavaScript, several files and `-O3`;
modules of number-only function declarations are byte-identical to `hostBridge: "off"`.

Code quality: one driver, one table of helper names, no per-type code in
codegen.

## Result

Measured 2026-12-24 on this branch:

| Module | `hostBridge: "off"` | With the bridge |
| --- | ---: | ---: |
| `hi(s: string)` returning a string, `-O3` | 667 B | 1,044 B |
| string, `number[]`, `Uint8Array` and async exports, `-O3` | 73,418 B | 100,952 B |
| `add(a: number, b: number)` | 11,433 B | 11,433 B |

A call with a five-letter string takes about 2 µs, a string of a million
characters 0.4 s, an array of 100,000 numbers 15 to 25 ms.

Limits:

- A class instance comes back as a plain object with its fields.
- Functions and symbols cannot cross. An export with a function in its signature
  stays as it was: it takes and returns the module's own closures.
- A BigInt keeps 64 bits where the program declares it `bigint`.
- A module that only exchanges numbers and booleans returns booleans as `0`
  and `1`, as 0.71.0 does.
- A default export without a name (`export default (s) => …`) and an export with a
  string name (`export { f as "a name" }`) have no wrapper.
- A typed array inside an object or array arrives as an array of numbers.
- An untyped object read as a declared type is a copy: writing to the copy does
  not change the original. Before, the read trapped.
- `sourcesContent` of a source map contains the appended text after the program's.
- An optional boolean parameter that is returned in a union with a string
  loses its type inside the module.
- Arrays and objects need the object runtime, about 75 KB at `-O3`. Typed
  builders per static type would avoid it.

## Gates that count a program's functions

The IR-only readiness gate, the standalone IR cutover corpus and the stack-balance ratchet count the functions and fixups
of example programs. `tests/issue-3520-closure-host-bridge-abi.test.ts` counts export names, and `tests/issue-3565.test.ts`
needs its function to be claimed by the IR. The bridge's helpers are not the program's, so these five compile with
`hostBridge: "off"`, which keeps their expectations as they were.

With the bridge on, the helpers compile on the direct route, and so does a function that a bridged export reaches: in
`async.ts` the readiness gate counted 19 helpers and the file's 5 own units outside the IR. Results do not change (the
equivalence suite passed with the bridge on). A program without a bridged export is not affected, and `hostBridge: "off"`
restores the old route.
