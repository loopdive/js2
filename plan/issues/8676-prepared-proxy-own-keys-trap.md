---
id: 8676
title: "Prepared IR path: the `ownKeys` trap of a Proxy (§10.5.11)"
status: in-progress
assignee: ttraenkler/session-g
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8039, 8158, 8166, 8005, 8644, 8651]
---

# #8676 — [[OwnPropertyKeys]] of a Proxy

## Problem

Every own-key list stops at a Proxy ("call of a Proxy"), with or without an `ownKeys` trap: `Object.keys`,
`getOwnPropertyNames`, `getOwnPropertySymbols`, `getOwnPropertyDescriptors` and `Reflect.ownKeys`.

## Implementation Plan

Stacked on #8651 (PR 8617).

- `src/shared/contracts/proxy.ts`: `ownKeys` joins `OBJECT_TRAPS`, so the statics and Reflect dispatch it as they do the
  other traps of the `Object` statics.
- `src/ir/program/dynamic-proxy-own-keys.ts`, new: the trap's `InternalMethod`, taken into `OBJECT_TRAP_METHODS`.
- `src/ir/program/proxy-key-lists.ts`, new: what each list makes of the keys, through `ProxyArms` alone, so the statics
  still do not import the proxy module.
- `src/ir/program/proxy-target-checks.ts`, new: the five checks of a trap's target that both proxy modules use, moved
  out of `dynamic-proxy.ts` (961 lines), which keeps the two modules out of an import cycle.
  - The walk, the trap's call and forwarding along a chain of proxies are `internalMethod`'s, unchanged.
  - `called`: CreateListFromArrayLike with elements of String and Symbol only (step 8), no duplicates (step 9), then the
    invariants against the target's own keys (steps 10-23).
  - A key set is a null-prototype realm object: own-descriptor and define are existing contracts, no new one.
  - `forward`: the target's own list, `ownKeyList(…, "js.object.own-keys")`.
- What the lists make of the keys, one parameter each (`OWN_KEY_LISTS[contract].keys`): all, the strings, the Symbols,
  or the strings whose [[GetOwnProperty]] on the proxy, trap included, answers an enumerable property.
- `getOwnPropertyDescriptors`: `forEachKey` over the keys with the proxy's [[GetOwnProperty]]; an `undefined` answer is
  left out.
- `source-dynamic-contracts.ts`: a function `return [symbol]` as the trap was replaced by an abort body, because the
  checker gives the literal's element the type `string | symbol` of the trap's declaration. An element or property of a
  returned literal is held as the literal is. The walk from a value to its outermost literal was written twice; one
  helper now serves both and the new rule.
- Not here: `for-in`, `Object.assign`, spread and rest, `freeze`, `seal` and `defineProperties` over a Proxy. They keep
  their stop.

### Acceptance criteria

- More of the 122 test262 files that name `ownKeys` pass, none lost.
- Programs agree with node: order of the traps' calls, each invariant's TypeError, chains of proxies, no trap.
- Code quality: one trap method and one filter for all lists; no copy of the forwarding walk; no list grows its own
  proxy arm.

## Result (2026-12-23)

Base: the head of #8651 (`23bd998e`). 122 test262 files that name `ownKeys` (without staging, Temporal and
`import defer`), `TEST262_COMPILER_PATH=ir`, standalone, both runs with the same runner: 17 pass before, 55 after, none
lost. All 23 files of `built-ins/Proxy/ownKeys` that need no second realm pass.

Still stopped by name: a trap's answer about a target that is a Proxy, a handler that is a Proxy (the
`observable-operations` files), and the operations the plan leaves out.
