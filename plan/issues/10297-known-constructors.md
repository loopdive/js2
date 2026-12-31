---
id: 10297
title: Recognize source closures without dispatching through the builtin catalog
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: performance
related: [8002, 7924, 8585, 10296]
---

## Problem

The dynamic Three.js Vector3 length operation calls the full builtin
ordinal matcher to identify a source closure, then once more to read
the function object that holds the constructor flag. In the profiled
O4 module on main 6f74b49b233cdb, 150 of 2399 samples landed in
the matcher. The source case never needs a builtin ordinal.

## Implementation Plan

Share the existing closure-root and metadata tests in
src/runtime/wasmgc/values/builtin-function-bodies.ts with the source
layout helper in native-source-function-rows.ts. Where authentication of
a builtin is necessary, keep the full identity match. Never accept a
metadata carrier as a source closure. Preserve realm initialization,
pending function objects, bound function handling, construction records,
prototype reads, constructor results and exceptions.

Compare the pinned dynamic benchmark on the same standalone compiler
including all seeds, code size and repeated execution. Check source,
built-in and bound values and mutation controls, and verify that the
source layout query no longer calls the ordinal matcher. Use one layout
definition and no new dispatcher or source names.

## Results

The source layout query, slot readers and ordinal matcher share the root
check and the set of metadata types. Source closures skip the matcher
when reading the bag or arity. Builtins still require identity with the
realm's singleton. The old matcher already returned early for source
closures, so the saving is the call and dispatch overhead.

[Runtime checks](../../tests/issue-8002-new-source-closure-first.test.ts)
count matcher calls during 200 constructions and check the emitted
layout helper. A second instance supplies a genuine BigInt with the
same metadata but the wrong identity. Both instances' builtins fail
the source test and only the local one gives access to its bag.

Three.js 0.185.1, dynamic Vector3 length, standalone WasmGC O4 with
debug names, Node 25.9.0, 2026-12-28. Each comparison used three
processes with 18 timed groups each, all six orders, 150,000 operations
per batch and identical inputs checked against Node. Times are pooled
warm medians in ns/op. Speedups are medians of paired ratios.

| Comparison | Before | After | Node | Speedup | Faster groups |
| --- | ---: | ---: | ---: | ---: | ---: |
| main 6f74b49b233cdb to this change | 85.35 | 82.51 | 5.42 | 1.045× | 44/54 |
| Wide records and saved literal keys to all three changes | 63.71 | 62.88 | 5.53 | 1.016× | 35/54 |
| Same main to all three changes | 86.92 | 64.34 | 5.67 | 1.361× | 53/54 |

The combined result includes the changes from PRs 10080 and 10082.
The incremental comparison reversed in one of three processes.
This change alone grew the debug module from 2,091,673 to 2,094,092
bytes. The standalone harness recorded 26.09 s Prepared compilation,
17.71 s optimization, 50.72 ms module compilation, 4.50 ms
instantiation, 10.54 ms cold Wasm and 1.49 ms first batch.

Three failures also reproduced on the unchanged base, one direct eval
case in the new.target suite and two function-count expectations in
the shared construct suite. Their assertions remain unchanged.
