---
id: 9082
title: "Prepared path: a proxy whose target or handler is a proxy, and a prototype chain through a proxy"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [8039, 8158, 8541, 8676, 8902]
---

# #9082 — Proxies of proxies

## Problem

38 open ES2015 test262 files (CI run of `570228524`, 2026-12-24) end at a run-time abort that names a proxy: an
invariant check whose target is itself a proxy, a handler that is a proxy, `instanceof` and `isPrototypeOf` over a
proxy, `hasOwnProperty`, `Object.isFrozen` and `Object.defineProperties` of one, and a `Reflect.defineProperty` that
answers `false`.

## Implementation Plan

An operation of an object that may be a proxy is one shared function of the program (`dynamic-object-operations.ts`,
#8541). That family holds [[Get]], [[HasProperty]], [[Set]] and [[Delete]]; it gets the internal methods that only read
an object: [[GetPrototypeOf]], [[IsExtensible]], [[GetOwnProperty]] and [[OwnPropertyKeys]].

- The invariant checks (`dynamic-proxy.ts`, `dynamic-proxy-own-keys.ts`) and the trap's lookup ask by these functions,
  so a target or a handler may be a proxy. `ordinaryTarget`, the abort for one, goes away. The checks read in the
  specification's order, which a target that is a proxy observes.
- `prototype-chain.ts` holds the one walk `instanceof` and `isPrototypeOf` share; the two had their own.
- `descriptor-compatibility.ts` holds which descriptor a property that is not configurable takes
  (ValidateAndApplyPropertyDescriptor), in place of the abort of `ordinaryDefine`.

Acceptance: answers and the order of traps equal node's; no test262 file is lost; no operation has a second
implementation for proxies beside the shared one.

## Result

Measured on 2026-12-24 (base `22b496fc5`, IR path, standalone): 19 of the 38 open files pass, and none of the 474 control
files is lost. Still aborts by name: ToPrimitive of a proxy (6 files read `"" + proxy`), `for`-`in` over a proxy (4), an
array whose prototype is a proxy (4), a built-in constructor called through a chain of proxies, a new property of an
array whose `length` is not writable, `Object.defineProperties` on a proxy (a proxy as the map of descriptors works), and
a descriptor that is a proxy itself.
