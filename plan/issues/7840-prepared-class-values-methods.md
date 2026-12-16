---
id: 7840
title: "Prepared whole-program path: classes as values, step 1 (methods, constructor, implicit constructor; declarations and expressions)"
status: done
completed: 2026-12-06
created: 2026-12-06
updated: 2026-12-06
priority: high
feasibility: hard
reasoning_effort: max
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7838
assignee: ttraenkler/L7711
related: [7841, 7842, 7844, 7488, 7829, 7833]
---

# Prepared whole-program path: classes as values, step 1

Step 1 of [#7838](7838-prepared-classes-as-values.md) ("Ordering" item 1): instance methods, the constructor and the
implicit constructor, for top-level class declarations and class expressions in top-level code. The parent's
"Target structure" and its project-lead decisions are binding; this file holds the step's own plan and result.

## Implementation Plan

**Representation** (parent, "Decision"): a class is a function object with an ordinary prototype, made where its
definition is evaluated. Nothing of the ordinary pipeline's class struct is used.

| Concern | Module | What changes |
|---|---|---|
| Contract | `src/ir/program-source-signatures.ts` (new, split out of `program-source.ts`) | `prepareSourceFunctionSignatures` dispatches by unit kind: a function declaration's contract (moved verbatim) or a class member's all-dynamic contract (`classMemberContract`). Any other kind keeps "no body producer". |
| Body | `src/ir/program-source-units.ts`, `src/ir/from-ast.ts` | `lowerUnitOnce` lowers a member declaration as it is. Two seams in `lowerFunctionAstToIr`, no new arm: `isCtor` means "has an init shape" (the ordinary pipeline's `_init` ABI), and `bindEntryThis` applies wherever the strictness contract gives `ambientThisStrict`. |
| Value | `src/ir/class-values.ts` (new) | `emitClassValue`: ClassDefinitionEvaluation of a class whose definition evaluates nothing. `lowerClassDeclaration`: the statement stores the value into its binding's home. Two one-line hooks in from-ast (`lowerStmt`, `lowerExprUnchecked`). |
| Function objects | `src/ir/function-declaration-values.ts`, `src/ir/function-object-lowering.ts` | `FunctionDeclarationUnit` becomes `SourceCallableUnit` (a function declaration, a method, or a class whose constructor it is); one trampoline (`emitSourceCallableObject`) serves all. `emitFunctionObjectInit` takes a class and passes a constructor kind (`FUNCTION_CONSTRUCTOR_KIND`): a class's `prototype` is non-writable. |
| Home | `function-declaration-values.ts`, `module-init-plan.ts`, `annexb-block-function-values.ts` | `functionDeclarationsReadAsValues` becomes `declarationsReadAsValues` and adds each read top-level class; `functionValueBindings` becomes `declarationValueBindings` (a class's binding is `let`-like, no TDZ slot: select admits no earlier read). |
| Evaluation order | `src/ir/module-init.ts`, `program-source-units.ts` | `preparedModuleInitPopulation`: the Prepared module-init body adds the class statements in source order. Its source roots (builtin resolvers, the dynamic-flow legalization) stay the shared population: a class statement's code is its members', each lowered and legalized in its own unit. `collectModuleInitPopulation` and every ordinary-pipeline reader are unchanged. |
| Direct calls | `src/ir/program-source-direct-calls.ts` | The call graph plans no call inside a class member's body, so the planner plans every call by name there (a member calls a top-level function directly). A member unit is never a target: the planner targets function declarations only, and the test pins it. |
| Presentation | `src/compiler/ir-program-presentation.ts` | A class member unit joins as `slots: "none"` (`isClassMemberDeclaration`); a class declaration is its home's global witness. |
| Program facts | `source-dynamic-contracts.ts`, `source-plain-objects.ts`, `program-startup-proof.ts` | A class definition makes function objects; a class member binds a receiver (`closuresBindReceivers`); a class member counts as reachable during startup. |
| Refusals | `src/ir/prepared-class-refusals.ts` (new; the #7488/#7500 class rules move here from `prepared-select-refusals.ts`) | Every class the step does not take is refused at select by name (below). New code `class-value-unsupported`. |

**Reuse.** `lowerFunctionAstToIr` for every member body; `liftFunction`, `emitFunctionObjectInit`,
`IR_DYN_CALL_BOX_FN`, `moduleInitDynamicHome`; `js.object.define-data` with `FULL_DATA_DESCRIPTOR`;
`propertyKeyFunctionName` / `functionInstanceName` for names; `classDefinitionExpressions`;
`findConstructorImplementation` (moved to `src/shared/class-constructor.ts` so the IR does not import codegen).

**Duplication removed.** No second trampoline: function declarations, literal `Function` sites, class constructors
and methods share `emitSourceCallableObject`. The kind checks in `prepareSourceFunctionSignatures` and `lowerUnitOnce`
become per-kind dispatch; `program-source.ts` shrinks by ~140 lines.

**Code-quality acceptance.** No `loc-budget-allow:` / `func-budget-allow:` / `import-cycles-allow:` grant;
`from-ast.ts` does not grow; no change to `collectModuleInitPopulation` or to any ordinary-pipeline class file.

### Refused at select in step 1 (each by name)

| What | Detail | Owner |
|---|---|---|
| A use of a class binding other than `new C(…)` or a read of one of the class's own keys `C.prototype` / `C.name` / `C.length` (an allow-list: any other key may be one the program adds to Object.prototype or Function.prototype, whose value is the class again): a bare call, `C?.()`, a tagged template, `(0, C)()`, `call` / `apply` / `bind`, an argument (`Reflect.apply(C, …)`), a store, a return, a comparison | "may call a class constructor without `new` … (#7844)" | #7844 (new.target protocol) |
| A member that reads `new.target` (also in an arrow) | "reads `new.target` in a member … (#7844)" | #7844 |
| In a program with a class value, a `constructor` key read that is not compared or member-read, or a `"constructor"` argument | same | #7844 |
| An accessor, a static method | "has an accessor (#7841)", "has a static method (#7841)" | #7841 |
| Any computed key, a class not at top level (in a block or a function), the inner name of a class expression, a read before the class statement, a written class binding, any class in a program of more than one source (a literal `eval` or `Function` text may read it) | "(#7842)" | #7842 |
| A field, a static block, a private name, a generator or async method | "has a field", … | their own foundations |
| A definition that runs code (#7488), an exported class (#7500) | unchanged messages | #7488, #7842 |

A static method is refused, not admitted with an ordinary [[Set]]: the [[Set]] makes it enumerable, which is wrong
(§15.7.14 defines it non-enumerable), and the realm cannot define a property on a function object yet (#7841).

### Deferred

- **#7844, new.target protocol.** On the native dispatcher `new C()` and `C()` enter the same `js.closure.call:N`, so a
  class constructor cannot throw on [[Call]]. Until #7844, every use that could reach [[Call]] is refused (above). The
  "`C()` throws a TypeError" probe moves there.
- **#7841**: accessors and static members (needs a define on a function object's own properties).
- **#7842**: computed keys, the inner name binding, the outer binding's TDZ, nested classes, `export class`.

## Result

Measured 2026-12-06. Base: `9cdf4ddf` (main `cbeeaf7c` plus #7838's plan), a `git archive` tree. Head: this branch's
working tree. All test262 runs: `TEST262_TARGET=standalone TEST262_COMPILER_PATH=ir TEST262_PATH_FILTER_FILE=<list>
pnpm run test:262`, read from the run's `benchmarks/results/test262-standalone-ir-results-*.jsonl`.

### test262 (standalone, Prepared path)

| List | Rows | Base pass | Head pass | Head fail | pass → not-pass |
|---|---|---|---|---|---|
| #7838's 243-row sample | 243 | 0 | **6** | 1 | 0 |
| All 4,538 "no body producer for class-…" rows | 4,538 | 0 | **99** | 1 | 0 |
| Every other test262 file that holds `class` (5,419 listed, 5,185 run; negative early/parse tests included) | 5,185 | 1,552 | **1,554** | 34 (base 66) | 0 |

- The sample's target was 10, from the unlock. Step 1 reaches 6: the unlock's other 4 passes were static methods (2),
  a static accessor and a literal computed key, all refused in step 1 by decision (static members are #7841, computed
  keys #7842). The unlock's statics passed with an enumerable `[[Set]]`, which is not the class semantics.
- The one fail in both runs is `language/statements/class/definition/constructor-strict-by-default.js`, the same row
  the unlock failed: the constructor's write to an undeclared identifier is an abort body, not a ReferenceError.
- The 4,538-row run, by first refusal: static method 1,849, generator method 544, private name 909, field 470,
  accessor 266, async method 66, parameter patterns/defaults ~170 (`lowerFunctionAstToIr`'s own walls), a use that
  could call a class without `new` (#7844) 35 plus 7 `constructor` key reads, nested class 25, computed key 14 (literal) + 26 (#7488).
- Other list: the 32 fewer fails are rows that ran and failed on base and are now refused at select (a class value
  use or member the step does not take).
- The head "other" list was run twice (identical verdicts on all 5,185 rows).
- The test262 runs predate one later edit: `export default C` of a class binding now refuses as
  `class-export-unsupported` instead of as a value use (#7844). Both are select refusals, so no verdict changes.

### Other checks

| Check | Base | Head |
|---|---|---|
| Related vitest files (#7833, #7829, `issue-7354-*`, `issue-3518-*`, #7363, #7372, #7446, #7488, #7500, #7499, #7688, #7713, `test262-prepared-entry`): 327 files, 11,802 tests | 11,586 pass / 188 fail | 11,593 pass / 181 fail; 1 pass → fail, intended (below); 8 fail → pass (`issue-3518-promise-settlement-source-preservation`, timing) |
| `tests/issue-7840-prepared-class-values.test.ts` | — | 27 / 27 |
| `check:prepared-bytes` (805 programs) | — | 6 programs differ, all from one cause (below) |
| gc byte-diff, sample corpus (`scripts/byte-diff-corpus.mts`, default + wasi) | — | IDENTICAL: 2,226 identical binaries, 505 failing on both, 0 differ, 0 crash, 0 order-dependent |
| Acorn M1 (`--self-parse --json`) | compiled, 3,674,526 B, 0 abort bodies, 5,579 abort sites, run completed | 3,674,527 B (+1), 0 abort bodies, 5,579 sites, run completed |
| Acorn M2 (`--form module`) | compiled, 5,143,065 B, 0 abort bodies, 6,309 sites, completed | 5,143,066 B (+1), 0, 6,309, completed |

- **The intended test change:** `tests/issue-7500-prepared-export-refusals.test.ts` pinned `class C {} export default
  C;` as compiling. On base it compiled *without the default export* (no class had a value, so the export was
  dropped). A class binding is a value now and its export is #7842's, so the row now asserts the refusal
  `class-export-unsupported`.
- **Prepared bytes:** the 6 changed programs (rows 53, 74, 149, 180, 581, 804) all hold a source function object. A
  file-copy A/B that restores only `source-function-object-bodies.ts` to base makes all 6 byte-identical again: the
  whole difference is the `js.object.init-function` body, whose `prototype` descriptor now reads the constructor
  kind (`0xb8 | (kind & 1)`, a few instructions instead of one `f64.const`). The bind arm's explicit `i32` kind and
  the `I32` parameter type change no byte. The same body change is acorn's +1 byte.

### Gates

`check-loc-budget`, `check-func-budget` (both with `LOC_GATE_BASE=cbeeaf7c`), `check-coercion-sites`,
`check:oracle-ratchet`, `check:dead-exports`, `check:ir-fallbacks`, `check:import-cycles`, `check:ir-layering`,
`check-compiler-boundaries --mode inventory` (the five new modules classified in `scripts/compiler-boundaries.json`),
typecheck, lint and prettier: all pass, with no grant. `program-source.ts` shrinks from 1,770 to 1,636 lines and
`from-ast.ts` keeps its 16,931.

### Review round 1 (2026-12-06)

All findings of the adversarial review are fixed; none rebutted.

- Blocker 1: a class binding's member reads are an allow-list (`prototype`, `name`, `length`), not "keys no function
  inherits", so a key the program adds to Object.prototype or Function.prototype (a method or a getter) is refused.
- Blocker 2: option C (lead's decision): the computed-key rule was measured and dropped; see "Known holes".
- `new.target` in a member (also in an arrow) is refused by name; its `target` is no longer counted as a class read.
  `C?.()`, a tagged template, `(0, C)()`, `eval("C()")` and `Function("return C")` have named-refusal tests. Any class
  in a program of more than one source is refused, since a literal `eval` / `Function` text may read it.
- `from-ast.ts` keeps its invariant: a `ConstructorDeclaration` without an init shape throws unless the program is on
  the Prepared lane (`onPreparedDynamicLane`), with no net line growth.
- One symbol walker (`symbolReads`); `isEqualityOperator` reused; `constructorKindOf` with an
  `isFunctionConstructor` type guard (no redundant class test in `ownsCaller`); consistent resolver access; the
  `classValueRefusal` tail and the key-read comment fixed.
- Re-measured after the fixes: the sample (6), the 4,538 rows (99), the 5,185 other files (1,554), the gc byte-diff
  (IDENTICAL), prepared bytes (the same 6 programs, identical to the first head) and acorn M1 / M2 (unchanged) all
  match the first head.

### Review round 2 (2026-12-06)

All findings fixed; none rebutted.

| Finding | Fix |
|---|---|
| B1: a parenthesised, comma-wrapped or array-held `"constructor"` ran the constructor | Every `"constructor"` string in expression position is refused unless it is the key (`stripParens`) of an element read that is strictly compared or read; a `constructor` destructuring (binding, parameter, assignment pattern) is refused too. Tests for the four forms and the three patterns. |
| B2: `==` reaches [[Call]] through ToPrimitive | Only `===` / `!==` admit a `constructor` read (`isStrictEqualityOperator`). Test. |
| Four copies of "non-ambient class" | One `isClassDefinition` in `src/shared/class-syntax.ts` (renamed from `class-constructor.ts`), used by class values, homes, the Prepared population and the refusals. |
| `emitClassValue` re-derived "method with body" | `isClassMemberDeclaration` and not a constructor. |
| A class binding declared `let`, mutable, while its home is immutable | Declared as the home is built: `const`-like (not mutable), initialized at its statement, no TDZ slot; #7842 makes it `let` when it admits a write. |
| A class expression with an explicit constructor and no method: "a member without a unit of its own" | Intended for step 1: the shared unit inventory makes a nested class's members units only in its bounded shape, and changing it touches the ordinary pipeline. Precise detail and a test. |
| Nits | `alone` passed in; `from-ast.ts` names its two invariants (`misplacedShape`, `missingShape`), file 1 line shorter; `KIND_PROTOTYPE_WRITABLE` names the kind's bit (the descriptor word's `writable`); the long doc lines wrapped. |

Re-measured after round 2, against a base of the merged main (`dc32f5a4`, `git archive`): the sample 0 → 6 pass,
the 4,538 class rows 0 → 99, the 5,185 other `class` files 1,552 → 1,554, 0 pass → not-pass in each; gc byte-diff
IDENTICAL (2,226 binaries); prepared bytes: the same 6 of 805 programs differ, byte-identical to round 1's head; acorn
M1 3,676,229 → 3,676,230 B and M2 5,144,775 → 5,144,776 B (the init-function body), 0 abort bodies, the same abort
sites, runs completed; the #7840 tests 48 / 48.

### Known holes (#7844)

A class constructor can run without `new` only through a computed `constructor` key or a reflective read; those
programs can give a wrong result instead of a TypeError until #7844 lands. Those rows go from CE to at worst fail, never
from pass to fail, so no verdict regresses.

- The forms: `C.prototype[k]()`, `new C()[k]()` and `Object.getOwnPropertyDescriptor(C.prototype, k).value()`, where
  `k` is built at run time (`"constr" + "uctor"`). Select cannot follow a computed key's value. Every `"constructor"`
  string in expression position (parenthesised, in a comma, an argument, an array element, a variable's initializer)
  is refused, except the key of an element read that is strictly compared or read; so is a `constructor` destructuring
  and a `constructor` read compared with `==` / `!=`.
- `tests/issue-7840-prepared-class-values.test.ts` pins all three as current behaviour (the constructor body runs);
  #7844 flips each to a TypeError.
- Cost of closing them at select instead (option A of the review, measured 2026-12-06 on this branch): refusing every
  element read by a non-literal key in a program with a class value takes the 4,538 class rows from 99 to 0 passes and
  the 243-row sample from 6 to 0. Every loss is the harness's `b[i]` (compareArray / assert), which every class test
  includes. The project lead accepted the holes (option C) for #7840.
- `C.prototype`'s non-writability is not observable in step 1: every way to read the descriptor of `C`'s own
  `prototype` passes `C` as an argument, which is refused.
