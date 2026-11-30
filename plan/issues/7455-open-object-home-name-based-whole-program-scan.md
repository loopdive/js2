---
id: 7455
title: "Ordinary pipeline: `everyUseIsServed` is a third name-based whole-program scan of script-binding writes"
status: in-progress
created: 2026-11-23
updated: 2026-11-26
priority: medium
horizon: s
goal: core-semantics
sprint: Backlog
related: [7354]
---

# #7455 — Ordinary pipeline: `everyUseIsServed` is a third name-based whole-program scan of script-binding writes

## Problem

`everyUseIsServed` in `src/ir/dynamic-home-open-object.ts` (about lines 85-115) decides whether an open-object home is safe with `bindingIsUniqueAndNeverWritten` + `sourceWritesMemberNamed` + a reflective-route scan. Slice H2 of #7354 deleted the same kind of scan on the Prepared path, where every other route refuses at its own site. On the ordinary pipeline that argument does not hold (`eval`, `with` and the global object are live), so it was not folded. It also asks a second question: whether `Object.prototype` stays the realm's own.

## Acceptance criteria

- The two questions are separate predicates.
- The binding-write question uses the one per-file spelling index (`src/shared/name-spellings.ts`) plus the shared
  route predicates. Plan rev 3 replaced "the one writes query": the selector holds no checker.
- The "one binding site, no write" test exists once (`nameIsBoundOnceAndNeverWritten` in
  `src/shared/binding-writes.ts`). It is shared by the open-object home, `bindingIsUniqueAndNeverWritten` and its
  codegen callers, and `always-undefined-binding`.
- Ordinary-pipeline output is byte-identical on the equivalence corpus, or every difference is a fix.

## Implementation Plan (covers #7455 and #7457; rev 2, 2026-11-26, main 41f0654e8c)

Revision 2 answers plan review PRV-7455 on b62216ed (blockers 1–3, findings 4–7). The re-review on
0dffe9f0 approved it, with one non-blocking note, which is folded in below.

One idea: **one binding-write index per source file**, built in one walk and
keyed by checker identity. The three scans that answer "is this binding
written" today each walk the whole file on their own:

| scan | file | keyed by | walks |
|---|---|---|---|
| `identifierWrites` (behind `preparedBindingRewritten`, `scriptVarWrites`) | `src/ir/module-binding-script-var.ts` | checker symbol | the whole file, once per queried name |
| `reassigned` (`scanWrites`, `scanAssignmentTargetWrites`, `scanBindingNameWrites`) | `src/ir/imported-functions.ts` ~L360–455 | de-aliased symbol | every program file, once per resolver |
| `bindingIsUniqueAndNeverWritten` | `src/shared/binding-writes.ts` L517 | name text | the whole file, once per carrier declaration |

The first two enumerate write forms separately:
- `identifierWritesOf`, the shared enumerator in `binding-writes.ts`;
- a private re-implementation in `imported-functions.ts`.

After #7354 H2 the Prepared path's soundness depends on the two agreeing (#7457).

### Target structure

- **New module `src/shared/binding-write-index.ts`, with one exported query:**
  `bindingWrites(checker, files, symbol): readonly IdentifierWrite[]`.
  - It returns the identifier writes in `files` whose target resolves to `symbol`.
  - Each file's index is built once and cached per `(checker, file)` in a `WeakMap`.
  - The build is one `ts.forEachChild` walk calling `identifierWritesOf(node)`, the one write-form enumerator.
  - A target resolves through `getSymbolAtLocation`, or through `getShorthandAssignmentValueSymbol` for a
    shorthand. That symbol is then de-aliased by the one `deAliasedSymbol(checker, symbol)` helper, which moves
    here from `imported-functions.ts`.
  - A target whose resolution throws or yields no symbol is skipped, as the planner's `try`/`catch` does today
    (finding 5). The `try`/`catch` stays in the index.
  - No other field. Callers that care about `with` or `eval` already ask `hasDynamicScope` /
    `sourceRunsDynamicCode` (finding 6).
- **Which files a query covers (finding 7), one rule stated at the query:** the caller passes them.
  - The planner passes its `sourceFiles`, as today.
  - Script-var callers pass the declaring file in PR 1. That is today's scope, so PR 1 stays byte-identical.
  - PR 3 widens the script-var callers to every script of the program, because scripts share the global
    object (§9.1.1.4). A write in another script then refuses. Each changed admission is listed as a fix.
  - The binding-site count of the binding predicate (below) covers the **same files** as the write query.
    A `function o(){}` in another script merges into the same symbol and overwrites `o` when that script
    is instantiated. That is a binding site, not a write, so a file-local count would miss it (PRV-7455
    re-review).
