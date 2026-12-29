---
id: 10376
title: Reuse the truth of string arguments across short-circuit calls
status: done
created: 2026-12-28
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: medium
feasibility: medium
task_type: performance
area: compiler
goal: performance
related: [10374, 10366, 9048]
---

## Problem

The variable string control of the previous fixed argument change took
10.785 ms per million calls against 9.179 ms for Bun compile. The loop
can test both a value and the result of a conversion that returns a
string input unchanged. The empty string takes the short-circuit arm.
A second guard at the first conversion made the standard case slower.

## Implementation Plan

Inspect the scalar IR after guarding direct calls and the lowering of
both truth conversions. Try reusing projectConversion in the scalar
version to let each arm answer the second test. Compare with narrowing
based on all argument sources at the private entry if the joins
retain generic tests. Keep the analysis in src/ir/passes, sharing
the existing proof in string-identity.ts and the argument selection
in scalar-arguments.ts. Avoid a second implementation of a guarded
call or another function version. Preserve effects and misses, including
mixed call sites, out-of-range values and exceptions.

Compare typed and mixed arguments with Node on both targets and inspect
the resulting IR. Measure the same rotating native clsx drivers against
33e5df3063, Node 24 and Bun compile. Keep only changes with repeatable
benefits and check the standard driver, arrays and mixed controls for
regressions. Keep the generic path for unsupported uses.

## Results

A private fixed-arity version can forward an argument through a local
with a single reaching definition. Both arms of a guarded call can make
the assignment that immediately follows it. The existing conversion
projection then forwards the caller's truth test when the string is
unchanged. A miss still executes the call and tests its result. A throw
leaves the assignment undone. A non-boolean consumer keeps the value.

Measured on arm64 macOS on 2026-12-28. Median loop milliseconds for
unmodified clsx 2.1.1 in fresh processes, with 1,000 warm-up calls and
24 timed rounds after a discarded round. Seed and order rotate. Builds
and startup are excluded. Both warm-up and timed checksums agreed.
The second driver alternates the first string with empty text and the
second with a string containing a surrogate pair.

| Calls | Input | Node 24.24.0 | Bun 1.5.0 compile | Native 33e5df3063 | Native change | Wins over Bun |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 1M | Standard | 39.313 | 12.457 | 9.537 | 8.374 | 24/24 |
| 1M | Varying | 24.962 | 10.319 | 10.415 | 9.568 | 18/24 |
| 2M | Standard | 78.847 | 23.786 | 20.090 | 17.665 | 24/24 |
| 2M | Varying | 50.819 | 18.216 | 21.553 | 19.640 | 5/24 |

The first run included two partial variants. The second used only the
four listed builds, different seeds and twice the iterations under
background load. The change beat the parent in 19, 18, 22 and 23 pairs
respectively. The advantage over Bun on varying strings did not repeat.
Startup was measured separately and showed no reliable improvement.

The full variant was selected for its Wasm results. The partial variants
had similar native timings. For 45 rotating batches after 15 warm-up
batches, thread CPU ns per call fell from 17.19 to 14.00 on standard
WasmGC and from 14.69 to 11.63 on varying WasmGC. Linear fell from
13.13 to 12.44 and from 13.25 to 12.00. The four string binaries rebuilt
from source were byte-identical to the measured experiment and both
native executables matched its machine code. The six numeric, array
and mixed Wasm control binaries were byte-identical to the parent.

## Integration check on 2026-12-29

Rebuilt both native revisions on the updated base. The ten Wasm
artifacts matched the previous candidate byte for byte. The native
machine code changed with the base, so compare within this run only.

| Calls | Input | Node 24.24.0 | Bun 1.5.0 compile | Native f3e969d845 | Native change | Wins over parent | Wins over Bun |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1M | Standard | 25.032 | 8.064 | 6.535 | 5.986 | 20/24 | 24/24 |
| 1M | Varying | 16.283 | 6.309 | 7.114 | 6.538 | 21/24 | 10/24 |
| 2M | Standard | 46.195 | 14.170 | 12.482 | 11.726 | 19/24 | 24/24 |
| 2M | Varying | 30.386 | 11.289 | 14.165 | 12.681 | 23/24 | 3/24 |
| Launch | Standard | 26.380 | 8.738 | 2.890 | 3.266 | 2/8 | 8/8 |
| Launch | Varying | 29.188 | 8.694 | 3.119 | 3.408 | 2/8 | 8/8 |

Median milliseconds on arm64 macOS. Same drivers as above, four fresh
processes in rotating order per round. Each cell discards one initial
round. Timed loops follow 1,000 warm-up calls. Launch rows measure
process start to exit with zero calls. All 448 recorded checksums and
warm-up results agreed with the expected lengths. Other builds could
still be finishing on this shared machine.

The standard driver already beat both engines before this change.
Varying strings improved over the parent but Bun retained the lead.
Launch was slower than the parent in both small samples. The two
string workloads do not establish an overall speedup over either engine.

Five focused test files passed all 74 tests with IR_VERIFY_ALLOC=1.
Test262 was not run locally. A separate object with only a custom
toString still reaches the unsupported __realm_builtin_caller on both
revisions in the earlier probe.
