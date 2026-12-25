---
id: 9460
title: "Branch hints: the code behind a loop is not rare, and an array element is there"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-25
priority: high
horizon: s
feasibility: easy
task_type: performance
area: ir
goal: performance
related: [8977, 9402, 9407, 9417]
assignee: "ttraenkler/claude"
---

# Branch hints: the code behind a loop is not rare, and an array element is there

## Evidence

The sum of an array of numbers, 20 million elements, on linear memory at `-O4` (25 December
2026, x64, Node 25.9.0, best of five):

| | ms |
| --- | ---: |
| js2, linear memory | 42 |
| js2, WasmGC | 14 |
| the same JavaScript in V8 | 11 |

The machine code of the linear program reads and writes the counter, the sum and the array
from the stack in every round. Two things cause that, and each alone changes nothing:

1. V8 calls every block rare that only rare branches lead to, up to the end of the function.
   It keeps no value in a register there. The rules of #8977 and #9402 call it rare to leave a
   loop, so everything behind the first loop of a function is rare for V8, the second loop too.
2. The compiler knows that the element of a proven array is nearly always there (`rare`,
   #9407). WasmGC turns that into a branch on null. Linear memory drops it, and the rules do
   not guess it, because the rare arm is large.

## Implementation Plan

**Target structure**

- `src/emit/branch-hint-section.ts` (new) is the one place that knows the form of the section
  `metadata.code.branch_hint`. The emitter and `branch-hints.ts` both write through it.
- The encoder keeps the hints of the code it holds (`WasmEncoder.branchHints`). Code that
  stands in several places is copied with its hints (`WasmEncoder.code`).
- `emitBinary` writes the section for every `if` with a `rare` arm. A part of a module and a
  relocatable module get none, because nothing there would correct the function index.
- wasm-opt carries the section along. `applyStaticBranchHints` keeps what the module says and
  guesses only the rest.
- `static-branch-hints.ts`: no guess where one way leaves a loop and the other does not. The
  decoder now gives the depth of each `br` and `br_if`, so the rule knows which loop a jump
  leaves, also where it lands at the end of one. The old rule took any `br` at the end of a
  loop for the one that goes round.
- The comparison of two values is back, which #9402 had dropped: `index < length` holds, and
  `limit < address` does not. What the limit of a memory area is compared with comes out of a
  global, and that tells the two apart.

**Acceptance criteria**

- The array sum takes less than 25 ms, and no program of Octane gets clearly slower.
- One test row per rule, and tests that a hint of the compiler survives the optimizer.
- Quality: one writer and one reader of the section, no second walk over the instructions in
  the emitter.

## Result

The array sum takes 21 ms.

What the compiler knows of the arrays counts most where proven arrays do the work. CPU time of
programs that this branch builds against those of main `787afbb14`:

| Program | Change |
| --- | ---: |
| navier-stokes | −23.2 % [−26.0 … −20.2] |
| crypto | −1.0 % [−2.8 … 0.7] |
| raytrace | −6.2 % [−7.4 … −5.0] |

The rules alone: change of CPU time against the hints of main on the same `-O4` module, which
main built and which therefore has no hints of the compiler. Negative is faster. Median of paired blocks, 95 % interval over the processes in square brackets (3 pairs of
processes, 4 for the first two rows).

| Program | Change |
| --- | ---: |
| numbers in arrays, `for … of` | −15.6 % [−17.7 … −14.7] |
| sieve of Eratosthenes | −2.3 % [−9.2 … 1.5] |
| raytrace | −3.0 % [−3.5 … −2.6] |
| Acorn | −2.2 % [−3.3 … −1.5] |
| navier-stokes | −1.6 % [−2.2 … −1.1] |
| `bench_fib` | −1.2 % [−13.1 … 0.0] |
| deltablue | −0.5 % [−1.2 … 0.6] |
| `bench_string` | −0.4 % [−2.1 … 2.6] |
| crypto | 0.0 % [−0.6 … 0.2] |
| `bench_loop` | 0.8 % [−0.4 … 1.9] |
| splay | 1.0 % [−14.2 … 17.3] |
| richards | 1.1 % [−0.2 … 2.7] |

- Without the comparison of two values Acorn gains 0.9 % and raytrace 1.9 %.
- In recorded runs of Acorn, six Octane programs and two small loops, `i32.ge_u` of two values
  was true in 0.1 % of the runs, `i32.le_u` in 4 %, and a comparison with a global in 9 %.
- Finding the hints takes 115 ms for Acorn instead of 65 ms. The whole `-O4` run takes about
  a minute.

## Not covered

- Runtime helpers written by hand do not say `rare` anywhere. With measured directions for
  all branches Acorn takes about 3 % less time.
- The check for collected memory in every round of a loop costs the array sum another 9 ms.
