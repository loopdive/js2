---
id: 9526
title: "On the IR path, integers are picked on the IR alone"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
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
related: [3758, 3760, 7683, 8891, 8892, 9356]
---

# #9526 — on the IR path, integers are picked on the IR alone

## Problem

The IR path decides twice which numbers are computed and stored as an i32. The front end does it by proofs on the
TypeScript source (`planI32Slots`, `computeI32PureNames`), and `narrowIntegers` does it later by ranges on the finished
IR. The early choice serves one source language only: the Python front end has the late one alone. It also makes the IR of
one program depend on how the source spells a loop.

Measured on main d2ee0c1967 (2026-12-25), with the early choice of variables switched off: 805 of 805 programs of
`scripts/prepared-byte-identity.mts` and seven of the eight programs of the speed guard keep their bytes. Octane's Splay
does not, and small programs show why. The late choice does not see

1. a bound that was checked in front of the loop (`Math.abs(n) <= 2 ** 30`, #3760): only the source proof knew it;
2. what a variable holds that is written inside `try` or `switch`: the SSA view over slots gave it up.

## Implementation Plan

1. `src/ir/analysis/checked-magnitudes.ts` (new): how far from 0 a number is behind a branch that checked it, also for a
   sum, a difference or a product of such numbers. `IntegerRanges.limitOf` asks it where the bound of a loop has no range
   of integers.
2. `src/ir/analysis/slot-ssa.ts`: `switch` and `try` with `catch` and `finally` get their own walks, next to the one for
   loops. A handler starts with any definition that its block can leave.
3. `narrowIntegers`: `x | 0` of a number that has a word is that word. The early choice of int32 names hid this gap.
4. The front end's proofs on the source, and the question whether a function needs them, sit in one module,
   `src/ir/numeric/early-words.ts`, moved out of `from-ast.ts`. A function that suspends keeps the early choice, because
   `narrowIntegers` leaves it out.

Not in this step: the decision which loops get a second copy behind a check stays in the front end, and so do the i32
counters of the character-read loops. The ordinary pipeline does not run `narrowIntegers`; it keeps the early choice.

### Acceptance

- Behaviour is unchanged: random programs answer what Node does, also with `JS2WASM_IR_CHECK_PROOFS=1`.
- No variable that was an i32 before is an f64 now, in the programs above and in the shapes of the new tests.
- The speed guard passes.
- Quality: one place asks which lane picks late, no copy of a proof, nothing in the backends, `from-ast.ts` shrinks.

## Result

- 797 of the 805 programs of the byte comparison keep their bytes. The other eight have a counter that is written inside
  `try` and is an i32 now.
- Speed guard against main d2ee0c1967: all eight programs pass. Splay varied between runs, so it was timed 20 times in
  both orders: 3.02 ms before, 2.98 ms after. The programs of Octane get about 600 bytes smaller, Acorn 34 and 211 bytes
  larger.
- 9,198 calls of random functions with loops, `try` and `switch` answer what Node does, half of them compiled with
  `JS2WASM_IR_CHECK_PROOFS=1`. 325 files of test262 (`try`, `switch`, loops, bitwise operators, `map`, `indexOf`) on the
  IR path: 324 pass before and after, the same one fails.
- A review with fresh context found two errors that the first version had and one loss: a loop left by `i * i > n` behind
  a checked bound was taken to end at once, `Number(b) | 0` as an index stopped the compiler, and functions that suspend
  lost their i32 arithmetic. All three are fixed, each has a test, and the random programs now contain the first two.
- After the merge of PR 9356 (head 30c49eb86e, 2026-12-26) the byte comparison and the speed guard say the same. Acorn on
  WasmGC, 104 runs of each build: 25.60 ms before and after.
- That merge also repairs `JS2WASM_IR_CHECK_PROOFS=1`: it did not compile a program with a remainder of integers, which is
  an i64, and it trapped on a negative zero where nothing tells it from 0. 1,302 calls of random programs that check
  their proofs answer what Node does.
