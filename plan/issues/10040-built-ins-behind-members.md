---
id: 10040
title: "A built-in read off a global object that another object holds stops the program"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: node-compatibility
related: [9132, 9345, 9636, 9730]
---

# #10040 — A built-in read off a global object that another object holds

## Problem

```js
const primordials = { globalThis };
const { globalThis: { Float16Array } } = primordials; // traps: unmodelled:%GlobalObject%
```

Node's `internal/util/comparisons` begins like this, so a WASI command in which nothing else asks for `Float16Array` stops when it
loads that file. `tests/issue-9636-node-test-wasi.test.ts` fails on main 327d85e840b for this reason at its first
`t.assert`.

## Cause

The realm stores a built-in on the global object only if the program spells its name beside that object
(`global-names-by-key.ts`). The scan knew the object by its own name, by variables, parameters and results that hold it, but not
behind a member, and it looked at the outermost pattern of a declaration only.

## Implementation Plan

- The scan takes a member named `globalThis`, of any object, for the global object, in an access (`p.globalThis.Map`) and in a
  pattern (`{ globalThis: { Map } } = p`, `{ globalThis: g } = p`). `patternKeys` therefore takes nested patterns too.
- Not in a program that makes realms: there the member can be another realm's global object.
- Where the member is another object, answers stay right, but the program stores the built-ins named beside it, and one that it
  writes there (`o.globalThis.Math = 2`) or a script's function read there is then read from the global object, which is slower.

Acceptance: both forms, and a member of that name that is another object, answer as in Node; the test of #9636 passes; programs
without such a member keep their bytes.

Quality: one test of a member's name (`takesGlobalThis`) for accesses and patterns, in the scan that every reader asks.

## Result

2026-12-27: `tests/issue-10040-built-ins-behind-members.test.ts` and `tests/issue-9636-node-test-wasi.test.ts` pass.

Still stops: the object behind a member of another name (`{ root: globalThis }.root.Map`), behind a local `globalThis`
(`const { globalThis } = p; globalThis.Map`), in a parameter's pattern (`function f({ Map }) {} f(globalThis)`), in an assigned
pattern (`({ Map: M } = globalThis)`), a rest element that takes the rest of it, and
`Object.getOwnPropertyDescriptor(globalThis, name)` with a computed `name`.
