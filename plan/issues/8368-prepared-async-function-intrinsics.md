---
id: 8368
title: "Prepared IR path: %AsyncFunction.prototype% on an async function's chain (§27.10.3)"
status: done
assignee: ttraenkler/claude-async
created: 2026-12-21
updated: 2026-12-22
completed: 2026-12-22
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: async-functions
goal: ir-full-coverage
sprint: current
depends_on: [8333, 8386]
related: [8333, 8038, 8350, 8386, 8421]
# 2026-12-22 (#8368): two catalog rows beside the generator functions', which now share one builder with them.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8368 — an async function's [[Prototype]] is %AsyncFunction.prototype%

## Problem

Since #8333 an async function runs on the Prepared path, but its function object is an ordinary function's: its
[[Prototype]] is %Function.prototype% where §27.10.3 says %AsyncFunction.prototype%. A program that asks sees a wrong
answer, with no refusal:

| program (`var f = async function () {}`) | node | Prepared (branch of #8333, 2026-12-21) |
| --- | --- | --- |
| `Object.prototype.toString.call(f)` | `[object AsyncFunction]` | `[object Function]` |
| `f[Symbol.toStringTag]` | `AsyncFunction` | `undefined` |
| `Object.getPrototypeOf(f) === Function.prototype` | `false` | `true` |
| `f.constructor === Function` | `false` | `true` |

Found by the adversarial review of #8333 (finding S4). In the 510-file guard census of #8333 two test262 files fail
on it (`built-ins/AsyncFunction/*`).

## Implementation Plan

As #8038 and #8386 did for the two kinds of generator function, whose tables this extends by one row:

- `functionKindRows` (`native-realm-catalog.ts`) builds a constructor and its `prototype` for all three kinds; the rows of
  %AsyncFunction% and %AsyncFunction.prototype% come after the last ones. A call of %AsyncFunction% (dynamic code) is the
  run-time abort `Function`'s has;
- `FUNCTION_KINDS` (`builtin-prototype-keys.ts`, was `GENERATOR_FUNCTIONS`) gets the `asyncFunction` family, which gives
  `instanceof`, Object.prototype.toString and the held constructor their answers;
- a new function object asks `IR_DYN_ASYNC_FUNCTION` for its [[Prototype]], as an async generator function does for its own;
- held only where the program has an async function (the `asyncFunction` realm family of #8333).

**Acceptance:** the four rows above print as node; a program without an async function is byte-identical;
`built-ins/AsyncFunction/*` measured before and after with the census.

## Result

Measured 2026-12-22 with `prepared-census.mts --harness real` on frozen trees: of 196 files (those of #8421, and all that
name `AsyncFunction` or ask an async function for its prototype, tag or constructor) #8401's code passes 5, #8421's 61 and
this 62, 0 lost. The one file is `AsyncFunctionPrototype-is-not-callable.js`; the gain is the four answers above, which
were silently wrong. The guard of 330 related passing files keeps 330. Of 14 fixed programs only the two with an async
function change bytes.

**What still stops.** 9 of the 18 files in `built-ins/AsyncFunction` read `.constructor` straight off a function literal, which
the Prepared path refuses for every kind of function. In a program that names `Symbol`, `Object.prototype.toString.call(f)`
is a run-time abort, as for generator functions, until #8350 reads the live tag.
