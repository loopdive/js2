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
a + "" + b; // node: 99, Prepared: 12
```

The answer is silently wrong, measured on main a8997cdcec, 2026-12-23, also where `%ArrayIteratorPrototype%.next` is
replaced. The compiler takes the elements from the source instead of asking the iterator. A spread in a call
(`f(...[1, 2])`) asks it since #8532, but only where the replacement stands in the same file; a replacement in another
file of the program is not seen.

## Direction

`sourceMayReplaceArrayIterator` (`src/shared/intrinsic-prototype-writes.ts`) answers the question for one file. Ask it
of the program, once. Where the answer is yes, a literal pattern and `countedArguments`
(`src/ir/functions/counted-arguments.ts`) take the iterator path. Programs that write no such member keep their bytes.
