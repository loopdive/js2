---
id: 10349
title: "Preserve Boolean results in JavaScript wrappers of scalar Wasm exports"
status: in-review
sprint: current
created: 2026-12-28
updated: 2026-12-29
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: runtime
goal: correctness
parent: 10339
related: [10336, 10342]
assignee: "ttraenkler/codex-async"
---

# Preserve Boolean results in JavaScript wrappers of scalar Wasm exports

## Problem

The declaration review found that `export function positive(n: number): boolean { return n > 0 }` returns the numbers `[0, 0, 1]` through `wrapCompiledExports` for `[-1, 0, 1]`. JavaScript expects `[false, false, true]`. On `ea111ca3a8317f`, `exportSignatures` was missing and the adapter manifest had no entry. The direct, arrow and aliased variants fail on both standalone and linear. Returning actual numbers zero and one must still work.

## Implementation Plan

- Follow scalar export types through `src/value-bridge-handles.ts` and `src/compiler/ir-program-presentation.ts` to the metadata consumed by `src/runtime.ts`. Keep raw Wasm behavior and the existing representation. Preserve the JavaScript type at the wrapper boundary without inspecting the returned number.
- Cover ordinary functions, inferred types, aliases and arrows. Compare each value and its type through the public compiler API on both backends. Exercise the generated loader, a true numeric result and an unchanged raw export. Reuse an existing signature test where possible.
- Keep this independent of the declaration printer and the record/view changes. Record the exact effect on the generated binary and the adapter manifest.
- Share the existing signature formatter between the prepared presentation and scalar wrappers. Keep the formatter next to `ExportSignature` in `src/ir/types.ts`, and select only the scalar calls that the bridge exposes as raw numbers. Carry that logical metadata through `src/ir-option/compile.ts` into the frozen adapter and its generated helper. Reuse the prepared Boolean presentation tests to cover both API paths.

## Result

The numeric bridge declares its inputs and outputs as numbers. The original Boolean slots now accompany its source texts as metadata. Exports that already pass through the value bridge retain that path. The compiler shares the frozen signatures between the API and the helper's manifest. A result-only conversion with matching arity forwards the existing arguments. Missing or extra arguments still follow the declared positions.

On standalone, linear and standalone with `hostBridge: "off"`, the Wasm bytes matched the original binaries exactly. Direct calls returned `[0, 0, 1]` throughout. The public wrapper and generated helper both changed from those numbers to `[false, false, true]`. Numeric zero and one, overloaded identity, mixed results and a possibly absent number kept their values and types.

For a single numeric argument and Boolean result, median local time per call was 138 ns on standalone and 79 ns on linear with the original argument mapping. Forwarding unchanged arguments brought that to 20 ns and 26 ns. Each measurement used 17 batches of 10,000 calls on a shared machine with varying load.

## Merge queue follow-up, December 29

[Shard 4](https://github.com/loopdive/js2/actions/runs/52320055708/job/161812530103)
reported five RegExp and five Symbol cases. [Shard 5](https://github.com/loopdive/js2/actions/runs/52320055708/job/161812530059)
reported the pair of array-like `includes` calls. Those tests call the JavaScript wrapper
in `tests/equivalence/standalone-helpers.ts`. Check their return values and types against
the same programs in Node using `assertEquivalent`. Keep the separate raw 0/1 assertions
in the Boolean presentation suite.

For static package linking, the last part supplies the adapter manifest. Apply its
Boolean signatures there and publish the linked binary with the intermediate
`programPart` cleared. Using the last part's binary alone would drop earlier parts.

On December 29, all 56 tests in the three affected files and the Boolean presentation
suite passed together. The incremental link test also passed for both standalone and
linear. These focused runs cover the eleven reported failures. The full equivalence
shards remain a merge queue check.

The later DOM update on main at `f05b0511206c` adds a direct page entry and a JS string
ABI. Preserve both when adding signatures. The bridged targets remain excluded from
the scalar metadata. The six-file comparison, now including all 28 direct DOM and
six JS string checks, passed all 90 tests on the integrated branch.
