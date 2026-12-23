---
id: 8357
title: "Prepared path: a wrapper constructor through a variable fails emission with 'unknown intrinsic alias'"
status: ready
sprint: current
created: 2026-12-21
updated: 2026-12-21
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: bug
area: ir
language_feature: wrapper constructors
goal: spec-completeness
---

# #8357 -- Prepared path: a wrapper constructor through a variable fails emission with 'unknown intrinsic alias'

## Problem

Found on main f7a235c5be (2026-12-21) while touching `tests/issue-7350-b3a-realm-wrapper-constructors.test.ts` for
#8328. Two programs fail to compile on the Prepared path (`runnerOptions()` of
`tests/helpers/prepared-node-agreement.ts`) with

`program emission: physical module construction failed: native builtin functions: unknown intrinsic alias`

(`src/backend/wasmgc/resources/native-builtin-functions.ts`, the alias lookup of the realm's bindings):

```js
function check(f) { try { return String(f()); } catch (e) { return "caught:" + (e instanceof TypeError); } }
var S = String;
var out = check(function () { Object.defineProperty(S, "prototype", { value: 1 }); });
```

```js
function check(f) { try { return String(f()); } catch (e) { return "caught:" + (e instanceof TypeError); } }
var S = String;
var out = check(function () { var B = Boolean; return B(1); });
```

A compile that fails this way is a refusal after the unit was claimed, not a refusal at select.

Hint from the review of #8328 (not re-measured here): with a `console.log` added, both programs compile and answer
correctly, so the missing alias is one a program brings only together with another held built-in.

## Context

The same test file pinned six run-time aborts (`aborts S.prototype`, `aborts Object.getOwnPropertyDescriptor(S,
'prototype')`, `aborts S.prototype = 1`, `aborts Object.defineProperty(S, 'prototype', …)`, `aborts ({}) instanceof
S`, `aborts a call and a construct through a variable`). All six failed on main f7a235c5be: four of the programs
and `new S("a")` now answer as node does, and the `defineProperty` one fails emission as above. #8328 replaced the
stale pins with agreement cases for the programs that work; the two programs above are left to this issue.

## Acceptance criteria

- Both programs compile and agree with node, or are refused at select by name.
- A test in `tests/` covers both.
