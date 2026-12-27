---
id: 9856
title: "IR: a copy of all own keys of Object.prototype calls the setter of `__proto__`"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: annex-b-proto
es_edition: multi
goal: npm-library-support
related: [9372, 8805, 8976]
assignee: "ttraenkler/npm-tools"
origin: "jest's own tests, packages/jest-environment-node/src/__tests__/globals_cleanup_3.test.ts"
---

# #9856 — a copy of all own keys of Object.prototype calls the setter of `__proto__`

## Problem

```js
const descriptors = Object.getOwnPropertyDescriptors(Object.getPrototypeOf({}));
Object.assign({}, descriptors);
```

One of the copied keys is `__proto__`, so the copy calls the setter of Object.prototype. The program stopped with "call
through a value of a built-in the realm cannot call". The same program ran as soon as it spelled `"__proto__"` anywhere,
because only that made it hold the accessor's functions.

## Implementation Plan

Measured 2026-12-26 on main 611d14cef1.

- **Module.** `src/ir/objects/source-plain-objects.ts`, which decides what a program holds. A program that lists all own
  keys of an object (`listsOwnKeys`) and may hold the root (the `object` family) holds the accessor's functions, as if it
  spelled the key. The rule stands where the families are settled: JSON, a proxy or a method under a copied name can bring
  the root in late.
- **Reuse and clean-up.** `setsPrototypeOf` (#9372) follows from the held accessor, whichever way it came to be held. The
  test whether `getOwnPropertyDescriptors` is read as a value ran for every node of the source; it runs once after the
  walk.
- **Left out.** `Object.getOwnPropertyNames(Object.prototype)` is refused before any copy, by an older guard of its own
  (`own-property-guards.ts`). A key that is joined at run time (`o["__pro" + "to__"] = p`) in a program without a list of
  own keys still stops by name.
- **Quality acceptance.** One statement in the existing survey, no new list of names; programs that list no own keys keep
  their bytes.

## Result

The jest test passes, and `tests/issue-9856-copied-proto-key.test.ts` pins four programs. Programs that list all own keys
and hold the root grow by 300 to 600 bytes (33 KB to 33.4 KB for the spread helper of a bundler); loops, calls and copies
take the same time.

A review with fresh eyes found that a first version, inside `unspelledBuiltinNames`, asked for the root too early and
missed three kinds of programs. The rule moved to where it is now.
