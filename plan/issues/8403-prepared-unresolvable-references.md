---
id: 8403
title: "Unresolvable identifier references resolve through the global object on the Prepared path"
status: done
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: global-environment
goal: ir-full-coverage
sprint: current
related: [8004, 7372, 7471, 7354]
assignee: "ttraenkler/claude-es5"
---

# Unresolvable identifier references on the Prepared path

ES5 residue cluster `C-unresolvable-refs` (9 files). Each file refuses at select
time on a reference to a name no scope binds:

| Refusal (`ir/from-ast: …`) | Files |
|---|---|
| `identifier "document" is not in scope` | `built-ins/Object/defineProperty/S15.2.3.6_A1` |
| `direct call to "undefined" has no exact AST-site plan` | `expressions/call/S11.2.3_A3_T4` |
| `delete of "x", which names no binding this lowering resolves` | `expressions/grouping/S11.1.6_A2_T2`, `_A3_T6` |
| `unknown class "x"` / `unknown class "undefined"` | `expressions/new/S11.2.2_A2`, `_A3_T4` |
| `assignment to undeclared identifier "__prop"` / `"p"` (a `for (p in o)` head) | `statements/function/S13.2_A4_T1`, `_T2`, `types/object/S8.6.1_A2` |

The semantics (§9.1.1.4 the global Environment Record, whose object record is
the global object): a read of an unresolvable reference throws a
`ReferenceError` (§6.2.5.5), a sloppy PutValue creates a property of the global
object (§6.2.5.6 step 3.b), `delete` of it is `true` (§13.5.1.2 step 3.a),
`typeof` is `"undefined"`, and calling or constructing `undefined` or any other
non-callable throws a `TypeError` (§13.3.6.2, §13.3.5.1.1). `document` is a
host's global that a standalone realm does not hold: absent, like
`structuredClone` (#8004).

## Implementation Plan

The identifier read classification (`src/ir/bindings/identifier-read.ts`,
`classifyIdentifierRead`) is the one authority for what a name resolves to; it
already answers `"unresolvable-read"` (a name nothing binds, #8004) and
`"global-object-property"` (a property of the global object asked for when the
read runs). The sites that still refuse ask it instead of re-deriving the
answer:

- **Module `src/ir/realm/builtin-global-binding.ts`** (`unboundGlobal`): a name
  only the lib declares and the realm does not hold is unbound, whatever the
  name: the #7978 clause, which admitted only provided globals the realm leaves
  out (`isUnheldGlobalName`), is generalised; `realmGlobalMayHold` already
  excludes every name the realm holds. `typeof document` folds to
  `"undefined"` and a read of it is the ReferenceError, as for `structuredClone`.
- **Module `src/ir/realm/script-var-properties.ts`**: a sloppy `for (p in o)`
  head is a write that creates the global property `p`, next to the `=`,
  pattern and for-of-head writes it already collects. The #7372 slice-3
  machinery (`readsScriptVarProperty`, `scriptPropertyMayBeAbsent`,
  `storeIdentifierWrite`'s `"script-property"` target, `forInHead`) then
  needs no change. A name an Annex B block function binds as a script `var`
  (`annexBWritesScriptBinding`) already has its binding, so no write creates
  it. A write of a name the lib declares (`name`, `status`) creates none
  either, as on main: for a source's own `let closed` the checker answers with
  the lib's declaration alone, so that declaration does not prove the name
  unbound. A block function's `var` is a property of the global
  object also in a script with a `with` statement.
- **Module `src/ir/bindings/destructuring-pattern-shape.ts`**:
  `isForInHeadName`, next to `isAssignedByPatternOrForOfHead`; the collection
  above and `collectMutatedLetNames` ask it (the latter's own for-in head walk
  goes).
- **Module `src/ir/functions/function-object-lowering.ts`**:
  `callsGlobalValue(read, resolver)` replaces the by-name
  `callsGlobalObjectProperty`: the same two kinds plus the global `undefined`,
  asked of the classified callee, under the same dispatcher gate (a program
  without a function value keeps the by-name call refusal, #8004).
- **Module `src/ir/from-ast.ts`**: `lowerCall` and `lowerNewExpression` each
  classify an identifier callee once. `lowerCall` asks `callsGlobalValue` of
  it (so `undefined()` is the dispatcher's call, whose IsCallable failure is
  the runtime's TypeError); a scope binding classifies as `"scope"`.
  `lowerNewExpression` gains the arm `lowerCall` has for a name nothing binds
  (its ReferenceError before the arguments, `lowerUnresolvableRead`), and
  constructs the global `undefined` through `lowerDynamicConstruct` on the
  lane where functions are objects. Every other global value reaches that arm
  through `bindingHoldsDynamic` already, so the `readsScriptVarProperty`
  clause goes.
- **Module `src/ir/objects/delete-lowering.ts`** (`lowerReferencelessDelete`):
  a name nothing binds (`"unresolvable-read"`) is the constant `true`
  (§13.5.1.2 step 3.a: an unresolvable reference deletes as `true`; the
  analysis that makes the read a ReferenceError proves no property exists, and
  the global object need not be held by the realm); a name code may create
  (`"global-object-property"`, #8004) takes the arm a property only a write
  creates already takes (`lowerCreatedGlobalDelete`: the global object's
  [[Delete]]). An eval's `var` has the same kind but never arrives here:
  `global-var-eval.ts` refuses the program.

Reused: `lowerUnresolvableRead`, `lowerDynamicConstruct`, `lowerBindingCall`,
`lowerCreatedGlobalDelete`, `annexBWritesScriptBinding`,
`makeIrAmbientBindingPredicate`, the script-property write path. No new module,
no runtime or backend change. Everything is gated by the lane the kinds exist on
(`createsFunctionObjects`, `createsFunctionValues`) or collected only by the
Prepared producer, so the ordinary pipeline's output is unchanged.

### Acceptance criteria

- Correctness: the 9 cluster files pass on the standalone IR path; no
  pass → not-pass among the neighbours (ES5 + ES2015 files of
  `language/expressions/{grouping,new,call}`, `language/types`, and a sample
  of 100 of `language/statements/function`); node agreement tests for a read,
  call, `new`, `delete`, sloppy and strict for-in-head write, and `typeof` of
  an unbound name, and for `undefined()` / `new undefined`.
- Code quality: no two predicates list the same identifier-read kinds; the
  callee of `lowerCall` and of `lowerNewExpression` is classified once each;
  the for-in head test has one definition; no
  function grows past its budget; gc output byte-identical
  (`scripts/equivalence-gate.mjs` on a shard).

### Baseline

Local standalone IR run (`TEST262_COMPILER_PATH=ir`, `TEST262_TARGET=standalone`,
quickjs evaluator) on main `14342e0bf5`, 2026-12-22: **0 of 9** cluster files
pass (all `compile_error`, the refusals above). Neighbours: 304 files, measured
on the same base before the change (see Results).

## Results

Scoped standalone IR runs (`TEST262_COMPILER_PATH=ir`, `TEST262_TARGET=standalone`,
quickjs evaluator, `COMPILER_POOL_SIZE=2`), test262 corpus b363f29d3c, result
files under `benchmarks/results/` of the lane's worktrees (not committed):

| Set | Before | After |
|---|---|---|
| Cluster `C-unresolvable-refs` (9 files, all ES5) | 0 pass, 9 `compile_error`: main 14342e0bf5, run `ures-base` (2026-12-22 01:39) | **9 pass**: 35d9c45f0f (branch merged with main c5609537b1), run `ures-r2-after` (2026-12-22 03:52) |
| Neighbours: the ES5 + ES2015 files of `language/expressions/{grouping,new,call}` and `language/types`, 100 of `language/statements/function` (304 files) | 223 pass: main 23f541439f, run `ures-nb-base2` (2026-12-22 02:30–02:57) | **231 pass**, no pass → not-pass: run `ures-r2-after` |

The eight neighbour gains are the seven cluster files the set contains plus
`statements/function/name.js` (`compile_timeout` → pass). Two other rows moved
under load (the box ran at load 20–30 during both runs), neither from a pass:
`expressions/call/tco-member-args.js` fail → `compile_timeout`,
`types/reference/put-value-prop-base-primitive-realm.js` `compile_timeout` → fail.

Unit tests, each file alone (`VITEST_MAX_FORKS=1`): `issue-8403-prepared-unresolvable-references` 6/6,
`issue-7471-prepared-delete` 39/39, `issue-7354-o5-for-in` 28/28,
`issue-7932-prepared-arraybuffer-dataview` 6/6.

After the merge of main cf1d8e8887 (branch b09bc8bc23), run `ures-m3` (three chunks,
`ures-m3-results-c{0..2}.jsonl`, 2026-12-22): cluster **9 of 9**; the same 304 neighbours
**237 pass**, no pass → not-pass against either run above. The six passes beyond 231 are
`arguments` files that came with main's #8269 (`expressions/call/S11.2.4_A1.{1,2}_T{1,2}`,
`statements/function/S13_A11_T2`, `S13_A15_T4`). No neighbour run of main cf1d8e8887 itself was made.

Unit tests at b09bc8bc23, same counts as above for the four files; `issue-8269-prepared-arguments-rebinding` passes.

JS-host lane output (measured before that merge, not repeated): eight programs, one per changed arm (`delete y`, a
`for (p in o)` head nothing binds, `new undefined`, `undefined()`,
`new missingCtor(1)`, `typeof document`, a function-level implicit global, a
control), compiled on the default target by main c5609537b1 and by the branch, as
JS and as TS: 16 of 16 rows byte-identical. `scripts/byte-diff-corpus.mts --corpus sample` (`STRIDE=200`, 320 compiles per tree: 26 examples on default and wasi, 268 test262 files on default), main c5609537b1 vs the branch: IDENTICAL, 255 identical binaries, 0 rows differ, 0 crash rows, 0 order-dependent rows.

Gates at b09bc8bc23 against origin/main cf1d8e8887: typecheck, LOC budget (net +26 LOC over
8 files, `src/ir/from-ast.ts` ±0), function budget, coercion sites, oracle ratchet, dead exports: all OK.

### Review with fresh context (2026-12-22, head ea7f272c55)

Two majors and four minors; each was reproduced first and all are fixed.

| Finding | Resolution |
|---|---|
| F1 regression: `{ function f() {} } var t = this; for (f in o) {}` made the compiler throw an invariant error; `=`, pattern and for-of writes did so on main too | a name a block function binds as a script `var` is no created property. This also corrects two wrong answers of main (`delete f` after `f = 1`; `f = 1` in a `with` body whose object has an `f`) |
| F1 sibling: in a script with a `with` statement, main read such a name through the global object only because the write "created" it | the block function's `var` is a global property there too |
| F2 `constructsGlobalValue` repeated `bindingHoldsDynamic` | removed: the one kind it added, the global `undefined`, is tested directly; `readsGlobalValue` is folded into its only user |
| F3 the delete arm cited an eval's `var`, which never reaches it | comments and plan corrected; the reachable case (a name code may create) has a test |
| F4 the for-in head test was inline, twice | `isForInHeadName` |
| F5 `lowerCall` classified its callee twice | once |
| F6 reads and writes of a lib-only name disagreed | writes were made to follow the reads; wrong, and taken back after the second review below |

Limits that remain, each refused or aborted by name as on main: a call of
`undefined` in a program that creates no function value, and `(undefined)()`; a
write or delete of a name an eval declares; a parenthesized for-in head; a write of
a name the provided globals or `Object.prototype` hold (`Math`, `print`,
`toString`) or only the lib declares (`name`, `status`).

Measured with those fixes (2026-12-22, local box):

- Cluster and neighbours at d0addb040f (merged with main f1df84e337), run `ures-m5`
  (`ures-m5-results-c{0..2}.jsonl`): cluster **9 of 9**, neighbours **237 of 304**; no file
  changed its status against run `ures-m3`. Run `ures-m4`, on main 1182c0c7e6 before that
  merge, gave the same statuses.
- 266 probe programs (the review's and this round's), main 1182c0c7e6 against aad0e1bde4
  (d0addb040f answers alike)
  through the Prepared entry, each compared with node: 65 → 174 agree, none that agreed on
  main is lost, no compiler throw is left, and the one wrong answer (`typeof Float16Array`,
  where node's realm holds the constructor) is main's too.
- JS-host lane: `scripts/byte-diff-corpus.mts --corpus sample` (`STRIDE=200`, 320 compiles
  per tree), main 1182c0c7e6 against aad0e1bde4: IDENTICAL, 0 rows differ.
- Unit tests at d0addb040f: `issue-8403` 12/12, `issue-7471-prepared-delete` 39/39,
  `issue-7354-o5-for-in` 28/28, `issue-7932-prepared-arraybuffer-dataview` 6/6. With the
  previous `script-var-properties.ts` the four Annex B rows and the lib-name row fail.
  26 neighbouring files at aad0e1bde4: 19 pass whole; the other seven fail the same rows on
  main 1182c0c7e6 (`issue-7354-g1-refusals-and-aborts` 1, `issue-7354-h2-script-binding-routes`
  36, `issue-7354-h2-written-function-declarations` 2, `issue-7363-prepared-eval-refusal` 1,
  `issue-7372-nested-script-var` 2, `issue-7372-undeclared-globals` 1,
  `issue-8004-prepared-unbound-globals` 1).

### Second review with fresh context (2026-12-22, head f9355fe2d3)

Three majors, one cause: the rule aad0e1bde4 added for F6, that a sloppy write creates a name only the lib declares.
`var name = "x"; function f() { name = "z"; } f();` silently kept `"x"` (eight programs main runs correctly), a script
`var name` beside the global object made the compiler throw, and `let closed`, `class Event`, `let event` and
`let parent` got wrong values where main refuses or aborts.

The rule is removed from both places that asked it, not guarded. A `resolvesToSourceBinding` guard answers the reported
programs, but a read decides the same fact in `unboundGlobal` from that walk **and** from every name the program
declares or stores (`declarations`, `stores`, evals included), which the collection of writes does not have: the fact
would be decided twice, by different evidence. The cost is that `name = 5` and `for (name in o)` with nothing declaring
`name` refuse again, as on main. No cluster file needs them.

This corrects two statements above and in the PR text: that no program main runs correctly was lost, and that no
compiler throw was left. The 266 probe programs had no such name written from a function.

Measured with that fix (2026-12-22, local box), at 8547f49a64 (merged with main 6609241946) unless a line says otherwise:

- Cluster and neighbours, run `ures-m7` (`ures-m7-results-c{0..2}.jsonl`): cluster **9 of 9**, neighbours **238 of 304**.
  Against run `ures-m5` no pass is lost; `statements/function/S13.2.2_A8_T2.js` fail → pass (it still failed at
  429b43ae5d, run `ures-m6`, so the gain came with the last merge of main) and `call/tco-call-args.js`
  `compile_error` → fail.
- Declaration sweep: 12 names lib.dom declares (`name`, `length`, `closed`, `origin`, `event`, `parent`, `status`, `top`,
  `self`, `Event`, `Node`, `Text`) × 33 declarations (none, `var`, `let`, `const`, function, class, enum-like, catch
  parameter, parameter, destructuring; top-level and nested) × 13 read and write forms × 3 positions, 15,444 programs
  compared with node; main is asked where the branch differs. At 27c67a5433 against main b8631823f1: 6,483 agree, 684 throw
  in node and are left out, the rest are refused or abort; **no wrong answer, no compiler throw, no program main runs
  correctly lost**. The fix source is unchanged since, but main's #8352 touched the same file, so at 8547f49a64 every
  seventh program and all 2,376 of the two shorthand forms (`({ name } = …)`, `{ name }`) ran again: same result.
  The same sweep of `name` and `closed` with the rule still in finds wrong answers and compiler throws within its first
  600 programs.
- In 506 of the 15,444 main refuses the program at an outer `typeof name`, which this branch answers, and the function
  body then aborts. Without that `typeof`, all 506 abort on main too.
- Write in one place, read from another function: 2,592 more programs over the same names at 8547f49a64. Every row that
  does not agree with node ends alike on main 6609241946: 370 agree, 182 are wrong and 15 make the compiler throw on
  both. **A defect of main this change leaves as found:** `var name = "x"; function f() { return name; } name = "y";`
  makes `f()` answer a wrong value, as does a `let`, or a write in a function that never runs. It needs its own issue.
- The 216 programs of the second review: 116 agree with node, 80 on main; none lost, no compiler throw. The ten wrong
  answers are main's too, of the kind just named.
- JS-host lane, `byte-diff-corpus.mts` (`STRIDE=200`, 320 compiles per tree) at 429b43ae5d against main 280badb5e3:
  0 rows differ. Not repeated after the last merge.
- Unit tests: `issue-8403` 27/27 (16 rows fail with the previous `script-var-properties.ts`),
  `issue-7471-prepared-delete` 39/39, `issue-7354-o5-for-in` 28/28, `issue-7932` 6/6, `issue-8352` 4/4. The 26
  neighbouring files of the first round at 429b43ae5d: the same seven fail, on the same rows.

### Merge with main's DOM-free library (2026-12-22, main be15fa7e0f)

Main's #8467 gives a standalone program a library without the DOM. The names of the second review (`name`, `closed`,
`event`, `parent`, `Event` and so on) are ordinary names there: `name = 5` with nothing declaring `name` creates a
property again, and the wrong value of `function f() { return name; } name = "y";` named above is gone on main too.
Seven tests that pinned the old refusals and aborts now pin what the programs answer; `class Event` written to and a
parameter written to `let parent = null` still refuse and abort, as on main.

Every program of the earlier reviews and the nine of the rewritten tests, 2,658 in all, against node and main
be15fa7e0f through the Prepared entry (6693664d2e, local box): 123 newly agree with node, none that agreed on main is
lost, no new wrong answer; 17 programs differ from node in the same way on both; three that main refuses now abort at
run time.
