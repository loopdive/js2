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
related: [9401, 9722, 9723, 9741, 9756, 8718]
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
2. **A function below a proxy** is a value of the proxy kind (issue 9756, which landed first), so nothing more is needed
   for it but step 6.
3. **A function above an ordinary object** takes the way of a proxy (`link-proxy`), which issue 9722 built for
   literals and classes. The survey of `function-prototypes.ts` sees `setPrototypeOf(target, f)` and
   `target.__proto__ = f` where the target is certainly no function: a literal, a `new`, a `prototype`, or a name for one
   of these that is no parameter's. Any other target, as in the helpers that compiled classes bring, keeps its size and
   stops.
4. **The global object** refuses a proxy as its prototype. §9.3.3 leaves the object to the host; a browser's has an
   immutable prototype (§10.4.7) and throws the same TypeError. Node accepts the change.
5. **`var` of a block.** Where the global object escapes, such a `var` is a property if the program writes a member of
   its name (`script-var-properties.ts`); any other, and one in the head of a `for`, stays a binding, since loop counters
   must be fast.
6. **Maps of property descriptors** (`Object.defineProperties`, `Object.create`) are read by the realm. The kernel's
   HasProperty has no answer for a function below a proxy, which `descriptor-record-bodies.ts` took for "absent"; it is
   the run-time abort now.

Code quality: one brand test for both kinds of carrier, no second list of the sites that read a slot, one list of the
prototypes that a program gives, one arm for every link of a proxy. The guard of `otherMemberUses` and the
double branches of `proxyTag` go away.

## Acceptance criteria

- The eleven files pass; no test that passed before fails.
- Programs without such a change keep their bytes.
- A site that does not know the new kind stops the program and gives no wrong answer.

## Result

- 11 of 11 files pass (census, 2026-12-26).
- `scripts/prepared-byte-identity.mts`: 805 of 805 programs are byte-identical to the head of PR 9537 (6b5f74d51), which
  this change is built on.
- 202 files of test262 outside of staging name `setPrototypeOf` or `__proto__`: 195 pass, 1 is skipped as negative, 6
  fail: 4 of ShadowRealm and 2 with a proxy above a TypedArray (issue 9757), which fail on main too.
- The merge queue found one fault of the first version (2026-12-27): `requireBrand` asked a value of the proxy kind for every
  brand and so wrote each method's body twice, which `Uint8Array.prototype.setFromBase64` does not allow; the library of
  Temporal and Intl did not compile. It asks only for the brands that such a value can have (`BRANDS_BELOW_PROXY`, which
  the runtime reads too), so the other methods are as small as before.
- What still stops: a Date, Error, RegExp, Promise, buffer or TypedArray below a proxy; a
  function below a proxy in a map of property descriptors; `new` of a class whose collection parent was reached through
  a proxy; a collection below a proxy that gets an ordinary prototype back; the global object of another realm below a proxy; a
  function above the global object or above an object that only a parameter names.

## Review

A review with fresh context ran about 300 programs. It found no program that worked before and fails now, and:

| Finding | Outcome |
| --- | --- |
| `Object.defineProperty(o, "x", f)`, `f` below a proxy, gave `undefined` | right since issue 9756; a map of descriptors stops (step 6) |
| Binaries grew where a class helper calls `setPrototypeOf(e, r)` | only certain targets count; sizes are back within 20 bytes |
| A block's `var` that shares its name with a member read became a slow property | only written members count, no `for` heads |
| Iterating a collection below a proxy stopped unless the source names `values` or `entries` | fixed, with a test |
| The global object refused a function as its prototype, which Node accepts | stops instead of refusing |
| Two survey lists, a doubled `withProxies`, a number range of brands | folded into one each |
