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
related: [7713, 7928, 7976]
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
# 2026-12-13: the catalog was 1,473 lines on main after #7932 added the buffer family the same day; the Symbol family
# adds 57 (its rows share one builder with BigInt's, which removed the twin). Splitting the catalog's family rows into
# their own modules restructures a module every realm lane edits, so it is its own change: #7976.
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
  `%Symbol.prototype%`, `toString`, `valueOf`, and the native getter `%get Symbol.prototype.description%`).
- `src/backend/wasmgc/resources/native-realm-symbols.ts` (new, in `native-realm-regexp-accessors.ts`' shape): the
  realm's Symbol functions (carrier test, creation with the id count, description) and the getter's algorithm, which
  the kernel's entry calls. The source-object table binds them, as it binds the RegExp and BigInt functions, so
  `native-source-objects.ts` does not grow.
- The kind tables of `dynamic-value-kinds.ts` gain a `symbol` row each (`typeof`, ToString and ToNumber as the
  TypeError, `+`, the object tag, member access as a primitive).
- Reuse, and the duplicates removed:
  - `FAMILY_PRIMITIVES` (`builtin-prototype-keys.ts`) replaces the BigInt-only `FAMILY_PROTOTYPE_OF_PRIMITIVE`,
    `bigintMethodId` and `bigintPrototype`; every site that asked "is it a BigInt" for its prototype now asks
    `isFamilyPrimitive`. The two families share one conversion-method rung (`FAMILY_METHOD_ANSWERS`).
  - `toPropertyKey` (`dynamic-object-statics.ts`) is the one ToPropertyKey: a Symbol is its own key. The three call
    sites that carried the text themselves now take the key.
  - `accessSymbolKey` (`dynamic-member-access.ts`) generalises `accessIteratorKey` to any Symbol key.
  - `splitKinds` (`dynamic-value-chains.ts`) is the one "test a value's kinds once, or not at all" branch. It was
    local to `objectStatic`; `toPropertyKey` and the computed member access (twice) had their own copies.
  - `wellKnownSymbolName` (`src/runtime/contracts/well-known-symbols.ts`) is the one id-to-name lookup, for the IR
    and the legacy compiler (it moved out of `src/codegen/literals.ts`).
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
  Symbol-key access, one protocol guard, one catalog row builder); no growth of `src/ir/from-ast.ts`. One size grant,
  for `native-realm-catalog.ts` (see the frontmatter; the split is #7976).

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

## Adversarial review (author's own)

The author's own adversarial pass, 2026-12-12. The fresh-context review that followed is in the next section.

Method: 60 Node-agreement probes in the Prepared standalone runner configuration (script goal, no semantic
diagnostics), each a program whose `out` is compared with Node's; a mismatch that is neither a compile refusal nor a
run-time abort would be a miscompile. None was found. Findings and their resolution:

1. **Bug (found while writing the test).** `instanceof` refused every program that names `Symbol`, so
   `e instanceof TypeError` in a test's own `catch` made the whole unit an abort. **Fixed:** `dynamicInstanceOf` reads
   `@@hasInstance` first through `unlessSymbolProtocol` where the realm holds `Symbol`; a non-object right-hand side is
   V8's "is not an object" TypeError.
2. **Unsound shortcut, tried and dropped.** Skipping the `@@hasInstance` read for a realm constructor (`Object`,
   `Function`) answers wrongly after `Object.defineProperty(Object, Symbol.hasInstance, …)`, which the realm accepts.
   The read stays, and ends at the realm's own abort for a constructor it models only partly.
3. **Quality.** The guard was named `unlessSymbolMethod` and its abort said "method", but `@@toStringTag` is no
   method. **Fixed:** `unlessSymbolProtocol`, reason "an object's @@name, which the realm does not honour".
4. **Quality.** `src/ir/from-ast.ts` had grown by 6 lines for `String(v)`. **Fixed:** the call is `realmStringCall`
   in `realm-static-call.ts` (beside the other conversion calls); from-ast is one line shorter than on main.

Agreeing with Node: identity and `==` (also against an object whose `valueOf` returns the Symbol), `switch`,
`typeof`, `description` of made and well-known symbols, `String(sym)` against `new String(sym)` and template
literals, every numeric operator's TypeError, `Number` / `parseInt` / `isNaN` / `Math.abs`, `new Error(sym)`,
`throw sym`, string methods with a Symbol argument, `Object.defineProperty` / `getOwnPropertyDescriptor` /
`freeze` / `keys` / `getOwnPropertyNames` and for-in over Symbol-keyed properties, `null[sym]`'s message.

Aborted at run time or refused by name, never silent: `sym in obj`; `Object(sym)`; `JSON.stringify` of a Symbol;
`Object.getOwnPropertySymbols`, `Object.assign` and `Array.prototype.indexOf` (built-ins the realm cannot call); a
Symbol key known only at run time on a function or an array (the realm leaves out their prototypes' well-known-symbol
properties, and the access cannot tell the key is none of those); `String([sym])`; `Symbol.for` / `Symbol.keyFor`.

## Fresh-context review (2026-12-12, on 35a498131): NOT READY, then fixed

A reviewer with fresh context (`/home/user/es6/reviews/symbol.md` in the lane's working files) found three wrong
values with one cause, one older bug, three duplicates and a nit. Each is fixed or rebutted here; the test rows are in
`tests/issue-7934-prepared-symbol-values.test.ts`.

| # | Finding | Resolution |
| --- | --- | --- |
| 1 | `var P = Symbol.prototype; Symbol("x").description` was `undefined`: once the program holds the prototype, the read goes through the realm's [[Get]] to a getter that had no body. | **Fixed.** The getter is native: `native-realm-symbols.ts` supplies its algorithm (thisSymbolValue, then the description, `undefined` where there is none). |
| 2 | `Symbol.prototype.description` was `undefined`; Node throws a TypeError. | **Fixed**, same getter: any receiver that is no Symbol is the TypeError. |
| 3 | `Object.getOwnPropertyDescriptor(Symbol.prototype, "description").get` threw; Node answers the getter. | **Fixed**: the realm holds the getter as a function object (`name`, `length` as Node's). Calling it through a value is the path's existing named run-time abort ("call through a value of a built-in the realm cannot call"), as for the RegExp getters. |
| 4 | Older (#7732): `Object.prototype.toString.call(Object.create(BigInt.prototype))` was `[object Object]`. | **Fixed here** (two lines): an heir of a family primitive's prototype answers its tag. In a program that can name `Symbol` the heir may have its own `@@toStringTag`, so there the Get decides and ends at the named abort; that also covers an heir of `Math`, which answered without the Get before. |
| 5 | Two copies of "a Symbol is its own key" (`toPropertyKey`, `computedAccess`) beside `objectStatic`'s generic `splitKinds`. | **Fixed**: `splitKinds` is a chain builder; all three use it, and so does the string-key split inside the computed access (a fourth copy the review did not list). |
| 6 | `wellKnownSymbolOf` repeated the legacy `wellKnownSymbolName` lookup. | **Fixed**: one `wellKnownSymbolName` in `well-known-symbols.ts`, used by the IR and by the three legacy callers. |
| 7 | `unheldSymbolKeyOwners` listed `%BigInt.prototype%` as missing `@@toStringTag` while `%Symbol.prototype%` had a catalog row. | **Fixed**: `%BigInt.prototype%` has the same row (`toStringTag(name)`, one helper for the three tagged rows); the special case is gone, and `BigInt.prototype[Symbol.toStringTag]` answers "BigInt". |
| 8 | Nit: `unlessSymbolProtocol`'s `unread` argument is redundant for the carrier and string callers. | **Rebutted.** The three callers have three result types (carrier, string, boolean). "Abort into a fresh value, then the arm's own unread answer" is the shape of the neighbouring arms (`dynamicInstanceOf`'s `bound`, `dynamicHasProperty`); dropping the argument would need a switch on the result type inside the guard, or one abort arm per caller. |

Also corrected: `tests/issue-3518-native-realm-requirements.test.ts` listed the catalog's native rows without the
Symbol rows (and without `%String.prototype.search%`, which is missing on main too).

## Result

Local IR standalone runs, main 90e6d1ed0 against this branch (same merged main), 2026-12-12. The box was shared by
five lanes and out of memory throughout (117 OOM kills of the shared cgroup in the first hour; an ES5 file compiled
in minutes), so the runs below are partial and are stated as such. The PR body carries the later counts.

| Set | Files compared | main | branch | Lost |
| --- | --- | --- | --- | --- |
| Symbol subset (`symbol-300.txt`), commit before the `instanceof` change | 216 | 0 | 15 | 0 |
| Symbol subset, final commit (run still in progress) | 98 | 0 | 6 | 0 |
| ES5 sample (first 100 of `es5-700.txt`, run still in progress) | 32 | 28 | 28 | 0 |

Not measured: the 1,000-file ES2015 sample and the full 700-file ES5 sample. Two of the subset's base rows are
compile timeouts that pass on the branch, so the proven gain on the 216 files is 13.

The 216-file run's 201 non-passing rows, bucketed by the row's error text (the reason of a run-time abort is not in
the row, so the largest bucket is unsplit):

| Rows | Bucket |
| --- | --- |
| 47 | run-time abort in module init or a closure (`js.value.unsupported`), reason not recorded in the row |
| 38 | another family the path lacks: typed arrays, `WeakSet`, `Proxy`, BigInt literals |
| 35 | abort in the realm's built-in caller (a built-in called through a value) |
| 19 | a built-in not on the path: `Array.from`, `String.raw`, string methods outside the slice, `split` |
| 12 | trap on a built-in the realm models only partly (`unmodelled`), e.g. `Symbol.species`, property descriptors of `Symbol` |
| 9 | `instanceof` in a program that names `Symbol` (fixed after this run) |
| 9 | `Symbol.for` / `Symbol.keyFor` |
| 30 | other unlowerable units and compile errors (destructuring rest, generators, class shapes) |
| 2 | compile timeout at 120 s (`Date.prototype[Symbol.toPrimitive]` `length.js`, `name.js`; not re-run in isolation) |

No row is a wrong answer: each is a compile refusal or an abort. Next mechanisms for the family, in the order the
buckets suggest: well-known-symbol properties of the built-ins in the realm catalog (it models string keys only),
then the realm calling an object's own protocol method (`@@toPrimitive`, `@@hasInstance`), then the global Symbol
registry.
