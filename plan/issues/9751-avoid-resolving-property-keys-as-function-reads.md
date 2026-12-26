---
id: 9751
title: "Skip property keys in lexical binding scans"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: compiler
language_feature: functions
goal: performance
related: [8968, 9065]
---

# Skip property keys in lexical binding scans

On main 21ceba4b19c1e, 2026-12-26, the dynamic npm drivers for TypeScript
and Stylelint reach a stack overflow in the same scan of the TypeScript
library. Both traces start from callsInSight via provenTypes. Resolving
the name of a property like typeNodes.length can start thousands of
recursive checks of its receiver. Ignoring just member accesses leaves
the same failure at the key in `const { length: length2 } = diags[0]`.

## Implementation Plan

Use isNonPropertyIdentifier beside isPropertyKeyName in
src/shared/identifier-positions.ts. Share that guard across scans of
calls, captured and hoisted locals, declarations used as values, entry
lexicals and first stores. Keep property symbol queries for script
globals and fixed-width fields. In inherited-member-reads.ts compute
rootFamiliesOf once and skip the receiver query for unrelated names.

Quality requires a single syntax classification, no package-specific
rules, no raised stack limit and no swallowed failures. Check for zero
queries about unrelated property names. Preserve real escapes, namespace
imports, script globals, computed keys, shorthands and typed field stores.
Run both npm drivers and distinguish subsequent failures from a compiled
or timed workload.

## Result

On 8337bc255e6aa with this change, the direct-call scans finish on the
dynamic TypeScript and Stylelint drivers (22 and 459 files). Both still
overflow in capturePresentation. An isolated integration of the source
changes from [PR 9511](https://github.com/loopdive/js2/pull/9511) at
5a9cc42c3f5dd gets past that step. Both then overflow when
mayReadIteratorMember resolves `.map` in the TypeScript library. Unlike
`.flags` in the root-prototype query, this name really can affect which
methods the module needs. Keep that query until its answer is available
without recursive inference. Neither package has an executable result.

Eight regression cases exercise the filtered queries, stored values,
escapes, namespace and script references, early calls and root methods.
The guard is in identifier-positions to keep binding-writes independent
of the class syntax walk. Queries that need the member itself are intact.
