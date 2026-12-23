---
id: 8514
title: "Prepared IR path: a Date or a Proxy as an operand of a dynamic operator ends the program"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [7208, 7777, 8154, 8474]
---

# #8514 — ToPrimitive of a Date and of a Proxy

Found in the review of #8474; main has it as well. Measured on 2026-12-22, main bb1f46a320, target standalone. Each program
below ends at a run-time trap that it cannot catch:

```js
function add(a, b) { return a + b; }
add(new Date(0), 1);                                    // a string
add(new Proxy({ valueOf: function () { return 3; } }, {}), 1); // 4
```

The same with `-` in place of `+`, for `new Date(0) + 1` without a function around it, and for `String(new Date(0))`.

- A Date converts by its `@@toPrimitive` (§21.4.4.45), whose hint "default" is a string: that needs `Date.prototype.toString`,
  whose text formatting #8154 left open.
- A Proxy converts through its `get` trap, which reads `@@toPrimitive`, `valueOf` and `toString` of the target; #7208 has the
  half that never calls them.

## Implementation Plan

To be written by whoever takes it, on the shared ToPrimitive functions of #7777 (`src/ir/program/to-primitive-variants.ts`):
measure first which of the two needs more than a realm method that is missing.

### Acceptance criteria

- The programs above, with `+`, `-`, `<`, a template and `String(…)`, answer as node or stop at an abort that names what is
  missing.
