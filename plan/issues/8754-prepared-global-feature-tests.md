---
id: 8754
title: "Prepared path: `typeof globalThis.X`, `!globalThis.X` and `if (globalThis.X)` of a built-in stop at run time"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
task_type: feature
area: ir
language_feature: global-object
goal: ir-full-coverage
sprint: current
parent: 7354
related: [8551, 8679, 7608]
---

# Feature tests of a built-in on the global object

## Problem

```js
if (!globalThis.Map) note("missing"); // stops at run time: unmodelled:%GlobalObject%
if (typeof Map === "undefined") …      // answered
```

The realm's global object holds none of the built-ins, so a read of one is the run-time stop. Every built-in the realm
gains turns one more such test from an answer ("missing") into that stop.

**Measured** on main 9e88baec, 2026-12-23, standalone Prepared path, one program per row, compared with Node:

| Program | Main |
|---|---|
| `typeof Map`, `!Map`, `Map ? 1 : 2` | equal |
| `typeof globalThis.Map`, also `=== "function"` | stop |
| `!globalThis.Map`, `if (globalThis.Map)` | stop |
| the same by `this.Map` of a Script and by `globalThis["Map"]` | stop |
| the same for a name the realm does not know (`globalThis.Nope`) | equal |

**Use in test262** (b363f29d3c43, a text search over `test/` and `harness/`, without comments, for 60 built-in names read
off `globalThis`, `this`, `window`, `self`, `global`): 9 files test a built-in this way, 16 read one as a value. So this
serves programs with polyfills, not the pass rate.

## Implementation Plan

Target structure: one question, "is this member of the global object an unchanged built-in, and which", in the realm
layer. The folds that exist for the bare name ask it; no second fold is written.

| Module | Change |
|---|---|
| `src/ir/realm/builtin-global-binding.ts` | `unchangedGlobalMember`: the catalog id of the built-in a literal key of the global object reads, or none |
| `src/ir/bindings/global-typeof.ts` (new) | the constant `typeof` of a global, by its bare name or as a member. Only the bare name also decides a `?:` when the program is compiled: dropping an arm may drop the program's only function. The folds for the bare name move here from `from-ast.ts` |
| `src/ir/analysis/condition-position.ts` (new) | `isConditionOf`, moved from `wrapper-construction.ts`, and `asksOnlyTruth` (`!`, a condition, `&&` and `\|\|` inside one) |
| `src/ir/from-ast.ts` | a member read that is only asked for its truth is `true` |

- The global object is `globalThis` or a Script's own `this`. A variable that holds it (`var g = globalThis`) is not
  followed.
- **"No code may write the name"** is the rule that exists: no source binds or assigns the bare name
  (`builtinGlobalFacts`' `bindings`), and `mayWriteKey` is false. That one is true for a store, `delete`, define or
  pattern target of the key on **any** object, a store under a computed key, unseen dynamic code, and a mention that
  can define unspelled keys (`Reflect`, `Proxy`, `Object.fromEntries`, `JSON` other than `typeof JSON` and
  `JSON.stringify`).
- So `if (!globalThis.Map) globalThis.Map = …` is not folded: the write is spelled, and the program ends as it does
  today. `!globalThis.Proxy`, `typeof globalThis.Reflect` and `!globalThis.JSON` are not folded either, because their
  own mention counts as such a definer.
- `var D = globalThis.Map` needs the built-in itself and is not part of this.

Acceptance

- Correctness: every row of the table equals Node, also for `Math` and `JSON` (`"object"`). No row with a write, a
  declaration, a `delete` or an unseen `eval` of the name is folded.
- Size: the realm holds nothing for the tested name. The 805 proving programs stay byte-identical.
- Quality: no second table of names or tags; `isConditionOf` is moved, not copied.

## Result

2026-12-23, against main 9e88baec.

- Every row of the table equals Node, except `!globalThis.JSON` and the tests of `Reflect` and `Proxy` (above) and
  `!globalThis?.Map`, which still stop.
- 805 proving programs: byte-identical. `var out = typeof globalThis.Map` has the size of `var out = typeof Map`.
- `from-ast.ts` is 20 lines shorter: its folds for the bare name are in `global-typeof.ts`.
- test262: 28 files spell a built-in as a member of the global object; the runner's default scope took 16 of them (the
  other 12 are `staging` and `intl402`). 1 passes before and after, and no verdict or message changes.

### Open point: what `var D = globalThis.X` would need

Not planned now (Session E, 2026-12-23): too few files for the size.

16 test262 files read a built-in as a value this way (search above). Holding one adds, unoptimized, to a program of
5.9 KB (`var D = X; var out = typeof D;`): Map 18 KB, Array 19, Proxy 19, Math 22, Date 24, RegExp 28, Intl 29,
Symbol 45, Uint8Array 51, JSON 61, Promise 70.
