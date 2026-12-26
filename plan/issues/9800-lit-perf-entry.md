---
id: 9800
title: "Measure Lit when through its public directive in both npm drivers"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: easy
task_type: performance
area: benchmarks
language_feature: modules
goal: performance
---

# Measure Lit when through its public directive in both npm drivers

The performance driver requests a function that Lit does not export at
the package root. The directive also needs two callbacks. Passing strings
throws when the selected branch is called. Appending a seed to a nonempty
string exercises only one branch.

## Implementation Plan

Resolve the performance entry once for the native oracle and Prepared
driver. Use the same resolver for worker batches. Preserve relocated
package entries and the Prettier standalone build. Leave the package
catalog and correctness workload unchanged.

Use both branches of Lit's public directive in the dynamic workload.
Check even and odd seeds, an odd batch and the static control. Exercise
the pinned package through the report and workers. Compare the same
driver on V8, both standalone backends and the previous direct path.

## Result

Lit 3.3.3 now runs the same directive from both drivers. The npm report
measured both lanes on main 1b66e99256f32 plus this change. Static and
dynamic cases both passed the native checksum. The independent dynamic
control alternated 2 and 3, including sums 7 and 8 for three calls.

With the same generated dynamic loop on Node 25.9.0, two launch orders
measured 13.28–13.29 ns per operation for WasmGC, 11.59–11.65 ns for
Linear and 1.51–1.53 ns for V8. Each median uses 40 consecutive batches of
32,767 calls after 32 warmups. Measure the empty harness separately so
it cannot move collection costs outside a timed batch. The direct
compiler produced a module but the export threw a WebAssembly exception
in both lanes. These numbers cover one directive and its callbacks.

The worker benchmark accepts a third argument for iterations per job.
The default remains 110. For Lit, sending 4 jobs of 65,535 operations
amortized the message overhead. Four workers reached 102.73 million
operations/s on Linear and 162.75 million on WasmGC. With 110 operations
per job a single worker beat four on both targets.
