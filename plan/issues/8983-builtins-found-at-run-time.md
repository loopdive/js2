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
depends_on: [8961, 8979]
related: [8411, 8551, 8805, 8957]
---

# #8983 — built-ins a program finds at run time only

## Problem (measured)

With #8885, #8806, #8957 and #8961 Node's `primordials.js` (24.24.0, without its reads of `eval` and `Atomics`) compiles
whole on the Prepared path, then aborts at run time. Five gaps follow one another. The first three are "call through a
value of a built-in the realm cannot call", the fourth an unmodelled built-in, the fifth `super(…)` of a constructor it does not hold:

1. `new p.Map()` where `p.Map = globalThis[name]`. A computed read of the global object holds every constructor, but only
   `Number`, `String` and `Boolean` as callable (#8551). 14 of 19 constructors tried abort under `new`, on main too.
2. `next` of a String iterator read as a value: its family is reserved after the methods read as values are chosen.
   #8411 met the same for the RegExp String iterator.
3. `makeSafe` calls each method of `Map.prototype` and `Set.prototype` that takes no argument, out of a key list.
4. `Reflect.ownKeys` of the prototypes of async functions, async generator functions and their objects.
5. `class SafeMap extends Map` where `Map` is a local taken from `primordials`: `super(…)` held a built-in only where its
   name is the global.

## Implementation Plan

- `source-plain-objects.ts`: `constructorsReadByName` answers which constructors to hold as callable: those a computed
  read may answer and the source spells. It replaces the case `reserveGlobalNames` had for the wrappers; the String iterator's family is reserved before `methods.reserve`.
  A heritage spelled like a constructor the source reads by name counts as that one (`newTargetConstructor`, which takes
  in `takesNewTarget`).
- `renamed-builtin-names.ts`: the methods a program that lists own keys may call unspelled become one question,
  `listedBuiltinNames`: those spelled behind a prefix (#8805), and, where it names `Map` or `Set` and reads a `prototype`, their methods without
  parameters. The table of the collections answers which these are.
- `realm-unlisted-members.ts`: the four async rows already list every key, so they join `COMPLETE_ROW_IDS`.

**Correctness:** each agrees with Node. A method found only in a key list and not covered by the rule still aborts by name,
never a wrong answer. **Quality:** no list of names of its own. **Performance:** programs that read no global by a computed
name and list no own keys keep their bytes.
