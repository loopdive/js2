---
id: 9451
title: "Prepared path: the optimized functions are frozen in place, not copied"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
parent: 8538
related: [8726, 9290, 9444]
---

# The whole program is copied to freeze it

The preparation ends with `freezePreparedIrValue`, which copies the program. The copy follows each reference anew, so a
type that a thousand instructions name becomes a thousand objects. All earlier versions of the program are still there. On
a bundle of 78,000 lines the copy is 1.6 GB, and this step is the highest point of the live heap, 7.1 GB.

## Implementation Plan

- `program-prepare-ir.ts`: with `ownsFunctions` the functions go through `freezePreparedIrRuntimeValue`, the in-place
  freezer that the runtime attachments use already. `freezePreparedIrValue` then takes them as they are.
- `program-preparation.ts` sets the option: it made the functions itself and drops them. That is every compile.
- `prepareTypedIrProgram` without the option copies as before. Tests prepare one input several times and compare it.

Acceptance: equal module bytes; less live heap. A test shows that the published program holds the objects of the input and
that nothing but their frozen state changed. Code quality: no new freezer and no cache.

## Result

2026-12-25, Node 22, 4 cores, live heap after a forced collection, lodash (17,000 lines) on main bd6419c11a:

| | Copy | In place |
| --- | --: | --: |
| Before the step | 508 MB | 508 MB |
| After it | 567 MB | 519 MB |
| Time | 1.3 s | 1.1 s |

The module of lodash and the 805 proving programs are byte-identical.

`tests/issue-8726-preparation-leaves-its-input.test.ts` covers the change.
