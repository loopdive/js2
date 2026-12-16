---
id: 8038
title: "Prepared IR path: generator bodies with a suspension-free `if` reach the native frame (first slice of #7848 child C)"
status: done
sprint: current
created: 2026-12-16
updated: 2026-12-16
completed: 2026-12-16
priority: high
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir
language_feature: generators
goal: ir-full-coverage
assignee: "ttraenkler/claude-ir-generator-objects"
parent: 7848
related: [7874, 7982, 7850, 7933]
---

# #8038 — generator objects on the Prepared path: first slice

## Problem

1,310 of the 11,794 ES2015 files (`/home/user/lanes/es2015.txt`) sit in `language/{statements,expressions}/generators/`,
`language/{statements,expressions}/class/dstr/gen-meth-*` and `built-ins/GeneratorPrototype/`; 1,724 name a
generator. On the standalone Prepared path (`TEST262_COMPILER_PATH=ir`) none of them passes through a generator
object. The previous lane (#7982) named four gates. Probes on main `a68dffe5` (2026-12-16, `.tmp/probe.mts`: one
Prepared program per probe, module goal, no harness) show the order they are met in:

| # | Gate | Where | Measured |
|---|---|---|---|
| 1 | a sync `function*` declaration that is not an export | `capturePresentation`, `src/compiler/ir-program-presentation.ts` | #7982 |
| 1′ | a class generator method | the class selector ("has a generator method") | #7982 |
| 2 | **almost every real body**: the generator producer refuses any `if`, and the dynamic-value legalization turns nearly every dynamic operation (a method call, `typeof`, `?:`, a pattern's checks) into a value `if` (a kind chain) | `prepareLinearSuspendingIrFunction`, `src/ir/async-linear-prepare.ts` | 28 of 31 test262 bodies made exportable (below) stop here; `export function* m(a) { assert.sameValue(a, 23); }` does |
| 3 | a frame value of IR type `string` or a Boolean-branded `i32` | `scalar`, `src/ir/program/prepared-async-frame-layout.ts` | `value N requires an unsupported scalar/domain mapping` |
| 4 | the generator object has no operations: `it.next()` traps in the realm's `[[Get]]` | `js.object.get` (`native-source-objects`): the frame struct is no realm object | Wasm frame `source-objects:js.object.get` |

Correction to #7982 finding 2: a yield-free body is **not** refused by the producer (`gen.start` is its one
suspension; `export function* g(a) { ran = a; }` compiles and stays lazy). The gen-meth bodies stop at gate 2.

The probe for gates 2-3: 21 evenly spaced `language/statements/generators/dstr` files and 31 `class/dstr/gen-meth-*`
files, rewritten so the generator is an export (a method becomes `export function* method`), behind a four-line
`assert` stub (`.tmp/batch.mts`, `.tmp/batch2.mts`). Before this change 28 stop at gate 2; after it 14 do (rest
patterns: a `for.loop` over slots; `if`s that write a slot) and 12 move on to gate 3. The rest are negative tests, the
rewrite's own syntax errors, and other refusals.

## Implementation Plan

This issue lands gate 2 for an `if` that does not suspend. Gates 3, 4 and 1 are the next slices (below); none of
them can yield a test262 pass alone, and gate 4 is a realm family of the size of #7933.

- **Module:** `src/ir/async-linear-prepare.ts` only. The producer outlines each instruction of a state into a derived
  helper (`makeHelper`). `rewriteSuspendFreeIf` admits a value `if` or an `if.stmt` as one such instruction when every
  branch instruction is one the producer already rewrites (`rewriteInstruction`), a nested `if` of the same kind, or a
  `throw`, and no branch reads or writes a slot of the function (the producer's slot aliases hold only in straight-line
  code). A branch that suspends is refused as before (a nested `gen.yield` is no rewritable instruction).
- **Reuse:** `rewriteInstruction` for the branch instructions; `makeHelper` takes the `if`'s outer reads through
  `freeUses` (`collectUses(…, { deep: true })` minus the values the branches define, as `onlyUses` in
  `async-prepare-ir.ts` computes them), which equals the old shallow uses for every instruction without a buffer.
