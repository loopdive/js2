---
id: 8402
title: "Call every exact Math member through a value and serve Math.random on the standalone Prepared path"
status: done
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: builtins
goal: ir-full-coverage
sprint: current
related: [7566, 7666, 7895, 7896, 8193, 8289]
assignee: "ttraenkler/claude-es5"
loc-budget-allow:
  # 2026-12-22: native-source-objects.ts is over the 1,500-line ceiling at
  # the base; it gains the served `js.object.math-random` row and the owner
  # plumbing of its sub-pack (+9 lines; the generator itself is
  # src/wasm/physical/math-random.ts, and the two copies of the owned-helper
  # list are folded into one). from-ast.ts gains one import statement:
  # `mathParameters` moved from the Math table to the foundation contract,
  # which the ordinary pipeline's call arm reads from a second module (+1,
  # no code).
  - src/backend/wasmgc/resources/native-source-objects.ts
  - src/ir/from-ast.ts
---

# Exact Math members through a value, and `Math.random`

ES5 cluster C-math-values (7 files): `built-ins/Math/cos/S15.8.2.7_A2`,
`cos/S15.8.2.7_A3`, `atan2/S15.8.2.5_A1`, `random/S15.8.2.14_A1`,
`language/statements/function/S13.2.1_A5_T2`, `function/S13_A18`,
`return/S12.9_A4`. Three symptoms on the Prepared path
(`TEST262_COMPILER_PATH=ir`, `--target standalone`):

1. `Math.cos` / `Math.sin` with a variable input: "intrinsic math.cos needs
   callable provider materialization". This is the refusal #7564 asks for:
   the library bodies of `sin`, `cos`, `tan` (and the hyperbolic, cube-root,
   `log1p`/`expm1`/`log2`/`log10` members) are legacy formulas that do not
   agree with node, so they are not f64 leaves (#7666) and the physical plan
   refuses the program instead of computing a wrong value. The fix is
   #7896 (the ported bodies and the storage the reduction needs, which is a
   new Prepared resource), which this issue does not take; it is `blocked`. Five of the
   seven files stay refused (or, for `S13.2.1_A5_T2`, which calls `Math.sin`
   through a value, stay a run-time abort).
2. `Math.random()`: "not in IR whitelist". The member has no numeric
   intrinsic (it is stateful), so neither pipeline claims it.
3. `Math.atan2` called through a saved value: `__realm_builtin_caller`
   aborts, because the caller's identity ladder has a rung for `pow`, `log`,
   `min` and `max` only, each added by hand (#7557, #7666; PR #8365 adds
   `atan2`, PR #8340 `trunc`).

## Implementation Plan

Measured on 2026-12-22 at main `14342e0bf5` (bundle built there) over 219
ES5 files (the 81 ES5 files under `built-ins/Math`, the value-reading
`length`/`name`/`prop-desc`/`not-a-constructor` files of the inexact
members, 15 `statements/return`, a 50-file `statements/function` sample and
the cluster; results `.tmp`-free in the scratchpad `mathbase.jsonl`):
203 pass, 10 compile_error, 6 fail; the cluster 0/7.

### Where it lives, what it reuses, what duplicate it removes

- **One list of the Math members the realm calls natively**, derived, not
  written: `REALM_MATH_ALGORITHMS` moves from
  `src/runtime/contracts/native-realm-catalog.ts` to the foundation contract
  `src/shared/contracts/math-methods.ts` (the program layer may not add an
  `ir → runtime` import: the import-cycles ratchet) and becomes the numeric
  methods whose intrinsic is exact on every input plus `random`. Exactness
  is declared next to each plan in the same contract (`library: "exact" |
  "legacy"` on the rows without a backend plan; `EXACT_MATH_METHODS`), and
  the stdlib's `EXACT_MATH_LIBRARY` derives from it (it had its own list of
  legacy functions, removed here).
  The catalog's `nativeMethods` and the pinned list in
  `tests/issue-3518-native-realm-requirements.test.ts` follow it. The
  catalog's positional selector list keeps its original `pow`/`min`/`max`
  segment (a selector never moves); the other members already follow as
  appended Math selectors.
