---
id: 9116
title: "Prepared path: for-in over a proxy, and over objects with a proxy on their prototype chain"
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
related: [7377, 9082, 9103]
---

# #9116 — for-in and proxies

## Problem

`for (var k in new Proxy({ a: 1 }, {}))` stops at run time: the realm's `js.object.for-in-keys` walks the prototype
chain in Wasm and knows no proxy. Five open ES2015 test262 files need it (CI run of `570228524`, 2026-12-24).

## Implementation Plan

The specification leaves the order of steps to the engine (§14.7.5.9). We take the one V8 has for proxies: first
[[OwnPropertyKeys]] and [[GetPrototypeOf]] along the whole chain, then, right before the visit of a key, the first
descriptor of that name on the chain, which must be enumerable.

- `program/dynamic-object-operations.ts`: two more operations of an object that may be a proxy, `for-in-keys` and
  `for-in-visits`. Like the others each is one shared function with one body for proxies and one for other objects.
- `program/proxy-for-in.ts`: the two bodies. An object without a proxy above it keeps the realm's walk.
- `program/prototype-chain.ts`: the walk along a prototype chain, taken out of `proxyInherits`, serves both.
- `js.object.key-list-create` and `key-list-push`: the proxies' body answers the same key list as the realm's.
- `dynamic/source-dynamic-contracts.ts`: a program that holds proxies asks the two operations; any other program keeps
  its calls, so its bytes do not change.

Code quality: no second loop lowering, no second chain walk, one representation of a key list.

## Result

Five more test262 files pass (standalone, `TEST262_COMPILER_PATH=ir`, 2026-12-24): 
`built-ins/Proxy/enumerate/removed-does-not-trigger.js` and of `built-ins/Proxy/getOwnPropertyDescriptor` `trap-is-missing-target-is-proxy.js`,
`trap-is-null-target-is-proxy.js`, `trap-is-undefined-target-is-proxy.js` and `trap-is-undefined.js`.

No regression: of 600 for-in, Proxy and Reflect files, none that passes on main fails. The 805 programs of
`scripts/prepared-byte-identity.mts` compile to the same bytes as before the change.

Different from V8, within what the specification allows: an ordinary object with a proxy above it answers like a proxy,
so a key whose property turns non-enumerable during the loop is skipped (V8 asks an ordinary object only whether the
key is there), and its non-enumerable keys are looked up before they are skipped.

Not covered, as before: for-in over a String or Number (`for (k in "ab")`); thousands of ordinary objects chained below
a proxy, which exhaust the stack.
