---
id: 8368
title: "Prepared IR path: %AsyncFunction.prototype% on an async function's chain (§27.10.3)"
status: done
assignee: ttraenkler/claude-async
created: 2026-12-21
updated: 2026-12-24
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

**Bound functions (review of PR 8490).** BoundFunctionCreate (§10.4.1.3) gives a bound function its target's
[[Prototype]]; `bind` always left %Function.prototype%, so `Object.getPrototypeOf(f.bind(null)) === Object.getPrototypeOf(f)`,
the inherited `constructor`, `instanceof` it and the tag were silently wrong for every kind of function with a prototype of
its own. `bind` now links the target's, where the program can hold such a function (`holdsOtherFunctionPrototypes`, the
one place that says so): the three kinds, a derived class, an Error constructor (`TypeError.bind(null)`: %Error%), which a
`catch` or a promise's rejection reaches too, and a TypedArray's (%TypedArray%). Other programs with `bind` keep their
bytes. The link costs, measured on one small program each: +504 bytes with only ordinary functions where the program names
an Error constructor (or reads a caught error, or uses promises), +394 with an async function, +594 with a generator, +219
with a derived class. A narrower condition would leave `e.constructor.bind(null)` silently wrong.
A Proxy as the target stays the run-time abort "call of a Proxy" it was, so its `getPrototypeOf` trap is not
skipped silently.

**The function's text (merge with main, 2026-12-24).** The link to a [[Prototype]] replaces a function's bag, and the bag
holds the source text since #8327. So `String(f)` of an async function stopped at run time after the merge, as that of an
async generator function did on main. A linked bag takes the text over now, in a slot it has only where the realm keeps
texts (`$DerivedConstructorBag`).

A conversion beside a read of `toString` stopped too, for a generator function on main as well: the walk to
Function.prototype took %AsyncFunction.prototype% for an object with unknown keys. Where the realm stores every own key of
such a prototype, a miss on it is known now (`buildSourceKeyPathUnresolved`).

**Bytes.** A program that uses `Array.fromAsync` (#8415) holds these families too, although it spells no async function:
its algorithm is one (+1.7 kB on one small program). A program with promises and `bind` pays for the link as above.

**What still stops.** A read of `Symbol.toStringTag` after a program deleted it from %AsyncFunction.prototype% is a
run-time abort, as for generator functions; so are `String(P)` and `Reflect.ownKeys(P)` of that prototype `P`, which
answered with Function.prototype's before. The two stops noted here before, `.constructor` read straight off a function
literal and Object.prototype.toString in a program that names `Symbol`, are gone with main.
