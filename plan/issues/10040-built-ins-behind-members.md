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

- `patternKeys` takes the pattern of a binding element too; the key of the element is what it takes apart.
- `globalObjectTest` takes a member named `globalThis`, of any object, for the global object. Where it is another object, the
  realm holds a built-in more, and nothing else changes.

Acceptance: both forms, and a member of that name that is another object, answer as in Node; the test of #9636 passes; programs
without such a member keep their bytes.

Quality: both are cases of the scan's existing rules, with no new rule.

## Result

2026-12-27: `tests/issue-10040-built-ins-behind-members.test.ts` and `tests/issue-9636-node-test-wasi.test.ts` pass.

Still stops: the object behind a member of another name (`{ root: globalThis }.root.Map`), in a parameter's pattern
(`function f({ Map }) {} f(globalThis)`), in an assigned pattern (`({ Map: M } = globalThis)`), a rest element of it, and
`Object.getOwnPropertyDescriptor(globalThis, name)` with a computed `name`.
