---
id: 8386
title: "Prepared IR path: async generators, their request queue and prototypes (§27.6, §27.4, §27.1.3)"
status: done
assignee: ttraenkler/claude-async
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir
language_feature: async-generators
goal: ir-full-coverage
sprint: current
depends_on: [8333, 8364]
related: [8038, 8139, 8333, 8364, 8368, 8401, 8412]
# 2026-12-22 (#8386): from-ast.ts holds the language's `yield`, `await` and `return`: a `yield` that awaits its operand
# first, a `return` that does, and the frame kind passed on; the driver, queue and objects are modules of their own.
# native-realm-catalog.ts: the family's catalog rows; the generator family's builder now makes both.
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/runtime/contracts/native-realm-catalog.ts
---

# #8386 — async generators on the Prepared path

## Problem

An async generator refuses on the Prepared path in every shape: a class method at select ("has an async generator
method"), an expression, object method or declaration by its contract. By source text about 3,350 of the 3,396 files of
the ES2018 async-iteration cluster contain one (estimate by text search, 2026-12-21). None of the cluster's files
passes.

About 1,394 cluster files test destructuring parameters of async generator methods. Those need no change to parameter
binding: an async generator's FunctionDeclarationInstantiation runs at the call and its abrupt completion leaves the
call (§15.6.2 EvaluateAsyncGeneratorBody steps 1-2), unlike an async function's, which rejects the promise.

## Implementation Plan

Written before the code. The body stays a unit on the native generator frame (#8123, #8333); what is new is the public
object with its queue, and the mark that tells an `await`'s suspension from a `yield`'s.

**1. Two suspensions in one frame.** `gen.yield` carries an `awaited` mark for `await`; a step then completes
`STEP_COMPLETION.awaited`, asked by a new contract `js.object.generator-awaited`. `js.object.generator-done` answers
the raw completion code as a Boolean, so it is read only once `-awaited` (and, for a sync generator, `-delegated`) is
ruled out. An async function has one kind of suspension and keeps its unmarked `await`, so its bytes do not change.

**2. Operands.** In an async generator `yield x` awaits `x` and then yields the settled value (§27.6.3.8), and
`return x` awaits `x` and then returns (§14.10.1). The front end writes both as an `await` suspension followed by the
existing `gen.yield` or early return.

**3. The public object is not the frame's object.** It has a brand of its own (`REALM_BRAND.asyncGenerator`), so
%GeneratorPrototype%.next rejects it, a [[Prototype]] read from the function's `prototype` (%AsyncGeneratorPrototype%
where that is no object), and one private slot with the record `[coroutine, state, head, tail]`. The coroutine itself
is a frame object on a null-prototype object no program reaches, as an async function's.

**4. The driver**, `src/ir/program/dynamic-async-generators.ts` (queue and record in `-queue`, the function's and the
call's objects in `-objects`), beside `dynamic-async-functions.ts`: requests
`[mode, value, resolve, reject, next]` form a linked queue. Three anonymous built-ins, each expanded once in the
realm's caller: *resume* (runs the frame and acts on its three outcomes: awaited, yielded, completed or thrown),
*settle* (AsyncGeneratorCompleteStep with `done: true`, then drain) and *serve* (starts the next request; a loop, so a
long queue does not grow the stack).

- `return(v)` on a generator suspended at a `yield` awaits `v` **before** the frame resumes, then resumes it in return
  mode, or in throw mode where `v` rejects (§27.6.3.7): the engine's return mode runs a `finally` at once.
- `return(v)` on one that has not started or has completed awaits `v` too, and settles with it (§27.6.3.9).
- `next`, `return` and `throw` on a wrong receiver reject the promise they answer; they never throw.

`awaitValue` of #8333 takes its two closures from its caller, so both drivers share it.

**5. Intrinsics.** %AsyncIteratorPrototype% with @@asyncIterator, %AsyncGeneratorPrototype%,
%AsyncGeneratorFunction.prototype% and %AsyncGeneratorFunction%, held only by a program with an async generator
(realm family `asyncGenerator`). Rows come after the catalog's last row, selectors at the very end of
`NATIVE_INTRINSIC_SELECTORS`. A function object gets %AsyncGeneratorFunction.prototype% as its [[Prototype]] through
the existing `js.object.link-constructor-heritage`.

**6. Admission.** `generator-selection.ts` keeps the one predicate per question; expressions, object methods, class
methods and declarations open together.

**Refused by name until the next step:** `yield*` in an async generator and `for await`. `yield*` cannot reuse the sync
delegation: it needs GetIterator(async), awaits each inner result and passes on its value, where the sync path hands
out the inner result object unchanged.

**Reuse.** The frame engine, `lowerGeneratorClosureStart`, `awaitValue`, the promise builders and `iterResult`. No new
frame engine and no new host import.

**Code-quality acceptance.** No second suspension lowering, no second Await, no arm that differs from a sibling only by
a flag; every new module below 300 lines; new rows in `scripts/compiler-boundaries.json`.

**Acceptance.**

- `tests/issue-8386.test.ts` prints as node, in job order: queued `next` calls, `yield` of a promise and of a
  rejection, `return` and `throw` in every state and through `finally`, a wrong receiver, the prototype chain;
- %GeneratorPrototype%.next of an async generator throws;
- modules of programs without an async generator keep their bytes;
- no lost pass on at least 300 related passing files.

**To measure with this step:** how many cluster files stop at "its frame cannot hold value … of type string"
(`return [a, b].join("|")` after a suspension, which sync generators on main refuse too). Commit `2046d171dc` shows a
local remedy.

## Result

Measured 2026-12-22 with `scripts/ir-census/prepared-census.mts --harness real --jobs 2` on frozen trees, base
`25ffa1919f` (#8364) against `6f793c94c2`. The later commits merge #8364's review fixes, which touch no lowering, and
rename one field.

| files | base pass | head pass | lost |
|---|---|---|---|
| fixed 300-file sample of the 3,396 async-iteration files | 0 | 131 | 0 |
| 330 related files that passed before | 330 | 330 | 0 |

Of the 169 sample files still open, 76 contain a `yield*` and 71 a `for await` (#8401). The other 22: object rest in a
parameter pattern (5), `arguments` in a class method (3), direct or global-script `eval` (up to 7), and single causes.
None fails an assertion; each is a compile refusal or a run-time abort.

14 programs without an async generator (plain, promise, generator, async, class, collection, symbol) compile to the
same bytes on both trees.

"its frame cannot hold value … of type string" stops **no** file of the sample, so its remedy stays out.

**Known limits, each loud:** two `yield`s of which one yields an object with a self-referencing `then` crash the
TypeScript checker (5.9.3, `getReturnTypeFromBody`); `instanceof` or `Object.prototype.toString` on a generator in a
program that also names `Symbol` aborts, as for sync generators.

## Review of `98505fd5a2` (adversarial, fresh context): not met, answered

1. **A call made while a `yield` answers ran the body too early** (silent wrong answer, or `illegal cast`). `resume`
   entered *suspended-yield* before AsyncGeneratorCompleteStep, whose read of `then` can run the program. The state now
   stays *executing* until the step is complete (§27.6.3.8). `serve` needs no arm for *executing*: each call of it
   follows an entry into *suspended-yield* or *draining* with no program code between. Tested with the repro, a second
   `yield`, two calls behind a waiting request, and a `return`. The last is tested against the specification's order:
   V8 runs the request inside the getter, before it fulfils the outer promise.
2. **A class was refused for a nested sync generator's `yield*`.** The refusal asks for the function that owns the
   `yield*`. A sync generator called in place now runs in an async generator method. The reviewer's program stays refused
   by two other rules, both by name: a nested *declaration* without a return type, and a closure in a variable of a
   frame (its cross-suspension captures are #8348).
3. **One lookup of a held prototype**: `heldPrototype` in `native-builtin-functions.ts` serves the generators, the
   iterators and the arrays, whose `nativeArrayPrototypeGlobal` was a third copy.
4. **Small ones**: the doc sentence is rewritten, `isAsyncFunction` is a type predicate again and the cast is gone,
   `AbstractFunction` is the union of the known built-ins, and the queue's function is `enqueueRequest`.

`for await` in a class method is refused by name, now with a test. `var [c] = yield 1`, broken on main too, is #8412.

**Second look at `f6e501ae14`:** the driver holds, one point left: the refusal's `isAsyncDelegation` copied
`isSyncDelegation`. Both now ask `delegatingFunction` (`generator-selection.ts`). A `yield*` in a computed key is still
counted to the method it names, not to the code around it, as before.

**Known limit of the shared Await, not of async generators:** about 3,000 queued `return(b)` whose `b.constructor` throws,
or 3,000 such `await b` in any async function, overflow the stack: the throw resumes the frame in place.

**Repeated on `f6e501ae14`:** 300-file sample 131 pass, 0 lost against the first run; 330-file guard 330 of 330.
