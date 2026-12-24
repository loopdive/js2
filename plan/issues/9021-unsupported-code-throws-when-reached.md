---
id: 9021
title: "Prepared IR path: code that cannot be compiled throws a catchable Error when it is reached, and a report lists it"
status: done
completed: 2026-12-24
assignee: ttraenkler/claude-clear-errors
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: errors
goal: ir-full-coverage
sprint: current
parent: 7354
loc-budget-allow:
  # 2026-12-24: +23, the statement entries (list, tail, body) each ask the policy before they lower; the policy itself
  # is in src/ir/control-flow/unsupported-throws.ts.
  - src/ir/from-ast.ts
func-budget-allow:
  # 2026-12-24: +1, the abort body of a unit takes the message, so the line wraps.
  - src/ir/from-ast.ts::lowerFunctionAstToIr
related: [3678, 7486, 8402, 8980]
---

# #9021 — unsupported code throws when it is reached

## Problem

On the Prepared path a construct without a lowering has one of two effects. In a function the body becomes an abort
([#7354](7354-prepared-path-harness-prelude-milestone.md) U): the whole function is lost, and calling it ends the
program with a Wasm trap that no `catch` sees and that names nothing. At the top level it fails the whole build.

```js
function parse(text, fast) {
  if (fast) return /a{1001}/.exec(text); // refused: today parse(text, false) traps as well
  return slow(text);
}
```

## Implementation Plan

An opt-in policy beside `"abort"` and `"refuse"`: `unsupportedCode: "throw"`. The default stays `"abort"`, so a refused
program is never counted as compiled by test262, the benchmarks or CI: a test that expects an `Error` must not pass
because the compiler threw one.

- **Which code throws:** the smallest piece that can take the refusal, tried outwards: the innermost statement or
  field initializer, the function's body, the function (a refused parameter), up to the unit's declaration.
- **What it throws:** `Error("Not supported by js2: <reason> (<file>:<line>:<column>)")`. The run-time abort sites
  (#7486: an operation that fails for some values only) throw the same way.
- **Report:** `requiredPreparedUnsupportedCode(result)`: refused code first, then the operations, in source order.
- **Unchanged:** syntax and early errors, and refusals found before a body is lowered, fail the compile.

### Target structure

- `control-flow/abort-bodies.ts` keeps the retry record. It remembers the **node** a refusal was raised at instead of its
  function; the policy is what a subclass overrides: which node takes a refusal, and what a site answers.
- `control-flow/unsupported-throws.ts` (new): the policy `"throw"` as a subclass, the report, and the two calls the
  statement lowering makes.
- `realm/throw-reference-error.ts`: `emitThrowNativeError`, taken out of `emitBindingReferenceError`, which reuses it.
- `from-ast.ts`: the three statement entries ask the policy; no arm of its own.

### Acceptance

1. Without the option the output is byte-identical.
2. With it, every module validates and the program catches the error.
3. Quality: no second retry loop, no second way to throw a native error, no test of the policy's name outside the entry.

## Result

Measured 2026-12-24 on `781884879` plus this change, before the review's fixes; the 805 programs again on
main `d2dfee8af` after them.

| Check | Result |
|---|---|
| Default, 805 programs of `prepared-byte-identity.mts`, two trees | byte-identical |
| 63 test files on abort bodies and sites, two trees | same results (42 tests fail on both) |
| Option on, the same 805 programs | all modules valid; 2 more build |
| Option on, 375 test262 files (every 60th; an unfinished run of 734) | all modules valid; 4 of the 5 refused valid programs build; the 11 with a syntax error are still refused |

Cost of the option on the 243 test262 files compiled both ways: +8% bytes, +1% compile time. A program without an Error
of its own grows by up to 25 kB, the realm's Error family.

Compile time grows with the refusals, because each lowers its unit again: 200 refused top-level statements took 1.5 s,
the same program with supported ones 0.12 s.

An independent review found one wrong answer (statements after a block function with a refused parameter were dropped)
and three gaps (async functions that threw at once, instance fields, internal names in messages); all are fixed and in
the tests.

## Left out

- A refused **parameter** of an async function throws at the call; JavaScript would reject the promise.
- A gap the physical plan finds after lowering (`Math.cosh`) takes the whole function, not the statement, and at the top
  level it still fails the compile.
- `import.meta` in a Script is an early error the path does not report. In a function the default compiles it already;
  the option extends that to the top level.
- A gap inside the runtime's own built-in functions (`unmodelled` in the realm, e.g. `Object.seal` of a typed array)
  still traps: 9 of the 243 files reached one.
- An `arguments` element that `Object.prototype` answers still traps (`functions/arguments-element-read.ts`).
- The effects a refused statement would have had before the refused construct are not made.
- The option belongs to the Prepared entry. The public `ir: true` (#8980) has to pass it on and print the report.

## Tests

`tests/issue-9021-unsupported-code-throws.test.ts`
