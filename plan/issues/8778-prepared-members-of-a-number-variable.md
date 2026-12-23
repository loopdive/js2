---
id: 8778
title: "Prepared path: x.toString(16), x.foo and JSON.stringify(x) are refused where x is a number variable"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: m
complexity: M
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: numbers
goal: ir-full-coverage
sprint: Backlog
related: [7350, 7564, 7903, 8668]
# Not on main yet, so not in `related`: 8696 (a Math result is a number), found while correcting it.
---

# #8778 — a number variable has almost no members

**Mostly done in #8696.** Since #8668 a top-level variable with a `Math` result is a number too, so programs that worked before are
refused by this gap. #8696 therefore boxes the receiver for the table below except the spread. What is left is under
"Still open"; the text before it is the state of main.

## Problem

```js
var x = 9;
x.toString(16); // refused: method call .toString(...) on f64 not in slice 4
```

On main 6fa09e99ad and again on 295ffe8b08 (2026-12-23, `standalone`, the runner's options), with `var x = 9;` at top level the program is refused for:

| Program | Refusal |
| --- | --- |
| `x.toString(16)`, `x.hasOwnProperty("a")` | `method call .toString(...) on f64 not in slice 4` |
| `x.foo`, `x.constructor` | `property access .foo on f64 is not in slice 2` |
| `x[0]` | `element access on f64 … not in slice 12` |
| `x.foo = 1` | `property assignment on f64 is not in slice 4` |
| `JSON.stringify(x)` | `JSON.stringify of f64 operand is deferred` |
| `delete x.foo` | `delete has no IR lowering` |
| `for (var k of x)`, `[...x]` | `for-of over f64 with a var head`, `array literal with a spread element` |

In a function the same expressions on a local number abort the body, `x.toString()` without an argument too, and so do `x()` and
`new x()`, which must throw a TypeError. `var x = true` with `x.foo` and `JSON.stringify(x)` is refused in the same way (`on i32`).

These work: `x.toFixed(2)`, a method the program adds to `Number.prototype`, `"a" in x`, `{ ...x }`, `JSON.stringify([x])`, and `x.foo` and
`JSON.stringify(x)` on a parameter that holds a number.

## Cause

A variable that only ever holds numbers is an `f64`, and `from-ast.ts` has no arm for these operations on one. On the dynamic
value each has its arm (`dynamicNamedPropertyRead`, `emitDynJsonStringify`, …). The more
variables the compiler proves to be numbers, the more programs meet it.

## Implementation Plan

- One function turns a number or Boolean operand into the dynamic value on the Prepared dynamic lane, and is the identity for a
  value that is one already. `memberCarrier` does this today for closures and host carriers; it is the place to extend.
- The arms that refuse take the operand through it and go on as for a dynamic receiver: property read, element read,
  method call, property store, `delete`, `for…of`, spread, call, `new` and the operand of `JSON.stringify`.
- First slice: method calls, reads and `JSON.stringify`. `toString` with a radix also needs `Number.prototype`'s properties in the
  realm: on a parameter, `x.toString(16)` still aborts by that name.
- A number that is not used so stays an `f64`: the box is written at the use, never at the variable.

### Still open after #8696

Measured 2026-12-23 on the branch of #8696, 405 programs with a number, Boolean or string variable:

- `[...x]` is still refused by name.
- `x.toString()`, `x.valueOf()`, `x.constructor`, `x.toString(16)` and `Object.getPrototypeOf(x)` compile now and abort at run time,
  where the realm has no such property of `Number.prototype`. The dynamic value does the same.
- `x[k]` with a computed key at top level, `x[k()] = v`, and `delete "ab"[0]` abort at run time.
- `"ab".foo` on a string constant is refused: `.foo on string is not in slice 2`. It has an arm of its own.

### Acceptance

- Each program of the table, at top level and in a function, agrees with Node, also with `NaN` and `-0`.
- `scripts/prepared-byte-identity.mts`: no row that compiled before changes.
- Quality: one conversion used by all arms, no arm for numbers beside the one for the dynamic value.
