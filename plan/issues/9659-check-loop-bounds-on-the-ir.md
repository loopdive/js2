---
id: 9659
title: "The IR decides which loops run in two copies"
status: done
completed: 2026-12-27
created: 2026-12-26
updated: 2026-12-27
priority: medium
horizon: m
complexity: M
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: ir
language_feature: compiler-internals
goal: ir-full-coverage
sprint: current
related: [3760, 7683, 8655, 9050, 9526]
---

# #9659 — The IR decides which loops run in two copies

## Problem

`for (let i = 0; i < n; i++) sum += list[i]` has a counter without an end, because `n` may be any number. So a loop gets
two copies behind the check `Math.abs(n) <= 2 ** 30` (#3760), and its counter is an i32 in the first one. The front end
decided this on the TypeScript source. That serves one source language only, and it goes by how a loop is spelled: a
`while` loop, a bound like `n / 2` or a counter that runs down gets no check. Nor does a bound whose type the source does
not say: that it is a Number is found later, on the IR (#9569).

Median time in ms for 200 runs over 1,000 elements with a bound of unknown type, Node 25.9, `optimize: 3`, 2026-12-27,
c6ae3daf18:

| Loop | V8 | linear | standalone |
| --- | --- | --- | --- |
| `for (let i = 0; i < n; i++)` | 0.14 | 1.08 | 2.03 |
| `for (let i = 0; i < n / 2; i++)`, reads `v[i * 2]` | 0.15 | 1.08 | 1.29 |
| `while (i < n)` | 0.15 | 1.08 | 1.44 |

A loop over two dimensions, `list[y * n + x]`, does not gain from that check: up to 2^30 for `n`, the product is no exact
Number any more. So it computes each index as an f64 and tests whether that is an integer.

## Implementation Plan

1. `src/ir/analysis/unproven-bounds.ts` (new): the counters of a loop that no range limits, and the bounds that would limit
   them. A bound may be computed in the loop from what no pass changes. `counter-conversions.ts` (new): what the loop makes
   integers of that comes from these counters.
2. `src/ir/passes/check-loop-bounds.ts` (new) chooses the loops: it asks the ranges by a trial whether a check saves a
   conversion. A loop where it does not stays as it is. All outermost loops of a function are tried at once, then the loops
   in those that did not gain in full. The trial tells the registry of allocations nothing. `checked-loop-copies.ts` builds
   the two copies, `bound-checks.ts` the checks.
3. Two checks: `abs(n) <= 2 ** 30`, and where that does not serve in full, whether `n` is an integer from 0 to 16,383,
   which makes `(y * n + x) * 4` an int32.
4. The first copy gets slots of its own, because `narrowIntegers` picks one representation for each slot. They take over
   what the variables hold, and hand back what something behind the loop or its next run reads
   (`outlives` in `analysis/loop-slots.ts`).
5. It copies with what other passes use: `CopyBudget`, `LabelRanges` and `LoopCopy` of `analysis/loop-copies.ts`, where
   `withoutInstructions` moves from `divisible-loop.ts`, and the users and plain slots of `packed/reading.ts`. The slots
   that a copy has for itself, with the values it takes and hands back, were written out in `usual-turns.ts` and
   `guarded-number-loops.ts`: `OwnSlots` does it for all three.
6. `program/guarded-number-loops.ts`: the copy for plain arrays hands back only what something reads behind it, by the
   same question (`outlives`). It handed back the counters of the loops in it too (#10125), as Numbers, and so they
   could not become integers.
7. The front end's copies go: `control-flow/checked-counter-loop.ts`, `analysis/counter-loop-copies.ts`, `CheckedBounds`
   and the parameter `checked` in the analyses of int32 locals and character reads.
8. A build with `prefer: "compact"` makes no such copies: `checksLoopBounds` in `shared/contracts/build-preference.ts`.

### Acceptance

- Behaviour is unchanged: random programs answer what Node does, also with `JS2WASM_IR_CHECK_PROOFS=1`.
- No loop gets slower, and the speed guard passes.
- Quality: the decision asks the ranges and names no source construct; one module per question; no second way to copy a
  loop.

## Result

Median time in ms, Node 25.9, `optimize: 3`, 2026-12-27, e4b81555ac before and with this change. `n` comes from
`JSON.parse`, so nothing says that it is a Number:

| Loop | V8 | standalone | linear |
| --- | --- | --- | --- |
| matrix product of 30 × 30, plain arrays, `a[i * n + k] * b[k * n + j]` | 2.14 | 15.11 → 3.24 | 15.26 → 4.38 |
| the same with typed arrays | 2.08 | 9.23 → 1.97 | 9.32 → 1.53 |
| four bytes of a pixel, `(y * w + x) * 4` | 0.38 | 4.18 → 2.66 | 4.24 → 2.89 |
| `u8[i * 4 + 3] = …` up to `n / 4` | | 0.131 → 0.056 | 0.121 → 0.052 |
| `v[2 * i] - v[2 * i + 1]` up to `n / 2` | | 0.318 → 0.074 | 0.338 → 0.093 |
| neighbours with a kernel, `f64[i + k] * w[k]` | | 0.130 → 0.053 | 0.147 → 0.043 |

- **198 programs of the glorp suite:** four change on each backend. Total size -0.11 % on linear memory and -0.03 % on
  WasmGC, the compile time is the same.
- **Acorn and Octane:** the speed guard finds nothing slower. Four of the Octane programs keep their code; Acorn on both backends, crypto
  and splay take the same time within 2 %.
- **Compile time of one large function:** 800 loops 2.6 → 2.7 s where each has its own counter, 3.3 → 4.7 s where all
  share one. The loops of a function are looked at up to 4,000 instructions, and 400 are copied.
- **Slower:** a loop over typed arrays that are objects of the realm, 21.5 → 22.8 ms on standalone. The functions that
  read those take the index as an f64, which is now converted. #10098 makes
  vectors of such arrays.

### Not done

- A counter that starts from an unproven number and runs down (`for (let i = n - 1; i >= 0; i--)`).
- `n | 0` as a size: nothing is unproven, but `y * n` may be past 2^53, so its index is still tested.
- A loop whose condition computes a value that the code behind it uses too keeps one copy. Value numbering makes that of
  a program that writes the same expression in both places, which is rare.

### Checks

- `tests/issue-9659-checked-loop-bounds.test.ts`: 34 programs, and a chain of 100,000 definitions. Each safeguard was taken out once, and a test failed.
- Random loops against Node on both backends, also with `JS2WASM_IR_CHECK_PROOFS=1`: about 80,000 calls, none wrong.
- Two reviews with fresh context. The second one found no wrong answer in 65 programs and 10,000 random calls, but a
  stack overflow on 1,600 loops in one function, exponential time on `t1 = t0 + t0; t2 = t1 + t1; …`, quadratic time in
  the number of loops, and a bound that made its loop slower because its computation was left in. All of this is changed.
  Of the points about the code, two are answered and not changed: `LoopConstants.staysTheSame` holds only for loops that
  write nothing but variables and elements, so it can't say here what is steady, and `countInstrs` counts something else
  than `sizeOf`.
