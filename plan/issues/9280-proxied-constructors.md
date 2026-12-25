---
id: 9280
title: "Prepared path: new on a proxy of a built-in, and Reflect.construct of a built-in in a variable"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [7979, 8039, 8593, 8602, 9040]
---

# #9280 — A built-in constructor behind a proxy or a variable

## Problem

Three constructions stopped at run time:

- `new (new Proxy(Date, {}))(5)`: a proxy without a `construct` trap passed only source functions on.
- `Reflect.construct(Ctor, args, NewTarget)` with a built-in in the variable `Ctor`: only a built-in that such a call
  spells was compiled with a newTarget of its own.
- `construct(target, args, newTarget) { return Reflect.construct(target, args, newTarget); }`, the usual trap, where
  the program binds a function anywhere: the proxy as newTarget was taken for a bound function's target.

## Implementation Plan

- `dynamic-proxy-invocation.ts` gets `constructOverList`, [[Construct]] after the checks, from `dynamic-reflect.ts`.
  `Reflect.construct` and a proxy without a trap both call it, as one shared function of the program. It reads
  newTarget's `prototype` with the reader that knows proxies, and `constructBuiltin` takes that reader.
- `constructOverArrayLike` writes the checks of `Reflect.construct` in one place; `reflectConstruct`, which had that one
  user, goes. The check of newTarget is `whereBaseConstructs`, which looks through proxies.
- `new-target-survey.ts`: a built-in that the program reads as a value may be the target of a proxy, or of a
  `Reflect.construct` that spells none.

Code quality: one [[Construct]] over a list for both callers, and the abort of the proxy's own goes.

## Result

- `Proxy/construct/trap-is-missing-target-is-proxy.js` and `Error/prototype/stack/getter-foreign-new-target.js` newly
  pass. Of 222 related files, run before and after, none is lost.
- The 805 programs of `scripts/prepared-byte-identity.mts` are byte-identical. Where a proxy or a `Reflect.construct` may
  have a built-in target, its program holds the constructions of every built-in it reads as a value: 8 % more bytes for
  Map, Set and TypeError. A target written as a function, a class or a literal is none, so `new Proxy({}, …)` and the
  usual IsConstructor test, `Reflect.construct(function () {}, [], f)`, cost under 50 bytes.

Open, all stopping by name as before: a class whose heritage is a proxy of a built-in; `RegExp`, `Function` and `Proxy`
behind a proxy or with another newTarget; a built-in that the program reaches only through a `constructor` property;
`Reflect.construct` itself called through a variable; a bound function that ends at a proxy.
