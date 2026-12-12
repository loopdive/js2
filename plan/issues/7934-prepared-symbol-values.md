---
id: 7934
title: "Prepared IR path: Symbol as a value (ES2015 §20.4, §6.1.5.1)"
status: done
assignee: ttraenkler/claude-es2015-symbol
created: 2026-12-09
updated: 2026-12-12
completed: 2026-12-12
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [7732]
related: [7713, 7928]
---

# #7934 — Symbol as a value on the Prepared path

## Problem

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, standalone) a program that names `Symbol` did not
compile: `Symbol(…)` had no plan ("direct call to "Symbol" has no exact AST-site plan"), `Symbol` was no realm global
("identifier "Symbol" is not in scope"), and the only Symbol the path knew was the folded `Symbol.iterator` key of the
dynamic for-of (`js.object.symbol-iterator`). In the 1,000-file ES2015 sample about 135 failures named `Symbol`.

Measured 2026-12-12 on main 90e6d1ed0 (local IR standalone, `tests/test262-chunk-dynamic.test.ts`), on the 300-file
Symbol subset `symbol-300.txt` (ES2015 files that name `Symbol`; 298 run): 0 pass, 273 compile errors, 12 fail, 13
compile timeouts.

## Implementation Plan

Target structure (a Symbol is a family primitive, like the BigInt of #7732, and follows its shape):

- `src/ir/program/dynamic-symbol.ts` (new): the Symbol family on the dynamic-value legalization.
  - `symbolOf` / `dynamicSymbolConstruction`: `Symbol(description)` and `new Symbol` (the TypeError).
  - `wellKnownSymbol`, `wellKnownSymbolNamed`, `wellKnownSymbolOf`: the well-known symbols as the realm's interned
    carriers, read off the unchanged `Symbol`.
  - `symbolDescription`, `symbolDescriptiveString`, `symbolMethodAnswer`: `description`, `toString`, `valueOf`.
  - `unheldSymbolKeyOwners`: the built-in objects whose own well-known-symbol property the realm leaves out. It
    replaces the one-off `iteratorPrototypes` list.
  - `unlessSymbolProtocol`: the one guard for an operation whose protocol property the realm does not honour
    (`@@toPrimitive`, `@@hasInstance`, `@@toStringTag`): Get the key, abort at run time when it is present.
- `src/runtime/wasmgc/values/symbol-realm-bodies.ts` (new): the four realm rows over the existing Symbol carrier
  (`symbol-carrier-bodies.ts`): interned well-known symbol by id, new symbol with a fresh id, description, carrier
  test. `js.object.symbol-iterator` becomes `js.object.well-known-symbol(id)`.
- `src/runtime/contracts/native-realm-catalog.ts`: `symbolRows()` in `bigintRows`' shape (`%Symbol%`,
  `%Symbol.prototype%`, `toString`, `valueOf`).
- The kind tables of `dynamic-value-kinds.ts` gain a `symbol` row each (`typeof`, ToString and ToNumber as the
  TypeError, `+`, the object tag, member access as a primitive).
- Reuse, and the duplicates removed:
  - `FAMILY_PRIMITIVES` (`builtin-prototype-keys.ts`) replaces the BigInt-only `FAMILY_PROTOTYPE_OF_PRIMITIVE`,
    `bigintMethodId` and `bigintPrototype`; every site that asked "is it a BigInt" for its prototype now asks
    `isFamilyPrimitive`. The two families share one conversion-method rung (`FAMILY_METHOD_ANSWERS`).
  - `toPropertyKey` (`dynamic-object-statics.ts`) is the one ToPropertyKey: a Symbol is its own key. The three call
    sites that carried the text themselves now take the key.
  - `accessSymbolKey` (`dynamic-member-access.ts`) generalises `accessIteratorKey` to any Symbol key.
  - `unlessRole` (`dynamic-value-chains.ts`) is the one "an operand's `+` role decides" branch, for the BigInt abort
    and the Symbol TypeError.
- Front end: `String(v)` of a carrier is its own helper call (`realmStringCall` in `realm-static-call.ts`,
  `IR_DYN_STRING_CALL`), because §22.1.1.1 describes a Symbol where ToString throws. `src/ir/from-ast.ts` does not
  grow (net −1 line: the one-user wrapper `lowerToStringOperand` is inlined).

Acceptance:

- Correctness: `tests/issue-7934-prepared-symbol-values.test.ts` agrees with Node on `Symbol(description)` identity,
  `typeof`, `description`, `toString`, `valueOf`, `String()`; the well-known symbols; Symbol-keyed properties; the
  conversion TypeErrors; `instanceof` in a program that names `Symbol`. A protocol property the realm does not honour
  is the run-time abort.
- No ES5 or ES2015 pass is lost.
- Code quality: no BigInt/Symbol twin code (one family-primitive table, one method rung, one ToPropertyKey, one
  Symbol-key access, one protocol guard); no growth of `src/ir/from-ast.ts`; no budget grant.

Decisions taken without the lead (he asked for no blocking questions):

- A Symbol with a protocol meaning is never silently ignored: an object's `@@toPrimitive`, `@@hasInstance` or
  `@@toStringTag` ends at the run-time abort instead of the ordinary answer.
- `Symbol.for` / `Symbol.keyFor` (the global registry), Symbol wrapper objects (`Object(sym)`), and `sym in obj` stay
  refused or aborted by name.
- `instanceof` used to refuse every program that names `Symbol`. It now reads `@@hasInstance` first where the realm
  holds `Symbol`. A realm constructor the realm models only partly (`Object`, `Function`) still aborts on that read:
  the shortcut "a realm constructor has no own `@@hasInstance`" was tried and dropped, because
  `Object.defineProperty(Object, Symbol.hasInstance, …)` succeeds in the realm and the shortcut would then answer
  wrongly.

## Adversarial review

REVIEW_PLACEHOLDER

## Result

RESULT_PLACEHOLDER