- **De-aliasing is a no-op for a script binding (finding 5).** A `var` or function declaration's symbol has no
  `SymbolFlags.Alias`, so `deAliasedSymbol` returns it unchanged. Only import bindings are aliases. The PR 1
  byte check confirms it.
- **`module-binding-script-var.ts`.**
  - `identifierWrites` becomes `bindingWrites(checker, [file], symbol)`.
  - `scriptVarWrites` and `preparedBindingRewritten` keep their signatures and semantics.
  - `identifierWritesCache` and its walk go.
- **`imported-functions.ts` (#7457).**
  - `reassigned` becomes: `bindingWrites(checker, sourceFiles, target)` has a write other than the function's
    own declaration.
  - `scanWrites`, `scanAssignmentTargetWrites`, `scanBindingNameWrites` and the local `deAlias` are deleted:
    about 100 lines, one duplicate enumerator.
- **`dynamic-home-open-object.ts` (#7455).** `everyUseIsServed` splits into two named predicates:
  1. **Binding question**, `scriptVarHoldsItsInitializer(checker, decl)` in `module-binding-script-var.ts`,
     next to `scriptVarWrites`. On the ordinary pipeline, true when **all** of:
     - **One binding site for the name in the file (blockers 1–3).** Counted by name through the file's
       existing spelling index (`spellingsOf`, the same module) and `isBindingSiteName`. The count is not
       `symbol.declarations`: a `.js` expando (`o.p = 1`) adds a declaration there (blocker 3).

       A name count is what refuses the routes the checker does not bind to the script var. Each adds a
       second binding site of the name:
       - a parameter initializer writing a body `var` of the same name (blocker 1, §10.2.11);
       - an Annex B block function (blocker 2, §B.3.3);
       - a catch parameter re-declared by `var` (§B.3.5).

       Today's name-based scan refuses them for the same reason.
     - **No write except the declaration's own initializer:** `bindingWrites`, by checker identity. Once the
       single-binding-site rule holds, every resolved write of the name is a write of this symbol, so this
       matches today's name-based write test. A write the checker cannot bind sits inside `with`, which the
       next condition refuses.
     - **No `with` and no dynamic code:** `sourceRunsDynamicCode`, which keeps today's refusal of every `eval`
       spelling. An indirect `(0, eval)("o = 1")` writes a script `var`.
     - **The global object does not escape:** `sourceMayWriteGlobalObject`.
     - **No member of the name is written:** `sourceWritesMemberNamed` (`this.o = v` writes the script `var`).
  2. **Realm question**, `objectPrototypeStaysRealms(file)`, defined as
     `!sourceMayPatchPrototype(file, "Object") && !sourceNamesReflectiveRoute(file)`. It lives in
     `intrinsic-prototype-writes.ts`, next to its two parts.

  `everyUseIsServed` becomes the conjunction of 1, 2 and the existing served-uses scan.
  `bindingIsUniqueAndNeverWritten` keeps its codegen callers (6 legacy sites). Folding them is a separate
  issue. Its IR caller goes.
- **Checker access.** `src/ir` callers already hold a checker. The oracle ratchet covers `src/codegen` only,
  which this change does not touch.

### Order: three PRs, each byte-checked

1. **Index plus the `module-binding-script-var.ts` switch, with today's scope.**
   - Expected: byte-identical everywhere.
2. **#7457, the planner fold.**
   - **Before** the old scanner is deleted, a throwaway differential computes the old `reassigned` set and the
     index-derived set over the equivalence corpus and the shared sample. It lists every symbol where they
     differ.
   - Its output is recorded in the PR body, with each difference classified (finding 4). A difference expected
     by reading, a top-level `var f = 1` merging with `function f(){}`, turned out not to be one: the checker
     gives the declarator its own symbol, so neither side sees the write (#7480).
   - A write the planner missed is a fix: a cached funcref for a rewritten binding is wrong. Anything else
     stops the slice.
   - What gets committed is per-form behaviour tests, not a self-comparison: destructuring default,
     `for (f in o)` head, shorthand target, aliased import. The var merge is #7480.
3. **#7455, the predicate split plus the scope widening.**
   - The admission set is **measured** before and after: the carriers `isReference` admits over the
     equivalence corpus, the playground examples and the shared sample. The plan makes no prediction of its
     direction (blocker 3).
   - Each changed admission is listed in the PR body and classified as a fix (refusal of a real write route)
     or a regression (must be zero).
   - Committed kill tests, one program per route, each refused: a parameter initializer, an Annex B block
     function, a catch-param `var`, `with`, direct `eval`, indirect `eval`, `this.o = v`, a write in another
     script, and a `function o(){}` in another script.

### Acceptance criteria

1. **Correctness.**
   - The PR 2 per-form tests and the PR 3 route kill tests are committed.
   - The PR 2 differential and the PR 3 admission diff are in their PR bodies, each difference classified.
2. **Byte identity.**
   - Prepared path: identical output sha1 before and after each slice on two inputs:
     - the shared 411-row Prepared sample, `plan/samples/7354-o411.txt` with its tally script (branch
       `claude/7354-o411-sample` 155b06691f; no second sample);
     - the full-prelude program. On main 41f0654e8c it gives source sha1 c70fb78b → output 8708895d with
       `FN_STANDIN_C1=1`, and 6ea9a0d0 → 932570e5 without.
   - Ordinary pipeline: the `tests/equivalence/` corpus and the playground examples emit identical bytes in
     PR 1. In PRs 2 and 3, only listed and classified differences.
3. **Compile time.**
   - Full prelude: median of 5 runs not slower than main's (3.6–4.2 s on a 4-core box; both measured on the
     same box, same session).
   - Counted with a temporary probe: the binding-write walk runs once per source file per compile, instead
     of once per queried name.
4. **Code quality.**
   - One write-form enumerator (`identifierWritesOf`).
   - One de-alias helper.
   - One write query, `bindingWrites`.
   - The two #7455 questions are separate named predicates.
   - Net LOC negative.
   - No new module-level mutable state besides the index's `WeakMap` cache.
5. **Gates.** loc, func, coercion, oracle, dead-exports, import-cycles, and the compiler-boundaries inventory.
   The new module is classified like `binding-writes.ts`, its enumerator, and its three callers:
   `mixed-needs-split`, destination `ir-core`. It reads TypeScript checker symbols, so it cannot be a
   clean layer of its own. Also run loc and func with `LOC_GATE_BASE=$(git rev-parse origin/main)`.

## PR 1 measured (2026-11-26, branch `claude/7455-binding-write-index`, base main 41f0654e8c)

- **Byte identity.** Base vs new, every row identical:
  - the shared 411-row sample through the Prepared front door and the ordinary pipeline (standalone);
  - the playground examples (gc and standalone);
  - 848 rows in all (445 compiled, 403 refused with an identical error).
- **Full prelude** (`FN_STANDIN_C1=1`): output sha1 8708895d in all 10 runs. Base and new ran in parallel on
  the same box, 5 runs each.

  | tree | runs (ms) | median |
  |---|---|---|
  | base | 3327, 4078, 3305, 3116, 3274 | 3.31 s |
  | new | 2942, 3111, 3128, 3910, 3606 | 3.13 s |

- **Tests.** 18 related test files (416 tests): 0 new failures against base. The new test
  `tests/issue-7455-binding-write-index.test.ts` passes 5/5.
- **For PR 2 (#7457).** In a `.js` file, `function f() {} var f = 6;` gives the `var` declarator's name a
  different checker symbol than the function's. So the index files that write under the declarator's symbol,
  not under the function's. The differential must show what the planner's `reassigned` and the index each
  say there before the fold.

## PR 2 measured (2026-11-26, branch `claude/7457-planner-write-index`)

- The differential found 0 disagreements in 24,949 checks over 1,160 function declarations.
- Output stays byte-identical to PR 1: the 7,182 equivalence compiles and the 848 o411 and playground rows.
- The var-merge case is #7480; see #7457's issue file.

## Plan rev 3 (2026-11-26): PR 3 scope and a checker-free binding predicate

Two findings while starting PR 3 change the approved plan. The lead approved both changes.

1. **The selector is checker-free.** `everyUseIsServed` runs inside `src/ir/select.ts`, which by design holds no
   checker. Checker answers arrive as `IrSelectionOptions`, as `resolveHostGlobal` does. `DynamicHomeQuery` has
   no checker. The module-binding resolver's `mutable` is syntactic (not `const`), so it does not answer "written".
   The rev 2 predicate `scriptVarHoldsItsInitializer(checker, decl)` cannot be called from there.

   **Change.** The binding predicate is name-based, with no checker:
   `scriptVarHoldsItsInitializer(declaration)` in `module-binding-script-var.ts`. Its argument is the rev 2
   one-binding-site rule itself. With exactly one binding site of the name in the file, every identifier spelled
   with the name either is that binding or sits inside a `with`, and `with` is refused. So the name-based write
   test is exact. It is:
   - one walk shared per file: the module's existing spelling index (`spellingsOf`);
   - `isBindingSiteName` counts binding sites, which must total 1;
   - `occurrenceIsWriteTarget` finds writes; any write refuses;
   - member names are skipped (`o.p`, `{ p: v }`, `N.p`);
   - the routes are refused through the existing shared predicates: `sourceMayWriteBindingUnseen` (dynamic
     code, `with` and other reflective routes, a member write of the name) and `sourceMayWriteGlobalObject`.

   The realm predicate is unchanged: `objectPrototypeStaysRealms(file)` in `intrinsic-prototype-writes.ts`.

   **Changed criterion.** "The binding-write question uses the one writes query" becomes: it uses the per-file
   spelling index plus the shared route predicates. The IR use of `bindingIsUniqueAndNeverWritten` goes, and with
   it its whole-file walk per carrier declaration. The selector stays checker-free. `bindingIsUniqueAndNeverWritten`
   keeps its 6 legacy codegen callers.

2. **The scope widening is postponed (PR 4, later).** It has zero Prepared yield, since the Prepared path
   compiles one script. Only `compileMulti` / `compileProject` programs with several scripts need it, so
   building it now would be speculative.

   When it comes, the lead prefers threading the program's script files explicitly through the callers (option
   a) over a registry keyed by checker, which is hidden global state. Its kill tests are PRV-7455's two cases: a
   write in another script, and a `function o(){}` in another script.

   PR 3 is therefore the predicate split only, with:
   - the measured admission diff;
   - the route kill tests;
   - the Prepared census yield.

## PR 3 measured (2026-11-26, branch `claude/7455-open-object-predicates`; completes #7455)

- **Admission diff.** A temporary probe compared the pre-fold formula with the new predicates for every
  open-object carrier the selector saw. Over the shared 411-row sample, the playground and the equivalence
  corpus, 1 carrier changed:
  - `var obj = {}` in `test/built-ins/Object/defineProperties/15.2.3.7-5-b-84.js` went from admitted to
    refused;
  - the cause is the global object escaping as a value (`prop: this`), which allows an unspelled write of
    `obj`;
  - it is a conservative fix: the old test missed this route;
  - that file's output is unchanged in both pipelines.
- **Byte identity vs PR 2.**
  - Equivalence corpus: all 7,182 distinct compiles are identical. An apparent 2-key difference was an
    artifact of compiling the same key twice with different options. Base, PR 1, PR 2 and PR 3 all give the
    same pair.
  - Shared sample, Prepared path: all 411 rows are identical (no Prepared yield change).
  - Shared sample, ordinary pipeline: 8 rows change, every one in a file with `with` or direct `eval`. These
    are #7507's intended fix.
- **The fold.** The test "one binding site and no write" now exists once:
  - `nameIsBoundOnceAndNeverWritten` in `src/shared/binding-writes.ts`, over the per-file spelling index in
    `src/shared/name-spellings.ts`;
  - it is shared by `scriptVarHoldsItsInitializer`, `bindingIsUniqueAndNeverWritten` (its 6 codegen callers
    keep its answers) and `always-undefined-binding` (`bindingSitesOf`).
- **Scope widening.** Moved to #7538.

## Suspended Work (2026-11-30, budget stop; lead: no new scope)

- **Branch:** `claude/7455-open-object-predicates`, holding PR 3 of the series. It is pushed, but no PR is open.
  It is stacked on #7457 and has `origin/claude/7457-planner-write-index` @ 1a7c8b76 merged in.
- **State:** the code is complete (see "PR 3 measured" above). On the merged tree:
  - typecheck passes;
  - the three issue test files pass 41/41;
  - all gates pass, including both boundaries inventory runs and loc / func against main 2ddf6539.
- **Not finished:** the related-test comparison, PR 2 vs PR 3, over 310 test files. It was stopped at the budget
  stop.
- **Next steps:**
  1. Merge main once #7429 and #7457 have landed.
  2. Run the related-test comparison.
  3. Open the PR with `hold`.
  4. Set this issue to `done` in that PR. #7507 (fixed here) and #7538 (follow-up) are in the same branch.
