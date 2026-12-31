---
id: 9756
title: "Prepared path: a proxy, or any built-in, as the parent of a class (staging)"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
sprint: current
goal: ir-full-coverage
parent: 8046
depends_on: [9733]
related: [8693, 8596, 9020, 9401, 9218]
---

# A proxy, or any built-in, as the parent of a class

## Problem

The last 3 of the 25 staging files of [#9733](9733-staging-classes-and-callers.md) stop at run time:

| File (`staging/sm/class/`) | Stop |
| ---- | ----- |
| `superCallBaseInvoked.js`, `superPropProxies.js` | a class heritage that is a proxy of a constructor |
| `extendBuiltinConstructors.js` | `super()` of `Function` where the parent is a parameter |

## Implementation Plan

#9401 made an ordinary object whose prototype becomes a proxy a value of the proxy kind, which stays its own holder of
its properties. A constructor that inherits from a proxy is the same case, so it takes the same route instead of a second
one:

- **Realm.** A function already keeps a changed [[Prototype]] in its bag (`js.object.link-constructor-heritage`), which now
  may be a proxy. `is-proxy` walks from a function through its changed prototypes, `proxy-link` answers the function's
  (`proxy-link-bodies.ts`). No new contract.
- **Kinds.** `linksFunctionsToProxies(program)`: only a program that holds proxies and derived classes or changed
  prototypes. There a made function is of the kinds "proxy" and "function" (`madeFunctionKinds`), and the test for a proxy
  comes first.
- **Heritage** (`dynamic-class-heritage.ts`). Get(proxy, "prototype") runs its trap; the links are the ones of a function.
  `super()` through a proxy is `proxyConstruct` with new.target.
- **Calls and constructions** take such a function for itself: `wrapsFunction` (`prototype-chain-links.ts`), asked by the
  realm's caller and by the walk to a constructor's target. An object that inherits from a function has a link too and no
  [[Call]]: the caller answers it with the TypeError (`Function/prototype/call/S15.3.4.4_A1_T2.js`).
- **A second change.** An object that already inherits from a proxy could not change its prototype. It can now, with
  OrdinarySetPrototypeOf's search for a cycle up to the first proxy (`js.object.closes-cycle` of #9723).
- **`Function` as a parent.** `super()` asks the constructors of functions too, by the arm `Reflect.construct` has
  (`functionTests`, one helper for both). `realm-texts.ts` writes the text of no arguments for a class whose parent may be
  `Function`; any other text still stops.

Quality: one mechanism for objects and functions; no arm copied.

## Result

All 25 files pass (own run of the census).

Still a stop, as before:

- `isPrototypeOf` of a function for a class below it, and `setPrototypeOf` of an object to a function.
- A change of the prototype of an object that `Object.create` made from a proxy or a function.
- A function or object that inherits from a proxy, used as a property key.
- `Function` as the parent: `super("text")` through a proxy, and a proxy of it in a program that makes no realm.
- `super()` where the parent is a variable that holds another realm's built-in.
- The species of a class whose parent is a proxy of a typed array.
- `Reflect.construct` of `Array`, `Map` or `Error` with a new.target whose `prototype` is a proxy.

Still wrong, as before: a derived constructor reads new.target's `prototype` before its body, so also before a
`construct` trap of its parent. Only a getter or a trap for `prototype` can tell.
