---
id: 7687
title: "Prepared IR path: a local's storage is the join of all its stores"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-02
updated: 2026-12-25
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir, compiler
goal: ir-full-coverage
depends_on: []
related: [7684, 7354, 7686, 7690]
assignee: ttraenkler/L7687
---

# #7687 — a local's storage is the join of all its stores

## Problem

On the Prepared whole-program path a function-level local gets its IR type from the value it is created with. A
later store of a dynamic value (a member read, a call through a dynamic receiver) then refuses, although nothing
in the source is unsupported: `var ch = 0; ch = state.current();`.

This is the largest wall class in acorn 8.16.0 (script form). Census, lead's instrumented run on origin/main
`e773924b8e` + #7686, 2026-12-02 (acorn line = start of the owning function in `dist/acorn.mjs`):

| Wall                                                                    | Count | acorn lines                              |
| ----------------------------------------------------------------------- | ----- | ---------------------------------------- |
| `assignment to "x" (f64) got dynamic`                                   | 9     | 4446 4505 4944 4960 5302 5317 5704 4338 2690 |
| `assignment to "x" (i32) got dynamic`                                   | 2     | 4281 3546                                |
| `a dynamic value flows into number` (the same stores, seen by the flow rule) | 11 | 4449 … 5321, 4343/4345, 2700-2702        |
| `a dynamic value flows into boolean` (3 stores, 1 contextual return)    | 4     | 4302 3557 1143 268                       |
| local created with `void 0`, stored a number or an object later         | 2     | 5844 (`val`) 3612 (`elt`)                |
| `assignment to "other" (dynamic) got externref`                         | 1     | 2611                                     |

Measured here on origin/main `d93a7ae7`, 2026-12-02, one minimal program per wall through
`src/test262/test262-prepared-entry.ts` (`.tmp/walls*.js`, shapes copied from the acorn lines above): 12 programs,
12 refuse (11 as an abort body of the function, 1 at compile).

A prototype of the plan below (later stores join into the provenance's `localNeedsDynamicCarrier`, plus
`undefined`/`null` initialisers in the rewritten-local rule) compiles 10 of the 12 with no abort body. The two left
are other mechanisms (see "Split").

The prototype also showed the one design point that needs care. Answering a store that reads another local with the
provenance's "a question met again counts as dynamic" rule widens every copy cycle: `var t = a + b; a = b; b = t;`
(all numbers) moved from 5 814 to 23 285 bytes, three typed locals on the carrier for no reason. The answer for
locals must be the least fixpoint.

## Implementation Plan

**Module.** `src/ir/source-dynamic-provenance.ts`, the one place that says where the checker's type of an expression
is not its IR type on the native dynamic lane. It already owns the two halves this issue joins:

