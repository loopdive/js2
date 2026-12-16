---
id: 7691
title: "Prepared path: acorn's one-off walls (script form)"
status: done
created: 2026-12-02
updated: 2026-12-03
completed: 2026-12-03
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7684
related: [7684, 7350, 7354, 7681]
---

# Acorn's one-off walls on the Prepared path

Acorn 8.16.0 (`dist/acorn.mjs`, script form) stops on the Prepared whole-program
path at a handful of refusals that each occur once or twice. This issue triages
them, fixes the ones that are a missing reuse of an existing mechanism, and
hands the rest on.

## Problem (measured)

Measured 2026-12-02 on `origin/main` `d93a7ae7`, one minimal script per wall
through `test262-prepared-entry.ts` `compile` (`prepared-program-required`,
standalone, `allowJs`). The acorn line is where the lead's census (main
`e773924b8e` + #7686) saw the wall.

| # | Refusal on main | Acorn | Cause | Verdict |
| - | --------------- | ----- | ----- | ------- |
| 1 | `unsupported tail statement LabeledStatement` | L5521 `skipSpace` | `lowerTail` admits a tail loop and a tail for-in, not a labeled one | fixed here (group B) |
| 2 | `arguments object beyond arguments.length` | L662 `Parser.extend` | `arguments[len]` with a computed index, in a function expression; #7681 covers literal indexes of declarations | follow-up |
| 3 | `element store on externref not in IR scope` | L2026 `parseWithClause` | the receiver is a `var o = {}` local held as the raw object (an _open-carrier local_: `{}` kept as an externref, not boxed) | fixed here (group D) |
| 4a | `Object.hasOwn is not reachable on this path yet (#7350 B3bc)` | L268 | not a native `Object` static of the realm catalog | follow-up |
| 4b | `Object.keys is not reachable …` | L854 | same; needs a new runtime body (own enumerable keys) | follow-up |
| 4c | `coerce.to_externref of a value of type extern has no Prepared intrinsic` ×2 | closures 178/186 | not reproduced: no minimal script found yet | open |
| 5 | `operator '\|\|' right operand of closure(…)->dynamic has no dynamic carrier` | L268, L272 | the logical operand boxer does not know a closure's function value | fixed here (group A) |
| 6a | `identifier "toString" is not in scope` | closure at L272 | scope bug: the checker resolves a read of script `var toString` inside a function to lib's `declare function toString`, so the script global is not found | fixed by #7730 (L7688) |
| 6b | `identifier "Symbol" is not in scope` | L5437 | missing global; another session is landing `typeof Symbol` / `Symbol.iterator` | not here (overlap) |
| 7 | `assignment to "other" (dynamic) got externref` | L2611 `checkPropClash` | a raw-object value written into a dynamic local is not boxed | fixed here (group D) |

Walls 1, 3, 5 and 7 are four refusal texts from three causes. Each is a site
that boxes a value with the narrow `boxConcreteToDynamic` where the lane's
shared boundary (`storedCarrierValue` / `concreteIntoDynamic` in
`function-object-lowering.ts`) already knows closures and raw objects, or a
site that lists its admitted shapes one short.

## Implementation Plan

All of it is lowering on the Prepared lane; nothing new in the runtime, no new
IR instruction, no new file.

**Group A: a closure as an `&&` / `||` operand** (`src/ir/from-ast.ts`,
`logicalOperandCarrier`). Replace its `boxConcreteToDynamic` call with the
existing `carrierOperand` (`dynamic-comparison-lowering.ts`), the same helper
the dynamic `+` and equality operands use. Off the lane `storedCarrierValue`
falls back to `boxConcrete`, so the ordinary pipeline is unchanged.

**Group B: a labeled statement as a function's last statement**
(`src/ir/from-ast.ts`, `lowerTail`). Add `LabeledStatement` to the existing
Prepared arm that lowers a tail for-in through `lowerStmt` and
`terminateTailFallOut` (void or dynamic return only, so a fall-out returns
`undefined`). No new arm.

**Group D: a raw object into the carrier** (`src/ir/from-ast.ts`).
- The identifier assignment into a dynamic slot uses
  `boxForDynamicStorage` (was `boxForDynamicModuleStorage`) instead of its own
  copy of the box-if-possible block: one helper for module and local dynamic
  storage, the duplicate removed.
- `lowerElementStore` puts a raw-object receiver on the carrier before its
  existing dynamic-receiver arm, with the predicate the member read and the
  compound write already use (`isRawExternrefReceiver`).

**Group E: a parenthesised function-expression initializer** (`var f = (function (a) {
return a; });`) refused with `proven dynamic binding 'f'
initializer has no supported carrier`, while the bare form compiled. The
`var` statement's function-value test (`dynamicHomeClosure` in
`lowerVariableDeclaration`) and the planner's `staticFunctionValue`
(`source-dynamic-contracts.ts`, the direct-call fact) each look through the parentheses
(`stripParens`), so both sides agree. The parenthesised program now
compiles to the same bytes as the bare one.

