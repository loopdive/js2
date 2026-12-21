---
id: 8018
title: "Prepared path: a for counter is int32 only when its bound and its writes prove it"
status: in-progress
sprint: current
created: 2026-12-15
updated: 2026-12-21
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bug
area: ir
goal: core-semantics
parent: 7994
depends_on: []
related: [7994, 8019, 7683]
assignee: "ttraenkler/claude-perf"
---

# #8018 — Prepared path: a `for` counter wraps past 2^31

Slice 1 of #7994. Goal `core-semantics`, not `performance`: the defect is a wrong result, and
`plan/goals/goal-graph.md` lists `performance` as activatable, `core-semantics` as active.

## Problem

On the Prepared path (`wholeProgram: { kind: "prepared-program-required", version: 1 }`, target standalone, main
`a78472446a`):

```ts
function count(n: number): number {
  let c = 0;
  for (let i = 2147483640; i < n; i++) { c = c + 1; if (c > 100) break; }
  return c;
}
count(2147483650); // Wasm 101, JavaScript 10
```

The counter `i` gets an `i32` slot, so `i++` wraps from 2147483647 to -2147483648 and the loop runs on. `i += 1` gives
the same 101; `i = i + 1` gives 10 (its slot stays f64).

The front end trusts a `for` counter as int32 in three places, all reached from `lowerFunctionAstToIr`, and none
proves the counter's range:

1. `planI32Slots` step (1b) (`src/ir/analysis/i32-slots.ts`): every counter the syntax matcher `detectI32LoopVar`
   (`src/ir/analysis/loop-shape.ts:34`) accepts gets an `i32` slot. The matcher accepts `i < EXPR` for any `EXPR`.
2. `computeI32PureNames` (`src/ir/i32-pure-bitwise.ts`): every matched counter name joins `i32PureNames`, whose
   leaves are narrowed with `i32.trunc_sat_f64_s` (saturating, not wrapping) when the slot is f64.
3. `collectI32CoercedLocals` (`src/ir/analysis/i32-coerced-locals.ts`): every `for (let i = <int literal>; …)` name is
   trusted as int32 when it proves other locals, whatever the condition.

Wrong today on the Prepared path besides the program above (each compared with Node):

| Program (body of `f`) | Wasm | JavaScript |
| --- | ---: | ---: |
| `for (let i = 2147483646; i < n; i++) { if (k > 100) i = i * 1; s = s + (i \| 0); }`, n = 2^31+2, k = 0 | 8589934587 | -2 |
| the same with `i >> 1` | 4294967292 | -2 |
| `for (let i = 0; i < n; i++) { i = i * 3000000000; s = s + (i \| 0); }`, n = 10 | 2147483647 | -1294967296 |
| `for (let i = 2147483646; i !== n; i++) { const j = i; s = s + (j \| 0); }`, n = 2^31+2 | 8589934587 | -2 |
| `for (let i = 2147483640; i < a.length; i++)` with `a: any`, `a.length = 2147483650` | 101 | 10 |
| `for (let i = 0; i < 10; i++) {…} { let i = k * 1e10; r = r + (i \| 0); }` (a second binding named `i`) | 2147483657 | 1410065418 |
| module `let i = 1e10`; in `f`, `for (let i = 0; i < 3; i++) {…}` then `r + (i \| 0)` | 2147483650 | 1410065411 |
| `for (var i = 0; i < 10; i++) {…}` then `r + (i \| 0)` | compile error (`i32.trunc_sat_f64_s` on externref) | 20 |

The first four come from #7994's review (`7994.review.md` R1, probes `pure.mjs`, `derived.mjs`); the fifth from R18
(`arraylen2.mjs`); the last three are found here (`.tmp/8018/cases-f.mjs`, `cases-g.mjs`). The last three are the
same trust read by name: `i32PureNames` and the Q-CANON proof key on a name, so a counter's trust reaches every
other binding of that name in the function.

Correct today only by accident: `for (let i = 2147483646; i < n; i++) { c = c + 1; if (c > 4) break; s = s + (i | 0); }`
gives -2 in both, because the wrapped `i32` has ToInt32's bits. Fixing only (1) would make it wrong (R1).

## Revision applied

