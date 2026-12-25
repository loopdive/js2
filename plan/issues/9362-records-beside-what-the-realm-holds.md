---
id: 9362
title: "Programs with typed arrays or timers keep the fixed layout of their objects"
status: in-review
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8857, 8902, 8917, 9025, 9045, 9250]
assignee: "ttraenkler/claude-octane"
# 2026-12-25: seven lines hand the program's own functions to the pass, next to the count of sealed allocations.
loc-budget-allow:
  - src/compiler/ir-program-presentation.ts
func-budget-allow:
  - src/compiler/ir-program-presentation.ts
---

# Programs with typed arrays or timers keep the fixed layout of their objects

## Problem

Since PR 8951 a program that names `window.setTimeout` links the timer library, also where that code never runs. On main
`93452ab2b8` Octane's richards and deltablue take twice as long with it. The library is not on the hot path, and no fact
about the program is lost. Two rules of the pass that gives objects a fixed layout (compact records, #8857) refuse the
whole program:

1. `new Int32Array(…)` anywhere brings the TypedArrays into the realm. `js.object.create-with-prototype` then first tests
   whether the prototype is a TypedArray (`withTypedArrayAccess`). `allocation` in `compact-records.ts` knew the function
   only without that test, so no object of the program became a record.
2. `mostlyKnown` in `compact-record-sites.ts` gives the constructors of sloppy code records where at least half of the
   places that make objects name a known constructor. It counted the realm's functions and the library too. They
   construct what they are passed, and 13 of them outvote the constructors of richards.

Found by linking small texts instead of the library (richards, CPU time per run in µs, minimum of 36 samples):

| text | bytes | time |
| --- | --: | --: |
| empty | 363485 | 1113 |
| a class and `setTimeout` | 361386 | 1123 |
| `Reflect.apply` | 422540 | 1559 (median as empty) |
| `.then(…)` | 365875 | 1111 |
| `new Int32Array(new SharedArrayBuffer(4))` | 302900 | 3193 |
| `Atomics.waitAsync` | 355690 | 3219 |

PR 9119 (#9250) makes the library smaller. With it richards takes 2228 µs and deltablue 4645 µs, against 2248 and 4628
without: size is not the cause.

## Implementation Plan

- `compact-records.ts`: an allocation may start with checks of the prototype. Each copy of the allocation runs them
  first, on its own local. Checks that write a local or return refuse as before.
- `program-own-functions.ts` (new): the bodies that the program's author wrote, from the unit inventory: no library's, no
  function that several sites share, no adapter. The presentation passes their indices beside `sealedAllocations`.
- `mostlyKnown` counts what those functions name. `constructorsPassedTo` answers which function names a constructor.
- Reused: `remapReceiverLocals`, the unit inventory. No new pass and no change of the runtime.

Correctness: a record is never a TypedArray, and every walk over prototypes in the pass goes through
`guardOrdinaryObject`, which refuses any branded object. So a TypedArray above a record takes the ordinary path (#9247
will model that; its changed test in front of the allocation is one the rule above takes).

Acceptance: a program with typed arrays or with timers has records; the answers equal node's; the programs without them
keep their bytes. Quality: one place says which functions are the program's own.

## Result

CPU time per run in µs, minimum / median, alternating, load 12 to 25, 2026-12-25. On main `93452ab2b8`:

| program | without timers | with timers | with timers, this change |
| --- | --: | --: | --: |
| richards | 1123 / 1578 | 2263 / 3448 | 1245 / 1439 |
| deltablue | 2246 / 2358 | 4564 / 4882 | 2414 / 2554 |

On the branch of #9117 (`d583cd8f54`) richards, deltablue and raytrace have structs instead of records (#8948). The timers
cost them nothing there, and this change leaves their bytes as they are. Objects whose fields are not proven still need
it. A list of two small constructors with one computed key, on that branch:

| | before | this change |
| --- | --: | --: |
| without timers | 62 / 114 | same bytes |
| with timers | 159 / 272 | 87 / 142 |

**Cost:** the site caches make a program with timers larger: richards on main 599744 to 749038 bytes, the small program
425839 to 487802.

The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes.

**Not covered:** a `new` of a built-in constructor in the program's own code, and what the compiler writes in place for a
promise there, still count as unknown constructors.

9 tests of `issue-7983-compact-records` and `issue-8857-sloppy-record-sites` fail on `d583cd8f54` with and without this
change, with the same messages.
