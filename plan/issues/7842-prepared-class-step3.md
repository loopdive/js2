---
id: 7842
title: "Prepared whole-program path: classes step 3 (literal computed keys, written class bindings, class exports as carrier globals)"
status: in-progress
created: 2026-12-07
updated: 2026-12-07
priority: high
feasibility: medium
reasoning_effort: max
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7838
assignee: ttraenkler/L7711
depends_on: [7841]
related: [7840, 7841, 7844, 7488, 7500, 7829, 7833]
---

# Prepared whole-program path: classes, step 3

Child of [#7838](7838-prepared-classes-as-values.md) ("Ordering" item 3), after [#7840](7840-prepared-class-values-methods.md)
(classes as values), [#7844](7844-prepared-new-target-protocol.md) (the new.target protocol) and
[#7841](7841-prepared-class-statics.md) (static methods). Branched from #7841 (`8731d00b77`, unmerged); merges `main`
in once #7929 and #7841 land.

## Problem

`prepared-class-refusals.ts` refuses at select, by name and "(#7842)", every class that needs one of:

- a member with a computed key, even a literal one (`['constructor']() {}`, `[1_000]() {}`, `static ['s']() {}`);
- a binding the program writes (`class C {} C = 5;`);
- a read before the class statement (its TDZ);
- a read of a class expression's inner name (`var c = class D { m() { return D; } }`);
- a place other than top-level code (a block, a function);
- a program of more than one source;
- a member the unit inventory gives no unit of its own (a nested or expression class outside its bounded shape).

An exported class is refused as `class-export-unsupported` (`export class C`, `export default class`), and
`export { C }` of a class as `export-target-unsupported`.

## Measured census

- **Base:** #7841's head `8731d00b77` (a `git archive` tree), 2026-12-07.
- **Command:** `TEST262_TARGET=standalone TEST262_COMPILER_PATH=ir TEST262_PATH_FILTER_FILE=<list> pnpm run test:262`.
- **Lists:** #7840's two class lists: `cls-all` (4,538 rows) and `class-other` (5,419 listed, 5,185 run).
- Rows bucketed by the first refusal in their `error`. Results are kept out of the repo.

| List | pass | fail | compile_error |
|---|---|---|---|
| `cls-all` (run finished 2026-12-07 04:41 UTC) | 116 | 2 | 4,420 |
| `class-other` (run finished 2026-12-07 04:50 UTC; 13 skip) | 1,559 | 34 | 3,579 |

| First refusal | `cls-all` | `class-other` | Taken here |
|---|---|---|---|
| a member without a unit of its own (nested or expression class outside the bounded shape) | 19 | 56 | no |
| a class defined inside a function or class (expression) | 21 | 39 | no |
| a class declared inside a block or function | 0 | 10 | no |
| a literal computed key | 22 | 6 | **yes** |
| a binding the program writes | 3 | 2 | **yes**, unless the class body reads its name |
| the inner name binding of a class expression | 2 | 0 | no |
| an exported class (`class-export-unsupported`) | 0 | 7 | **yes** |
| a read before the class statement (TDZ) | 0 | 0 | no |
| a program of more than one source | 0 | 0 | no |
| *(not #7842's)* a computed key that runs code (#7488) | 26 | 285 | no |

### Reading

- The rows this step can take are few (28 literal keys, 5 writes, 7 exports: 40 first refusals). Most of them meet a
  second wall behind: the 6 `class-other` computed-key rows are class expressions (`cpn-class-expr-*`), whose members
  have no unit (the bounded shape requires identifier keys), and 5 of the 7 export rows need the TDZ.
- The two largest families are not class-value work but unit-inventory work: a class in a function, or a class
  expression outside the bounded shape, has no member units. The inventory is shared with the ordinary pipeline
  (`identity.ts`, `isBoundedPreparedNestedOrdinaryClass`), and a class inside a function also needs member units that
  capture the function's bindings. Both are follow-ups, not slices of this step.
- **TDZ** is not a class gap: the Prepared lane has no ReferenceError for any lexical binding
  (`lowerResolvedModuleBindingTdzCheck` withdraws "TDZ check of … has no Prepared throw" for `let` and `const` too).
  It stays refused at select (0 first refusals).
- **More than one source:** 0 first refusals on both lists; the refusal stays (#7844 decision 2 said it is lifted
  here; it does not apply to any measured row, and lifting it needs every source's reads in `declarationsReadAsValues`).
- **The inner name binding** needs a home of its own per class (§15.7.14 step 4.a: immutable, initialized at the
  definition) that member reads resolve to by location, and a TypeError for a write to it. 2 rows; a follow-up.

## Implementation Plan

### Target structure

| Module | Change | Reuses | Removes |
|---|---|---|---|
| `src/ir/prepared-class-refusals.ts` | `memberRefusal` drops "a computed key (#7842)": #7488's `classDefinitionRefusal` already refuses a key that is not a literal. A written binding is admitted; a read of the class's name inside its body while the outer binding is written stays refused as an inner-name read (`innerNameRead`, one predicate for expressions and declarations). The export arm moves out of `classDefinitionRefusal` (now #7488 only) into `classExportRefusal`, which refuses only where a class's export is not its value (`exportsClassValues`: function objects, carrier exports, one source). `export default C` keeps its own refusal (an expression's export, which the path makes for no binding, functions included) | `symbolReads`, `readsAfterDefinition`, `preparedBindingRewritten` | the computed-key line, the written-binding line, the old inner-name block |
| `src/ir/prepared-select-refusals.ts` | `export { C }` of a class binding resolves where classes export as values | `localExportTargets` | — |
| `src/ir/function-declaration-values.ts` | `exportsAsValue` answers for a class (always its value). `isClassValueDeclaration` includes an anonymous `export default class` (`*default*`). `declarationsReadAsValues` adds an exported class. A class binding is `let`-like (mutable intent); its home is mutable and untagged where written, through the same `rewritten` rule as a function's (one `home` builder for both) | `moduleInitDynamicHome`, `valueBindingName` | the class-only home literal |
| `src/ir/module-init-plan.ts` | One `declarationExport` for a function's and a class's `export` modifier (home where the export is the value, else the unit's callable); an anonymous default class exports only as its value | `valueHomes`, `pushExportIntent` | the two copies of the export intent |
| `src/ir/class-values.ts`, `src/ir/program-source-units.ts` | `lowerClassDeclaration` finds the home by declaration (`classBindingHome`), so an anonymous default class has one | `globalByDeclaration` | the identifier lookup |
| `src/ir/source-dynamic-contracts.ts`, `src/ir/program-source.ts` | The `exportedAsValue` cache takes any value declaration; select learns `carrierExports` | — | — |

- No new module; no change to the unit inventory, `collectModuleInitPopulation` or any ordinary-pipeline class file.
  `buildIrModuleInitPlan` is shared with the ordinary pipeline, whose calls pass no `declarationValues`, so its
  intents are unchanged there.
- Literal computed keys need no lowering: `propertyKeyFunctionName` already gives a literal key's property key and
  function name (`[1_000]` → `"1000"`, `[0x10]` → `"16"`), and the inventory already gives such a member its unit.
  `['constructor']() {}` is a method named `constructor`, defined over the prototype's `constructor`; a static
  `['prototype']` throws the TypeError of the non-configurable `prototype` at definition (the kernel's define).

### Out of scope (refused by name, follow-ups)

- A class in a block or a function; a class expression whose members have no unit: unit inventory and captures.
- The inner name binding of a class expression, and of a declaration whose outer binding is written.
- The TDZ of a class binding: the Prepared lane's ReferenceError, shared with `let` / `const`.
- A class in a program of more than one source.
- `export default C` (an expression's export; the same gap as `export default f`).

### Tests (`tests/issue-7842-prepared-class-step3.test.ts`)

- Against node: literal computed keys (string, number with separators, hex, exponent, template, `'constructor'`,
  static), their property order and function names; a written binding (`C = 44` after use, an old reference still
  constructs); a written binding no code reads.
- Exports: `export class C`, `export default class C`, `export default class {}`, `export { C as D, C }` present as
  `(mut externref)` globals holding the class (its `name`), and a written exported binding shows the write.
- Select: a non-literal computed key (#7488), the inner name of an expression, a read of the name in the body of a
  written declaration, an early read, `export default C`, a class in a block or function; under `--wit` an exported
  class keeps `class-export-unsupported`, and `export { C }` keeps `export-target-unsupported`.
- `tests/issue-7500-prepared-export-refusals.test.ts` and `tests/issue-7840-prepared-class-values.test.ts`: the rows
  this step admits become compiling rows.

### Acceptance criteria

**Correctness**

- No pass → not-pass on `cls-all` and `class-other` against the base.
- gc byte-identical on the sample corpus (`scripts/byte-diff-corpus.mts`).
- `check:prepared-bytes`: only programs with an exported or written class may differ, each explained.
- acorn M1 / M2: bytes and abort bodies unchanged (acorn has no class).
- `check:ir-fallbacks`, typecheck, lint clean.

**Code quality**

- No new module and no budget grant; `prepared-class-refusals.ts` does not grow by more than the new export rule.
- One export-intent builder for functions and classes; one home builder for both; one inner-name predicate.

## Delivered (2026-12-07; `in-progress` until #7929 and #7841 land and `main` is merged in)

### As built

- **Literal computed keys.** `memberRefusal` no longer refuses a computed key; #7488's `classDefinitionRefusal` still
  refuses one that runs code. `emitClassValue` is unchanged: `propertyKeyFunctionName` already gives the key and the
  function name of a literal computed key.
- **Written class bindings.** `declarationValues` builds a class's home and a function's through one `home` builder:
  mutable and untagged where an identifier writes the binding (`preparedBindingRewritten`), else immutable and tagged
  Function. The startup binding intent of a class is `let`-like (`declarationKind: "let"`, mutable). A read or write of
  the class's name inside its own body while the outer binding is written is refused as an inner-name read
  (`innerNameRead`, the one predicate for a class expression's inner name and this case).
- **Exports.** `exportsAsValue` answers yes for an entry class. `isClassValueDeclaration` includes an anonymous
  `export default class` (binding `*default*`), and `declarationsReadAsValues` includes an exported class.
  `buildIrModuleInitPlan` builds a function's and a class's export intent through one `declarationExport` (the two
  copies are gone); `valueHomes` covers classes, so `export { C }` resolves to the home. `lowerClassDeclaration` finds
  the home by declaration (`classBindingHome`), so an anonymous default class has one.
- **Select.** `classDefinitionRefusal` is #7488 only. `classExportRefusal` refuses an exported class where its export
  is not its value (`exportsClassValues`: function objects, carrier exports, one source), and the specifier check
  accepts a class binding there. `preparedSelectRefusal` builds its `ClassValueProgram` from the source input itself
  (`program-source.ts` shrinks by 8 lines, so no LOC grant). `export default C` keeps a refusal of its own: an
  expression's export, which the Prepared path makes for no binding (`export default f` fails the same way, at the
  export join).

### Deviations from the plan

- **A static method keyed `prototype` is refused**, not admitted: DefineMethodProperty must throw on the class's
  non-configurable `prototype`, and `js.object.define-function-data` (#7841) defines on the function object's own bag
  without that check, so the program ran on. Refused at select by name ("a static method keyed `prototype`"). The
  four test262 files with this key (`method-prototype.js`, `static-method-non-configurable-err.js`, `fields-computed-name-static-propname-prototype.js`, `staging/sm/class/classPrototype.js`) stop at an earlier refusal, so the rule is the first refusal of no row.
- **An exported class in a source whose top level runs no statement is refused**
  (`class-value-unsupported`): the unit inventory gives such a source no module-init (class statements are not in the
  shared population), so nothing would make the exported value. Before, it was refused as `class-export-unsupported`.
  The refusal counts an export by modifier or by a local `export { … }` as the class taking part in the value path.
- **Under `--wit` an anonymous `export default class {}` is now refused** (`class-export-unsupported`, no carrier
  export). Before it compiled without its export: the anonymous class had no binding, so the export was silently
  dropped. On the standalone carrier projection it now compiles with its export.
- After review rounds 1 and 2, the class-export refusals live in `prepared-class-export-refusals.ts` (60 lines), their
  shared types in `prepared-class-refusal-types.ts` (24), and what a source exports in `module-exports.ts` (50, with
  `localExportSpecifiers` moved there from `module-init-plan.ts`). `prepared-class-refusals.ts` is 294 lines (base
  292). `program-source.ts` shrinks by 8 lines, `module-init-plan.ts` by 17 net.

### Measurements

Base: `8731d00b77` (#7841's head, a `git archive` tree). Head: `bf2d5e75e8` (a `git archive` tree). 2026-12-07 UTC.

| Check | Base | Head |
|---|---|---|
| `cls-all` (4,538 rows; head run finished 05:38) | 116 pass, 2 fail, 4,420 CE | **132 pass** (+17, −1), 2 fail, 4,403 CE, 1 compile timeout |
| `class-other` (5,185 run; head run finished 05:51) | 1,559 pass, 34 fail, 3,579 CE, 13 skip | **1,562 pass** (+3), 35 fail, 3,575 CE, 13 skip |
| pass → not-pass | — | 0 (the one `cls-all` compile timeout, `grammar-special-prototype-meth-valid.js`, a class this step does not touch, passes on a re-run of the head alone; load average was ~9) |
| gc byte-diff, sample corpus (default + wasi) | — | IDENTICAL: 2,226 binaries, 0 differ, 0 crash, 0 order-dependent |
| `prepared-byte-identity` (805 programs) | — | 1 differs (row 776): the same refusal, new text ("class Value is exported where its export is not its value"); no bytes differ |
| Acorn M1 (`--self-parse`) | 3,676,230 B, 0 abort bodies, 5,579 abort sites, run completed | identical |
| Acorn M2 (`--form module --self-parse`) | 5,144,776 B, 0 abort bodies, 6,309 abort sites, run completed | identical |
| typecheck, biome lint, prettier, `check:ir-fallbacks`, `check:import-cycles`, `check:ir-layering`, the five chained ratchets (`LOC_GATE_BASE=8731d00b77`), compiler-boundaries inventory | — | pass, no grant |
| `tests/issue-7842-prepared-class-step3.test.ts` | — | 17 / 17 |
| #7500, #7840, #7841, #7844, #7833, #7829 test files | — | 115 pass, 1 todo |

- The 20 new passes: 16 literal computed-key rows (`computed-property-names/class/{method,static}/*`, the
  `cpn-class-decl-*` family, `class-declaration-computed-method-definition.js`), 1 written binding
  (`module-code/eval-gtbndng-local-bndng-cls.js`) and 3 exports (`module-code/eval-export-{cls-semi,dflt-cls-named,dflt-cls-named-semi}.js`).
- One `class-other` row moves from CE to fail: `global-code/decl-lex.js`. It now compiles (a written class binding)
  and aborts later, at `this.hasOwnProperty` on the global object (unmodelled `%GlobalObject%`), not at a class.
- New first refusals on the head: inner name 3 + 0 and TDZ 1 + 3 (the written and exported rows whose next wall is
  one of them), unitless 21 + 62 (the expression-class computed-key rows, `cpn-class-expr-*`).

### Follow-ups (not filed: the id allocator needs `gh`, unavailable in this session)

| Follow-up | Measured first refusals at head (`cls-all` + `class-other`) | What it needs |
|---|---|---|
| Classes in a block or function, and expression classes outside the bounded shape ("a member without a unit of its own") | 21 + 39 + 10 + 21 + 62 | member units for those classes (the unit inventory, shared with the ordinary pipeline) and member units that capture the enclosing function's bindings |
| The inner name binding (class expressions; a declaration whose outer binding is written) | 3 + 0 | a home per class for the inner binding, location-aware resolution in member bodies, a TypeError on a write |
| The TDZ of a class binding | 1 + 3 | a Prepared ReferenceError, shared with `let` / `const` (`lowerResolvedModuleBindingTdzCheck` withdraws today) |
| A class in a program of more than one source | 0 + 0 | every source's reads in `declarationsReadAsValues` |
| `export default C` | 0 + 0 (refused earlier) | the export of an expression's value, shared with `export default f` |
| `static ['prototype']` | 0 + 0 (refused earlier) | a define on a function object that checks the existing property's attributes |
| An exported class in a source with no other statement | — | a module-init for a source whose only statements are class declarations (the shared population) |

### Review round 1 (adversarial, at `70ce2f9ac7`: no correctness blocker, quality changes requested)

All findings fixed; none rebutted.

| Finding | Fix |
|---|---|
| 1. Three "is this class exported" checks (a name match on `localExportSpecifiers`, the checker walk in `declarationsReadAsValues`, a name set in select); the name match counted a nested class (`var C = 1; export { C }; function f() { class C {} }` was refused) | One `exportedDeclarations(file, checker)` (`function-declaration-values.ts`): the `export` modifier, and each local specifier's target as the checker resolves it. `declarationsReadAsValues`, `classValueRefusal` and the select's specifier check (`exportedClassNames`) use it. Test row for the nested class |
| 2. `isExported` duplicated `hasExportModifier`; `isClassValueDeclaration` open-coded `hasDefaultModifier` | Both move from `module-init-plan.ts` to `src/shared/declaration-modifiers.ts`, used by the module-init plan, the class values, the export refusals and (`codegen/ast-modifiers.ts`, a re-export) the codegen front end, whose own copy is gone |
| 3. The export test checked only non-null and `E === F` | Each exported global is pinned to the class: reference identity with a value read of the binding (`export var aliasA = A`), and a numeric export computed from the class's `name` and an instance method |
| 4. `prepared-class-refusals.ts` at 343 lines | `exportsClassValues`, `classExportRefusal`, `exportedClassNames` and the `export default C` arm (`exportDefaultRefusal`) move to `prepared-class-export-refusals.ts` (54 lines, in `compiler-boundaries.json`); `classDisplayName` moves to `shared/class-syntax.ts`. `prepared-class-refusals.ts` is 309 lines |
| 5. The `--wit` change was not listed | Listed under "Deviations from the plan" |
| 6. Two carrier-export predicates (`!== undefined`, `=== "standalone-native"`) | One `exportsCarriers(program)`, used by `exportsAsValue` and the select's `ClassValueProgram` |
| 7. No positive test for an instance `['prototype']` method | Added beside the static refusal row |

Re-measured at `1e44c00910` against base `8731d00b77` (2026-12-07 UTC): `cls-all` 116 → **133 pass** (+17, the round-1
head's compile timeout does not recur), 2 fail, 4,403 CE; `class-other` 1,559 → **1,562**, 35 fail (`decl-lex.js`, as
above); 0 pass → not-pass on both lists, and every verdict equals the first head's except the timeout row. gc byte-diff
on the sample corpus IDENTICAL (2,226 binaries); `prepared-byte-identity` 805 programs: the same one refusal text
(row 776), no bytes differ. Gates (`LOC_GATE_BASE=8731d00b77`), typecheck, lint, prettier, `check:ir-fallbacks`,
import cycles, IR layering and the compiler-boundaries inventory pass with no grant. The seven related test files:
134 pass, 1 todo (`tests/issue-7842-prepared-class-step3.test.ts` 19/19).

### Review round 2 (delta review of `70ce2f9ac7..382435adce`: REQUEST_CHANGES)

| Finding | Fix |
|---|---|
| 1. (Medium) `exportedDeclarations` treated a type-only export as a value: with a `.ts` file, `class C {}; export type { C }` and `export { type C }` exported `C` as a carrier global | It skips `statement.isTypeOnly` and `element.isTypeOnly`. Two test rows (`test.mts`): both forms now export no value and keep the specifier's `export-target-unsupported` refusal, as on the base |
| 2. (Medium) Identical `hasModifier` copies in the IR | `hasModifier` is exported from `src/shared/declaration-modifiers.ts` and replaces the copies in `program-callable-bindings.ts`, `imported-functions.ts`, `class-accessor-safety.ts` and `private-member-syntax.ts` (`pr-file-overlap.mjs`: no open PR touches them). Not touched, as asked: see "Follow-ups" |
| 3. (Low) `exportedDeclarations` repeated the local export-clause check | `localExportSpecifiers` moves from `module-init-plan.ts` to `src/ir/module-exports.ts` (with a boundaries entry), and `exportedDeclarations` is built on it there; `isClassValueDeclaration` moves to `shared/class-syntax.ts` so `module-exports.ts` imports no IR module (no cycle) |
| 4. (Low) The select matched class export names | `exportsClassBinding(program, exported, element)` tests the specifier's declaration (`exportSpecifierDeclaration`) against `exportedDeclarations`; `exportedClassNames` is gone |
| 5. (Low) `exportsClassValues` was exported | Module-private |
| 6. (Low) The two refusal modules imported each other | `ClassRefusal` and `ClassValueProgram` move to `prepared-class-refusal-types.ts` (with a boundaries entry); the export refusals no longer import `prepared-class-refusals.ts` |
| 7. (Low) The presentation tested `exportCarrierProjection !== undefined` | It uses `exportsCarriers(input)`; the semantics are the same (the projection is `"standalone-native"` or absent) |
| 8. (Low) Pin the anonymous `export default class {}` as the named case is pinned | Rebutted, with a comment in the test: an anonymous default class has no binding any code of its one source can name (`*default*`), so no `new` or read of it can be written in the program, and a host cannot construct a WasmGC value; a second source that imports it is refused (one source). The test checks its export is made; the named case pins identity, `new` and a method result |
| 9. (Nit) `exportsCarriers` took `undefined`; a defensive `program?.entrySource` | `exportsCarriers(program)` takes a program; `exportsAsValue` tests `program !== undefined` once |

Re-measured at `fad355f04b` against base `8731d00b77` (2026-12-07 UTC, after a container restart): `cls-all` 116 →
**133 pass**, `class-other` 1,559 → **1,562**; 0 pass → not-pass on both, and every verdict equals round 1's head. gc
byte-diff IDENTICAL (2,226 binaries); `prepared-byte-identity` 805 programs: only row 776's refusal text differs, no
bytes. Gates (`LOC_GATE_BASE=8731d00b77`), typecheck, biome, `check:ir-fallbacks`, import cycles, IR layering and the
compiler-boundaries inventory pass with no grant. The seven related test files: 136 pass, 1 todo.

### Follow-ups of review round 2 (not filed)

- Remaining modifier-predicate copies not folded into `shared/declaration-modifiers.ts`: `src/ir/source-dynamic-contracts.ts`
  (`hasModifier`; #7929 is in flight there), `src/ir/integration.ts` (`hasExportModifier`, near line 6051), and outside
  the IR `src/checker/inhouse-oracle.ts`, `src/checker/dts-entrypoint-seeds.ts`, `src/resolve/consumer-driven-barrels.ts`
  and `src/codegen/ir-class-shapes.ts`.
