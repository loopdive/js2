---
id: 9137
title: "Prepared path: JSON.parse's reviver walks a proxy"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [7771, 8064, 8902]
---

# #9137 — JSON.parse with a reviver over a proxy

## Problem

A reviver can put any object into the result (`this[1] = new Proxy(…)`). The walk (InternalizeJSONProperty, §25.5.1.1)
was a hand-written Wasm body of the realm, which cannot call a proxy's traps: it stopped the program. Nine test262 files
(ES2015) failed on it on main 570228524 (CI's IR run of 2026-12-24).

## Implementation Plan

- The walk becomes a function of the program, `JSON_REVIVE_HELPER`, written in the IR beside JSON.stringify's
  (`src/ir/program/dynamic-json-parse.ts`). It uses the operations the other algorithms use for an object that may be a
  proxy: `objectOperation`, `isArrayValue`, `lengthOfArrayLike`, `ownPropertyKeys`, `callbackCall`.
- The realm keeps the parser. `js.object.json-parse` answers the value or the parse record of it, and
  `js.object.json-record` reads a record's field (`src/shared/contracts/json-parse-record.ts`).
- Removed: the Wasm bodies of the walk (`json-reviver-bodies.ts`, `native-json-reviver.ts`) with their special cases for
  TypedArrays and proxies, and the dispatcher handle (`reviverCall`) the realm was given for them. What is left of the
  records is `json-record-bodies.ts`.

Acceptance criteria: the nine files pass and none is lost; one implementation of the walk; no program without a reviver
gets slower or notably larger; modules without JSON.parse stay byte-identical.

A property of a function in the result is defined through `js.object.function-define-data`, `define-data` on the
function's bag: `Object.defineProperty`'s realm half takes a function as well, but it makes the realm hold more built-ins
(+32 KB, 15 % slower).

## Result

- 166 test262 files that name JSON.parse, JSON.stringify or a reviver, against CI's IR run on main 570228524: 12 more
  pass (nine from this change, three from other work on main since), none lost.
- `tests/issue-9137-json-reviver-proxy.test.ts` compares ten walks with Node.
- 805 programs of `scripts/prepared-byte-identity.mts`: byte-identical to main 29992042c.
- A small program with a reviver grows by 0.8 KB (77,730 to 78,532 bytes) and runs in 650 ms instead of 690 ms.

Not covered, as before: a built-in as the reviver (`JSON.parse("[1]", parseInt)`), a walk over the global object, and a
cyclic result, which overflows the stack without a RangeError.