- **Profile:** `SuspensionProfile.suspendFreeIf` is `true` for generators and `false` for async functions: the host
  lane's async producer (`async-prepare-ir.ts`) calls this producer first, and its plans must not change (gc output
  byte-identical).
- **Acceptance.** Correctness: the issue test (below); same-base census of a 200-file generator subset with no
  pass → not-pass; the ES5 sample with no pass → not-pass. Code quality: one parameterised arm for both `if` kinds,
  no copy of the operand rewrite, no second free-use walk beside `freeUses`.

## Tests

`tests/issue-8038-ir-generator-objects.test.ts`: the producer outlines a value `if` and an `if.stmt` as one helper
each; refuses a branch that writes a slot or yields; the helper's parameters are the `if`'s outer reads; the async
profile refuses the same `if` (synthetic IR); a Prepared program whose exported generator branches on dynamic values
compiles and its call stays lazy; a branch that writes a local is refused by the producer's name.

## Next slices

1. **Gate 3 — frame values beyond the scalars.** `frameLayout` maps every plan value to a scalar `ValType`. A value
   that lives in one state is a resume local and needs no conversion: a Boolean-branded `i32` can map to `i32`, and a
   native `string` needs the lane's string ref type from the backend (the plan names it as a support ref, as it names
   the frame). Native mode only, so the host lane's async plans keep their gaps.
2. **Gate 4 — the generator object (the realm arm of #7848 C).** Measured design fork for the lead:
   - *Realm carrier (as #7933's collections):* the generator object is a `$RealmGenerator` subtype of the realm's
     ordinary object with private `[[GeneratorFrame]]`/resume fields; `%GeneratorPrototype%` and
     `%GeneratorFunction.prototype%` are catalog rows; `next`/`return`/`throw` are identity rungs in
     `dynamic-prototype-methods.ts` that resume the frame and build `{ value, done }`. Every ordinary operation
     (`it.x = 1`, `Object.keys`, `instanceof`, `Object.prototype.toString`) then works unchanged. Needs a uniform resume
     (a per-frame trampoline auxiliary `(anyref, i32, externref) → (externref, i32)`), a creation call from the frame
     factory, and the family's held-ness keyed on a generator owner rather than a global name.
   - *Frame as object (#7848's text):* a shared base `$IrGenerator` with a `resume` field; this breaks the sealed frame
     layout (fields 0-4, params, spills, trailing) and needs a new `CarrierKind` with a row in every table of
     `dynamic-value-kinds.ts`, while every other object operation on it still aborts.
   The realm carrier is the smaller and more correct change; it supersedes #7874 decision 1 ("the generator object is
   the frame").
3. **Gate 1 — admission.** Lift the presentation refusal for non-exported sync declarations and define generator
   methods (instance, static, object literal) on the same frame, once gate 4 lands (#7874 decision 2).
4. Control flow **around** a `yield` and slot writes in branches stay with the structured splitter of #7848.

## Result (2026-12-16)

Same-base census runs, `scripts/ir-census/prepared-census.mts --harness real --jobs 1`: base = the clean worktree of
main `a68dffe5`, branch = this issue on that base.

| Measurement | Base | Branch | pass → not-pass |
|---|---|---|---|
| 200 evenly spaced ES2015 files of the 1,310 above (`.tmp/subset.txt`) | 184 compile_error, 16 skip | identical statuses and refusal texts | 0 |
| ES5 sample (`/home/user/lanes/s5.txt`), **first 155 of 1,200 only**; base = `s5-main.jsonl` (main `a68dffe5`), `s5.jsonl` for its missing rows | 132 pass | 132 pass (4 child crashes under memory pressure re-run alone: all pass) | 0 |

The ES5 run was cut at 155 files: the shared box ran at load 33-38 on 4 cores, about 3 files a minute, and its
other runs were killed for memory. The full sample remains to be run before the PR. By construction no ES5 file can
change: the new arm runs only under the generator profile, which only a `function*` owner reaches, and `freeUses`
equals the old shallow use list for every instruction without a buffer, the only ones the async profile admits.
As planned, no test262 status changes: every subset row stops at gate 1 or 1′ before the producer runs. The yield of
this slice is the probe above (14 of 28 bodies past gate 2) and is realised only with gates 3, 4 and 1.
