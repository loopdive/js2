---
id: 8860
title: "Prepared path: a write to a primitive fails or calls a setter, instead of stopping"
status: done
completed: 2026-12-23
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
feasibility: easy
task_type: bug
area: ir
language_feature: primitive-wrappers
goal: ir-full-coverage
sprint: current
parent: 7354
related: [7350, 7561, 7693, 8559, 8752]
depends_on: [8559]
---

# A write to a primitive

## Problem

`built-ins/Symbol/prototype/toString/toString-default-attributes-non-strict.js` passes on 0b914bfe8a and stops on
5e87418923 (#8752): "member write 'toString' of a symbol whose prototype chain holds the key".

```js
var sym = Symbol("x");
sym.toString = 0; // ignored in sloppy code
sym.toString();
```

A write to a primitive whose wrapper prototype the program holds asked the realm only whether the key is on the chain,
and stopped if it is: the key may be a setter. Since #8752 a program holds `%Symbol.prototype%` and
`%BigInt.prototype%` wherever it may make such an object, so more programs reach the stop. Writes to a number, a string
and a Boolean had it before.

## Implementation Plan

A write to a primitive is OrdinarySet (§10.1.9.2) that starts at the wrapper prototype and has the primitive as its
receiver: a setter on the chain is called with the primitive, everything else answers false (step 2.b). #8559 brings
OrdinarySet with any receiver (`dynamic-ordinary-set.ts`), so the write calls that.

| Module | Change |
|---|---|
| `src/ir/program/dynamic-member-access.ts` | the primitive arm of a constant write calls the shared `set` operation; the probe with `js.object.has` and the stop go |
| `src/ir/program/string-own-properties.ts` | `stringIndexWrite`: an index the string owns is read only and shadows the chain |

A first version (fcb2201c6b) had a contract of the realm for it, `js.object.set-primitive`, as #7350 B3b-2 planned an
operand of `js.object.set`. Both would be a second OrdinarySet beside #8559's, so neither is built.

Not part of this: a write with a computed key to a Symbol (`s[k] = 0`), which stops on 0b914bfe8a too.

## Acceptance criteria

- The lost file passes, and no file that passes on 0b914bfe8a stops because of #8752.
- A setter on each of the five wrapper prototypes and on `Object.prototype` gets the primitive; a data property, a
  read-only one and a setter-less accessor are ignored in sloppy code and a TypeError in strict code.
- An index a string owns never reaches a setter.
- Quality: no second OrdinarySet, no stop left in the primitive arm.
