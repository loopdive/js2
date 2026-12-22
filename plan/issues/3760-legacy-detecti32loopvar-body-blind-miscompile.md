---
id: 3760
title: "legacy detectI32LoopVar promotes a for-counter without inspecting the loop body — a non-integer assignment to the counter silently truncates and changes the iteration count (wrong answer, not a crash)"
status: done
sprint: current
created: 2026-07-28
updated: 2026-12-22
completed: 2026-12-22
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: correctness
area: codegen
language_feature: loops
goal: core-semantics
depends_on: []
related: [1120, 1236, 3419, 3734, 3741, 3907, 7682, 7683, 8416]
assignee: "ttraenkler/claude-ir-dependence"
---

# #3760 — legacy `detectI32LoopVar` is body-blind: assigning a non-integer to the counter miscompiles

## Summary

`detectI32LoopVar` (`src/codegen/statements/loop-analysis.ts:20-78`) decides to
store a `for` counter in a native i32 local based **entirely on the loop
head's syntactic shape** — initializer is an integer literal, condition is
`i < EXPR`, incrementor is `i++`/`i--`/`i += INT`. It never inspects the loop
**body**. If the body assigns a non-integer value to that same counter, the
value is silently truncated to i32 on every write, which changes how many
times the loop runs.

This is a **wrong-answer** bug in the legacy AST-direct codegen path, not a
crash or a compile error.

## Reproduction

```ts
export function part(n: number): number {
  let t = 0;
  for (let i = 0; i < 10; i++) {
    i = i + n; // non-integer write to the promoted counter
    t = (t + 1) | 0;
  }
  return t;
}
```

Measured directly (compile → instantiate → call), 2026-07-28 against
`origin/main`:

| input       | JS (correct) | IR path | legacy path  |
| ----------- | ------------ | ------- | ------------ |
| `part(0.5)` | 7            | 7 ✅    | **10** ❌    |
| `part(0.25)`| 8            | 8 ✅    | **10** ❌    |
| `part(0.1)` | 10           | 10 ✅   | 10 ✅        |
| `part(1.5)` | 4            | 4 ✅    | **5** ❌     |