- **One rung derivation** in `src/ir/program/dynamic-prototype-methods.ts`:
  `REALM_MATH_ALGORITHMS.map(name => [id, mathAlgorithm(name)])` replaces
  the three hand-written Math entries (`pow`, `log`, extrema) and the two
  open per-member PRs (#8365 `atan2`, merged into this branch as its base;
  #8340 `trunc`, superseded). `mathFixed` in
  `src/ir/program/builtin-method-algorithms.ts` reads arity and intrinsic
  from `NUMERIC_MATH_METHODS[name]` for every fixed-arity member and reuses
  `mathParameters`, which moves from `src/ir/realm/math-method-table.ts` to
  the contract so the call arm, the builder and the rung share it (one
  "missing parameter is `undefined`" rule).
- **`Math.random` as a realm callable**, the shape of `parseInt` /
  `parseFloat` (#7697): contract `js.object.math-random` (manifest feature
  and provider id, declaration in `ordinary-object-callables.ts`), served by
  a row in `native-source-objects.ts` whose state global and function are a
  sub-pack (`native-math-random.ts`, the shape of `native-json-parse.ts`).
  The generator itself is the ordinary pipeline's: its body and seed move
  from `src/codegen/math-helpers.ts` to `src/wasm/physical/math-random.ts`
  (the shape of `number-remainder.ts`), which both pipelines call. The realm lane
  (`lowerRealmMathCall`) answers `Math.random(…)` with that call after
  evaluating the arguments; the rung answers the saved value. The ordinary
  pipeline keeps demoting (`random` stays out of `IR_MATH_METHOD_TABLE`),
  so JS-environment output is unchanged.
- The Math family of `native-realm-requirements.ts` keeps holding its object
  and every natively called member in `base`, over the derived list: a key
  the compiler cannot see (`Math[k]`, `Reflect.get(Math, k)`) may read any of
  them, and a member not held is a run-time abort.
- **A refusal of the physical plan has an owner.** The plan refuses a legacy
  member (`math.cos` has no provider body) after every body is lowered,
  optimized and inlined, so no function owned that refusal and the whole
  program was refused. It joins the abort-body policy
  (`src/ir/control-flow/abort-bodies.ts`, #7354 U): the plan lists each
  intrinsic gap with the function that holds it, `AbortBodies.adopt` gives it
  to the owner (`ordinaryOwner`, the existing rule) of the function whose own
  lowered body holds the intrinsic, and the driver prepares the program again
  with that owner's abort body. It names no Math member, and it decides after
  the optimizer, because a dead call (`typeof Math.cos(1)`, a branch behind an
  inlined `return false`) must not abort its function.
- **A lifted body's source function is its unit's parent.** Every body the
  lowering lifts records its provenance in one place
  (`recordLiftedUnitProvenance`). A closure or nested declaration is its
  own inventory unit with its own declaration; every other body goes through
  `liftSourceBody`, whose unit's parent is the function being lowered
  (`cx.builder`), not the terminal unit as before. `sourceFunctionOf`
  (`program-source-units.ts`) climbs from a unit to the nearest declaration;
  the abort-body record and the legalization's refusals both ask it.
  That climb and `AbortBodies.adopt`'s are one helper, `nearestKnownUnit`
  (`src/shared/contracts/identity-values.ts`, beside the function that makes a
  derived unit's id from its parent).
- **A frame's ABI rows sit in its function's source.** `FrameDeclarations`
  takes the source order from the ABI row of the function that owns the frame,
  not from the program's entry source; host imports stay in the entry source.
  `planAsyncFrameSetup` starts the declaration orders past the rows of every
  source.
- Which members are variadic is one question (`mathExtremaOf`,
  `src/shared/contracts/math-extrema.ts`), asked by selection, the call arm
  and the rung table; `mathPlanIsVariadic` is removed.

### Acceptance criteria

- Correctness: `S15.8.2.14_A1` and `S15.8.2.5_A1` pass on the Prepared
  path; every neighbour that passed at the base still passes; the five
  inexact-member files keep their verdict (refused or aborted, never a
  wrong value). A legacy member's direct call ends only a program that enters
  the function around it. `Math.random()` yields values in [0, 1) that differ between
  calls; a saved `Math.floor`/`imul`/`exp`/`round` converts its parameters
  in order after evaluating every argument, reads a missing one as NaN and
  drops an extra one; a replaced `Math.random` is the live method; a legacy
  member read as a value (`Math.cos.length`) still compiles; a legacy member
  called through a value stays the run-time abort.
- Code quality: no Math member is named in a lowering arm, a rung table or
  the catalog by hand; the contract's exactness marks are the single
  declaration, from which the stdlib's exact list derives; no new helper
  duplicates `mathParameters`; one `Math.random` generator body in the
  repository; each new module has one concern and a boundaries inventory
  row.
- gc output byte-identical (equivalence shard).

## Results

Measured 2026-12-22 on the branch (bundle built at its head, 219 ES5 files,
same filter as the baseline; run `mathafter`, 02:14–02:53 UTC) against the
baseline at main `14342e0bf5` (run `mathbase`, 00:35–01:40 UTC), Prepared
path, `--target standalone`:

| | pass | compile_error | fail |
|---|---|---|---|
| base | 203 | 10 | 6 |
| branch | 205 | 9 | 5 |

Transitions: `Math/atan2/S15.8.2.5_A1` fail → pass, `Math/random/S15.8.2.14_A1`
compile_error → pass; no pass → not-pass. Cluster 2/7: `cos/S15.8.2.7_A2`,
`cos/S15.8.2.7_A3`, `function/S13_A18` and `return/S12.9_A4` keep the
`math.cos` / `math.sin` materialization refusal and `S13.2.1_A5_T2` (calls
`Math.sin` through a value) the run-time abort — the work of #7896.
The other nine non-passing neighbours are unchanged and unrelated to Math
(`statements/function` strict-mode and closure cases).

Scoped vitest, all passing: `issue-8402-realm-math-values` (8, new),
`issue-7666-math-prepared` (30), `issue-7883-math-wrong-arity` (8),
`issue-3518-native-realm-requirements` (25), `issue-3518-ordinary-object-
callable-contracts` (82), `issue-3518-ordinary-object-runtime-providers`
(2287), `issue-3526-ir-runtime-manifest` (8),
`issue-3518-ir-math-switch-retirement` (7).

Unchanged output elsewhere: the ordinary (non-Prepared) pipeline's
standalone binaries for six Math programs (pow/floor, random, sin/cos in a
function, a saved floor, extrema/atan2/exp, exact members) are byte-identical
between main `23f541439f` and the branch; `SHARD=1/8` of the equivalence gate
reports no new regression (383 passing, 5 failing, all in the baseline). The
JS-host targets do not compile on main since #8057, so there is no gc binary
to compare.

Branch merged with main `ea0e189dff` before the PR (one comment-only
conflict in the pinned list, which main had meanwhile extended itself).

### Re-measured at the PR head (2026-12-22, 22765f3f16)

The branch merged main `c5609537b1` (the merge of PR #8365, this branch's
base) with an identical tree; the same 219 files were run again on both
sides, Prepared path, `--target standalone`, one pool worker because the
box was shared (`TEST262_COMPILE_TIMEOUT_MS=240000`; a 30 s compile
timeout lost the cold first file of every worker under load 20–30):

| run (label, UTC) | head | pass | compile_error | fail |
|---|---|---|---|---|
| `mathbase2`, 04:21–05:05 | main `c5609537b1` | 204 | 10 | 5 |
| `mathafter2`, 03:39–04:20 | `22765f3f16` | 205 | 9 | 5 |

Transitions main → PR head: `Math/random/S15.8.2.14_A1` compile_error →
pass; `Math/atan2/S15.8.2.5_A1` already passes on main `c5609537b1`
(PR #8365, this branch's base); no pass → not-pass. Every verdict of `mathafter2` equals `mathafter`'s.
Typecheck, lint, prettier, the LOC/function budgets against
`c5609537b1`, coercion sites, oracle ratchet and dead exports pass at
this head; the eight scoped vitest files pass (2,483 tests). The
ordinary-pipeline standalone binaries of eight Math programs are
byte-identical between main `c5609537b1` and this head.

Main moved on to `3b72c19bb3` (PRs #8367–#8370) while the run was
measured; `git merge-tree` of this head with it is clean (one shared
file, `native-realm-catalog.ts`, no conflict). PR #8432 (`Math.sumPrecise`,
on hold) edits the same Math contract, rung table and catalog rows:
whichever lands second adds `sumPrecise` as one more entry of the
derived Math algorithm map.

### After the adversarial review (2026-12-22, b276bb0761)

A fresh-context review (six findings, listed in the PR's Review section)
found one regression: an earlier head held the Math members by use only, so
a computed read (`Math[k]`, `Reflect.get(Math, k)`) of `max`, `min` or `pow`
trapped where main answers. All natively called members are held again; the
reviewer's twelve programs agree with node, `"flo" + "or"`, which traps on
main, included. It costs about 11 KB in a program that uses `Math` as an
object (first program: 53,337 bytes in the reviewer's run on main
`c5609537b1`, 64,735 at this head).

Measured on the branch merged with main `1a4b9638f5`:

- test262, Prepared path, `--target standalone`, 179 files (the cluster, the
  80 ES5 files of `built-ins/Math`, every file that did not pass in the two
  earlier runs, and a quarter of the rest; runs `mathrev1` and `mathrev2`,
  09:50–10:02 UTC): 155 pass, 14 compile_error, 10 fail. No file that passed
  before lost its pass; `function/S13_A11_T2` and `S13_A15_T4` now pass
  through main's changes. Cluster 2/7, as before. Main was not run again.
- Ordinary-pipeline output of nine Math programs, `Math.random` included, is
  byte-identical to main `1a4b9638f5` for `standalone` and `wasi`; `gc`
  refuses to compile on both sides (#8057).
- Scoped vitest: the eight files above, `math-library`, `math-inline`,
  `issue-1437` and six Prepared files that read a Math member pass.
  `issue-7564-prepared-math` pinned a call of a saved `Math.exp` as an abort
  and `Math.random()` as a refusal; those two rows are removed, since both
  now answer. `issue-7350-slice1-expando-escape` fails the same three tests
  on main `1a4b9638f5` and here.

### After the second review (2026-12-22)

The second review found one regression against main: a function with both
`Math.random()` and a direct call of a legacy member refused the whole
program, called or not. On main the refusal of `Math.random` had made that one
function the run-time abort and had hidden the legacy member's refusal, which
only the physical plan raises. The same happened beside a call of a saved
member and beside `Math.exp.call`. An aliased `Math`, a computed key and
`Math.pow.apply` were not affected: there the member's call goes through the
value and is a run-time abort site.

The fix is the plan's point "A refusal of the physical plan has an owner".
Measured on the branch
merged with main `f1df84e337`:

- The reviewer's 192 programs, against his outputs for main `1182c0c7e6`, and
  60 more (every legacy member, the new forms, generators, closures, inlined
  helpers, dead calls), against main `f1df84e337`: no function,
  closure or generator declaration that main runs correctly is lost. That did
  not hold for generator function expressions, one of which is among the 60:
  main ran them and this version refused the program or aborted the function
  around them (found by the third review). A function that holds a legacy
  member alone, which main refuses with its program, is now the run-time abort
  too.
- Not changed: a legacy member called in top-level code, or in an arrow, a
  method, an accessor or a block function outside any function, still refuses
  the program (no function owns it, as for every other refusal); main refuses
  those too.
- test262, Prepared path, `--target standalone`, the same 179 files (runs
  `mathrev3` and `mathrev4`, 12:04-12:12 UTC): 155 pass, 13 compile_error, 11
  fail, against 155 / 14 / 10 in `mathrev1` and `mathrev2`. No pass is lost.
  One transition: `function/S13_A18` compile_error -> fail, since the function
  that calls `Math.sin` now aborts when it is called.
- Ten of the eleven new test programs fail before the fix. The eleventh (an
  aliased `Math`, a computed key and `apply`) pins what already held.

### After the third review (2026-12-22)

The third review found that the ownership above did not hold for generator
function expressions. The body of `var g = function* () { yield Math.cos(1) +
Math.random(); }` is a function lifted out of the generator's closure, with no
declaration of its own. Its refusal went to the terminal unit: the program was
refused in top-level code, and the enclosing declaration got the abort body
inside one. Main runs these programs.

The fix is the plan's point "A lifted body's source function is its unit's
parent". It covers every site that lifts a body:

| site | recorded source function |
|---|---|
| closures: arrows, function expressions, object methods, accessors, function-local declarations with the dynamic contract (`lowerClosureExpressionWithSignature`) | the unit's own declaration (before this fix too) |
| typed nested declarations (`lowerNestedFunctionDeclaration`) | the unit's own declaration (before too) |
| the body of a generator expression, declaration or method (`lowerGeneratorClosureStart`) | the generator (before: the terminal unit) |
| a callable's trampoline, a class's included (`emitSourceCallableObject`) | the function that makes the value (before: the terminal unit) |
| the initializer's chunks, the realm's built-in caller, the shared ToPrimitive helpers | none: top-level code |

A default parameter is lowered in its function's entry, and an async body
refuses in its enclosing function; neither is lifted apart. The refusals raised
while the lowered values are legalized had the same wrong owner and ask the
same `sourceFunctionOf` now.

- Programs: 766, each against node, on main `e5731fa4c2` and on the branch
  merged with it: the 610 of the second and third reviews, the
  55 of the first review, the 68 written for the second fix and 33 new ones
  (generators and other bodies in every kind of maker). 549 agree on main; all
  549 agree here, and 660 in total.
- test262, Prepared path, `--target standalone`, the same 179 files (runs
  `mathrev7` and `mathrev8`, 16:17-16:23 UTC, on the same merge): 156 pass, 13
  compile_error, 10 fail, against 155 / 13 / 11 in `mathrev3` and `mathrev4`.
  No pass is lost; `function/S13.2.2_A8_T2` fail -> pass comes with the merge
  of main, since the fix alone on main `b7834ae670` (runs `mathrev5` and
  `mathrev6`) gives the same 179 verdicts as before.
- Of the 20 new tests, twelve fail before the fix (a generator expression made
  by ten kinds of code, a generator body refused in the legalization, the abort
  body's name). The other eight pin the bodies that already had an owner.
- Not changed: a class generator method outside any function, like every other
  body no function encloses, still refuses the program, on main too.

### After the fourth review (2026-12-22)

Merged with main `6e0105ee74`. One conflict, the comment above
`REALM_OBJECT_ALGORITHMS`: the derived list stays, with main's note that
`JSON.stringify` (#8363) has a rung of its own.

The review found that programs which only create a generator expression with
`Math.random()` in literal `eval` or `new Function` code crashed the compiler
here and ran on main. The cause is older than this issue: the rows of a
generator's frame were planned in the entry source, but the ABI requires them
in the source of the generator, and an eval source is one of its own
(`inventory-source-order-mismatch`). Every generator expression in such code
crashed on main; the refusal of `Math.random()` hid it for these programs.
Fixed at the frame's declarations (see the plan). The generators also run:
`next`, `throw`, `for`-`of`, two eval sources beside a generator of the
program. Three new tests.
