---
id: 9795
title: "A proxy or a function as the new prototype of a collection, an arguments object, a function or Array.prototype"
status: done
completed: 2026-12-26
assignee: ttraenkler/staging-proxy-prototypes
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: proxy
goal: ir-full-coverage
sprint: current
parent: 9401
related: [9401, 9722, 9723, 9741, 8718]
---

# A proxy or a function as the new prototype of an object with internal slots

## Problem

Eleven staging files of test262 end at a run-time abort on the IR path (standalone; a6ed1c653, 2026-12-26,
`prepared-census.mts --harness real`):

- seven `staging/sm/Set/*` files: `Object.setPrototypeOf(set, new Proxy(Set.prototype, …))`, then a Set method;
- `staging/sm/Proxy/proxy-proto-lazy-props.js`: a proxy above an arguments object and above a function;
- `staging/sm/Proxy/global-receiver.js`: a proxy above the global object;
- `staging/sm/extensions/regress-469625-01.js`: `Array.prototype.__proto__ = function () {}`;
- `staging/sm/TypedArray/from_realms.js`: `global.result = v` through an alias, `var result` in a loop's body.

## Implementation Plan

1. **Slots of a value of the proxy kind.** An object that gets a proxy as its prototype keeps its carrier and becomes a
   value of the proxy kind (issue 9401). `brandedRecord` (`dynamic-builtin-methods.ts`) finds a brand on such a value;
   `requireBrand`, the one RequireInternalSlot of the built-in methods, asks it. So `link-proxy` may take the keyed
   collections, whose slots only `requireBrand` reads, and the arguments object, whose brand only names its tag
   (`proxyTag`).
2. **A function below a proxy.** `ordinarySetPrototype` stores the proxy where it stores a function
   (`link-constructor-heritage`). The realm's own walks stop there; `function-inherits` did not and does now.
3. **A function above an ordinary object** takes the way of a proxy (`link-proxy`), which issue 9722 built for
   literals and classes. The survey of `function-prototypes.ts` sees `setPrototypeOf(target, f)` and
   `target.__proto__ = f`, unless the target is a function.
4. **The global object** refuses a proxy as its prototype. §9.3.3 leaves the object to the host; a browser's has an
   immutable prototype (§10.4.7) and throws the same TypeError. Node accepts the change.
5. **`var` of a block.** Where the global object escapes, such a `var` is a property if the program spells its name as a
   member's (`script-var-properties.ts`); any other stays a binding, since loop counters must be fast.

Code quality: one brand test for both kinds of carrier, no second list of the sites that read a slot. The guard of
`otherMemberUses` and the double branches of `proxyTag` go away.

## Acceptance criteria

- The eleven files pass; no test that passed before fails.
- Programs without such a change keep their bytes.
- A site that does not know the new kind stops the program and gives no wrong answer.

## Result

- 11 of 11 files pass (census, 2026-12-26).
- `scripts/prepared-byte-identity.mts`: 805 of 805 programs are byte-identical to a6ed1c653.
- 202 files of test262 outside of staging name `setPrototypeOf` or `__proto__`: 195 pass, 1 is skipped as negative, 6
  fail: 4 of ShadowRealm and 2 with a proxy above a TypedArray (issue 9757), which fail on main too.
- What still stops: a Date, Error, RegExp, Promise, buffer or TypedArray below a proxy; a read, write or `instanceof` that
  passes from a function to the proxy above it; `new` of a class whose collection parent was reached through a proxy;
  the global object of another realm below a proxy.