- `storesCarry` — the join over all stores of a script `var` (`scriptVarWrites`, which works for any `var`/`let`
  with an identifier name: it is `bindingWrites` of the name's symbol);
- `localNeedsDynamicCarrier` — the resolver hook from-ast's `lowerVarDecl` reads as `widenDynamic`
  (`src/ir/from-ast.ts` ~4519), today `rewrittenStringLocal || isHoistedVar`.

No change in `from-ast.ts`, `source-dynamic-contracts.ts` or any backend: from-ast already widens, boxes the
initialiser and accepts the stores when the hook says so, and the flow rule's `landsInCarrier` already asks
`carries(parent.left)`.

**Change.**

1. `localNeedsDynamicCarrier(d)` also answers true when a store after the declaration may be the dynamic value
   (a `value` write that `carries`; an `element`, `property`, `key`, `rest` or `unknown` write is fail-closed dynamic
   as in `storesCarry`; a `numeric` write is a number). One predicate over a write, shared by the script-var join
   and the local join, not two copies of the `write.kind` test.
2. Cycles among locals are answered by the least fixpoint: locals whose stores only pass typed values among
   themselves stay typed; one dynamic source anywhere in the cycle widens all of it. This replaces the `self`
   parameter (today's special case for `x = x + 1`) by the general form: the set of locals assumed typed while they
   are being answered. An answer computed under an assumption is not kept in a memo another question can read
   (function results, script-var homes): there a local still being answered counts as dynamic, as today.
   Suggested shape: answer all the candidate locals of one function body together (start with all assumed typed,
   remove a local whose stores carry under the current assumption, repeat until stable). Choose the simplest
   implementation that meets the acceptance tests.
3. `rewrittenStringLocal` becomes the rule for every initial value the lane has no typed slot for: a string,
   `undefined` (`void 0`) or `null`, stored into again. Renamed to say so. Today such a local is bound to the
   initialiser's tag (`dynamic<tag:1>`) and a later store of another tag refuses.
4. `localCarries` keeps reading `localNeedsDynamicCarrier`, so the provenance and from-ast still agree on every
   local. Update the comment above it ("from-ast … refuses a later store of another type") to the new rule.

**Reuses.** `scriptVarWrites`, `carries`, `once`, `syntacticAnnotation`, `isHoistedVar`, the existing hook and its
wiring (`program-source-units.ts`, `source-dynamic-contracts.ts`). **Removes.** The `self` special case in
`carries`/`bindingCarries`/`binaryCarries`, folded into the assumed-typed set; the duplicated `write.kind` test.

**Not done.** No new resolver hook, no second analysis next to the provenance, no change to the refusal texts. A
store that still does not fit (a boolean local stored a number, a syntactically annotated local stored a dynamic
value) refuses by name as before: nothing is narrowed silently, and no ToNumber/ToBoolean is inserted (the value
stays on the carrier; the operators that consume it convert, as for any dynamic value).

**Size.** `source-dynamic-provenance.ts` is 204 lines; estimate +40 to +70. If the local join passes ~60 lines, move
it to a sibling module (with its `scripts/compiler-boundaries.json` entry) rather than grow the file past one concern.

**Risk and how it is measured.** The provenance over-approximates (`carries` is true for every member read and every
call that is not a top-level source function). A local that is typed today and stored such a value later moves to
the carrier. On the dynamic lane that store already refuses when the program has any dynamic value (flow rule), so
the move turns refusals into compiles; a program that lowered such a store typed (`n = vec.length`) gets a boxed
local instead. Checks:

- `npm run -s check:prepared-bytes` against base: identical, or every differing row explained here;
- ordinary pipeline bytes identical (`scripts/byte-diff-corpus.mts --corpus sample` against a base checkout): the
  ordinary resolver uses its own hook (`bindingHasMixedAssignmentCarrier`), so no diff is expected;
- ES5 on the IR path: `TEST262_COMPILER_PATH=ir npx tsx scripts/run-test262-paths.mts <list> --standalone` on a
  sample of ES5 rows whose source reassigns a function local (≥ 300 rows), base against branch: no pass → not-pass.

### Design as built (2026-12-03, after two adversarial reviews)

The plan above was too broad in one point and is superseded there. Its item 1 widened a local when a later store
"may be the dynamic value" by the provenance's fail-closed `carries`. That boxes locals from-ast lowers typed
(`n = s.length`, `x = Math.sqrt(y)`), and in a typed TypeScript function the flow rule then refuses the function: a
regression the first review found. As built:

- **Only evidence widens.** A later store widens a local when the stored value is evidently dynamic: the checker types
  it `any`, it reads a dynamic parameter or a local that is itself evidently dynamic (through `?:`, `||`, `&&`,
  `??`, `+`, `,`, `=`), or it is a member of such a value or of the ambient `this` (the `this` of a function that
  is no class member, bound through `dyn.current_this`), or the result of a call through one: those come from the
  dynamic dispatcher whatever the checker types them (acorn's `useStrict = this.strictDirective(this.end)`,
  `chunkStart = this.pos`; found by the integration lane on the full acorn compile). Nothing else is evidence: a member of a value the checker types, a script `var` whatever its
  home, a function's result, a non-`value` write (destructuring, loop head). Without evidence the local stays typed
  and from-ast refuses a mismatched store by name, exactly as on main. Not widening is always safe.
- **The belief stays fail-closed.** `carries` of a local (what the flow rule asks) is unchanged from main except that
  a widened local carries. The two questions are one walk with a `Question` parameter (`"may-carry"` / `"evident"`).
- **The evident walk asks nothing outside the function** (no function result, no script-var home), so a local's
  answer depends only on the locals of its function, is independent of query order, and needs no isolation from the
  program-wide memos. The second review found the earlier form order-dependent and wrong for recursion.
- **Module split.** The local join is `src/ir/source-dynamic-locals.ts` (137 lines, boundaries entry added);
  `source-dynamic-provenance.ts` keeps the walk and the program-wide questions.
- **Write list.** The local join reads `preparedOtherWrites` (the binding's writes other than its own declaration,
  `module-binding-script-var.ts`), on which `preparedBindingRewritten` is now defined, not `scriptVarWrites`: that
  one declines for the whole file under `with` / direct `eval`, which on this path refuse at their own site.
- **`self`.** The script var's own-read rule is kept as it was, as the `ownStores` binding the walk reads, since the
  walk's parameter is now the question.

### Acceptance

Correctness (`tests/issue-7687-local-storage-join.test.ts`, through `tests/helpers/prepared-node-agreement.ts`,
programs batched per the helper's note on compile time):

- each wall shape above (number local stored a call result and a member; boolean local stored a call result and
  an `&&`; `void 0`/`null` local stored a number, and stored an object; inside a function expression assigned to a
  member) compiles with no abort body and agrees with node, including the run where the stored value is not of the
  initial type (`ch = state.current()` returning a string, `undefined`, an object);
- a mixed cycle (`a = b; b = s.v;`) agrees with node;
- a typed copy cycle (`var t = a + b; a = b; b = t;`) keeps its slots `f64` (asserted on the WAT; the binary is
  5 814 bytes on base and on the branch, measured);
- a syntactically annotated local stored a dynamic value still refuses by name (TypeScript source).

Code quality: one write-classification predicate for script vars and locals; one walk for both questions; no new
resolver hook; no function over the func budget and no `loc-budget-allow` / `func-budget-allow` grant; the new code
reads as part of the provenance (same naming, comments say why).

## Split

Two walls of the class are other mechanisms and are not in this PR:

- **`assignment to "other" (dynamic) got externref`** (acorn 2611): the stored value is the result of a chained
  assignment of an object literal (`other = propHash[name] = {…}`), which lowers to a host reference with no carrier.
  That is a boxing gap in the assignment-expression value, not a storage decision.
- **flow into boolean at a return** (acorn 268): `Object.hasOwn || (function (obj, propName) { return … })` gives the
  function expression the lib's signature as contextual type, so its returned value has a contextual `boolean`. The
  minimal program stops earlier, at `||` with a closure operand ("has no dynamic carrier"). Belongs with function
  values as operands.

## Result

Branch `claude/inspiring-gates-0vbz2g-7687`. Base for every comparison: the same tree with the two changed source
files taken from main (file copy).

**What changed.** `src/ir/source-dynamic-locals.ts` (new): which locals from-ast widens, as the least fixpoint over the
locals of a function. `src/ir/source-dynamic-provenance.ts`: the walk takes a question; a local's belief reads the
local's carrier. `src/ir/module-binding-script-var.ts`: `preparedOtherWrites`. No change in `from-ast.ts`, in the flow
rule or in any refusal text.

**Measured, 2026-12-03, head `40893ada91` (before the last merge of main `9c7f9f6e7a`):**

| Check | Base | Branch |
| --- | --- | --- |
| 10 wall programs (acorn shapes, `.tmp/walls.js`) | 10 abort | 0 abort bodies |
| acorn `isInAstralSet`, `getLineInfo` standalone | abort (lead's census, not rerun here) | compile, run |
| typed copy cycle / `x = x + 1` / `x = x + y; y = x` | 5 814 / 5 798 / 5 810 bytes | identical |
| TypeScript typed locals (`Math.sqrt`, `.length`, copy, recursion) | compile, `f64` | identical bytes |
| script-var cycle (`c = count + 1; count = c`) | `f64` | `f64` |

Still refused, as on main (no evidence): a local stored a member of an object the checker types
(`var s = { v: 3 }; … b = s.v`), a script `var` of dynamic home, a predeclared for-in head.

**Tests.** `tests/issue-7687-local-storage-join.test.ts`, 17 tests. Expectations changed in three existing files,
each because the refusal correctly moved:

- `tests/issue-7354-d1-dynamic-carrier.test.ts`: `let n = 0; n = id(1); return n;` now refuses at the annotated
  `number` result (`flows into number … (ReturnStatement)`), not at the store.
- `tests/issue-7354-t-truthiness-null.test.ts`: `r = (b > 1) && c` into a local now runs (moved to the new file).
- `tests/issue-7354-h2-hoisted-var-declaration.test.ts`: the repeated for-head program now runs (returns 4).

Six tests in `tests/issue-7354-u-abort-bodies.test.ts` (2) and `tests/issue-7363-prepared-eval-refusal.test.ts` (4)
fail on the branch and identically on the base tree.

**Reviews.** Two adversarial rounds with fresh context. Round 1: NOT MET (regression on typed TypeScript locals,
unsplit module, two duplicated predicates) — fixed. Round 2: NOT MET (evidence still followed fail-closed program-wide
questions: recursion, order dependence; non-value writes and array/object stores counted as evidence; dead isolation
machinery) — fixed by the narrower rule above, which removed that machinery. Rebutted: "belief and evidence are the
same formula twice" (they are the two questions, deliberately different: fail-closed against known).

**Found, not in this slice.** `elts.push(x)` of a dynamic value onto `var elts = []` compiles with no abort body and
traps at run time, on main as on the branch (acorn `parseExprList`).

## Merge of main after #7685 (2026-12-03)

main's #7685 rewrote the top-level half of `source-dynamic-provenance.ts` while this branch rewrote its local half.
The merge keeps main's top-level/global handling and this issue's local handling:

- **Module literal vars.** main folded `moduleLiteralHomes` / `moduleLiteralVars` into the general var home
  (`irOwnedScriptVarHome` now classifies a leaf module's private `var` itself, given `resolvedDependencies`). The
  merge drops both from this branch too: a global's `may-carry` answer is `scriptVarHome(declaration) === "dynamic"`
  alone, and `classify` passes `resolvedDependencies`.
- **Which declarations are globals.** This branch asked `isModuleInitGlobalDeclaration(declaration,
  "with-for-in-heads")`; main asked `isTopLevelStatementDeclaration(d) || isModuleInitVarList(d.parent,
  "with-for-in-heads")`. After #7685 the first is exactly the second (under the Prepared model a module's nested
  `var` lists bind module-init globals too), so the merge keeps the one shared rule, which is built from those two
  helpers. Consequence: an ES module's nested `var` is now a global here, answered by main's home, not one of this
  issue's locals.
- **Own stores.** main still excluded a `var`'s own read by a `self` parameter threaded through the walk; this
  branch replaced it with `answeringOwnStores` / `storeCarries`, which the `evident` question shares with locals.
  The merge keeps this branch's mechanism; the answer for a global is the same.
- `localNeedsDynamicCarrier` stays this issue's (`source-dynamic-locals.ts`), never true for a module-init global.
- `module-binding-script-var.ts` auto-merged without a semantic clash: main changed `callableBefore`, this branch
  added `preparedOtherWrites`.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `f4cbdb1415` (2026-12-03).
