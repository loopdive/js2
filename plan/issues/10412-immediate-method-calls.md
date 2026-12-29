---
id: 10412
title: "Reuse evaluated parameters for a method call in an immediate arrow"
status: done
completed: 2026-12-28
sprint: current
assignee: ttraenkler/codex
created: 2026-12-28
updated: 2026-12-28
priority: high
reasoning_effort: medium
feasibility: medium
task_type: performance
area: compiler
goal: performance
related: [10322]
---

## Problem

The dynamic drivers for content-type 3.1.1 and entities 9.0.0 call an
arrow of the form `((p, s) => p.method(s).field)(api, input)`. Both
unoptimized Wasm loops on 4de534f0f create a closure, initialize its
function object and dispatch the two-argument wrapper before the actual
one-argument method. The method receiver and its arguments are already
available in the caller.

On 28 December 2026 the stock standalone-dynamic report with Node 25.9.0
and Prepared WasmGC O4 measured 1,108 ns for content-type and 615 ns for
entities. Native JS measured 213 ns and 112 ns respectively. These
unpaired runs identify workloads. Use a paired comparison for the effect.

## Implementation Plan

- Extend the existing proof in `src/ir/functions/immediate-member-reads.ts`
  to cover one named method on a parameter. Only plain parameter
  references may supply the method arguments. Keep existing named and
  computed reads of the result. Prove the whole shape before evaluation.
- Evaluate every outer argument once in order, even unused arguments.
  Get the live method once and dispatch it on the original receiver.
  Reuse the existing Prepared call and property emitters. Unsupported
  forms and forced misses retain ordinary lowering.
- Keep one member walker and one parameter lookup rule. Keep the
  dispatcher, drivers, other branches' key selection and package inputs
  untouched. Share the existing priority for prototype and borrowed
  method candidates with ordinary calls in `function-object-lowering.ts`.
  Avoid another copy of the namespace or getter logic.
- Test WasmGC and Linear against Node for getters, proxies, argument
  order, exceptions, mutations, live bindings, the temporal dead zone and
  forced misses. Verify wrapper removal in emitted IR. Compare the same
  O4 benchmarks in both orders with identical post-compile inputs and
  checksum checks. Report warm execution and module bytes separately.

## Results

The callee is the first step of the existing member walk. Keep the
arguments as indices into the evaluated outer arguments and reuse the
same parameter lookup for a root, a key or a forwarded argument.
After the live read, pass the saved receiver and the selected arguments
to `callFunctionObject`. A later argument can replace the method.
An exception evaluating that argument must still prevent the getter.

Preserve a specialized call if the receiver already has a sealed member
plan. The first experiment treated `((p,x)=>p.join(x))([1,2],"-")` as a
property read. A proven array's dot reader handles length, so this tried
to call the number 2. Declining that shape before evaluating arguments
lets the existing array call lowering handle it. The same guard preserves
other specialized method calls without a list of method names.

Both raw loops lost the wrapper allocation, its function-object
initialization and the call to `__call_fn_method_2`. Both retain the
actual operation through `__call_fn_method_1`. The two drivers are
unchanged. No package name or input is consulted by the optimization.

### Paired comparison

Darwin arm64, Node 25.9.0, 28 December 2026. Compare standalone
Prepared WasmGC O4 at 4de534f0f with this change. Use the same
`buildNpmCompatPerfDriver` source in Node, resolving the package by its
file URL. Each WebAssembly module has zero imports. For each of four
fresh processes per package, rotate all six orders of the old module,
the new module and native JS. Reverse the module order every process.
Use 36 warmup and 144 measured groups, alternating 6,000 and 6,001
operations with a changing seed supplied at runtime.

The table reports warm ns per operation. Individual columns are medians
over 576 groups. The change is the median of per-group relative changes.

| Operation | Clock | Base | Changed | Node | Paired change | Faster groups |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| entities decodeHTML | Wall | 320.51 | 255.58 | 73.86 | −19.23% | 403/576 |
| entities decodeHTML | Thread CPU | 226.83 | 193.30 | 52.75 | −15.31% | 431/576 |
| content-type parse | Wall | 670.99 | 640.07 | 86.26 | −0.21% | 289/576 |
| content-type parse | Thread CPU | 477.21 | 458.58 | 67.50 | −4.28% | 322/576 |

All four entities processes improved on both clocks. For content-type
the paired wall time was mixed, with no clear improvement. Both operations
remain slower than Node. The optimized sizes fell from 546,054 to
546,036 bytes for entities and 197,862 to 197,821 for content-type.
These are API operations. They do not measure other package operations
or stand in for upstream unit tests.

Both modules per package passed all three catalog inputs. In each
process, check seven seeds at lengths 0, 1, 2, 47 and 181 against the
native API, then require equal nonzero checksums at every warmed or
timed batch. Build, loading and warmup stay outside the measured loop.

### Verification

After excluding sealed calls and sharing candidate selection, both rebuilt
raw and O4 modules matched the measured candidates byte for byte. O4
SHA-256 prefixes for the baseline and final modules are
`31271172b778ed96` → `f340870205f02ac1` for entities and
`c9301d3e0bb3689b` → `a55408bf470fc60a` for content-type.

All 25 focused tests for #10322 and #10412 passed. The new execution
tests check ordinary and forced misses on WasmGC and Linear, including a
parameter shadowing an outer borrowed method. The module cycle runs on
WasmGC. A separate IR check of the shadowed `p.parse(s)` and `p.call(s)`
calls found no prototype hints with either setting.

Independent review repeated the cycle on Linear using the same modules.
It agreed with Node on `ReferenceError:live!`. An extra exclamation mark
in the expected output caused the negative control to throw. The Linear
builds had no imports or abort bodies. This probe used normal lowering.

TypeScript 7, Biome, Prettier, the line and function budgets, coercion
sites, oracle ratchet, dead exports and IR layering checks passed. The
additional #9779 test fails its assertion about the emitted
`__guarded_method_` symbol on both unchanged 4de534f0f and this change.
The full Test262 suite was not run for this experiment.
