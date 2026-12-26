---
id: 9676
title: "Prepared path: more general gaps that the staging tests of test262 showed"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: medium
feasibility: medium
reasoning_effort: high
task_type: bug
area: ir
es_edition: multi
goal: ir-full-coverage
sprint: current
related: [9624, 8083, 8593, 9097, 9280, 9428, 7842]
---

# #9676 — more general gaps that the staging tests showed

## Problem

42 files of `staging/sm` and one of `built-ins/Proxy` still failed beside the open PRs. Measured on 2026-12-26, main
4e2d6133cb with #9624, #8791 and #9653: 12 passed. These causes meet ordinary programs too:

| Program | Before |
| --- | --- |
| `Array.from.call(Date, [])` | an ordinary object instead of a Date |
| `new DataView(buffer, 0, length)`, the conversion of `length` detaches the buffer | no TypeError |
| `/foo(.+)bar\1/u` on a string whose copy of the group ends inside a surrogate pair | matched |
| `Object.defineProperties(proxy, map)` | run-time abort |
| `Reflect.construct(RegExp, list, newTarget)`, `new` of a bound or proxied RegExp | run-time abort |
| `new (proxy.bind())` | run-time abort |
| `for (x of proxy)` whose `get` trap answers `target[key]`, bound or wrapped | run-time abort |

## Implementation Plan

- `dynamic-proxy-invocation.ts`: `constructAnyOr` (Array.from, Array.of, a promise capability, a buffer's species) uses the
  program's shared construction where a value may be a built-in constructor; it treated one as a source function.
- `realm-buffer-bodies.ts`: `js.object.data-view-length` tests for a detached buffer in every program, not only in one with
  resizable buffers.
- RegExp: operand b of BACKREF becomes two bits, the second for `u` and `v`; both compilers write it, both matchers read it.
- `dynamic-define-properties.ts`: the loop for a TypedArray (`defineEach`) takes the define step, a proxy's included.
- `dynamic-regexp-construction.ts`: takes the `Allocation` that buffers and collections take, so the prototype is read
  between the pattern and the conversions; the exceptions for RegExp in `constructBuiltin` and `new-target-survey.ts` go.
- `dynamic-bound-construction.ts`: `constructorBase` walks through binds and proxies in any order for IsConstructor; the
  shared [[Construct]] over a list answers a proxy that a bound function ends at.
- `source-plain-objects.ts`: a program that iterates, holds a proxy and reads a computed key or `Reflect` holds the methods
  of an iteration as values.

Acceptance: each program above agrees with node, a program without them grows by no more than the guard it uses, and each
part reuses what is there.

## Result

`tests/issue-9676-staging-gaps-2.test.ts` agrees with node. Ten files more pass (22 of the 42, one of them
through main).
Sizes in bytes, the merge of main 4e2d6133cb and #9624 against this change (2026-12-26):

| Program | Before | After |
| --- | --- | --- |
| proxies without iteration, BigInt, spread, optional chains, derived classes | same | same bytes |
| `instanceof` of a bound function | 43,643 | 43,727 |
| back reference, Array.from, DataView with a length | 103,071 | 103,204 |
| a proxy beside RegExp methods | 298,979 | 299,891 |
| `for-of` of a proxy whose `get` trap calls `Reflect.get` | 144,963 | 184,479 |
| `Reflect.construct` of Map and of RegExp | 174,273 | 165,848 |

`iterated-values.ts` takes what the source iterates out of `source-plain-objects.ts` (1,497 lines before, 1,429 after).

Still open:

- An ordinary object, a class or a function whose [[Prototype]] is a proxy (#9428): Proxy/global-receiver,
  Proxy/proxy-proto-lazy-props, Proxy/regress-bug1062349, class/superCallBaseInvoked.
- A class that extends a bound proxy: `super()` is a run-time abort, `class X extends C` was one before.
- `Reflect.construct(A, [], bound)` where `bound` binds a revoked proxy makes an object; GetFunctionRealm (§7.3.24) throws a
  TypeError. It was a run-time abort before.
- `/()/uy` with a `lastIndex` inside a surrogate pair does not step back to the pair's start, as before.
- `Function` as the `this` of Array.from, and `Date` or `Object` as an Array's species, are run-time aborts, as before.
- `{ function arguments() {} }` (Annex B) leaves `arguments` the arguments object: a wrong answer.
- `Array.from.call(Uint8Array, list)` stops at a value that is no number; the specification converts it, then throws the
  TypeError for `length`.
- One cause per file: #7842 (class/innerBinding), a class name that is a TypeScript type (`PropertyKey`), a parameter
  default in its TDZ, `Array.prototype` frozen, `%Symbol.prototype%[@@toPrimitive]` as a value, quantifiers above 2^31.
