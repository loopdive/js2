---
id: 8766
title: "Prepared path: Symbol.prototype[@@toPrimitive]"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
feasibility: easy
task_type: feature
area: ir
language_feature: symbols
goal: ir-full-coverage
sprint: current
parent: 7354
depends_on: [8752]
related: [7934, 8752]
---

# Symbol.prototype[@@toPrimitive]

## Problem

The realm has no algorithm for §20.4.3.5 `Symbol.prototype[@@toPrimitive]`. ToPrimitive of a Symbol object therefore stops at run
time (#8752): `String(Object(s))`, `Object(s) == s`, `({})[Object(s)]`.

**Yield, measured 2026-12-23 on issue 8752's tree, standalone, IR path:** 11 of its 208 files stop first at this: 8 of
`built-ins/Symbol/prototype/Symbol.toPrimitive/`, `String/prototype/indexOf/{position-tointeger-errors,
searchstring-tostring-errors}` and `language/expressions/addition/bigint-errors` (which may need BigInt `+` next).

## Implementation Plan

- `realm-unlisted-members.ts` has the row and the property already, without an algorithm; #8752 holds it wherever a program
  makes Symbol objects. Move both to `native-realm-catalog.ts` with the native methods.
- `dynamic-symbol.ts`: its answer is `thisFamilyValue`, which `valueOf` uses. The rung joins the family's methods.
- The condition on `createsObjectOf("Symbol")` in `reachCompleteRows` then goes.

Acceptance

- Correctness: the nine files of the directory, and `==`, a template and a property key of a Symbol object, equal Node;
  also with the method deleted and redefined.
- Quality: that condition is deleted, and no second reader of thisSymbolValue exists.
- `Object.create(Symbol.prototype)` and `Symbol.prototype` itself, `+ ""`, `== 1` and as a key, are TypeErrors (today the
  abort, where the program may also make Symbol objects).
- The same in a program that makes no Symbol object, where such an object has its own `toString` or `valueOf`: today
  `String(o)` answers with it. The method must be held wherever the program can obtain %Symbol.prototype%.
- Also from that review: `builtinTag` (`dynamic-object-tag.ts`) writes its brand tests once each for `undefined`, a symbol
  and a bigint; one arm should do. `PRIMITIVE_OBJECT_CONSTRUCTORS` and `PRIMITIVE_WRAPPER_KINDS`
  (`primitive-wrapper-layouts.ts`) name the same five kinds in different orders, the second being the storage layout;
  they can share the type.

**2026-12-24 (#8903):** the method has its catalog row, its rung (`to-primitive-methods.ts`) and passes four more of
the directory's files, in programs that read `Symbol.toPrimitive` by name. Left: the conversion of a Symbol object in a program
that does not (`String(Object(s))`), and the `createsObjectOf("Symbol")` condition.
