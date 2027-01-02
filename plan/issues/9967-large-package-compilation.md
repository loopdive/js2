---
id: 9967
title: "Reuse built-in call choices and avoid outer-scope scans when lowering large JavaScript bundles"
status: in-progress
sprint: Backlog
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
reasoning_effort: high
feasibility: medium
task_type: performance
area: ir
goal: npm-library-support
related: [3994, 8538, 9296, 9596, 9970]
---

## Problem

The catalog reports a 45-minute timeout for the complete 9,112,572-byte `lib/typescript.js`
of TypeScript 5.9.3. The compiler stages in #9296 cover parts of that file. Reproduce the
package check from the repository root with Node 25.9.0.

```sh
node tests/dogfood/npm-compat-catalog-harness.mjs --package typescript --json
```

The catalog invokes `tests/helpers/compile-project-probe.ts` with a 12,288 MiB old-space
limit, 4,000 KiB stack and the standalone IR options. A pass requires successful emission
and engine validation. This probe does not run the module.

## Implementation Plan

- `closure-captures.ts` finds the synthetic binding objects using `bindingObjectName`.
  Each `with` body adds its own binding at the next depth, and a closure carries those
  bindings in order. This removes a walk over the entire scope per nested function.
- `source-dynamic-contracts.ts` gives the source bodies a lazy `sourceBuiltinCalls`
  query. The realm families, names and catch policy have already been collected.
  `dynamic-builtin-call.ts` builds the ordered method tests and non-constructor list
  once. A site still emits its own tests using its builder, operands and refusal site.
  Derived helpers and the property reader with a different catch policy use their own
  choices. No result is kept across compiles or retries.
- Keep the graph, resource limits and validation gates unchanged. Compare emitted
  bytes and locations against the parent and check replacements, detached built-ins
  and nested `with` bodies.

## Measurements

On `eb07acfabd11e`, 7,232 of the 38,402 CPU samples in nine windows of a 160-second
probe belong to `global-names-by-key.ts`. This cost recurred during linking, source
analysis and dynamic contract preparation. The windows cover the beginning of a
compile only. #9970 addresses that scan independently.

In the follow-up profile with the #9970 global-name change, `heldBuiltinRungs` took
34%, 22% and 20% of inclusive samples in consecutive windows of dynamic value
legalization. The scope-name predicate alone took 2–3% in earlier closure lowering
windows. These figures describe the intervals sampled, not total compile time.

## Controls

Compared with `eb07acfabd11e` using the Prepared standalone WasmGC script lane,
Node 25.9.0, source maps on and optimization off. A local counter at the start of
method table construction counts actual builds including helpers.

| Case | Wasm bytes | Table builds before | Table builds after |
| --- | ---: | ---: | ---: |
| Two nested `with` records and two closures | 50,635 | 13 | 9 |
| Array methods, detached builtin and invalid construction | 72,067 | 19 | 14 |
| Same method on an object, string and array | 77,637 | 16 | 13 |
| IIFE containing 60 functions calling string methods | 93,403 | 188 | 6 |

The four modules validated, with matching SHA-256 digests of the binaries and maps
on each side. Invalid syntax gave the same diagnostics, files and positions. The
new scope regression detected two scans on the parent. Both #9967 files passed
(three tests), as did all three #8135 tests and two method cases each from #8455
and #9600.
