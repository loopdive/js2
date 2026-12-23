---
id: 8676
title: "Prepared IR path: the `ownKeys` trap of a Proxy (§10.5.11)"
status: done
completed: 2026-12-23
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

- `src/shared/contracts/proxy.ts`: `ownKeys` joins `OBJECT_TRAPS`, the traps with an `InternalMethod` of their own.
- `dynamic-object-statics.ts`: more statics than traps answer a proxy now (four of them through `ownKeys`), so they are
  listed by their own name (`PROXY_ANSWERS`), no longer by the trap's.
- `src/ir/program/dynamic-proxy-own-keys.ts`, new: the trap's `InternalMethod`, taken into `OBJECT_TRAP_METHODS`.
- `src/ir/program/proxy-key-lists.ts`, new: what each list makes of the keys, through `ProxyArms` alone, so the statics
  still do not import the proxy module.
- `src/ir/program/proxy-target-checks.ts`, new: the five checks of a trap's target that both proxy modules use, moved
  out of `dynamic-proxy.ts` (961 lines), which keeps the two modules out of a run-time import cycle.
  - The walk, the trap's call and forwarding along a chain of proxies are `internalMethod`'s, unchanged.
  - `called`: CreateListFromArrayLike with elements of String and Symbol only (step 8), no duplicates (step 9), then the
    invariants against the target's own keys (steps 10-23).
  - A key set is a null-prototype realm object: own-descriptor and define are existing contracts, no new one.
  - `forward`: the target's own list, `ownKeyList(…, "js.object.own-keys")`.
- What the lists make of the keys, one parameter each (`OWN_KEY_LISTS[contract].keys`): all, the strings, the Symbols,
  or the strings whose [[GetOwnProperty]] on the proxy, trap included, answers an enumerable property.
- `getOwnPropertyDescriptors`: `forEachKey` over the keys with the proxy's [[GetOwnProperty]]; an `undefined` answer is
  left out.
- `source-dynamic-contracts.ts` stays as main has it. A trap `return [symbol]` needs its element held as the literal is,
  although the checker types it `string | symbol` from the trap's declaration; `passedOn` answers that for every literal
  since #8622. This issue's own rule for returned literals, written before #8622 landed, went away in the merge.
- Not here: `for-in`, `Object.assign`, spread and rest, `freeze`, `seal` and `defineProperties` over a Proxy. They keep
  their stop.

### Acceptance criteria

- More of the 122 test262 files that name `ownKeys` pass, none lost.
- Programs agree with node: order of the traps' calls, each invariant's TypeError, chains of proxies, no trap.
- Code quality: one trap method and one filter for all lists; no copy of the forwarding walk; no list grows its own
  proxy arm.

## Result (2026-12-23)

122 test262 files that name `ownKeys` (without staging, Temporal and `import defer`), `TEST262_COMPILER_PATH=ir`,
standalone. On the old base (`23bd998e`): 17 pass before, 55 after, none lost. After the merge with main `a70f8de8`: 54.
The one file less, `Reflect/ownKeys/return-abrupt-from-result`, stops at `instanceof` in the harness: since #8547 a program
with a Proxy and `Reflect.ownKeys` holds `Function.prototype[@@hasInstance]`, which `instanceof` takes for a method of the
program. #8589 (PR 8588) tells the two apart. Of the 25 files of `built-ins/Proxy/ownKeys` in the list 23 pass; the other
two need a second realm.

Still stopped by name: a trap's answer about a target that is a Proxy, a handler that is a Proxy (the
`observable-operations` files), and the operations the plan leaves out. A typed array as the target stops in the realm, as
its own key lists do without a proxy. Since main holds every own key of a built-in for such a list (#8547), `Math` and
`Array.prototype` answer as targets.

