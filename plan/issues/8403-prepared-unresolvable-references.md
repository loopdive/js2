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
  needs no change: the head writes the global object, a read of `p` checks
  presence first. No lowering code is added for it.
- **Module `src/ir/bindings/identifier-read.ts`**: one predicate,
  `readsGlobalValue(read)`, for the kinds whose value the global environment
  holds and no call plan knows: a Script property, a global-object property,
  the global `undefined`. Two sibling gates in `function-object-lowering.ts`
  consume it: `callsGlobalValue(read, resolver)` replaces the by-name
  `callsGlobalObjectProperty` (same dispatcher gate: a program without a
  function value keeps the by-name call refusal, #8004), and
  `constructsGlobalValue(read, resolver)` (the lane where functions are
  objects, so `new undefined` on the JS-host lane keeps demoting) replaces the
  `readsScriptVarProperty` clause of `lowerNewExpression`.
- **Module `src/ir/from-ast.ts`**: `readsDynamicModuleCallee` asks
  `callsGlobalValue` of the classified callee (so `undefined()` is the
  dispatcher's call, whose IsCallable failure is the runtime's TypeError; the
  `binding === undefined` guard goes, since a scope binding classifies as
  `"scope"`); `lowerNewExpression`'s identifier arm gains the two arms
  `lowerCall` has: a name nothing binds throws its ReferenceError before the
  arguments (`lowerUnresolvableRead`), a global value is constructed through
  `lowerDynamicConstruct` (`new undefined`, `new x` where code may create `x`).
- **Module `src/ir/objects/delete-lowering.ts`** (`lowerReferencelessDelete`):
  a name nothing binds (`"unresolvable-read"`) is the constant `true`
  (§13.5.1.2 step 3.a: an unresolvable reference deletes as `true`; the
  analysis that makes the read a ReferenceError proves no property exists, and
  the global object need not be held by the realm); a global-object property
  (`"global-object-property"`: an eval's `var`, a name code may create) takes
  the arm a property only a write creates already takes
  (`lowerCreatedGlobalDelete`: the global object's [[Delete]]).

Reused: `lowerUnresolvableRead`, `lowerDynamicConstruct`, `lowerBindingCall`,
`lowerCreatedGlobalDelete`, `readEvalGlobalVar`, the script-property write
path. Removed duplicate: the by-name `callsGlobalObjectProperty` and the
`readsScriptVarProperty` clause of `lowerNewExpression`, both folded into the
classification-based predicate. No new module, no runtime or backend change.
Everything is gated by the lane the kinds exist on (`createsFunctionObjects`,
`createsFunctionValues`), so the ordinary pipeline's output is unchanged.
`src/ir/from-ast.ts` does not grow (the `functionValueCallee` local is inlined
into the disjunction it fed).

### Acceptance criteria

- Correctness: the 9 cluster files pass on the standalone IR path; no
  pass → not-pass among the neighbours (ES5 + ES2015 files of
  `language/expressions/{grouping,new,call}`, `language/types`, and a sample
  of 100 of `language/statements/function`); node agreement tests for a read,
  call, `new`, `delete`, sloppy and strict for-in-head write, and `typeof` of
  an unbound name, and for `undefined()` / `new undefined`.
- Code quality: no site lists identifier-read kinds on its own beyond the one
  exported predicate; each changed arm has the shape of its siblings
  (`lowerCall` ↔ `lowerNewExpression`, the created-property delete arm); no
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

Code quality: no site lists identifier-read kinds beyond `readsGlobalValue`; the
by-name `callsGlobalObjectProperty` and the `readsScriptVarProperty` clause of
`lowerNewExpression` are gone; `isUnheldGlobalName` keeps its in-file uses and is no longer exported. The
adversarial review with fresh context is still to be run and recorded in the PR
before its hold is released.
