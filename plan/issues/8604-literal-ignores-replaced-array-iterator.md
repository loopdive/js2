---
id: 8604
title: "An array literal read by a pattern or a spread argument ignores a replaced array iterator on the Prepared path"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
feasibility: medium
reasoning_effort: medium
horizon: s
sprint: Current
task_type: bugfix
area: ir
language_feature: iterators
goal: ir-full-coverage
related: [8532]
---

# #8604 -- An array literal read by a pattern or a spread argument ignores a replaced array iterator on the Prepared path

## Problem

```js
Array.prototype[Symbol.iterator] = function () {
  var n = 0;
  return { next: function () { return { value: 9, done: n++ >= 2 }; } };
};
var [a, b] = [1, 2];
function f(a, b) { return "" + a + b; }
a + "" + b; // node: 99, Prepared: 12
f(...[1, 2]); // node: 99, Prepared: 12
```

Both answers are silently wrong, measured on main fa8a250c62. The compiler takes the elements from the source instead of
asking the iterator. An iterator replaced on a variable's array (`f(...xs)`) is honoured since #8532.

## Direction

One question to the program, "may the array iterator be replaced?", which a survey answers once. Where it may, a
literal pattern and `countedArguments` (`src/ir/functions/counted-arguments.ts`) take the iterator path. Programs that
write no such member keep their bytes.
