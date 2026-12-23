---
id: 8578
title: "Prepared: a Proxy as a collection's key and as the receiver of a method with internal slots"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: proxy
es_edition: ES2015
goal: ir-full-coverage
related: [7933, 8039, 8064, 8253, 8374]
assignee: "ttraenkler/session-f"
---

# #8578 — A Proxy where only identity or internal slots count

## Problem

On main 151b6e55 (2026-12-22) these stop at the run-time abort "call of a Proxy":

```js
new WeakMap().get(new Proxy({}, {}));      // undefined
new Proxy(new Map(), {}).get(1);           // TypeError
Date.prototype.getTime.call(new Proxy(new Date(), {})); // TypeError
```

The Temporal library keeps its internal slots in a WeakMap, so each of its functions that receives a Proxy stops there.

## Cause

A site answers a proxy only where it says so (`answeringProxies`, #8039); any other is the abort, so that none reads a
proxy as the object it is not. These places need no trap and never said so:

- `canonicalKey` (`dynamic-collections.ts`) changes a key that is a Number and carries any other as it is.
- `requireBrand` (`dynamic-builtin-methods.ts`) is RequireInternalSlot: a proxy has none of the slots, whatever its
  target has.
- `symbolMethodAnswer` (`dynamic-symbol.ts`) and `bigintMethodAnswer` (`dynamic-bigint.ts`) test their receiver for a
  primitive kind, which a proxy is not.

## Implementation Plan

| Module | Change |
| --- | --- |
| `dynamic-collections.ts` | `canonicalKey` answers proxies: the key is the proxy itself |
| `dynamic-builtin-methods.ts` | `requireBrand` answers proxies: its TypeError |
| `dynamic-symbol.ts`, `dynamic-bigint.ts` | the same for `Symbol.prototype`'s and `BigInt.prototype`'s methods |
| `dynamic-date.ts` | `thisTimeValue` becomes a call of `requireBrand`, which it spelled out |

No new function. The realm's SameValue compares the references, and a proxy is a reference of its own.

### Acceptance criteria

- `get`, `has`, `set`, `add` and `delete` of the four collections, and their constructors, tell a proxy from its target
  and from another proxy of it, and run no trap (`tests/issue-8578-prepared-proxy-identity-and-slots.test.ts`).
- Each method behind `requireBrand` throws the TypeError on a proxied receiver, and runs no trap.
- No test262 file that uses a Proxy outside `built-ins/Proxy/` is lost.
- Quality: Date's receiver test exists once; a program without a Proxy compiles to the same bytes.

## Result

2026-12-22, this change on main 151b6e55 against main 151b6e55, official runner, `TEST262_COMPILER_PATH=ir`, standalone,
test262 b363f29d3c43: of the 226 files that create a Proxy outside `built-ins/Proxy/` (without `staging/`), 16 pass before
and 16 after, none gained and none lost. No file under `built-ins/{Map,Set,WeakMap,WeakSet}/` creates a Proxy. What it
gains is real programs and the Temporal library.

Byte identity: `scripts/prepared-byte-identity.mts` over its 805 programs answers the same before and after (before the two methods of Symbol and BigInt were added).

Left out: a Proxy as a callback (`new Map(…).forEach(new Proxy(fn, {}))`) is taken for no function and throws the
TypeError, a wrong answer that main gives too. The callable proxies (#8253) did not cover it; it needs its own issue.
