---
id: 8758
title: "Prepared: an array's `length` set to an object without its own `valueOf` is a wrong TypeError"
status: backlog
created: 2026-12-23
updated: 2026-12-23
priority: low
horizon: s
sprint: backlog
feasibility: easy
task_type: bugfix
area: ir
goal: ir-full-coverage
related: [8751]
---

# #8758 — `list.length = {}`

```js
function write(object, key, value) { object[key] = value; }
write([1, 2], "length", {}); // RangeError: Invalid array length
```

On the Prepared path (main 60e79b10b5, 2026-12-23) this is "TypeError: Cannot convert object to primitive value".
`Number({})` in the same program is right. Since #8751 an ArrayBuffer, a DataView and `Math` end there too; before, they
aborted.

ArraySetLength converts an object with a ToPrimitive of its own (`convert` in
`src/runtime/wasmgc/values/realm-array-length.ts`). It reads `valueOf` and `toString` from the object, but nothing makes
the realm hold those two methods of `Object.prototype`, so it finds neither. Either the realm holds them wherever a
program can set a length to an object, or this conversion calls the shared ToPrimitive (`to-primitive-variants.ts`),
which would also remove the second copy of the algorithm.
