---
id: 7644
title: "Runtime-eval push and pull use one program-wide namespace, so a second module's eval write is lost"
status: done
completed: 2026-11-28
sprint: Backlog
created: 2026-11-28
updated: 2026-11-28
priority: medium
horizon: m
feasibility: hard
reasoning_effort: high
task_type: bugfix
area: codegen
goal: runtime-eval
related: [7530, 7639, 7645, 7646, 7647, 7660]
loc-budget-allow:
  # 2026-11-28: +2, the import of the push/pull constants that replace its string literals (plan step 1) and the callback tag (step 6)
  - src/codegen/object-runtime.ts
  # 2026-11-28: +3, the `runtimeEvalSourceTags` field the plan's A1 condition stores on ctx, with its type import
  - src/codegen/context/types.ts
---

# #7644 — runtime-eval push and pull use one program-wide namespace

## Problem

Found in the review of [#7530](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7530-same-named-reassigned-functions-share-global) (RV-PR7569, row EV5). Two
modules of one `compileMulti` program each declare a top-level `function f`, and each rebinds its own `f` with a
direct `eval`. After #7530, each module has its own live global for `f`. But the functions that copy live
bindings to the eval provider and back ("push" and "pull") build one namespace for the whole program, keyed by bare
name. It reads `ctx.moduleGlobals.get(name)` and `ctx.liveFuncBindingGlobals`
(`src/codegen/expressions/runtime-eval-provider.ts` ~L353), so they carry only one module's `f`: dep's. The second
module's eval write never reaches its own global.

**This regresses against main for this shape.** Main answers right only by accident: before #7530 both modules shared
one `__mod_f`, so whichever eval ran last set the value both modules read. This is not a test262 shape: test262 runs
one source at a time, so no ES5 row is affected.

The fix needs a per-module eval scope (each module's direct eval sees that module's own bindings), which #7530 does
not build.

## Repro (EV5)

```ts
// entry.ts
import { run } from "./dep";
import { run2 } from "./c";
export function main() { return run() * 10 + run2(); }
// dep.ts
function f() { return 3; }
export function run() { eval("f = function(){return 4}"); return f(); }
// c.ts
function f() { return 1; }
export function run2() { eval("f = function(){return 2}"); return f(); }
```

Measured on 2026-11-28 with `compileMulti`, standalone, the QuickJS runtime-eval provider, IR on and off (probe
`.tmp/7530/ev-qjs.mts` in the #7530 worktree):

| | node | main ef07617385 | #7530 head 211278b392 |
| --- | --- | --- | --- |
| EV5 | 42 | 42 (by accident: one shared global) | 41 (c's eval write lost) |

## Known-wrong pin

Pin EV5 as a known-wrong row when this issue is taken: by structure, c's `__mod_f` global is absent from the
push and pull functions (`__runtime_eval_push_globals` / `__runtime_eval_pull_globals`), and with QuickJS
`main()` returns 41. Flip it to 42 with the fix.

## Acceptance criteria

- EV5 answers 42 on standalone with the IR path on and off, under QuickJS, pinned with a test that fails on #7530's
  head.
- #7530's EV1–EV4 rows still pass.
- Single-file output stays byte-identical; the ES5 test262 IR gate shows no pass → not-pass.

## Implementation Plan (revision 3, 2026-11-28, S7)

Branch `claude/7644-eval-push-pull-per-module`, stacked on #7572 (`claude/7632-singleton-support`, e7b1a08c98),
because this change edits the fill step #7572 rewrote. #7572 builds the push and pull bodies once per program,
after the multi-source settle point, with no source view applied. Enqueue only after #7572 lands.

Revision 1 (a72f904e15) was blocked by PRV-7644 with 10 findings, and revision 2 (e9e63bbfd6) with N1–N3 and one
minor point. The tables at the end say how each is settled.

### Measured repros

`compileMulti`, standalone, QuickJS provider, IR path on and off (identical in every row), on the stacked branch
5693efdcf0 (main 5e3c790785 plus #7572; EV5 is the same on main). node runs the sources as `.mjs`. Probe
`.tmp/7644/ev-qjs.mts`, rows `.tmp/7644/rows2.json`.

Every row except THROW1 uses the entry `import {run} from "./dep"; import {run2} from "./c"; export function
main(){return run()*10+run2()}` and dep `function f(){return 3} export function run(){ eval("f = function(){return
4}"); return f(); }`. The rows differ in c:

| row | c | node | today | after |
| --- | --- | --- | --- | --- |
| EV5 | `function f(){return 1} … run2(){ eval("f = function(){return 2}"); return f(); }` | 42 | 41 | 42 |
| READ2 | as EV5, eval `f = (function(o){ return function(){ return o()+1 } })(f)` | 42 | 41 | 42 |
| NEST | as EV5, plus `function g(){ eval("0"); return 0 }`, eval `g(); f = function(){return 2}` | 42 | 41 | 42 |
| NESTIND | as NEST, with `g` running `(0,eval)("0")` | 42 | 41 | 42 |
| NESTFN | as NEST, with `g` running `new Function("return 0")()` | 42 | 41 | 42 |
| INIT | c runs its eval at module top level: `function f(){return 1} eval("f = function(){return 2}"); export function run2(){ return f(); }` | 42 | 34 | 42 |
| THROWCB | c: `try { eval("f = function(){return 2}; t()") } catch {} return f()` with `t` throwing; dep's `run` then calls an eval-made `h` through `[0].map(h)`; entry runs c first | 42 | 41 | 42 |
| INDIRECT | `run2(){ return (0,eval)("typeof f") === "undefined" ? 1 : 9; }` | 41 | 49 | 41 |
| NEWFN | `run2(){ return new Function("return typeof f")() === "undefined" ? 1 : 9; }` | 41 | 49 | 41 |
| LATER | `run2(){ const h = eval("(function(){ return f() })"); return [0].map(h)[0]; }` | 41 | 44 | still wrong: a stated limit, pinned at the value measured when it is implemented |
| THROW1 (one module, #7646) | `try { eval("f = function(){return 2}; t()") } catch {} return f()` | 2 | 1 | 1, unchanged |

LATER stays wrong by design: outside any eval no arm is active, and the default arm is empty for a colliding name (see Stated limits). It no longer reads dep's `f` (corrected in Results: except through a nested AOT callback into a module that evals, #7646).

Out of scope:

- #7645: with one module, an eval write to a module `var` or `let` is lost, and `eval("f()")` throws. A
  same-name `let` in two modules (LEX2: node 42, today 31) is wrong for the same reason, so it goes there too.
  #7644 leaves the lexical-cell names exactly as they are (the minor review point).
- #7646 (THROW1): a throw through AOT code inside an eval skips the pull, also with one module.

### Cause

- The push and pull helpers (`__runtime_eval_push_globals` / `__runtime_eval_pull_globals`) mirror bindings onto the
  one shared global object, keyed by bare name, and their bodies are built once under one view.
- With two modules binding `f`, they carry one module's `__mod_f`, so c's eval publishes dep's `f` and pulls its
  write back into dep's global.
- The pair is called from direct eval sites, the global-scope entries (indirect eval, script eval, `new Function`),
  the callable trampolines (`runtime-eval-callable.ts`), and the interpreted-callback path in `object-runtime.ts`
  (~L6946-7022). The last two do not know the calling source.

### Design

The provider-active flag `__runtime_eval_provider_active` (`runtime-eval-boundary.ts`) becomes a tag. Today it is
0 or 1, and every reader only tests for non-zero (`runtime-eval-callable.ts` ~L154, ~L174, ~L433; the save/restore
in `object-runtime.ts`).

- **Tags.** 0 = inactive, 1 = shared view, 2 + i = tagged source i.
- **Decided once, early (review condition A1).** The emitters that consult the tags can run during declaration
  collection, before every module binding is registered (#7632's note, `runtime-eval-provider.ts` ~L607-611), when
  the binding table cannot yet say which names collide. So the tag set is computed once, from the AST, in
  `applyRuntimeEvalBoundaryPlan` (#7572's helper, which runs before declaration collection), and stored on ctx as
  `runtimeEvalSourceTags`: the tag of each tagged source, and the tagged sources that bind each colliding name.
  Every consumer reads only that record: the direct eval seeds, the global support functions, `object-runtime.ts`
  and the push/pull fill. None asks the binding table.
- **Which sources are tagged.** A source that contains a direct eval site (from `ctx.runtimeEvalBoundaryPlan.sites`,
  kind `"direct-eval"`, matched to the source through the plan's own id, `stableSourceId` in
  `src/ir/runtime-eval-boundary-plan.ts`, exported for this) **and** declares, at top level, a mirrored name that
  another source also declares. The mirrored per-source names are what the push publishes per source: top-level
  function declarations, plus top-level `var`s of a Script source (`globalObjectVarBindings`). They are read from
  the AST.
- **Which names have arms.** Only colliding mirrored names. Per name, the push and the pull branch on the tag:
  - one arm per tagged source that binds the name, built under `withSourceBindings(ctx, source, …)`;
  - **the default arm emits nothing** (finding 5, lead's call). Indirect eval and `new Function` run at global scope
    and see no module bindings, as the spec says. A non-colliding name keeps exactly today's single code path.
- **Program-level switch.** If no source is tagged (every single-source program), none of the changes below emit
  anything new, and the output is today's.

### Steps

All tag code lives in `src/codegen/runtime-eval-boundary.ts`, next to `ensureRuntimeEvalProviderActiveGlobal` and
the flag it owns (finding 7). It is 514 lines; this adds about 100, under the 1,500-line threshold.
`module-bindings/` only supplies `withSourceBindings`.

1. **Constants once.** `runtime-eval-boundary.ts` exports `RUNTIME_EVAL_PUSH_GLOBALS` / `RUNTIME_EVAL_PULL_GLOBALS`.
   Delete the copies at `runtime-eval-provider.ts:58-59` and `runtime-eval-callable.ts:61-62`, and the literals in
   `object-runtime.ts` (~L6946).
2. **Tag helpers** in `runtime-eval-boundary.ts`:
   - `planRuntimeEvalSourceTags(ctx, sourceFiles)`: builds `ctx.runtimeEvalSourceTags` (A1), called from
     `applyRuntimeEvalBoundaryPlan`;
   - `runtimeEvalSourceTag(ctx, source)`: 1, or 2 + i;
   - `runtimeEvalTagsInUse(ctx)`: is any source tagged;
   - `emitPerSourceArms(ctx, fctx, name, emitOne)`: the `if` chain on the tag, each arm under `withSourceBindings`,
     no default arm.
3. **Push body** (`emitRuntimeEvalGlobalBindingPushBody`). Extract the per-name load (~L349-416) into
   `emitMirroredBindingValue(ctx, fctx, name)`, with the wrap write-back. A colliding name goes through
   `emitPerSourceArms`; any other name calls it directly, as today.
4. **Pull body** (`emitRuntimeEvalGlobalBindingPullBody`). For a colliding name, each arm reads the global object's
   value, coerces it to **that arm's own target global's type** (`emitRuntimeEvalPullCoerceCall` per arm, finding
   9), and does the `global.set` there. The lexical-cell loop is not changed (see #7645).
5. **Direct eval sites**, only when `runtimeEvalTagsInUse(ctx)`:
   - **Tag before push** (finding 1). The site saves the current tag in a local, sets its own source's tag, then
     calls the push. Untagged sites in such a program set tag 1 the same way. With no tags in use, the order stays
     push then `i32.const 1`, byte-identical.
   - **Restore instead of reset** (finding 2). `emitRuntimeEvalResultUnwrap` restores the saved tag instead of
     writing 0, so a nested eval does not drop the outer site to the default arm. The unwrap's restore is shared
     by both kinds of caller: direct sites and the global-scope support functions below.
   - **Global-scope entries too** (N1). The support function `ensureRuntimeEvalGlobalCall`
     (`runtime-eval-provider.ts` ~L679-701, used by indirect eval, script eval and `new Function`) saves the current
     tag in a local, sets 1, and restores the saved tag through the same unwrap. NESTIND and NESTFN are pinned.
   - **Throw path** (finding 3, N3). The provider call at direct sites and in the global support functions is
     wrapped by a generalised **`buildRestoreOnUnwind(blockType, body, tagIdx, unwindExnLocal, restore)`** in
     `src/wasm/physical/exception-control.ts`, beside `buildStandardTryTable`. It catches the module's own exception
     tag (`ensureExnTag`; the provider preserves the caller's tag, `runtime-eval-callable.ts` ~L128), runs `restore`
     (here: the pull call, then restoring the saved tag) and rethrows. It is the house pattern, not a `catch_all`:
     `buildTargetTaggedTry` drops `catchAll`, and a rethrowing `catch_all` would need exnref, which
     `StandardEhHandler` does not model. `restoreThisOnUnwind` (`named-this-call.ts` ~L365) becomes a call to the same
     helper, so the pattern exists once. That fixes THROWCB, and THROW1's shape inside tagged programs; #7646 tracks
     THROW1 for single-source programs, whose bytes this change must not touch.
   - `emitRuntimeEvalProviderActive(ctx, fctx, tag)` takes a tag (a number) instead of a boolean. The global-scope
     entries keep tag 1.
6. **Interpreted-callback path** (`object-runtime.ts` ~L7011). When tags are in use, it keeps a non-zero active tag
   (`select(active, active, 1)`) instead of forcing 1, so a callback inside c's eval keeps c's arms.
7. **One declaration lookup** (finding 8, lead's call). Fold
   `sourceFunctionDeclarationForHandle(ctx, funcIdx) ?? ctx.funcMapOwnerDecl.get(name) ??
   ctx.topLevelFunctionDeclarations.get(name)`, now copied at `method-trampolines.ts` ~L1097, ~L1395 and ~L1438,
   into one helper, `topLevelFunctionDeclarationFor(ctx, name, funcIdx)`, beside `sourceFunctionDeclarationForHandle`
   (`program-abi-source-callable-planning.ts`). Use it at those three sites and in the push (~L359, which reads
   `topLevelFunctionDeclarations` alone today). The chain's order is unchanged, so its existing users keep their
   bytes.
8. **Trampolines unchanged.** They test for non-zero only.

### Stated limits (pinned)

- **LATER.** An interpreted function made by c's eval and called later by c's own AOT code, outside any eval, runs
  under tag 1. For a colliding name the default arm is empty, so it cannot see c's `f`. Fixing that needs per-module
  eval scope, not a mirror onto one global object.
- **Single-source programs** keep today's behaviour everywhere, including THROW1 (#7646) and the deviation that
  indirect eval and `new Function` see a module's own functions on the global object.

### Byte identity

- **When no source is tagged**, steps 2–6 emit nothing (the tag save/restore, the global-entry save/restore and
  the unwind wrap are all gated on `runtimeEvalTagsInUse`), and steps 1 and 7, and the `restoreThisOnUnwind` fold,
  move code without changing what is emitted. That covers every single-source program and every multi-source program without a colliding eval-mirrored
  name.
- **Step 7** keeps the existing chain's order. In the push it adds the first two lookups before
  `topLevelFunctionDeclarations`. In a single source those return the same declaration or none: the gate checks it,
  with a byte sample whose push reaches a top-level generator and an async function (finding 8).
- **Gate:**
  - the 389-file sample, the eval/Annex B sample (113) and the reassign sample (553), × gc/standalone × IR on/off;
  - the `mhash` clash-free graphs;
  - #7530's EV2 graph (no clash). EV1, EV3 and EV4 are **not** in the byte gate (N2): dep contains a direct eval and
    binds `f`, which another module also binds, so dep is tagged and their bytes change. They are gated on
    behaviour (their QuickJS rows in the #7530 test file);
  - the new generator/async sample.

  All must be identical to the base.

### Tests

New file `tests/issue-7644-eval-per-module-scope.test.ts`, standalone, IR path on and off:

- **Structural, every run:** in EV5, the push and the pull carry both modules' `__mod_f` behind tag arms, and
  untagged single-source output has no tag compare. In INIT (an eval in c's module-init code, which can compile
  before every binding is registered), c's direct site sets c's tag (A1).
- **Under QuickJS (skipped where it is not built), against node:** EV5, READ2, NEST, NESTIND, NESTFN, INIT, THROWCB,
  INDIRECT and NEWFN at node's answers; LATER pinned at its limit value; a control where only dep declares `f`.

### Acceptance

- The rows above give their "after" values.
- The #7530 (EV1–EV4 included), #7632 and #7470 test files still pass.
- The byte gate is identical, the equivalence gate passes, and lodash-es size and compile time are reported.
- **Code quality:**
  - the push/pull names are defined once;
  - the declaration chain is one helper with four callers;
  - restore-on-unwind is one helper (`buildRestoreOnUnwind`) shared with `restoreThisOnUnwind`;
  - the tag lives with its owner, `runtime-eval-boundary.ts`;
  - the arms reuse `withSourceBindings` without a copy, and non-colliding names keep one path;
  - no grant in `index.ts` or `declarations.ts`.

### PRV-7644 findings (revision 1, a72f904e15)

| # | finding | settled by |
| --- | --- | --- |
| 1 | the push runs before the tag is set | fixed: step 5, tag before push; READ2 pinned |
| 2 | a nested eval resets the tag to 0 | fixed: step 5, save and restore; NEST pinned |
| 3 | the throw path skips the pull and the reset | fixed: step 5, `try`/`catch_all` that pulls, restores and rethrows; THROWCB pinned; THROW1 filed as #7646 |
| 4 | a same-module late callback sees dep's `f` | stated limit, pinned (LATER); with fix 5 it no longer sees another module's `f` |
| 5 | the default arm pushes an arbitrary module's `f` | fixed (lead's call): the default arm emits nothing for colliding names; INDIRECT and NEWFN pinned |
| 6 | `identifierIndex(…).has("eval")` over-matches | fixed: direct sites from `runtimeEvalBoundaryPlan.sites` |
| 7 | the new module is misplaced | fixed (lead's call): the tag lives in `runtime-eval-boundary.ts` |
| 8 | the declaration lookup diverges from its three copies | fixed (lead's call): one helper, four callers; generator/async byte sample |
| 9 | the pull must coerce per arm | fixed: step 4 |
| 10 | acceptance misses rows | fixed: every row above, with node's answers |

### PRV-7644 delta review (revision 2, e9e63bbfd6)

| # | finding | settled by |
| --- | --- | --- |
| N1 | a nested global-scope entry still drops the outer tag | fixed: step 5, global support functions save and restore through the shared unwrap; NESTIND and NESTFN pinned (today 41, node 42) |
| N2 | EV1/EV3/EV4 are tagged, so not byte-identical | fixed: out of the byte gate, gated on behaviour; EV2 stays |
| N3 | the throw wrap does not fit the EH form | fixed: `buildRestoreOnUnwind` in `exception-control.ts`, catching the module's own tag, shared with `restoreThisOnUnwind`; gated on tags in use |
| minor | lexical cells reachable but untested | lexical names untouched; LEX1 (one module, 30 vs 40) and LEX2 (two modules, 31 vs 42) go to #7645 |

### PRV-7644 approval (revision 3, 18ff7608d4)

Approved with one condition, now in the plan:

| # | condition | settled by |
| --- | --- | --- |
| A1 | `runtimeEvalTagsInUse` must give the same answer at every emission site, also before all module bindings are registered | the tag set is computed once from the AST in `applyRuntimeEvalBoundaryPlan` (before declaration collection) and stored on ctx; every consumer reads only it; INIT pinned (today 34, node 42) |

## Results (2026-11-28)

Implemented on `agent-7644-impl`. The first round was stacked on 3711c8ff35, with #7572 merged in. The release-review
(RV) fix round was rebuilt on 544ce2184d, which is origin/main e22715417c with this branch merged in.

All plan steps landed except restore-on-unwind (step 5's throw path). The fix round removed it: it changed no
measurable row (deviation 3). Several rows do not reach node's value. They are pinned as stated limits, each with
its tracking issue:

- [#7646](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7646-eval-throw-through-aot-skips-pull): sync
  between the QuickJS realm and the shared mirror, on a throw and on a callback return.
- [#7647](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7647-eval-global-mirror-never-retracts-module-binding):
  the mirror never retracts a module binding.
- [#7660](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7660-eval-write-to-exported-function-lost): an eval
  write to an exported function is lost.
- [#7645](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7645-module-direct-eval-var-write-and-function-read): `var`/`let`
  writes, outside this issue's scope.

### Rows

All rows are `compileMulti`, standalone, QuickJS provider, IR path off and on; both give the same value in every row.
node 22 runs the same sources as `.mjs`. "before" is the plan's base (5693efdcf0/3711c8ff35, the same values); for
P1a/P1b it is the RV report's figure for head. "after" is this change.

| row | node | before | after | status |
| --- | --- | --- | --- | --- |
| EV5 | 42 | 41 | 42 | fixed |
| READ2 | 42 | 41 | 42 | fixed |
| NEST | 42 | 41 | 42 | fixed |
| NESTIND | 42 | 41 | 42 | fixed |
| NESTFN | 42 | 41 | 42 | fixed |
| INIT | 42 | 34 | 42 | fixed |
| CTRL (only dep declares `f`) | 41 | 41 | 41 | kept |
| P1c (CROSSAOT: c's eval calls dep's `run`, then rebinds `f`) | 42 | 42 | 42 | kept, control |
| INDIRECT | 41 | 49 | 49 | stated limit, #7647 |
| NEWFN | 41 | 49 | 49 | stated limit, #7647 |
| LATER | 41 | 44 | 41 | stated limit, #7647: matches node by accident |
| THROWCB | 42 | 41 | 41 | stated limit, #7646 (trigger 1) |
| STUCK | 45 | 41 | 41 | stated limit, #7646 (trigger 1) |
| P1a (NESTX: c's eval rebinds `f`, then calls dep's `run`) | 82 | 84 | 84 | stated limit, #7646 (trigger 2) |
| P1b (CROSSAOT2) | 42 | 44 | 44 | stated limit, #7646 (trigger 2) |
| EXPORTF | 42 | 31 | 31 | stated limit, #7660 |
| SINGLE_EXPORTF (one module) | 2 | 1 | 1 | stated limit, #7660 |
| THROW1 (one module) | 2 | 1 | 1 | unchanged, #7646 |
| THROWCB2 | 41 | throws | throws | unchanged: dep's callback runs `eval("f()")`, which throws (#7645) |
| LEX1 / LEX2 | 40 / 42 | 30 / 31 | 30 / 31 | unchanged, #7645 |

`tests/issue-7644-eval-per-module-scope.test.ts` pins the structure on every run:

- EV5's push and pull carry both `__mod_f` globals behind two tag arms.
- INIT's tags are found by the function that sets them, not by global order. `__module_init` (c's eval) and `run`
  (dep's) each set one source tag, the two differ, and each guards the pull into its own source's `__mod_f`.
- A single source has no tag compare and no saved-tag local.
- The RV ambient graphs A and B tag no source.

Under QuickJS, the same file pins every row in the table except THROW1, THROWCB2 and LEX: fixed rows at node's
value, each limit at its measured value with its cause. In the first round, run against the base `src`, 11 of its
16 tests failed: the four structural EV5/INIT pins, the six fixed rows, and LATER, which was 44.

### Deviations from the approved plan

1. **INDIRECT and NEWFN stay at 49** (node 41).
   - The push defines `f` on the shared global object as a non-configurable property, and nothing removes it.
     dep's earlier eval leaves dep's `f` there.
   - A tag-1 entry pushes nothing for a colliding name, as the plan says, but `typeof f` still reads that stale
     property. The plan expected an empty default arm to be enough.
   - Defining the name as `undefined` under tag 1 was considered and deliberately not done (lead's call). Filed as
     #7647.
2. **LATER answers 41, node's value, by accident.** `h` runs under tag 1 outside any eval, where nothing is pushed
   for `f`. It reads c's `f` only because c's own eval left that stale property behind. It is pinned as a limit, not
   presented as fixed (#7647).
   - **Correction:** the plan says the design "no longer reads dep's `f`". That holds except for a nested AOT
     callback into a module that evals: P1a/P1b, deviation 4.
3. **Restore-on-unwind is removed** (plan step 5, findings 3 and N3; RV point 4).
   - **What it did.** It wrapped each provider call at the direct sites and global entries (`buildRestoreOnUnwind`).
     The wrap fired: a trace showed `__runtime_direct_eval` throwing with the caller's tag.
   - **No row depends on it.** Every row gives the same value with and without it: THROWCB, STUCK, THROWCB2, a
     THROWTAG row and two STALE rows built to expose a stale tag.
   - **Nothing else restores the tag.** The trampolines and the interpreted-callback path only save and restore
     around their own calls. After such a throw the flag really does keep the eval site's tag.
   - **Why the stale tag is invisible:**
     - The same throw unwinds through QuickJS's frames. The eval's writes never leave the realm, so the pull has
       nothing to recover.
     - `qjsEvalDepth` is left above 0, so every later apply of an eval-made function skips its realm sync. STUCK
       therefore gives 41 either way.
     - A later callback under the stale tag pushes that source's own bindings before it pulls them back, so the
       source's own globals do not change.
   - **The decision.** By the rule against defensive code for a case no program can observe, the wrap is gone.
     `buildRestoreOnUnwind` would have had `restoreThisOnUnwind` as its only user, so that generalisation is
     reverted too: `named-this-call.ts`, `exception-control.ts` and `try-table.ts` match origin/main again.
   - **Where the restore moves.** #7646's acceptance now requires the tag restore together with the provider fix
     that makes the throw path observable.
4. **P1a stays at 84 and P1b at 44** (node 82 / 42). The RV fix was to push again after an inner exit restores a
   non-zero tag. It was implemented and changed no row, so it was removed again.
   - **Cause.** The QuickJS provider keeps its own realm copy of the globals. An eval entry copies shared → realm at
     its start and realm → shared at its end (`scripts/quickjs-eval-provider.mjs`, ~L3139/3222).
   - **What happens in P1a:**
     - c's eval writes `f` into the realm, then calls dep's `run`.
     - dep's nested eval copies dep's `f` into that same realm and writes 4.
     - When `run` returns into c's still-running evaluation, nothing refreshes the realm.
     - So c's exit writes dep's `f` into c's `__mod_f`.
   - **The re-push cannot help.** It updates only the shared object, not the realm.
   - **Probe X4.** c `return eval("f = function () { return 2; }; r(); f()")` gives 44 (node 42): inside c's
     evaluation, `f()` already answers dep's 4.
   - Tracked in #7646 as trigger 2.
5. **EXPORTF and SINGLE_EXPORTF**: an eval write to an `export function f` is lost, with one module too. This predates
   #7644 and is filed as #7660.
6. **Smaller structural choices:**
   - `stableSourceId` stays private. `runtime-eval-boundary-plan.ts` exports `directEvalSourceFiles(plan, sources)`
     instead, and `planRuntimeEvalSourceTags(sources, evalSources)` is pure; `applyRuntimeEvalBoundaryPlan` stores its
     record on ctx. Exporting `stableSourceId` to `runtime-eval-boundary.ts` added two codegen→ir import edges and
     failed `check:import-cycles`.
   - `emitPerSourceArms` emits a non-colliding name once itself, so the push and the pull do not each repeat that
     branch.
   - The arms are a flat run of `if (tag == T)` blocks, not an `else` chain. The tags are exclusive, so the meaning
     is the same.
   - **Function names in the scan.** The scan skips exactly what registration skips. `lastFunctionImplementations`
     and `registersTopLevelFunction` moved from `declarations.ts` into `ast-modifiers.ts`; `declarations.ts` uses
     them at both of its sites and shrinks.
   - **Ambient names (RV point 2).** `isAmbientDeclaration` (the shared one in `src/shared/ambient-declarations.ts`)
     means a `declare` declaration, anything inside one, or anything in a `.d.ts`. The delta review (D1) found that
     this PR had added a second copy in `ast-modifiers.ts`, and that `property-access.ts` held a third
     (`isAmbientDeclarationContext`); both are gone and every caller imports the shared one. `registersTopLevelFunction` and `recordScriptVarBindingNames`
     share it, so a `declare var` no longer counts as a script `var` binding. That also removes ambient names from
     `ctx.globalObjectVarBindings`. The byte gate below includes three single files with `declare var` or
     `declare namespace`, and RV's graphs A and B. All are identical to origin/main.
   - **One writer for the active flag (RV nit).** Every write to it goes through `runtimeEvalActiveWrite`, by way
     of `runtimeEvalTagSet`, `runtimeEvalTagRestore` and `runtimeEvalCallbackTagSet`. The interpreted-callback path
     in `object-runtime.ts` uses the last of these.

### gc bytes

The tags apply on every target, by the lead's call: there is no no-host gate. So a tagged program's gc bytes change
too. Of the rows above, these change gc bytes against origin/main (gc, IR off, sha1):

- EV5, READ2, NEST, NESTIND, NESTFN, INIT;
- INDIRECT, NEWFN, LATER;
- THROWCB, STUCK, THROWCB2;
- P1a, P1b, P1c;
- EXPORTF;
- the one-sided class (delta review D2): only one source evals, another declares the same name without eval. ONESIDED
  (dep evals, c does not; node 41, head 41) and ONESIDED_REV (c evals, dep does not; node 32, head 32) both change
  against main c67cb1edd1, because the evaluating source is tagged.

These do not change: THROW1, SINGLE_EXPORTF, LEX1 and LEX2 (one source each), and CTRL. CTRL is unchanged only because
c declares no `f`, so nothing collides and no source is tagged.

### Byte gate

Every row is identical to the base: sha1 per row; compile-error rows compared by message.

- **Round 2, against origin/main e22715417c** (`git archive`, `src` as the root): single files, each × gc/standalone
  × IR off/on, 4,252 rows, 0 differences (372 rows are compile errors in both):
  - the 389-file sample;
  - the eval sample (113 files);
  - the reassign sample (553 files);
  - the generator/async sample: 5 files with a direct eval, whose push reaches a top-level `function*`, an `async
    function` and an `async function*`;
  - 3 ambient files: `declare var` alone, with an eval, and with `declare namespace` plus an eval rebinding `f`.
- **Multi-file graphs, against origin/main**, × gc/standalone × IR off/on, 40 rows, 0 differences:
  - the clash-free `mhash` graphs: add, live, three, cls, dflt;
  - #7530's EV2;
  - a clash with no direct eval (the #7470/#7530 shape);
  - a direct eval with no clash;
  - RV's ambient graphs A (`declare var g` in both sources) and B (`globals.d.ts`).
- **Round 1, against 3711c8ff35:** 4,240 single-file rows and 32 graph rows, 0 differences.

### Tests and gates

- **Named suites with QuickJS** (none skipped): 11 files, 271 tests, all pass. They cover `tests/issue-7530-*` (EV1–EV4 included),
  `issue-7632-*`, `issue-7470-*`, `issue-4133-*` (2 files), `issue-2930`, `issue-2931`, `issue-4182-*`,
  `issue-6880-*` (2 files) and `issue-7644-*`.
- **Equivalence gate** (`node scripts/equivalence-gate.mjs`): exit 0. 4,856 tests pass and 20 fail. All 20 failures are among the 22 known failures in the baseline, so there is no new regression, and 2 baseline failures now pass.
- **Ratchet gates.** Each of these exits 0, run unpiped:
  - `check-loc-budget` and `check-func-budget`, against the merge base and against
    `LOC_GATE_BASE=$(git rev-parse origin/main)`. Two grants are in this file's frontmatter: `object-runtime.ts`
    +2 and `context/types.ts` +3. There is none in `index.ts` or `declarations.ts`.
  - `check-coercion-sites`, `check:oracle-ratchet`, `check:dead-exports`, `check:import-cycles` and
    `check:flat-dir-budget`.
  - `check-compiler-boundaries --mode inventory`, against `HEAD^1` and against `origin/main`. No new src file.
  - `lint`, `typecheck` and prettier.

### lodash-es `compileProject` (median of 3, round 1, against 3711c8ff35)

| target | bytes before | bytes after | ms before | ms after |
| --- | --- | --- | --- | --- |
| gc | 6,359,057 | 6,359,057 | 28,037 | 27,324 |
| standalone | 6,232,698 | 6,232,698 | 26,976 | 27,030 |

Bytes are identical. The time differences are within run-to-run noise: the gc runs before the change already spanned
27.2–32.8 s.
