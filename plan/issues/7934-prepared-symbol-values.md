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
import-cycles-allow:
  - ir->runtime: 20 # 2026-12-13 (#7934): three IR modules read the well-known-symbol id table (src/runtime/contracts/well-known-symbols.ts, a leaf with no imports); moving that table to src/shared/contracts touches 30 importers across lanes and belongs with the catalog split #7976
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

### Found by the lane's own re-measurement (2026-12-12, after the fixes above)

Four subset rows ended in a failed assertion, not an abort. A probe at the reviewed head 35a498131 gave the same
answers, so they were not introduced by the fixes. Each is now a named run-time abort with a test row.

| # | Wrong answer | Resolution |
| --- | --- | --- |
| A | An own-property query with a well-known symbol key on a built-in whose catalog row lacks it (e.g. `Array.prototype.hasOwnProperty(Symbol.iterator)`) answered "absent". | **Fixed**: `unheldSymbolKeyTests` in `own-property-guards.ts` aborts when the owner is such a built-in and the key is that symbol. |
| B | ArraySpeciesCreate ignored `constructor[@@species]`. | **Fixed**: in a program that can name `Symbol`, `dynamic-array-species.ts` answers the ordinary array only for an undefined constructor or `%Array%` itself (the program can neither read nor write `Array[@@species]`: both abort), and asks `unlessSymbolProtocol` otherwise. |
| C | ToPropertyKey of an object whose ToPrimitive result is a Symbol threw a TypeError. | **Fixed**: `keyTextOf` in `dynamic-value-chains.ts` aborts by name; `toPropertyKey` and the computed access use it. |

### Merge of main (buffers #7932, classes #7961, patterns #7953)

- Six source conflicts were resolved as unions of main's buffer rows and this lane's Symbol rows.
- `dynamic-object-tag.ts`: main added buffer prototypes to the tagged entries. An identity match answers directly;
  an heir or any other object goes through one `unlessTagged` guard.
- `native-realm-catalog.ts` passed the 1,500-line budget after the merge. The BigInt and Symbol family rows were
  twins and now share `familyPrimitiveRows`; the file is still 1,530 lines, so the frontmatter carries a dated
  `loc-budget-allow` and the split by family is filed as
  [#7976](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7976-split-native-realm-catalog-family-rows).

### Existing tests the lane's change of a refusal into a compile had broken (found 2026-12-13)

The pre-push hook runs only the root tests a push changes, so three older tests that pinned a refusal of `Symbol`
were red on the branch and unseen. Each program was probed against Node before its row changed: none answers wrongly.

| Test | Was | Now |
| --- | --- | --- |
| `tests/issue-7713-prepared-script-symbol.test.ts` | A write of the global the pristine-name proof cannot see (`this[k] = 1`, `g["Sym" + "bol"] = 1`, `eval`) refused the program: `Symbol` "is not in scope". | `Symbol` is a realm global like `Array`. Where the write never runs the program answers as Node; where it runs, the write on the Script global object is the run-time abort. `var Symbol;` still refuses, by its own message. |
| `tests/issue-7354-f0-dead-top-level-bindings.test.ts` | An own `@@hasInstance` hook refused the program at `instanceof`. | The program compiles and ends at the run-time abort. |
| `tests/prepared-regexp-match-protocol.test.ts` | An own `Symbol.match` refused ("Symbol" not in scope). | The match is the named run-time abort ("String.prototype.match in a program that may override Symbol.match"). |

Not caused by this lane (red on main 53f3f9be5 too, run there the same day, left alone): `issue-7354-o5-for-in`
(suite), one row each in `issue-7354-o2-object-values`, `issue-7354-m-refusals` (G45), `issue-7354-o2b-to-primitive`,
`issue-7352-arrays`, `test262-prepared-entry`, two in `issue-7560-bind`, four in `issue-7574-object-value`.

The cleanup issue id 7976 was checked on 2026-12-13: reserved by this lane through the allocator, on no other
open PR and not on main (GitHub PR number 7976 is an unrelated, closed PR; the link above goes to the issue page).

## Result

Local IR standalone runs (`tests/test262-chunk-dynamic.test.ts`), 2026-12-12 23:24 to 2026-12-13 01:05, same base:
main 53f3f9be5 (the merge point) against branch 4af38dd1e in two clean worktrees. Full lists, no partial run.

| Set | Files | main pass | branch pass | Lost (pass → not pass) |
| --- | --- | --- | --- | --- |
| Symbol subset (`symbol-300.txt`, ES2015 files that name `Symbol`; 298 run) | 298 | 0 | 40 | 0 |
| ES5 sample (`es5-700.txt`) | 700 | 600 | 611 | 0 |

The ES5 difference of 11 is not a gain: those 11 rows are compile timeouts of the base run under the box's load
(four cores shared by several lanes) and pass on the branch run. Not measured: the 1,000-file ES2015 sample.

The branch's 258 non-passing subset rows, bucketed by the row's error text:

| Rows | Bucket |
| --- | --- |
| 87 | run-time abort in module init or a closure (`js.value.unsupported`), reason not recorded in the row |
| 37 | abort in the realm's built-in caller (a built-in called through a value) |
| 20 | compile refusal: `String.prototype.split` with a possible `Symbol.split` |
| 43 | another family the path lacks: typed arrays (16), `Proxy`, `Map` / `Set` / `WeakMap` / `WeakSet`, BigInt literals |
| 18 | trap on a built-in the realm models only partly (`unmodelled`): `Symbol.species`, `%GlobalObject%`, `ArrayBuffer` |
| 9 | `Symbol.for` / `Symbol.keyFor` |
| 12 | a built-in not on the path: `Array.from`, `String.raw`, `replaceAll`, `padStart` / `padEnd`, `startsWith` / `endsWith` |
| 31 | other unlowerable units and compile refusals (for-of shapes, destructuring, spread, generators, class `extends`) |
| 1 | compile timeout (`built-ins/Symbol/match/prop-desc.js`, a worker killed at its 10 s retry under load) |

No row is a wrong answer: each is a compile refusal or an abort. Next mechanisms for the family, in the order the
buckets suggest: well-known-symbol properties of the built-ins in the realm catalog (it models string keys only),
then the realm calling an object's own protocol method (`@@toPrimitive`, `@@hasInstance`), then the global Symbol
registry.
