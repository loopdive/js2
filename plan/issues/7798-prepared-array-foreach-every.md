---
id: 7798
title: "Run forEach and every with the Prepared realm's callback dispatcher"
status: done
completed: 2026-12-25
created: 2026-12-05
updated: 2026-12-25
priority: high
horizon: s
feasibility: medium
sprint: current
goal: ir-full-coverage
parent: 7350
related: [7694, 7770]
---

# Array.prototype.forEach and every in standalone IR

The 3 December frozen ES5 run passed 31 forEach and 28 every files that subsequently failed inside the realm's built-in caller on main. These are instances of the same missing operation. Both methods visit the present indexed properties of an array-like receiver and call a JavaScript function with the value, numeric index and boxed receiver.

## Implementation plan

Register the two identities in the existing array method table so both direct and borrowed calls use one algorithm. Reuse the receiver conversion, length snapshot, index key, counted loop and early-exit search already on main. Read presence and value at each visit to observe changes made by getters, by earlier callbacks and by the prototype. Check the callback after reading length, even for an empty receiver. The callback's own strictness determines how it receives the supplied thisArg. For every, a falsy result ends the iteration before the next property lookup.

Filter also needs ArraySpeciesCreate and CreateDataProperty. The concat work in [PR 7808](https://github.com/loopdive/js2/pull/7808) implements those operations for the symbol-free realm. Filter can reuse them when that work is available.

## Verification

Four executable differential tests compare the compiled code with Node, including wrong-answer sentinels. They exercise inherited indices, late insertion, the captured length, a supplied receiver, early termination, throwing callbacks, non-callable arguments, and replacement methods.

The 11 callback fixtures from the December experiment emit byte-identical Wasm on the JS-host target before and after this change.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 7848 (`afa0e0d90d`, 2026-12-06); covered by `tests/prepared-array-callback.test.ts`.
