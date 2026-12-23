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
2. **Known bounds.** A bitwise operation is an int32 (`i < (n | 0)`, `i < n >> 1`). A `let` that is never written has the
   range of its initializer. The `length` of a name declared as a string counts as at most 2^30, since no JS engine has a
   longer one. So does that of an array in a function that starts as a literal and is only read and pushed to
   (`isFilledArray`), in a file that patches no prototype: no engine has memory for more elements. Any other `length` proves nothing: `a.length = 3e9` is
   allowed.
3. **Unknown bounds** (ADR-0023 B). A counter without a proof is a Number. Where that costs time, the loop is emitted
   twice behind one check: with int32 counters if every bound is at most 2^30, and with Number counters otherwise.
   - *Which loops* (`src/ir/analysis/counter-loop-copies.ts`): those that reach elements or characters by the counter, up
     to 150 syntax nodes each and 200 in one function. Everything else keeps one copy. No loop is emitted more than twice:
     a copy is not split again, and a loop stays whole around one that needs a check of its own.
   - *What is checked*: Numbers, and the `length` of an array of numbers in the loop's own condition. A name the lowering
     knows to hold a string needs no check: a loop that only strings bound has one copy, with int32 counters. Nothing
     may store into their names while the loop runs; before and after it is fine. An array counts only if the loop cannot
     raise a `length`: it holds nothing but numbers, strings and operators, and stores elements at its counters alone.
   - *What the check may read*: it must not fail where the loop does not. The loop itself reads at once what its own
     condition reads first. A branch of `?:`, an inner condition and what follows a call may never be read: from there only
     a name that surely has a value counts, since a `let` may be in its temporal dead zone (`isInitializedAt`) and an array
     may be missing. In front of a `length` stand only literals, the counter and Numbers the check reads too: any other
     operand may throw or run code when it becomes a Number.
   - The IR lowers the copies in `src/ir/control-flow/checked-counter-loop.ts`, the legacy path in
     `src/codegen/statements/checked-counter-loop.ts`.
   - A Number counter that starts at an integer and steps by integers always is one. Reading `a[i]` with it needs no test
     for a fraction (`readsAtInteger`), nor does a sum or product of such counters that stays finite: `x - x` is NaN for
     an infinite `x`.
4. **What a check proves holds inside its loop only.** A local declared outside may still hold what an earlier run of the
   general copy stored, so only locals declared in the loop gain int32 storage or an int32 name from the check.
5. **Compile time.** The proof asks for each expression once per check (`StaticIntegerRangeContext.known`), and a scope is
   walked once for the stores into all of its names. Without that, `i < (a ^ b ^ c …)` doubled the time per operand.
   A proof goes 500 levels deep, so a chain of a thousand constants does not use up the stack.
6. **Consumers.** The other analyses that kept their own lists of counter names ask the shared proof
   (`i32-coerced-locals.ts`, `i32-pure-bitwise.ts`, `array-element-typing.ts`).
7. **Older range of a counter as a bound.** `static-numeric-range.ts` took `i` for at most 4 in `i < 5` although the body
   stored into `i` by destructuring, a `for (i of …)` head or a direct `eval`, and also after the loop of a `var`. The scan
   `loopBodyMutatesIndexOrArray` now sees every store, and the range holds in the loop body only.

### Not covered

- `a.length = 1000` on a shorter array, then `a[i]` in a loop up to `a.length`, throws on the ordinary and the legacy path.
  It did before: the read trusts `length` to be backed by elements. The Prepared path is right.
- A `push` that one module puts on `Array.prototype` and that sets `length` past 2^30 by hand can still wrap the counter of
  a loop over a local array in another module, as before: `isFilledArray` looks at one file.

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

- 1084 loop programs, 960 of them random: two still differ from JS, both on the ordinary path, which throws for a store far
  past the end of an array. It did before.
- 800 random programs of loops over arrays and strings, with aliases, growth in the loop and a `length` set by hand: the
  Prepared path is right wherever it compiles. The ordinary and legacy paths fail 33 of them, all of which failed before
  (see Not covered).
- 28 benchmark modules on the Prepared path are byte-identical.

Time, best of 25 interleaved runs, in ms. The last column adds the faster ToInt32 of #8485, which a Number counter in
bitwise arithmetic needs:

| Loop, ordinary / legacy path | before | now | with #8485 |
| --- | --- | --- | --- |
| `s += a[i]`, `i < n` | 2.4 / 2.5 | 2.5 / 2.3 | 2.4 / 2.2 |
| `s += a[i]`, `i < a.length` | 2.3 / 2.4 | 2.3 / 2.4 | 2.3 / 2.4 |
| matrix product, `n` a parameter | 9.6 / 9.7 | 10.2 / 10.4 | 10.0 / 10.0 |
| `t.charCodeAt(i)`, `t` built before the loop | 3.2 / 3.1 | | 3.2 / 3.1 |
| `s += i`, `i < n` | 2.4 / 2.4 | 2.6 / 2.5 | 2.6 / 2.6 |
| `s = (s + ((i * 17) ^ (i >>> 3))) \| 0`, `i < n` | 2.1 / 2.1 | 7.8 / 22.8 | 3.5 / 3.8 |
| the same with a closure in the body | 2.4 / 2.4 | 20.5 / 22.4 | 3.8 / 3.9 |

Module size in bytes and compile time of a function that is nothing but loops with an unknown bound, ordinary path:

| Function | before | now |
| --- | --- | --- |
| 1 loop over `a[i]` | 385 | 540 |
| 10 loops over `a[i]` | 1286 | 2886 |
| 320 loops over `a[i]` | 37797, 1.5 s | 60291, 1.7 s |
| 320 loops without elements | 20048, 1.1 s | 23886, 1.0 s |

On the legacy path the 320 loops grow by 7 percent (132995 to 142547).

## Provenance

Surfaced while writing regression tests for #3741 (native i32 slot storage on
the IR path). Independently reproduced against `origin/main` before filing.
Deliberately **not** fixed as part of #3741 — that PR changes the IR path and
this is a legacy-path defect with its own blast radius; bundling them would
mix a performance change with a correctness fix in one review.
