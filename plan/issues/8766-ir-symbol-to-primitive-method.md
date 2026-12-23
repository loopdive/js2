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

The realm does not hold §20.4.3.5 `Symbol.prototype[@@toPrimitive]`. ToPrimitive of a Symbol object therefore stops at run
time (#8752): `String(Object(s))`, `Object(s) == s`, `({})[Object(s)]`.

**Yield, measured 2026-12-23 on issue 8752's tree, standalone, IR path:** 11 of its 208 files stop first at this: 8 of
`built-ins/Symbol/prototype/Symbol.toPrimitive/`, `String/prototype/indexOf/{position-tointeger-errors,
searchstring-tostring-errors}` and `language/expressions/addition/bigint-errors` (which may need BigInt `+` next).

## Implementation Plan

- `native-realm-catalog.ts`: one row, the function `[Symbol.toPrimitive]` (length 1), and the property under the symbol
  key on %Symbol.prototype% ({!w, !e, c}), as `Symbol.split` is keyed on %RegExp.prototype%.
- `dynamic-symbol.ts`: its answer is `thisFamilyValue`, which `valueOf` uses. The rung joins the family's methods.
- `exoticToPrimitive` then finds the method by its own read, so `unlessSymbolObject` goes.

Acceptance

- Correctness: the nine files of the directory, and `==`, a template and a property key of a Symbol object, equal Node;
  also with the method deleted and redefined.
- Quality: `unlessSymbolObject` is deleted, and no second reader of thisSymbolValue exists.
- From the review of #8752: `o = Object(Symbol("a")); o[Symbol.toPrimitive] = f; String(o)` is a TypeError (the inherited
  property is read-only; today `f` is called), and `Object.create(Symbol.prototype) + ""`, `== 1` and as a key are
  TypeErrors (today the named abort).
- Also from that review: `builtinTag` (`dynamic-object-tag.ts`) writes its brand tests once each for `undefined`, a symbol
  and a bigint; one arm should do. `PRIMITIVE_OBJECT_CONSTRUCTORS` and `PRIMITIVE_WRAPPER_KINDS`
  (`primitive-wrapper-layouts.ts`) name the same five kinds in different orders, the second being the storage layout;
  they can share the type.
