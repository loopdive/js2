---
id: 10165
title: "A global that only a store creates holds what the file stores"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [9045, 9115, 9808, 10161]
---

# #10165 — A global that only a store creates holds what the file stores

## Problem

```js
var sc_JS_GLOBALS = this;
function RunBenchmark(name, count, run, warn) {
  for (var n = 0; n < count; ++n) {
    result = run();
    if (!warn(result)) throw new Error("…");
  }
}
```

A read of `result`, which no file declares, was an unknown value, and what the file stored in it counted as handed out. And
the first line lets any code reach all `var`s, although nothing reads `sc_JS_GLOBALS`. Both kept the objects of Octane's
EarleyBoyer from getting a layout.

## Implementation Plan

- The global object has the names that a script declares as properties, and `Names.reachAsProperty` finds the code that can
  use them so (#9045). A name that a store alone creates is one more of these: `Names.#created`, for each name that the
  index finds in a store and that has no declaration. It has a cell as the others do.
- A setter of `Object.prototype` can run instead of the store: then the old way stays. A supplied global, one of the
  language, the name of a block function and a program with `eval` stay as they were too. So does each name where the program spells
  `__proto__`, `__defineSetter__` or `__defineGetter__`, which can give the global object a setter.
- `Names.isNeverRead`: `var g = this` reaches nothing where the name stands nowhere else, as a name or as a text.
- Clean-up on the way: the index keeps the texts of a file, from which `readsCaller` follows.

## Result (2026-12-27, on the branch of #10161)

With its `eval` taken out, the pairs of EarleyBoyer are refused a layout only because code reads vectors that hold them by
index.

Acceptance:

1. `tests/issue-10165-globals-without-a-declaration.test.ts`: five programs whose objects keep their layouts, six in which
   code changes a name through the global object, all with Node's answers, and 30 whose calls Node confirms.
2. The speed guard's programs keep their speed.
