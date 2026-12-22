---
id: 8064
title: "Prepared realm: a body that asks \"is an object?\" stops at a proxy"
status: done
assignee: ttraenkler/session-g
created: 2026-12-16
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8039, 8398, 8541, 8596]
# 2026-12-22: +1 line, the proxy carrier in the operand list of the Object statics' bodies; the list has no smaller unit.
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
---

# #8064 — the realm's "is an object" test and the proxy carrier

## Problem

(#8039) The proxy carrier is a struct of its own, not an ordinary object. The IR gates every site that may hold a
proxy: a site that does not answer proxies aborts by name. But the realm's own bodies test "is an object" as "an
ordinary object or a closure" (`objectTypeIdx` / `rootTypeIdx`, for example `isObject` in `json-reviver-bodies.ts`).
A proxy can reach such a body without passing a gated IR site: through a function value's call (`f.call(proxy)`), as
a callback's answer, or in a property that a realm body later reads. The body then reads the proxy as a non-object
and gives a wrong answer instead of an abort.

Known wrong answers (#8039 census, 2026-12-16, branch of main a68dffe5):
`built-ins/Error/prototype/stack/setter-proxy-wrapping-prototype.js` and
`built-ins/JSON/parse/reviver-object-delete-err.js`. Neither passed on main.

## Implementation Plan

Measured 2026-12-22 on main `4e2734d5`: 192 probes put a proxy with no traps into each operand, receiver, callback
answer and prototype of the built-ins and compare with node (ordinary and callable proxies). 16 answered wrong. 8 of
them are callable proxies ([[Call]] of a proxy as a callback, #8398). The other 8 come from these tests:

| Place | Module |
| --- | --- |
| a descriptor in the map of `Object.create`, `Object.defineProperties` | `descriptor-record-bodies.ts` |
| a value a `JSON.parse` reviver put into the holder | `json-reviver-bodies.ts` |
| a generator function's `prototype` | `realm-generator-bodies.ts` |
| the receiver of `get RegExp.prototype.flags` | `regexp-accessor-bodies.ts` |
| what a program's `exec` answers to `test`, `search`, `match` | `dynamic-regexp-test.ts` (IR) |

The other `ref.test` lines of the first census (realm bodies only) are casts guarded before, tests of one
representation, or trap already. The IR has two more tests of this kind, which the probes missed and the review found:
ArraySpeciesCreate and TypedArraySpeciesCreate (`a.constructor = proxy; a.slice(0)` throws a TypeError). #8541 answers
both; they are not touched here.

- **Realm bodies:** `abortOnProxy(proxyTypeIdx, value)` in `proxy-realm-bodies.ts`, next to the carrier, is the one
  test; each of the four bodies asks it before its own test. `proxyOperand` in `native-realm-proxies.ts` gives the
  carrier's index, absent in a realm without proxies, where nothing is emitted.
- **IR:** RegExpExec's answer goes through `b.splitKinds`, which already aborts by name for a proxy.
- **Changed from the first plan:** the predicate does not answer "object" for a proxy. Each body reads the object's
  storage right after the test, so a wider answer would only move the trap. A realm body's abort carries no site name:
  the realm has no table of abort sites; #8596 and later slices replace aborts by answers.

Acceptance:

- None of the 192 probes outside #8398 answers wrong: it agrees with node or aborts.
- No test262 file that names Proxy is lost, no ES5 pass is lost.
- Code quality: one proxy test for the realm bodies, no copy per body.
- A program without a proxy keeps its bytes, except one with its own `exec`, where the kind tests change their order.

## Result

2026-12-22, main `4e2734d5` against this branch:

- 192 probes: 16 wrong before, 8 after, all callable proxies (#8398).
- 209 test262 files that name a proxy (outside `built-ins/Proxy`, Temporal, TypedArray, Atomics): 16 pass before and
  after, none lost. Six `JSON/parse/reviver-*` files stop where they answered wrong.
- `Error/prototype/stack/setter-proxy-wrapping-prototype.js` still fails: the realm holds no `Error.prototype.stack`
  accessor, so it is no proxy matter.

**Right before, an abort now.** The body dropped the proxy, and nothing in the program showed it:

- a generator whose function has a proxy of its own `prototype` as `prototype` and that only calls `next`;
- a reviver that puts a proxy nobody looks at into the holder;
- a proxy as a descriptor, or as the receiver of `get flags`, where the right answer is a TypeError too.

**For #8398**, besides callbacks: a callable proxy as `valueOf`, `join` or a program's `exec` is ignored without an
error, and as `toString`, `@@toPrimitive`, `@@iterator` or a species constructor it gives a TypeError.