`7994.review.md` (fresh-context review of the #7994 draft, 2026-12-16) differs from the draft's slice 1 here:

1. **R1: three trust points, one proof.** The draft changes only `planI32Slots`. Here the proven counters are computed
   once per function body and all three consumers read that set; the review's five programs are in the test.
2. **R18: no array `.length` bound in the front end.** The draft accepts `.length` of a value the oracle types as a
   string or an array. A Prepared array is a realm array (no vector resolver on the Prepared front end), whose length
   reaches 2^32 - 1: `a.length = 2147483650` and `new Array(2147483650)` give 101 against 10 today. The front end
   accepts `.length` only when the oracle types the receiver as `string`, which lowers to `string.len` (`from-ast.ts`
   property read on a `string` receiver). Array bounds are left to `narrowCounters`, which narrows a counter under
   `vec.len` after lowering. This differs from R18's suggested fix (key the rule on the IR length, `vec.len` or
   `string.len`): the front end runs before lowering and has no IR length to read, and the oracle's `string` fact
   holds exactly when the read lowers to `string.len`. The `any` program is in the test.
3. **R10: wrong result re-verified** at the base of this branch (`a78472446a`): see Problem.
4. **R5 (target gate):** the change is a front-end proof gated on the Prepared producer (`unselected`), so it holds
   for every Prepared target. The ordinary pipeline, and with it JS-environment output, is unchanged (#8019 owns its
   copy of the flaw). The gc, wasi and linear rows of `scripts/prepared-byte-identity.mts` are listed in Results.

Beyond the review: the proof also requires that the counter's name occurs in the function only inside its proven
loops, because two of the three consumers key on names (last three rows of the table).

## Implementation Plan

### The proof (Prepared path)

A `for` counter is int32 when all of these hold:

- **Shape:** `detectI32LoopVar` matches (integer-literal start in int32 range, a relational condition with the counter
  as one operand, a constant integer step). `detectI32LoopVar` now also returns its step.
- **Bound:** the other operand is a numeric literal, or the `.length` of a value the oracle types as a string, and
  `boundKeepsInt32` accepts the comparison, the bound and the step.
- **Writes:** nothing in the condition or the body writes or redeclares the counter (`findNamesWrittenInLoop`,
  closures included).
- **Name:** outside its proven loops, the function's own code does not refer to the name; for a `var` counter, nor
  does a nested function.

### Structure