Legacy is wrong on 3 of 4 inputs. The IR path is correct on all of them
(#3741's `planI32Slots` rejects this binding because its producibility check
requires every write to lower to an exact i32 — `i + n` for a `number` `n`
cannot, so it simply isn't promoted).

`part(0.1)` agreeing is a coincidence, not a partial correctness: `0.1`
accumulates slowly enough that both truncated and untruncated runs happen to
reach the bound in 10 iterations.

## Why it happens

`detectI32LoopVar` returns `{name, initValue}` purely from the head shape:

- initializer: single decl, identifier, integer-literal init in i32 range
- condition: `i </<= EXPR` or `EXPR >/>= i`
- incrementor: `i++`, `++i`, `i--`, `--i`, `i += INT`, `i -= INT`

Nothing in it walks `stmt.statement`. Once the counter is in an i32 local,
the body's `i = i + n` compiles as a truncating store, so the fractional part
is discarded each iteration and the counter advances faster than JS
semantics require.

This is the same class of gap #1236 already hardened `collectI32CoercedLocals`
against for regular locals (that analysis *does* examine every write and
excludes `+`/`-`/`*` from the safe-to-promote set precisely because a
non-truncated sum is not i32-safe). The **counter** path never got the same
treatment — it predates / sits beside that hardening.

## Scope of impact

Legacy is still the fallback path for every function the IR selector rejects,
so this is live in shipped output, not dead code. The shape required to hit it
is narrow (a body that assigns a *non-integer* to the loop counter itself,
rather than to a separate variable), which is presumably why it has gone
unnoticed — but when hit it produces a silently wrong result with no
diagnostic.

## Suggested fix

Make `detectI32LoopVar` body-aware: reject the promotion when the loop body
contains any assignment to the counter whose RHS is not provably an exact
int32. The machinery already exists — `collectI32CoercedLocals`'s
`isI32SafeExpr` is exactly this predicate, and #3741 extracted it into a pure,
dependency-free module (`src/codegen/analysis/i32-coerced-locals.ts`), so
`loop-analysis.ts` can import it without an import cycle.

Conservative alternative if that proves fiddly: reject whenever the body
assigns to the counter at all (beyond the incrementor). Loops that reassign
their own counter mid-body are rare enough that the lost optimization is
cheap, and correctness is the priority.

## Extended scope (2026-12-22): the bound

The head is not enough either. `detectI32LoopVar` accepts any bound, so a counter also wraps when the bound or the step
takes it past 2^31. #7683 names this defect ("the syntax matcher is unsound for an unbounded limit"). It is on every
pipeline, not only on the legacy one, and it is silent: the loop never ends, or it computes with negative numbers.

```ts
for (let i = 0; i < 3000000000; i += 500000000) {} // never ends
for (let i = 2147483640; i <= 2147483647; i++) {} // never ends
for (let i = 0; i < n; i += 500000000) {} // never ends for n = 3e9
```

## Implementation Plan

1. **One proof.** `src/ir/analysis/loop-counter.ts` takes over `detectI32LoopVar` from `loop-shape.ts`. A counter is an
   int32 if it starts at an int32 literal and steps by an integer literal, if the last value its bound lets through still
   fits after one more step, and if every other store into it is a step or an int32 literal with room under the same
   bound. A direct `eval` or a `with` in the loop refuses. A `var` counter that only loops starting it name, and that
   they only step or set to an int32 literal, is proven per loop, as for `let`. Any other, and every one in a generator
   or async function, needs the proof of every loop and store of its function. The arithmetic on the bound
   (`counter-bounds.ts`) is shared with the IR proof of #7683 (`induction.ts`), which accepts what it did before.
2. **Known bounds.** A `.length` counts as at most 2^30. A bitwise operation is an int32 (`i < (n | 0)`, `i < n >> 1`).
   A `let` that is never written has the range of its initializer.
3. **Unknown bounds** (ADR-0023 B). For `i < n` with an `n` that is never written, `Math.abs(n) <= 2 ** 30` is checked once
   before the loop. The loop is emitted twice: with int32 counters, and with Number counters for a greater bound or NaN.
   Loops inside share the check. No loop is emitted more than twice: a copy is not split again, and a loop stays whole
   around one that needs a check of its own. The rule is in `src/ir/control-flow/checked-counter-loop.ts`; the legacy
   lowering uses it through `src/codegen/statements/checked-counter-loop.ts`.
4. **What a check proves holds inside its loop only.** A local declared outside may still hold what an earlier run of the
   general copy stored, so only locals declared in the loop gain int32 storage or an int32 name from the check.
5. **Consumers.** The other analyses that kept their own lists of counter names ask the shared proof
   (`i32-coerced-locals.ts`, `i32-pure-bitwise.ts`, `array-element-typing.ts`).

6. **Older range of a counter as a bound.** `static-numeric-range.ts` took `i` for at most 4 in `i < 5` although the body
   stored into `i` by destructuring, a `for (i of …)` head or a direct `eval`, and also after the loop of a `var`. The scan
   `loopBodyMutatesIndexOrArray` now sees every store, and the range holds in the loop body only.

### Not covered

- A `.length` above 2^30 that a program sets by hand (a sparse array, `{ length: 3e9 }`) can still wrap a counter with a
  large step, as before.
- These loops now have a Number counter unless their bound is known, and are slower than with the unsound int32 one: a
  loop that creates a function or class, holds a tagged template or (on the IR path) a counted string append, or has more
  than 400 syntax nodes; and a bound that is written somewhere, such as a module variable with a setter.

## Acceptance criteria

- [x] `part(0.5)` / `part(0.25)` / `part(1.5)` above return the same values on
      the legacy path as on the IR path and real JS.
- [x] A regression test asserting legacy == IR == JS for a counter mutated
      in-body with a non-integer, including `+=`, direct assignment, and a
      compound-assign form.
- [x] Loops that do *not* mutate their counter in-body still get the i32
      promotion (no perf regression on the common shape — check the emitted
      `.wat` still uses `i32.lt_s`/`i32.add`, not just that tests pass).
- [x] Equivalence suite shows no new failures (checked on the test files next to this change, see Results; CI runs all).

## Results (2026-12-22)

Compared with the branch this one starts from (#8416), on the ordinary, legacy and Prepared paths.

- 1084 loop programs, 960 of them random: two still differ from JS on every path (the `.length` above 2^30), and two throw
  on the ordinary path for a store far past the end of an array. All four did so before.
- 4088 programs of an older corpus: none that was right is wrong or refused now, 32 wrong ones are right.
- 28 benchmark modules and Acorn on the Prepared path are byte-identical; Acorn has 23 of 23 exact ASTs.
- Tests next to the change: no new failure among 774 and 379 tests; the failures there are the same without the change.
- Compile time with 320 loops in one function: 7.0 s, before 4.3 s. Module size about doubles for a function that
  consists of loops with an unknown bound.
- An almost empty loop with a closure in its body takes about 10 times longer than before.

## Provenance

Surfaced while writing regression tests for #3741 (native i32 slot storage on
the IR path). Independently reproduced against `origin/main` before filing.
Deliberately **not** fixed as part of #3741 — that PR changes the IR path and
this is a legacy-path defect with its own blast radius; bundling them would
mix a performance change with a correctness fix in one review.
