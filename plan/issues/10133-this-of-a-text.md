---
id: 10133
title: "`this` of a function that a text is given to is a String object"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [8944, 9808, 10051]
---

# #10133 — `this` of a function that a text is given to is a String object

## Problem

```js
String.prototype.toDisplay = function () { return this.charAt(0) === "'" ? this.slice(1) : this; };
```

In sloppy code, `"abc".toDisplay()` runs with a String object as `this`. The object flow took an unknown value for it.
A method of an unknown value may be any code, so from there on everything that is added to a prototype counted as called
by anybody, with any `this`. In Octane's EarleyBoyer that is one of the causes that keep its pairs without a layout, and
the analysis of the whole program does not end within its limit.

## Implementation Plan

- `built-ins.ts`: one `asObject` (ToObject) takes the place of `#boxed` in `functions.ts` and `asObject` in `calls.ts`, which
  both gave an unknown value. For a primitive it makes the object as `new String` does (`make`, `#fill`). A symbol and a
  bigint have no such constructor in the table, so theirs stay unknown.
- `Object.assign("a", from)` stores in that object.
- `sealed-facts.ts`: `receivesObject` says that a function can take its `this` as it comes. That has to ask what the calls
  give, not what the body finds: `Activation.isBoxed`.
- Quality: no new module, no new list; `PROTOTYPE_OWNERS` names the constructor of each primitive type already.

## Result (2026-12-27, on the branch of #10051)

Together with #10134 the analysis of EarleyBoyer as a script ends after 3,400 calls and 1.8 seconds. Before, it stopped at
2,000,000 calls without a result.

Acceptance:

1. `tests/issue-10133-this-of-a-text.test.ts`: programs that call functions on a text, a number or a boolean keep the
   layouts of their objects and answer as Node does; for 19 programs in which such an object leads to a call, the analysis
   says that the called function runs.
2. The speed guard's programs keep their speed.
