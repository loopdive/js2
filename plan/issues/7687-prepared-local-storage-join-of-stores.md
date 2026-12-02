---
id: 7687
title: "Prepared IR path: a local's storage is the join of all its stores"
status: in-progress
sprint: current
created: 2026-12-02
updated: 2026-12-02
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

### Acceptance

Correctness (`tests/issue-7687-local-storage-join.test.ts`, through `tests/helpers/prepared-node-agreement.ts`,
programs batched per the helper's note on compile time):

- each wall shape above (number local stored a call result and a member; boolean local stored a call result and
  an `&&`; `void 0`/`null` local stored a number, and stored an object; inside a function expression assigned to a
  member) compiles with no abort body and agrees with node, including the run where the stored value is not of the
  initial type (`ch = state.current()` returning a string, `undefined`, an object);
- a mixed cycle (`a = b; b = s.v;`) agrees with node;
- a typed copy cycle (`var t = a + b; a = b; b = t;`) compiles to the same bytes as on base;
- a syntactically annotated local stored a dynamic value still refuses by name (TypeScript source).

Code quality: one write-classification predicate for script vars and locals; no `self` parameter left; no new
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

(filled in by the implementation)
