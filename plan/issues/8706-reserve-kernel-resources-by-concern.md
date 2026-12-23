---
id: 8706
title: "The reservation of the realm's kernel in steps: reserveKernelResources stood at 296 of 300 lines"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
related: [8643, 8455, 8365, 7682]
assignee: "ttraenkler/session-o"
---

# The reservation of the realm's kernel in steps

`check:func-budget` refuses a function that grows past 300 lines. `reserveKernelResources`
(`src/backend/wasmgc/program/native-realm.ts`) has 296 on main db1e1022ff, and three open pull requests add to it: 8536
(+3, on main since 8432 landed), 8529 (+1), 8393 (+3). Each passes alone; together they fail in the merge queue.

## Implementation Plan

The function reserves one group of resources after another, and each group needs only a few results of the groups before
it. Each group becomes a function in the same file, directly above `reserveKernelResources`, in the order of the calls:

| Function | Reserves |
| --- | --- |
| `reserveKernelValues` | string equality, Booleans, BigInts, Symbols |
| `heldFamilies` | nothing: what the realm holds and uses, which decides the groups below |
| `reserveKernelLayouts` | the ordinary object, arrays with their index keys, wrappers, Date, buffers |
| `reserveKernelRegExp` | the RegExp object, matcher, pattern compiler, accessors |
| `reserveKernelFamilies` | collections, generators, iterators, proxies, promises, symbols, species, `sumPrecise`, two bags |
| `reserveKernelObjectModel` | lookup, storage, SameValue, descriptors |

`reserveKernelResources` keeps the check of its inputs, the calls, the built-in functions and the source objects.

- **Reservation order stays**, because it is the order of the module's functions, types and globals.
- **Removed:** the list of 36 names that the function returned, spelled a second time after each `const`; the groups are
  spread instead. The list of ten conditions for an extensible object is `extendsObject`, read from the same record that
  names the families, so a new family cannot be forgotten in it.
- **Not a new module:** the lines that 8529 and 8393 change stay in this file, so git still finds them.

**Acceptance**

- `reserveKernelResources` well below 200 lines, no new function above 70.
- Same output for each of the 805 programs of `scripts/prepared-byte-identity.mts`; no test changes; no size allowance.
- 8529 and 8393 merge without a conflict in this file.
- Quality: one concern per function, every parameter is read by the function that takes it, no state is written.
