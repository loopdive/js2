---
id: 8983
title: "IR Prepared: built-ins a program finds at run time only"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: medium
task_type: bug
area: ir
language_feature: globalThis, Reflect.ownKeys
goal: ir-full-coverage
sprint: current
depends_on: [8961, 8976, 8979]
related: [8411, 8551, 8805, 8957]
---

# #8983 — built-ins a program finds at run time only

## Problem (measured)

With #8885, #8806, #8957, #8961 and #8976 Node's `primordials.js` (24.24.0, without its reads of `eval` and `Atomics`)
compiles whole on the Prepared path, then aborts at run time. Three gaps are left:

1. `new p.Map()` where `p.Map = globalThis[name]`. A computed read of the global object holds every constructor, but only
   `Number`, `String` and `Boolean` as callable (#8551). 14 of 19 constructors tried abort under `new`, on main too. The
   same for `class SafeMap extends Map` where the local `Map` came from such a read.
2. `next` of a String iterator read as a value: its family is reserved after the methods read as values are chosen.
   #8411 met the same for the RegExp String iterator.
3. `Reflect.ownKeys` of the prototypes of async functions, async generator functions and their objects.

## Implementation Plan

- `source-plain-objects.ts`: `constructorsReadByName` answers which constructors to hold as callable: those a computed
  read may answer and the source spells. It replaces the case `reserveGlobalNames` had for the wrappers, and #8976's
  `newTargetSurvey` counts them as read. The String iterator's family is reserved before `methods.reserve`.
- `realm-unlisted-members.ts`: the four async rows already list every key, so they join `COMPLETE_ROW_IDS`.

**Correctness:** each agrees with Node; a constructor the source does not spell still aborts by name. **Quality:** no
list of names of its own. **Performance:** programs that read no global by a computed name and list no own keys keep
their bytes.

## Result

Test: `tests/issue-8983-builtins-found-at-run-time.test.ts`.
