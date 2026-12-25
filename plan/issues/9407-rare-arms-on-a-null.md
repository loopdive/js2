---
id: 9407
title: "The rare paths of a number array's access stand in the middle of the loop"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: M
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8977, 9115, 9151, 9313, 9412]
assignee: "ttraenkler/claude-octane"
loc-budget-allow:
  # 2026-12-25: the mark is a field of `if` and `if.stmt` and goes through their two emitters; both live in these files.
  - src/ir/builder.ts
  - src/ir/core/nodes.ts
---

# Rare arms branch on a null

## Problem

Each access of a proven number array (#9115) has a rare path for holes behind the end, growth and keys that are no index. It
stands inline and calls runtime functions. V8 does not know that it is rare, so it keeps its numbers in memory around the call,
in every pass of the loop:

```js
lastX = x[currentRow] = (x0[currentRow] + a * (lastX + x[++currentRow] + x[++lastRow] + x[++nextRow])) * invC;
```

### Measured on 48e5aff1b2

Hand-edited modules of navier-stokes, only the innermost loop of `lin_solve` (65 to 67 % of the program), CPU µs per run, minimum:

| The rare path of a read | min |
| --- | --: |
| inline (as built) | 5969 to 6403 |
| one call of a shared function | 5775 to 6092 |
| the same call, behind a `br_on_null` | 4665 to 4818 |
| a trap, which V8 knows to be rare | 4668 to 4711 |
| nothing at all (wrong where it is needed) | 4462 |

- **A shared function alone gains 2 to 5 %.** What costs is not the code but that V8 takes it for as likely as the other.
- V8 reads branch hints of a custom section (`src/emit/static-branch-hints.ts`), but Node 22 only behind a flag. With the flag and the static
  hints, navier-stokes goes from 5901 to 4247 and crypto from 10857 to 10258.
- Every V8 with WasmGC takes the null of `br_on_null` and `br_on_non_null` as unlikely, without any hint.

## Implementation Plan

1. An `if` of the IR and the neutral `if` can name a `rare` arm (`RareArm`, `src/wasm/model/instructions.ts`). It says nothing about results.
2. `src/ir/lowering/control-flow-instructions.ts` puts such an `if` at the end of a block of its own. `if` and `if.stmt` share one
   function for the arms and one for the branch; before, each had its own copy.
3. `src/wasm/physical/rare-arms.ts`, called by `neutral-to-gc.ts`: the condition becomes a reference, an i31 or null, and
   `br_on_non_null` goes to the frequent arm. This is the last step, so the program passes still see an ordinary `if`.
   Linear memory ignores the mark.
4. `proven-array-sites.ts` marks the read and the write of an element.

- **Quality criterion:** one module below 100 lines, no new instruction, no change of a program without such arrays.

## Result (2026-12-25)

Table of both issues: #9412. This one alone, after `wasm-opt -O4`, CPU µs per run, minimum / median, builds alternating:

| Program | base 48e5aff1b2 | here |
| --- | --: | --: |
| navier-stokes | 5942 / 6030 | 4765 / 4932 |
| crypto | 10907 / 11809 | 10262 / 15958 |

The medians of crypto jump between two speeds, as #9313 describes; the minimum was 10.2 to 10.3 ms in four series.

### Tried and dropped

- The mark on the test that a receiver is null: navier-stokes 4748 to 5367. V8 has to load the reference for the test.
- The mark on the step of an index that is unknown (#9313): no difference in navier-stokes, none in crypto.
- A shared function for the rare paths: see the table. It would only make the modules smaller.
- The vector's data as the reference that is null: 4744 against 4930 with an i31. Too special for 4 %.

## Review (2026-12-25, fresh context)

No wrong result found: 400 random bodies on WasmGC and in linear memory, 45 random programs of five loops each against node, and programs with
break, continue, throw, return, `finally`, a generator, an async function, inherited elements and a setter on `Array.prototype`.

- **Duplicate, fixed:** the copy of a body for one block more existed twice, in `rare-arms.ts` and, for `br` and `br_if` alone, as `rebase` in
  `ascii-word-values.ts`. Both use `src/wasm/model/branch-targets.ts` now. navier-stokes, crypto and Acorn keep their bytes.
  `bumpBranches` in `exception-control.ts` stays: it changes its input in place and moves by several blocks.
- **Tests, fixed:** the generator had its fuel test twice, no `br_if` and no linear memory; jumps out of arms had no program of their own.
- **Open, speed only:** `split-numbers.ts` drops the mark where it splits an `if` for the number in a boxed result. An array of numbers gives an
  f64, which that pass leaves alone.
