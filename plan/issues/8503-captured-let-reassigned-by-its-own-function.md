---
id: 8503
title: "A `let` that its own function reassigns cannot be captured by a closure"
status: in-progress
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: bugfix
area: ir
goal: ir-full-coverage
sprint: current
related: [8492, 8508]
assignee: "ttraenkler/session-e"
---

# A captured `let` that the function itself reassigns

```js
function g(call) {
  let arg = "x";
  arg = "y";
  return call(() => arg);
}
```

The Prepared path ended at the run-time abort `closure inside g captures non-local binding "arg": a slot or nested
function has no capture field`. The harness helpers of the Temporal tests have this form.

A `let` that a closure captures and somebody reassigns lives in a shared cell. `lowerVarDecl` first gave the binding a
function slot, because the function reassigns it, and made the cell afterwards, only for a binding that was still an
ordinary local. The slot won, and a slot cannot be captured.

## Implementation Plan

### Target structure

- `livesInSharedCell` (`src/ir/functions/function-hoisting.ts`) already answers the question. `bindLocalName`
  (`src/ir/from-ast.ts`) asks it before it chooses a slot, so a declaration and a leaf of a pattern take the same way.
  It accepts a leaf too.
- `bindNewCell` (`src/ir/functions/closure-captures.ts`) makes the cell. The two places that did it, the end of
  `lowerVarDecl` and `bindCapturedLocal`, use it.
- The `i32` counter slot asks the same question instead of having its own condition.

### Acceptance criteria

- The forms in `tests/issue-8503-captured-reassigned-let.test.ts` agree with node: a write before and after the closure
  is created, a write by the closure, `++`, a pattern leaf, a binding of a block and of a loop body.
- JS-environment output is byte-identical.
- Quality: one place makes a cell; `from-ast.ts` does not grow.

## Result

Measured on 2026-12-22 against main b8631823f1, comparing the compiled program's answer with node's: of 37 small programs
with a captured, reassigned `let`, 24 agree (3 before); no program got worse. The three tests pass. The comparison of the
JS-environment output and the test262 run before and after are still open.

Still refused, each for its own cause:

- the head binding of a `for` (`for (let i = 0; …) fs.push(() => i)`), which needs a copy per iteration, and a `for`-`of`
  head binding the body reassigns;
- a `let` of a top-level block that is captured and reassigned;
- a `let` or `const` read by a function declaration nested in the function ("is not in scope");
- a generator closure, whose frame has no field for a cell;
- a closure created before the declaration it reads.
