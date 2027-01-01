---
id: 10884
title: Read live prototype links on authenticated function carriers
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: high
task_type: performance
area: codegen
goal: performance
related: [10878, 8003, 8350, 9158]
assignee: ttraenkler/codex-astra-function-links
---

## Implementation Plan

Use the identity check already performed by the lookup loop. For a known built-in layout, read the current property storage and follow its current parent only on a miss. Share the steps with the source function's implicit parent. Preserve the general lookup for incomplete objects, virtual keys and additional realms. Verify changes to own and inherited accessors and compare full application runs on all three outputs.

In `src/runtime/wasmgc/values/builtin-function-prototype-bodies.ts`, share the storage checks and the final link read in `buildBuiltinFunctionLookup`. Use existing helpers for the source root, conditions and blocks. Keep the module smaller and avoid duplicated field access logic. Count general searches within the loop on a built-in with an own Symbol key and then an inherited getter. Compare validation, rendering and data transformation before and after the change.

## Verification

The shared probe reads ordinary storage after the existing identity and layout checks. It returns on a hit and follows the actual parent on a miss. Built-in bags start as ordinary storage. A wrapper on the parent chain still goes through the virtual property checks on the next iteration. The formatted runtime file shrinks by eight lines.

On ec7c206d80, repeated own and inherited symbol reads on two built-ins made 302 calls to the general own-property search in the lookup loop. With this change the count was zero and answers were unchanged. A kernel test checks detaching and restoring the parent. All 89 targeted tests and 26 selected standalone conformance cases passed.

For each of five application programs, 16 rounds compared both revisions and three outputs per revision from a common preparation. The validation workload took 5.45%, 6.03% and 8.38% less time in the median paired second invocation on native, linear and GC outputs respectively, winning all 48 pairs. The other four workloads had mixed results within 1.5% in either direction.
