---
id: 9961
title: "Proven arrays: a function expression as an element compiles again"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: xs
complexity: XS
feasibility: easy
reasoning_effort: high
task_type: bug
area: ir
language_feature: arrays
es_edition: multi
goal: performance
related: [9115, 9848]
---

# #9961 — Proven arrays: a function expression as an element compiles again

```js
class P {}
new P();
let v = 3;
for (const f of [(x) => x + 1, (x) => x * 2]) v = f(v);
```

On main as of eb07acfab this does not compile or traps: `dynamic operation box of a non-primitive value has no Prepared
intrinsic`. Such an array is a proven one (#9115), and since #9848 also where the program loops over it or maps it. Found by
the review of #9944.

## Implementation Plan

- `makeProvenArray` lowers the elements with `lower`, which leaves a function expression as a closure that nothing can box.
  `value`, which `push` and the arguments of a call use, stores it as its function value.
- Use `value` for the elements and the lengths too, and drop `lower` from `ArraySource`: one way instead of two.

Acceptance: the programs of the test, which fail on main, answer as in Node on both backends; arrays of numbers compile to the
same bytes.

## Test Results

All six programs of `issue-9961-functions-in-arrays.test.ts` fail on main and pass here. A loop that makes arrays of numbers
from a counter, a product and a sum compiles to the same bytes as before on both backends.
