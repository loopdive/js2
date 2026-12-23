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
(`src/backend/wasmgc/program/native-realm.ts`) has 296 on main db1e1022ff. The open pull requests 8529 (489f645c82, +1)
and 8393 (cc332d4db8, +3) take it to exactly 300 together, so the next line that anyone adds fails the check. (8536 is
counted in the 296: its three lines came to main with 8432.)

## Implementation Plan

The function reserves one group of resources after another, and each group needs only a few results of the groups before
it. Each group becomes a function in the same file, directly above `reserveKernelResources`, in the order of the calls:

| Function | Reserves |
| --- | --- |
| `heldFamilies` | nothing: what the realm holds and uses, which decides the groups below |
| `reserveKernelValues` | string equality, Booleans, BigInts, Symbols |
| `reserveKernelLayouts` | the ordinary object, arrays with their index keys, wrappers, Date, buffers |
| `reserveKernelRegExp` | the RegExp object, matcher, pattern compiler, accessors |
| `reserveKernelFamilies` | collections, generators, iterators, proxies, promises, symbols, species, `sumPrecise`, two bags |
| `reserveKernelObjectModel` | lookup, storage, SameValue, descriptors |

`reserveKernelResources` keeps the check of its inputs, the calls, the built-in functions and the source objects.

- **Reservation order stays**, because it is the order of the module's functions, types and globals.
- **Simplified:** the central list of 36 returned names is gone; each group returns its own and the groups are spread. The
  ten conditions for an extensible object are one record of flags, so a new flag in it counts without a second edit.
- **`reserveKernelFamilies` holds more than one concern:** Symbol, species and `Math.sumPrecise` stand between promises
  and the bags in the module, and regrouping them would change the output.
- **Not a new module:** the lines that 8529 and 8393 change stay in this file, so git still finds them.

**Acceptance**

- `reserveKernelResources` well below 200 lines, no new function above 70.
- Same output for each of the 805 programs of `scripts/prepared-byte-identity.mts`; no test changes; no size allowance.
- 8529 and 8393 merge without a conflict in this file.
- Quality: one group per function, every parameter is read by the function that takes it, no state is written.

## Result

2026-12-23, after the merge of main 0077f74c1a, which has 8529 and 8627:

| Function | Lines |
| --- | --: |
| `reserveKernelResources` | 294 → 87 |
| `heldFamilies` | 32 |
| `reserveKernelValues` | 15 |
| `reserveKernelLayouts` | 31 |
| `reserveKernelRegExp` | 53 |
| `reserveKernelFamilies` | 57 |
| `reserveKernelObjectModel` | 67 |

- **Bytes:** the 805 programs have the same result as main 0077f74c1a (and, before the merge, as main c76c807739): 748
  the same bytes, 29 the same refusal, 28 the same thrown error. `tests/issue-7380-prepared-production-setting.test.ts` runs programs of the same list.
- **Merge with 8627 and 8529:** two conflicts in this file, and one line that git put into the wrong function without a
  conflict: `mappedArguments` reads `features`, so `reserveKernelObjectModel` takes the held families too.
- **New conflicts in this file:** 8394, 8491, 8561, 8573, 8605. All but 8394 conflict with main already. A new object
  family is a flag in `subtypes` of `heldFamilies`; a new resource goes to its group and that group's `return`.
- **File size:** `native-realm.ts` has 1352 lines. The limit for a file is 1500.
- **Review** with fresh context on 7d453d4b85: no change of behaviour found. Five findings to fix (three statements of
  this issue, two comments) and seven optional ones; fixed, except that `reserveKernelRegExp` takes the shared input
  record for one field. The lookups that waited for 8529 use `holds` since the merge.
- **Tests**, before the merge: seven neighbouring files. 19 tests in five of them fail, on main c76c807739 with the same names and
  messages; the rest passes.
