---
id: 9821
title: "Linear memory: the check for objects that stay grows faster than the program"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
feasibility: easy
task_type: performance
area: codegen-linear
goal: test262-conformance
sprint: current
related: [9441, 9668]
---

# The linear backend spends most of a large compile in one check

A test262 run can make the linear-memory program beside the WasmGC one (#9668): everything up to the target's own steps
is shared. For large tests that still took up to 14 times as long as WasmGC alone. The profile of
`built-ins/Atomics/notify/non-views.js` shows why: 44 of 49 seconds are `keepsObjects`
(`src/backend/linear/kept-objects.ts`), which decides whether a call can leave objects behind.

## Cause

`typesBeforeCall` went through every store of the program for every type that a function makes, and for every reference in
such a store through all types of the program again. The list of all types was built anew each time.

## Implementation Plan

- `typesBeforeCall`: collect the stores by the type they write into, with the set of declared types written. Look at each
  declared type once. The answer is the same set.
- `keepsObjects`: ask once per type, not once per store, whether an old object can have it.
- `DeclaredTypes.objects()`: made once.

Acceptance: the same bytes for both targets, and the step no longer shows in the profile.

## Result (2026-12-26, 4-core cloud container, Node 22.24, four compiles at the same time)

Compile time in seconds, second program of the pair with linear memory beside WasmGC:

| Test | WasmGC alone | Both, before | Both, after |
| --- | ---: | ---: | ---: |
| Proxy/defineProperty/targetdesc-not-compatible…-target-realm | 11.3 | 109.4 | 11.3 |
| Atomics/notify/non-views | 9.0 | 63.2 | 9.3 |
| ctors-bigint/buffer-arg/byteoffset-to-number-throws-sab | 7.4 | 30.8 | 8.6 |
| Iterator/concat/name | 8.1 | 13.0 | 6.5 |

- 13 tests, small and large: the same bytes before and after, for WasmGC and for linear memory.
- 56 test262 files without Temporal and Intl: both targets take 195 s, WasmGC alone 173 s, so linear memory costs 13 %
  more. WasmGC ran first in each pair, which favours the second a little.

Not covered: programs on a compiled library (Temporal, Intl) share nothing yet, linear memory compiles them again.
