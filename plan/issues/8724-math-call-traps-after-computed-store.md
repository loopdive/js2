---
id: 8724
title: "A call like Math.sqrt(4) traps once the program stores into the result of slice() by a computed index"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-23
updated: 2026-12-25
priority: high
horizon: s
complexity: S
feasibility: medium
reasoning_effort: high
task_type: bug
area: ir
language_feature: builtins
es_edition: multi
goal: correctness
# Not on main yet: 8668 (PR 8634) repairs similar refusals.
origin: "Found by the review of the array methods of number vectors (#8537)"
---

# #8724 — A call like `Math.sqrt(4)` traps once the program stores into the result of `slice()` by a computed index

## Problem

On main 39e4cc268c (2026-12-23), target `standalone`, `wholeProgram: prepared-program-required`:

```js
export function run() {
  const b = []; b[2] = 1; const a0 = b.slice();
  function f() { return Math.sqrt(4) * 1; }
  for (let i = 0; i; i++) { a0[i] = 97; } // never runs
  return f();                             // RuntimeError: unreachable; JavaScript answers 2
}
```

Without the store, or with `b[i] = 97` instead of `a0[i] = 97`, it answers 2. The linear backend traps in the same program
(tested on the branch of #8537). Where the program creates no function value, the compiler refuses instead: "dynamic operation
js.closure.call:1 in a program that creates no function value has no Prepared intrinsic". For
`let i = 1; a0[i] = 97; n = n + Math.sqrt(4);` it says "assignment to "n" (f64) got dynamic".

PR 8634 (#8668) repairs similar refusals, not these: with its head f0157f4867 the trap and the last refusal are the same.

Probable cause, read off the messages and not proven: the object `a0` is unknown to the proof that the realm's built-ins are
unchanged, so a store with a computed key counts as one that may replace `Math.sqrt`. The call then goes through the function
value, which this program's realm does not have.

## Implementation Plan

1. Find where the store takes the proof away: the facts behind `isPristineBuiltinGlobal` and `foldsBuiltinMember`
   (`src/ir/from-ast.ts` asks them), and what they make of a receiver that is the result of `slice`.
2. An array that a built-in method makes is not `Math`, nor any other object of the realm. Say so where the receiver's origin is
   derived (`src/ir/dynamic/source-dynamic-provenance.ts`), not at the call.
3. Where a built-in really may have been replaced, the realm must contain the function value, or the program is refused when it is
   selected. A trap is never right.

### Acceptance

- The programs above answer what JavaScript does on both backends.
- `const m = Math; m["sq" + "rt"] = f; Math.sqrt(4)` still calls the replaced function, as it does today.
- One test for each program and backend; no other module of the parity corpus changes its bytes, except to a direct call.
- Quality: one rule about the origin of the receiver, no list of methods beside it.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, its repro `tests/fixtures/closed-issue-repros/8724.js` agrees with Node on standalone (`tests/issue-9516-closed-issue-repros-1.test.ts`).
