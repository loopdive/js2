---
id: 8783
title: "Prepared: an array's `length` converts an object with the shared ToPrimitive"
status: backlog
created: 2026-12-23
updated: 2026-12-23
priority: low
horizon: m
sprint: backlog
feasibility: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [7777, 8199, 8585, 8758]
---

# #8783 — the length of an array uses the program's own conversion

```js
const list = [1, 2, 3];
list.length = [2]; // sets the length to 2
list.length = {}; // RangeError: Invalid array length
```

On the Prepared path both abort since #8758 (before, both were a wrong TypeError).

ArraySetLength has a ToPrimitive of its own, written as Wasm (`convert` in
`src/runtime/wasmgc/values/realm-array-length.ts`). It can call only what the realm holds, and the realm holds
`Object.prototype.toString` and `Array.prototype.toString` only where the program names them. The other conversions of a
program use one shared function (`sharedToPrimitive` in `src/ir/program/to-primitive-variants.ts`), which answers for the
methods that the realm lacks.

## Direction

- The define calls the shared function under the number hint, twice as the specification asks, and `convert` goes.
- Look first whether the define can ask for it as the other users do: the function is in `SHARED_FUNCTIONS`
  (`to-primitive-variants.ts`), and the requirement would be recorded at selection. `native-invocation-requirements.ts`
  already finds the programs that can set a length to an object.
