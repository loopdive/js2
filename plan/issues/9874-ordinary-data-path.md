---
id: 9874
title: "Reduce the cost of defining ordinary data properties in npm workloads"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: ir
language_feature: object
goal: performance
---

# Reduce the cost of defining ordinary data properties in npm workloads

Profiles of React DOM, React, Hono and Redux show time in the ordinary
data descriptor body. Establish the dynamic call counts on current main
and identify the actual callers before choosing a change.

## Implementation Plan

Trace the shared runtime definition and insertion code, including
src/runtime/wasmgc/values/ordinary-object-descriptor-data.ts, on both
Prepared backends. Prefer removing work by construction when keys and
the receiver are known. Share the existing insertion and descriptor
semantics. Check equivalent outputs, mutations and negative controls,
compare warm package operations against native JS and direct Wasm, and
report compilation, startup and size separately.

## Selection after tracing

On 276125764b5d3 the six data definitions and one accessor per React DOM
createPortal come from a nested function's arguments object. The portal
itself already has a precomputed table. A local trial using the indexed
invocation frame reduced 236 ns to 87 ns on WasmGC. The direct compiler
failed Wasm validation for swap on React and React DOM.

Prove presence of literal indices in the existing argumentsUsePlan
walk in src/ir/analysis/ast-scope.ts. Only a true length comparison
dominating each read can exclude inherited properties of absent indices.
Use src/ir/functions/arguments-object.ts to share the existing frame and
extras capture with strict nested declarations. Keep the existing scope
and escape decisions, writes, lexical captures, rebinding, mapped
arguments and suspending bodies on their existing paths. Avoid a second
AST walk or a second layout for the object. Share the existing receiver
check for calls and tags. Check omissions, explicit undefined, nested
calls, getter effects and escaping identity, and inspect the generated
calls in a positive and a negative case.

## Measurements

On Node 25.9.0, use the unmodified React DOM 19.2.6 development entry.
Create one container with nodeType 1 per batch. For each iteration pass
a dynamic seven-character string to createPortal with that container and
a null key. Sum the length of the returned children, checking the container
identity and null key. This measures portal creation only. It does not
mount, render or patch a DOM tree.

Each of six fresh processes per Prepared O4 backend ran native JS, two
copies of 276125764b5d3 and the candidate. Rotate and reverse order,
discard 12 batches, then measure 32 batches of 32,768 operations. Each
function agreed with JS on 45 input combinations and every measured
checksum. The paired column gives the median ratio to the average of
the two controls in each batch. Durations are medians, in ns per operation.

| Backend | Main | Main copy | Candidate | Candidate/main paired | Native V8 |
| --- | ---: | ---: | ---: | ---: | ---: |
| WasmGC | 282.27 | 282.98 | 104.86 | 0.365 | 16.45 |
| Linear | 286.89 | 287.37 | 93.26 | 0.326 | 16.54 |

All six process medians improved on both backends. On separately instrumented
copies of the modules, 1,000 operations on either backend reduce data
definitions from 6,001 to one, accessor definitions from 1,000 to zero
and own-property searches from 8,001 to one. The one remaining operation
is the container. Both binaries have no imports.

| Backend | Bytes | Compile s | O4 s | Wasm module ms | Instance ms | Explicit init ms | First portal ms | Empty batch µs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| WasmGC main | 1,005,868 | 24.71 | 3.11 | 3.29 | 3.89 | 0.001 | 1.77 | 2.21 |
| WasmGC candidate | 1,004,810 | 32.33 | 3.97 | 3.47 | 3.67 | 0.001 | 1.59 | 4.02 |
| Linear main | 4,785,090 | 26.73 | 4.27 | 3.40 | 35.44 | 0.001 | 0.85 | 2.48 |
| Linear candidate | 4,779,805 | 33.51 | 5.49 | 4.91 | 36.28 | 0.001 | 0.82 | 4.83 |

Compile and O4 times are single builds under differing concurrent load.
Module and instance times use the first copy of main loaded in each
process. Instance construction includes the import check. Explicit init
times cover the optional module init call. Native package loading took
3.81 and 3.64 ms, harness construction 0.028 and 0.030 ms, first call
0.085 and 0.077 ms and empty batch 0.58 and 0.54 µs respectively.
The old direct backend emitted an invalid store to an immutable field
in swap for both packages. There is no direct timing.

A separate createElement control with isValidElement and prop checks
gave paired ratios of 0.960 and 0.984 over six processes per backend,
with large variation including slower processes. No speed claim for
that control. Redux and Hono produced byte-identical O4 modules on
both backends in the initial comparison.

## Verification

Node agreement on both targets and the emitted call checks pass.
The computed-key suite expects a refusal for an arrow reading rebound
arguments. Both 276125764b5d3 and the candidate return an empty refusal
list. The focused run therefore passed 38 of 39 tests. The standalone
test262 arguments selection produced identical verdicts for all 267
files, including one expected parse error and one worker heap failure
on Function/prototype/arguments/prop-desc.js at the default 512 MB.
The other 265 files reached the test with verified Prepared execution.
No binary length changed in this selection. The new tests exercise the
optimized case.
