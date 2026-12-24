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
loc-budget-allow:
  # 2026-12-23: +5, the row of js.object.set-primitive in the one table of the realm's contracts, beside js.object.set.
  - src/backend/wasmgc/resources/native-source-objects.ts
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
receiver: a setter on the chain is called with the primitive, everything else answers false (step 2.b). The realm answers
it as `js.object.set-primitive`, a sibling of `js.object.set`.

| Module | Change |
|---|---|
| `src/runtime/wasmgc/values/source-object-bodies.ts` | `buildPrimitiveSetDefinition`; the lookup on the chain and the test of a found property (setter, read-only) leave `buildSourceObjectSetDefinition` for helpers both bodies use |
| `src/backend/wasmgc/resources/native-source-objects.ts`, `src/ir/runtime/` | the contract's row and declaration |
| `src/ir/program/native-realm-requirements.ts` | its key can name a restricted accessor of a function, as `js.object.set`'s |
| `src/ir/program/dynamic-member-access.ts` | the primitive arm of a constant write calls it; the probe with `js.object.has` and the stop go |
| `src/ir/program/string-own-properties.ts` | `stringIndexWrite`: an index the string owns is read only and shadows the chain |

Two other forms were weighed:

- **An operand of `js.object.set`**, as #7350 planned for B3b-2: it would test the receiver at every write to an object
  in each program that holds a wrapper family. The write's site already knows that its receiver is a primitive.
- **#8559's OrdinarySet with any receiver** (`dynamic-ordinary-set.ts`): right too (built and tested as e70f9444dd), but
  it brings descriptors, proxies and the receiver's define, which a primitive never needs. Unoptimised bytes, measured
  2026-12-23 on main 61addddfd9 with 41adcae399: `n.foo = 0` with `Number.prototype` held is 70,977 before, 71,173 with
  the query and 130,797 with that OrdinarySet.

The query is the form without proxies: today a program stops where it would put a proxy on a prototype chain. When a
chain can hold one, this write must go through the shared `set` operation (`objectOperation`), as `js.object.set` must.

Not part of this: a write with a computed key to a Symbol (`s[k] = 0`), which stops on 0b914bfe8a too.

## Acceptance criteria

- The lost file passes, and no file that passes on 0b914bfe8a stops because of #8752.
- A setter on each of the five wrapper prototypes and on `Object.prototype` gets the primitive; a data property, a
  read-only one and a setter-less accessor are ignored in sloppy code and a TypeError in strict code.
- An index a string owns never reaches a setter.
- Quality: one lookup and one test of a found property for both contracts, no stop left in the primitive arm.
