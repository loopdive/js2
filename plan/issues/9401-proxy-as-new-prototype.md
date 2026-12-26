---
id: 9401
title: "Prepared path: a proxy as the new prototype of an object that exists"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [8039, 8596, 9007, 9317]
---

# #9401 — A proxy as the new prototype of an object that exists

## Problem

`Object.setPrototypeOf(object, proxy)`, `Reflect.setPrototypeOf` and `object.__proto__ = proxy` stopped at run time for
every object. `Object.create(proxy)` works, because it makes a carrier of its own for an object with such a link
(#8596). An object that exists can't change its carrier, and a record's link holds an ordinary object alone.

Measured on main `552b9ba5a`, 2026-12-25: five test262 files stop there, `Array/prototype/{indexOf,lastIndexOf}/`
`calls-only-has-on-prototype-after-length-zeroed.js`, `Proxy/has/call-in-prototype-index.js`,
`Proxy/set/call-parameters-prototype-index.js` and `language/types/reference/put-value-prop-base-primitive.js`.

## Implementation Plan

The object becomes a value of the proxy kind when its prototype becomes a proxy, and so does each object that inherits
from it. Every site that answers the objects of `Object.create(proxy)` then answers these too.

- **Realm** (`proxy-link-bodies.ts`): `js.object.link-proxy(object, proxy)` links the object to a stand-in, a subtype of
  the ordinary object with the proxy in its slot (`reserveOrdinarySlotSubtype`, as the other carriers with one slot).
  `js.object.is-proxy` follows the links to a stand-in; `proxy-target` of such an object is the object itself, and
  `proxy-link` its prototype. All of it only in a program that uses `link-proxy`, and until it linked one a global keeps `is-proxy` from the walk.
- **Walks of the realm**: the step to the prototype (`entryLink`) answers the proxy for the stand-in, so a body that got
  such an object as an ordinary one aborts at a carrier it does not know, and never misses the proxy. The bodies that
  read the link themselves need a prototype without marks or one particular object; the stand-in has a mark
  (`BUILTIN_IDENTITY_ONLY_FLAG`) and an unresolved null link.
- **IR**: `byLink` moves next to `linkedObject` in `prototype-chain-links.ts`. The walk over forwarding proxies and
  `proxyBase` end at an object with a link, for each internal method alike: one that does not look at the prototype is
  its `forward` on the object that holds the properties.
- `is-proxy` depends on what the object holds now, so it is no constant for the passes (`runtime-operations.ts`).
- What the kind flow knows as made by an object or array literal, a sealed class or a rest parameter may be of the proxy
  kind too (`madeObjectKinds`), in a program that holds proxies and changes prototypes.
- An object with internal slots (a Map, a Date, a wrapper, a TypedArray, a realm object) keeps the abort: a site that
  reads the slot takes a value of the proxy kind for one without it. One that inherits from a linked object aborts where
  `is-proxy` asks for it, by the same test (`hasSlots`).
- A constructor whose prototypes the analysis does not know makes no structs (`sealed-constructors.ts`): one can be a
  proxy, whose `set` trap the constructor's writes run. On main they skipped it below `F.prototype = Object.create(proxy)`.

Code quality: no second set of internal methods for the new objects; `linked` stays only where a method looks at the
prototype, and no method branches on whether it has one.

## Result

Measured 2026-12-25 on `552b9ba5a`, standalone IR path:

- Four of the five files pass. Of 831 related files (`Proxy`, `Reflect`, prototypes, the callers of
  `setPrototypeOf`) 787 pass; the other 44 fail on main too.
- `tests/issue-9401-proxy-as-new-prototype.test.ts` compares programs with Node: reads, writes, `in`, `delete`, keys,
  descriptors, for-in, heirs, arrays, local variables and `__proto__`, with the traps' call order.
- Speed, 3 million turns, main and then this change, unoptimized: calls and reads over three objects 183 and 195 ms,
  array elements 8 and 8 ms, a read and a write of a local literal 21 and 53 ms. Only a program that holds a proxy and
  may give one as a prototype pays: the local literal may be a proxy there, so its accesses ask. The 805 programs of
  `scripts/prepared-byte-identity.mts` keep their bytes.
- The link part of the realm has a file of its own (`proxy-link-bodies.ts`).

What still stops, never with a wrong answer:

- `put-value-prop-base-primitive.js`: its object is `Number.prototype`, which has an internal slot.
- A Map, Date, wrapper, promise, generator, TypedArray, RegExp or Error as the object, and one whose class or another
  prototype was linked, at its next use.
- A function whose prototype is an object with a proxy above it, and an `arguments` object as the object.
- `Function.prototype.apply` with such an object as the list, and a key, an operand or a JSON getter that links the object
  in the middle of the expression that reads it.
- `Object.setPrototypeOf(o, Object.create(new Proxy(o, {})))`.
- Another prototype for an object that already has a proxy among its prototypes.
- `Array.prototype` as the object, and `__proto__` through a computed key: a plain trap, without a name.
- `{ __proto__: proxy }` in a literal (`dynamic-literal-prototype.ts`).
