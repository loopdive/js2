---
id: 8876
title: "Prepared path: a run-time key that equals `stack` stops only on an error's chain"
status: done
completed: 2026-12-24
created: 2026-12-23
updated: 2026-12-24
priority: high
horizon: s
feasibility: easy
task_type: bug
area: ir
language_feature: computed-properties
goal: ir-full-coverage
sprint: current
parent: 7354
related: [7692, 8133, 8686, 8827, 8875]
---

# A run-time key that equals `stack`

## Problem

```js
function lookup(t, k) { return t[k] === undefined ? 1 : 2; }
function T() { this.b = 1; }
var p = ["sta", "ck"];
function fail() { throw new Error("x"); }
lookup(new T(), p[0] + p[1]); // node: 1; the Prepared program stops
```

V8 gives every error an own `stack` that the realm does not hold, so an access by a run-time key that may name it stops
(`js.object.unheld`, #7692). The test compared the key on every receiver of a program that can make an error. Octane's
`typescript` looks up identifiers of its input in tables, and one is `stack`.

## Implementation Plan

| Module | Change |
|---|---|
| `src/runtime/wasmgc/values/source-object-bodies.ts` | the key counts at an object of the walked chain that carries the error brand ([[ErrorData]]), not before the walk |
| `src/runtime/contracts/native-realm-catalog.ts` | `UnheldKeys.anyReceiver` becomes `ofErrors` |
| `src/runtime/wasmgc/values/ordinary-object-descriptor-common.ts` | `carriesBrand`, the brand test of an external value; `isBranded` of the buffer bodies, which spelled it, uses it |

#8827 did the same for the Error constructor's keys on main in the meantime; that part comes from there.

- A read stops on an error anywhere on the chain, a write too (V8 calls a setter for an inherited one), a delete on the
  receiver itself.
- An error that owns a `stack` the program defined is answered before the test.
- Error.prototype and an object that only inherits from it carry no [[ErrorData]]: `undefined`, as in node.

## Acceptance criteria

- The program above answers 1; an error, a subclass's instance and an object that inherits from an error still stop.
- One brand test, no second walk.

## Result

`tests/issue-8876-run-time-error-keys.test.ts`: 21 tests against node.
`scripts/prepared-byte-identity.mts`: all 805 proving programs are byte-identical to main 0c651ef10c.

Not changed, wrong before and after: `Object.prototype.hasOwnProperty.call(error, "sta" + "ck")` is `false`, `true` in node.
The own-property query asks for left-out keys only on the prototypes the realm holds in part.
