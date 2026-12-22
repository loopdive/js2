---
id: 8523
title: "Prepared path: a call of a built-in with a constant key is written out at its site, and a key known at run time aborts"
status: in-progress
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [7557, 7574, 7580, 7692, 8455, 8509]
---

# An own key known only at run time

A call through a value goes to the realm's built-in caller, with one exception: `f(o, "x")`, whose second argument is a
constant. That form is written out at its site for every built-in the value may be, because
`Object.getOwnPropertyDescriptor(o, key)` needs the constant. The realm may lack a property of Object.prototype or
Function.prototype, and "absent" would then be a wrong answer. With an unknown key the query of these two objects aborts,
whatever the key is.

`propertyHelper.js` of test262 has such calls. The exception is the second step of #8509.

The guard also missed a way to reach the two objects. The realm holds the root's methods where the source reads
`Object.prototype`, and `Object.getPrototypeOf(x)` counted as a call that reads nothing. So main answers, on 2026-12-22:

| Program | main | node |
|---|---|---|
| `Object.getPrototypeOf({ a: 1 }).hasOwnProperty("toString")` | `false` | `true` |
| the same with `Object.hasOwn`, `Object.getOwnPropertyDescriptor`, `Reflect.getPrototypeOf` | absent | present |
| `Object.getPrototypeOf(function () {}).hasOwnProperty("constructor")` | `false` | `true` |
| `Object.getPrototypeOf({}).added = 7; "q".added` | `undefined` | `7` |

## Implementation Plan

The realm already answers this question at run time: `js.object.unheld(object, key, selector)` (#7692), used by reads with a
computed key.

| Module | Change |
|---|---|
| `src/ir/program/own-property-guards.ts` | `unlessUnheldOwnKey`: where the object is one of the two and the key is unknown, abort only if the realm left out that key |
| `src/ir/program/own-property-guards.ts` | one table of the two partly held objects (`PARTIAL_PROTOTYPES`); Function.prototype is also asked for where the program can only obtain it |
| `src/ir/program/builtin-prototype-keys.ts` | `constructor` joins the keys Function.prototype may lack |
| `src/ir/objects/source-plain-objects.ts` | a source that spells `getPrototypeOf` holds the root |
| `src/ir/program/own-property-guards.ts` | `unlessStringObject`: abort only if the String object owns that index |
| `src/ir/program/string-own-properties.ts` | `stringObjectOwnsIndex`, from the existing `indexOfKey` |
| `src/ir/program/dynamic-object-statics.ts` | passes the converted property key, not the argument; `hasConstantObjectStaticKey` goes |
| `src/ir/program/dynamic-prototype-methods.ts` | the exception goes: every call through a value reaches the caller |

- The identity tests stay in front, so a query of any other object runs as before.
- A comparison with a list of keys would be wrong: the realm installs `call`, `apply` and `bind` only where the source
  spells them, so the list depends on the program.
- No shared function and no name is added.
- The scan goes by the name `getPrototypeOf`, not by how the source spells `Object`. A guard in every own-key query would
  need no scan, but it makes each such program hold the root's methods: 5,152 bytes for a program that never reads a
  prototype.

Acceptance

- Correctness: programs with keys known only at run time equal node or end in the named abort, never another answer.
  Typed output and the JS host byte-identical.
- Speed: no loop more than 5 % slower.
- Quality: one exception less, no second list of keys.

## Test cases moved here

Each pinned an abort or a refusal. The first is right since this change; the others were outdated on main already
(checked at 6609241946 and 059edb3e54). The new expectation is node's answer where the program answers.

| Test file | Case | Now |
|---|---|---|
| `tests/issue-7557-function-call.test.ts` | an own-property query of Function.prototype through `call` | `true`, and `false` for an absent key and for a function's own `call` |
| `tests/issue-7580-object-statics.test.ts` | `Object.freeze(Object)` | frozen, as in node; the abort stays pinned with Array.prototype |
| `tests/issue-7580-object-statics.test.ts` | `sort` of a frozen array | the TypeError, and the array is unchanged |
| `tests/issue-7692-computed-key-absent.test.ts` | a read of `map` off an array after a write to Object.prototype | the method, because the source spells `map`; the abort stays pinned with a key built at run time |
| `tests/issue-7354-m-refusals.test.ts` | `Object.assign(o, {})` | no refusal at compile time: the abort where the call runs |

## Result

To be filled in.
