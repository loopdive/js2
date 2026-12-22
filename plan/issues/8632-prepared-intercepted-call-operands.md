---
id: 8632
title: "JSON.stringify(v) of a value the checker can type, and of one without a JSON text, on the Prepared path"
status: in-progress
created: 2026-12-22
updated: 2026-12-22
priority: medium
feasibility: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [8363, 8628]
depends_on: [8628]
---
# JSON.stringify(v) of a value the checker can type, and of one without a JSON text

## Problem

from-ast intercepts the one-argument `JSON.stringify(v)` as `dyn.json_stringify`, which takes a dynamic value and answers a
string. That fits the harness and little else:

- `JSON.stringify(123)`, `("a")`, `(true)`, `({ a: 1 })`, `(function () {})` are refused: "JSON.stringify of f64 operand is
  deferred". The call with a second argument takes the same values.
- `JSON.stringify(undefined)`, of a function or a Symbol ends at the run-time abort "of a value without a JSON
  representation". The answer is `undefined`.

Counted in the run of issue 8628 (2026-12-22, 87 files that mention `stringify`): 14 `JSON/stringify/value-*` files and
`JSON/rawJSON/basic.js` name the first refusal.

## Implementation Plan

- **Operand.** Where closures are function objects, the arm converts its operand with `functionObjectDynamicValue`, the
  helper every other dynamic call uses for its arguments, instead of refusing. `Object.prototype.toString.call(v)`, the arm
  above it, has the same refusal and takes the same helper.
- **Result.** `dyn.json_stringify` gets the result type its builder is asked for: `string` on the legacy lane, which has no
  other; dynamic on the Prepared path, the shared function's own answer. A string, number
  or boolean always has a text, but gets no result type of its own: one form is enough. The abort and the test before it go away.

### Acceptance criteria

- The probes of both groups agree with node.
- The files named above pass, or what else blocks them is named here.
- No test262 file is lost; the harness-only program does not grow.
- Legacy output is unchanged.
- No second operand conversion; no new instruction kind.
