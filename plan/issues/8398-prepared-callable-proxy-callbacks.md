---
id: 8398
title: "Prepared IR path: a callable Proxy as a built-in's callback throws TypeError"
status: ready
created: 2026-12-22
updated: 2026-12-22
priority: medium
horizon: m
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8039, 8358]
---

# #8398 — IsCallable of a built-in's callback leaves out Proxies

## Problem

A built-in asks `b.holds(instr, callback, ["function"])` whether its callback is callable. A Proxy of a function is
callable too, but is of the kind `proxy`, so the built-in throws a TypeError. 2026-12-22, by probe:

- `[1].some(new Proxy(function (x) { return x > 0; }, {}))` throws on main; node answers `true`.
- The iterator helpers (#8358) do the same for their callback, and for an iterator whose `next` is a Proxy.
- `Promise.try(new Proxy(function () { return 1; }, {}))` (#8420) answers a promise rejected with the TypeError.
- `Reflect.construct(X, [], new Proxy(F, {}))` throws the TypeError of IsConstructor(newTarget) where node succeeds, also
  for a user function as target (found in the review of #8397).

## Implementation Plan

To be written before the code. Starting point:

- **Reuse** `whereCallableProxy` in `src/ir/program/dynamic-proxy-invocation.ts` (from PR 8424) as the predicate, so that
  no built-in tests the kind itself.
- **Assumption, not tested** (the RegExp lane's reading of the code): one change inside `callbackCall`
  (`dynamic-realm-calls.ts`) would cure array callbacks, iterator-helper callbacks and `next`. To check first: the
  `holds(…, ["function"])` tests that run before `callbackCall` throw the TypeError themselves.

Acceptance: the probes agree with node, and a program that holds no Proxy keeps its bytes.