| Module | Change |
| --- | --- |
| `src/ir/analysis/induction.ts` | `boundKeepsInt32(compare, counterOnLeft, bound, delta)` and `type CounterBound`: the bound rule moved out of `conditionBounds`, which now asks it. The one bound rule. |
| `src/ir/analysis/loop-shape.ts` | `detectI32LoopVar` returns `step`, `relation` (the f64 comparison; a token outside the map is the non-relational refusal) and `counterOnLeft`, so the bound proof reads them instead of re-deriving them; `numericLiteralValue` and `int32LiteralValue` exported as the one literal rule (`isIncreasingStep` uses it); `forLoopCounters(fn)` (the one walk over a body's own `for` counters) and `provenI32Counters(fn, oracle)` (the Prepared proof above, asking `boundKeepsInt32`). |
| `src/ir/analysis/i32-coerced-locals.ts` | `collectI32CoercedLocals(decl, proven?)`: with `proven`, the counters it trusts are exactly those and the literal walk does not run; without, today's literal rule (legacy codegen and the ordinary pipeline), through `int32LiteralValue`. |
| `src/ir/analysis/i32-slots.ts` | `planI32Slots(fn, mutatedLets, proven?)`: step (1b) reads `proven ?? forLoopCounters(fn)`; its own walk goes, and its `isFunctionLikeNode` copy gives way to `isFunctionScopeBoundary`. |
| `src/ir/i32-pure-bitwise.ts` | `computeI32PureNames(fn, proven?)`: the same; its own walk and its copy of the function-scope predicate go. |
| `src/ir/array-element-lowering.ts` | `planI32ArrayElements` passes `proven` to `planI32Slots`. |
| `src/ir/from-ast.ts` | On the Prepared producer, `lowerFunctionAstToIr`, `liftNestedFunction` and `liftClosureBody` compute `provenI32Counters` once per body and pass it on. No line added: the oracle each site derives is bound once. The `i32PureNames` doc comment names both counter rules. |

Removed: the matcher's own bound judgement on the Prepared path; the two copies of the counter walk
(`planI32Slots`' `collectCounters`, `computeI32PureNames`' visitor); `FUNCTION_SCOPE_KINDS` and `isFunctionLikeNode`,
copies of `isFunctionScopeBoundary`; the matcher's `isRelational` list and two copies of the int32-literal rule.

Not changed: `detectI32LoopVar`'s acceptance (the ordinary pipeline and legacy codegen still ask it, #8019), the IR
proof's verdicts (`conditionBounds` asks the same rule), `narrowCounters`, the middle end.

### Acceptance

1. `tests/issue-8018-prepared-loop-counter-bound.test.ts` (Prepared front door, standalone): the wrap program with
   `i++` and `i += 1` gives 10; a bound one past the start, bounds 2^31 - 1 and 2^31, `i <= n`, a negative start, a
   counter written in the body, a bound written in the body, every program in Problem: each equals Node. Kept: `i < 10`
   and `i < s.length` (`s: string`) keep an `i32` counter slot; the planner keeps the `i32` slot and the `i32` element
   inference for `out.push(i)` under `i < 10`. Runs on Node 25.9.0 and the default node, with the existing tests of
   the matcher and the proof.
2. `scripts/prepared-byte-identity.mts`, base and head: every changed row named, with why; only Prepared programs with a
   `for` counter under an unproven bound may change. JS environment: five loop programs compiled by the ordinary
   default-target pipeline are byte-identical.
3. `pnpm run check:ir-fallbacks` passes.
4. Acorn (corpus raw and `-O4`, 23/23 ASTs and 2/2 APIs; walls `--self-parse` in script and module form: 865 checks,
   0 abort bodies), and the loops whose counter turned f64, named.
5. Census on raw `acorn.wasm` base vs head, plus bytes, functions and globals of raw and `-O4`.
6. Paired timing (reported, not gated).
7. Scoped test262, IR path, standalone: `language/statements/for`, `built-ins/Array/prototype/{indexOf,lastIndexOf,join}`.
8. Quality: `check:compiler-boundaries:inventory`, `check:import-cycles`, size gates against `origin/main` with no
   grant, and `rg` showing `boundKeepsInt32` defined once with its two callers. `from-ast.ts` does not grow.

## Results

Measured on the branch at `a78472446a` + this change (round-1 review fixes included), base `a78472446a`, 2026-12-21.

| Item | Result |
| --- | --- |
| 1. Test | `tests/issue-8018-prepared-loop-counter-bound.test.ts` passes. With it, `i32-loop-inference`, `issue-3741-i32-slot-promotion` and `issue-4079-global-incdec-i32-slot` pass. `issue-1120` and `issue-1236` fail 5 tests identically on base `a78472446a`, on `f205ce4a3a` and on the head (ordinary-pipeline WAT expectations, not touched here). |
| 2. Byte identity | `scripts/prepared-byte-identity.mts`, all 805 rows, the gc, wasi and linear rows included: no row changed. No fixture program has a `for` counter under an unproven bound. Ordinary pipeline: five loop programs (the wrap program, `i < 10`, `i < t.length`, `i = i + 1` with `push`, a `var` counter counting down) at the default target, standalone and linear: byte-identical to base. |
| 3. `check:ir-fallbacks` | OK, no bucket grew. |
| 4-6. Acorn, census, timing | Not run on this head: the branch is behind main and the merge conflicts in four `src/ir/` files (#8181's sub-directories and #8049's carrier set). Run after that merge, on the merged head. |
| 7. Scoped test262 | Not run, for the same reason. |
| 8. Quality | `check-loc-budget`, `check-func-budget`, `check-coercion-sites`, `check:oracle-ratchet`, `check:dead-exports` pass against the fork point. Against `origin/main` they fail only on files this change does not touch (main grew them after the fork point); re-run after the merge. `boundKeepsInt32` is defined once (`induction.ts`) with two callers (`conditionBounds`, `boundIsProven`). |

Review round 1 (fresh context, head `f205ce4a3a`): SS1, QQ1-QQ5 fixed; QQ4's `char-read-loop` part and QQ7 rebutted.

Review round 2 (head `c4a4248d03`): QQ6 holds. Merging upstream main (`341c98131f`) conflicts in
`src/ir/bindings/identifier-read.ts`, `src/ir/from-ast.ts`, `src/ir/modules/module-bindings.ts` and
`src/ir/numeric/i32-pure-bitwise.ts`. Per the merge rule, that `src/**/*.ts` conflict is a `[CONFLICT]` task for a
senior developer, not resolved here. Status stays `in-progress` until the merge is done, items 4-8 are re-run on the
merged head, and the PR is open.
