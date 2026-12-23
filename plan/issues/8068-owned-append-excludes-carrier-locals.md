---
id: 8068
title: "IR: the owned-append proof leaves dynamic-carrier locals out (follow-up to #8051)"
status: done
completed: 2026-12-16
created: 2026-12-16
updated: 2026-12-16
priority: medium
horizon: s
feasibility: easy
reasoning_effort: high
task_type: refactor
area: compiler
sprint: current
goal: backend-agnostic-ir
parent: 8046
related: [8051]
---

# The owned-append set still lists a carrier local

## Problem

A fresh-context review of #8051 (PR #8138) found its fix downstream of the fault. `collectOwnedStringAppendSymbols`
(`src/ir/from-ast.ts`) still put a binding that lives in the dynamic carrier into `ownedStringAppendSymbols`. #8138
only stopped `bindLocalName` from giving that slot the builder role (`representation.asType?.kind === "string" ? … :
{}`); the two other readers of the set, the counted-append and the `+=` lowering that pick `concatMode`
(`cx.ownedStringAppendSymbols.has(…) ? "owned-append" : "immutable"`), still saw the binding as an owned append.

Found while fixing: in the #8051 program the widening does not come from `dynamicStringLocals` (#3795) but from the
Prepared resolver's `localNeedsDynamicCarrier` (an unannotated `let input = ""` appended from an element of the realm
array). The two widenings are separate inputs to the same binding-storage decision (`widenDynamic` in
`lowerVariableDeclaration`). Removing only `dynamicStringLocals` from the set and dropping the guard brought the
#8051 crash back (`string-builder slot 0 has a write that is neither "" nor an owned append of itself`, probe on
`485ea27f9b`). A `dynamicStringLocals` binding cannot be an owned append anyway: #3795 widens only a local whose every
write is a plain `=`, and the owned-append proof needs a `+=` in the loop.

## Implementation Plan

- **One predicate, shared.** `widensLocalToDynamic(declaration, resolver, widenedStringLocals?)` in
  `src/ir/dynamic-local-widening.ts` (next to the #3795 widening it names) answers whether a mutable local lives in the
  carrier. `lowerVariableDeclaration`'s `widenDynamic` and the owned-append proof both ask it, so the two cannot
  disagree again.
- **Fix at the source.** `collectOwnedStringAppendSymbols` skips a declaration for which the predicate holds. It
  moves from `from-ast.ts` to `src/ir/string-builder-shape.ts`, the module that already holds the builder-loop shape
  and `stringBuilderSlotPlan` (the set's consumer). It takes the lowering's `{ checker, resolver }` and the function's
  widened string locals; the three callers pass `options`/`cx`.
- **Remove the downstream guard** in `bindLocalName` and restore `stringBuilderRole`'s comment.
- **Correctness criteria:** the #8051 program compiles on standalone and returns the JS answer; a typed
  `let s = ""; for (…) s += "ab"` keeps the builder role (`$slot_s$buf` in the WAT); `check:prepared-bytes`
  identical; gc output identical.
- **Code-quality criterion:** `from-ast.ts` shrinks (it is at its LOC ceiling); `lowerFunctionAstToIr` does not
  grow; no lowering site decides the builder role on its own.

## Result

Regression test: `tests/issue-8051-prepared-dynamic-string-builder.test.ts` (the #8051 case, plus a typed string
builder that keeps its builder slot).

Measured 2026-12-16, base `origin/main` `485ea27f9b` vs branch:

| check | base | branch |
| --- | --- | --- |
| `src/ir/from-ast.ts` lines | 16786 | 16675 |
| `check:prepared-bytes` (805 rows) | — | identical |
| gc / wasi+nativeStrings / standalone ordinary-pipeline bytes, 30 benchmark sources + 2 carrier probes (`.tmp/gcbytes.mts`) | — | identical |
| suite probe standalone / linear | 3/24 / 0/24 | identical output |
| test262 IR standalone sample (228 files: compound-assignment, String.prototype.concat) | 224/228 | 224/228, no per-test change |

### Merge with #8049 (2026-12-16)

Main's #8049 (PR #8149) added `widenedLocal(resolver, d)` in `from-ast.ts`, a second copy of the
`localNeedsDynamicCarrier` arm of `widensLocalToDynamic`, used by `widenDynamic` and by the new `i32PureNamesOf`
(a carrier local is never an i32-pure name). The two predicates differ only in the #3795 widened-string-locals arm:
main tested `cx.dynamicStringLocals.has(name)` separately in `widenDynamic` and left it out of `i32PureNamesOf`.
That omission changes nothing, because a #3795 local has a string-literal initializer and so is never i32-coerced.

Resolution: `widenedLocal` is removed and `widensLocalToDynamic` is the single predicate. `i32PureNamesOf` asks it
(the top-level call passes `dynamicStringLocals`; nested functions have none). The non-`const` test that each caller
repeated moves into the predicate. This is safe for all three callers: `widenDynamic` and `i32PureNamesOf` already
excluded `const`, and the owned-append proof only looks at `let`.

Measured after the merge, `origin/main` `6ee39994c5` vs the merged branch:

| check | main | branch |
| --- | --- | --- |
| `src/ir/from-ast.ts` lines | 16799 | 16689 |
| `check:prepared-bytes` (804 rows) | — | identical output |
| suite probe standalone | 15/24 | identical output |
| test262 IR standalone ES5 sample (249 files: compound-assignment, addition, String.prototype.concat, for) | 211/249 | 211/249, no per-test change |
| tests 8051, 8049, 7291, 3744 | — | 34/34 pass |
