---
id: 8821
title: "Prepared path: a Promise built-in aborts for a primitive in a program that holds a prototype it reads through"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: ir
language_feature: promise
goal: ir-full-coverage
sprint: current
parent: 7557
related: [7354, 8091, 8333, 8523, 7363, 7672, 8820]
---

# Invoke(value, "then") of a primitive

## Problem

```js
function P(executor) { executor(function () {}, function (e) { print(e instanceof TypeError); }); }
P.resolve = function (v) { return v; };
Object.getPrototypeOf([]);
Promise.race.call(P, [7]); // node: true; main: the run-time abort "Promise.race on a primitive"
```

`tests/issue-8091-prepared-promise-statics.test.ts` ("the combinators over another constructor") is red on main since
#8523, which makes a program that spells `getPrototypeOf` hold `Object.prototype`.

Cause: `invokeThen` did not read a primitive's `then`. It asked whether the program holds any object a primitive reads
through; if not, `then` is absent and Call throws its TypeError, else it aborted, because a `then` could be there. #8523
only made more programs hold the root. The abort is older: a program that writes `Number.prototype.then` always had it.

## Implementation Plan

- Where: `invokeThen` (`src/ir/program/dynamic-promise-capability.ts`).
- Change: it reads `then` as the specification does, GetV and then Call. An object's is [[Get]], as before. A primitive's
  is `primitiveRead` (`dynamic-member-reads.ts`), the read an ordinary `v.then` uses, with the primitive as receiver.
  The one call behind both throws for a `then` that is no function.
- Removed: `primitivesLackThen` and the abort. No new helper.

Acceptance: the red test is green; a primitive with and without a `then` answers as Node does; the comparison programs
keep their bytes; quality: one read and one call in place of three answers.

## Expectations changed

`tests/issue-7363-prepared-eval-refusal.test.ts`, two rows: `var eval; eval("1")` and the same from a function. Since a
valueless top-level `var` of a standard global is the global's property (#7672), the call is refused as a direct call
without a plan, no longer as a call of a value that is never a function. The refusal is still right: in Node such a `var`
keeps the global `eval`, so the call is a direct eval, which this path does not lower there. The old reason would have been
a TypeError at run time, which Node does not throw.

`tests/issue-7354-fa-function-values.test.ts` (26 red) and `tests/issue-7354-p-parameter-contracts.test.ts` (2 red) asked
`programDynamicContracts` without `moduleExports` (needed since PR 8553) and `identity` (needed since #8820).

- Both ask through one helper now, `tests/helpers/program-dynamic-contracts.ts`, which passes what `program-source.ts` does.
- Three rows pinned an async function expression as refused or without the dynamic signature. Since #8333 it has the
  signature and runs: one row compares its answer with Node, one moved to the signatures, and the third uses an async
  generator, which still has none.

## Result

2026-12-23, main bbbd437937, script goal, against Node: of 15 programs that call `race`, `all`, `allSettled`, `catch` or
`finally` with a primitive, main aborts in 11 and answers 4; now all 15 are right. The 805 programs of
`scripts/prepared-byte-identity.mts` give the same output.

| Program | main | now |
|---|---|---|
| `Promise.race.call(P, [7, "s", true])`, no prototype held | 100,940 bytes | 100,903 |
| the same with `Object.getPrototypeOf` | 105,809, aborts | 106,643, right |
| `Promise.all([1, 2]); Promise.race([3])` | 105,242 | 105,288 |