**Reuses:** `carrierOperand`, `storedCarrierValue`, `concreteIntoDynamic`,
`terminateTailFallOut`, `lowerStmt`, `stripParens`, `isRawExternrefReceiver`. **Removes:** the inline box block in the
identifier assignment.

**Tests:** `tests/issue-7691.test.ts` with `agreesWithNode`, one program per
group, each reduced from the acorn site and checking the value (not only that
it compiles): the `Array.isArray || function` fallback called both ways, a
labeled `while` with `break label` / `continue label` as the tail, a
parenthesised function-expression initializer used like the bare one, an
element store and a chained assignment on a `{}` local.

**Overlap:** #7687 (dynamic values into typed locals) may edit
`storeIdentifierWrite` and `lowerElementStore` too, in the opposite direction.

## Acceptance

- The minimal scripts for walls 1, 3, 5, 7 compile with no abort body
  and agree with node.
- `npm run -s check:prepared-bytes` identical to base; ordinary pipeline bytes
  identical (`scripts/byte-diff-corpus.mts --corpus sample`).
- Code quality: no new file or predicate, one new helper (`carrierReceiver`)
  that replaces three inline copies; net lines in `from-ast.ts` do not grow; no
  size grant needed.
- No test verdict regresses; an expectation changes only where a refusal
  correctly moved, listed in the PR.

## Result (differs from the plan)

- **Wall 6a is not fixed here.** #7730 fixes it in `resolveBinding`
  (`bindingDeclarationCandidates`): at its head `f7d46418` the four `toString`
  scripts of this issue compile with no abort body (2026-12-02, compile only).
- **Group D.** The helper is `boxForDynamicStorage`; the local slot write now
  calls it directly (its own `dynamic` test is gone). A closure written into a
  parameter (`a = function () {…}`) now stores its function value: the
  `tests/issue-7354-fa-function-values.test.ts` row that expected the refusal
  `assignment to "a" (dynamic) got closure()->dynamic` moved to an agreement
  check in `tests/issue-7691.test.ts`.
- **A stale row removed from the same test file.** Its "refuses `arguments`
  in the body" row already failed on main `d93a7ae7`: #7680 made
  `arguments.length` in a function expression compile
  (`tests/issue-7562-prepared-arguments.test.ts` covers it). The pre-commit hook
  runs every changed test file, so the row had to go with this change.

- **After the adversarial review** (2026-12-03, verdict "quality goal not
  met", no correctness bug; every finding fixed or answered):
  - One `carrierReceiver` helper replaces the three inline "raw externref
    receiver onto the carrier" steps (element store, compound member write,
    element read).
  - The element read admits a raw-object receiver for a computed key too, so
    `keys[k]` reads what `keys[k] = v` stored.
  - The `var` initializer boxes with `carrierOperand`, so
    `var f = 0 || function () {}` and `var r = (e = function () {})` compile.
  - A test pins the planner's side: the parenthesised program is the bare
    one's binary.
  - Not changed: the conditional arm (`c ? function … : function …`) keeps the
    narrow boxer here because #7686 owns `lowerConditionalBranches`. The
    module-closure demote check and the `const` closure arm stay unpeeled:
    peeling them changes which closures the ordinary pipeline claims. The
    captured-cell write keeps its own boxing: off the Prepared lane it boxes a
    closure where `boxForDynamicStorage` does not.
  - A `{}` local merged from two branches (`var o = {}; if (x) o = {}; o[k] = 1`)
    still ends in a run-time abort, now with the legalization's text (`box of a
    non-primitive value`) instead of the front end's, as the property store
    already did.

Found while testing (not built here; each aborts by name at run time):

- A store of a computed string key the receiver lacks (`keys[k] = true` on a
  new key) is the realm's run-time abort (#7486 `UNPINNED_KEY`), on any
  receiver. Acorn's `checkPropClash` meets it.
- `s.length` of a dynamic string aborts at run time (`member read 'length' of
  a string needs its own length and index properties`). Acorn's `skipSpace`
  reads `this.input.length`.

## Follow-ups (not built here)

- **`Object.hasOwn` / `Object.keys` (4a, 4b).** Both belong to the realm's
  native `Object` statics (#7350, `NATIVE_OBJECT_STATICS`). `Object.hasOwn` is
  an arm over the existing `js.object.has-own` in `dynamic-object-statics.ts`;
  `Object.keys` needs a new runtime body (own enumerable string keys into an
  array). Adding either grows the statics a realm holds, so Prepared bytes of
  programs where `Object` escapes change. Estimate: `hasOwn` small, `keys`
  medium.
- **`arguments[i]` with a computed index in a function expression (2).** Needs
  the arguments frame for function expressions and a run-time indexed read of
  the extra arguments; extends #7681. Left as a run-time abort body. Acorn only uses it in `Parser.extend`
  (plugins), which a parse does not call.
- **`Symbol` (6b).** In flight in another session (coordination thread,
  2026-12-02 22:07).
- **`coerce.to_externref … extern` (4c).** Dropped from this slice: the census
  recorded no source line (between acorn L3050 and L3350 by closure index);
  #7696's census tool will name it.
