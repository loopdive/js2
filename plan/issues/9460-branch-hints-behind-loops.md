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
- `static-branch-hints.ts`: no guess where one way leaves a loop and the other does not.
  `loop-exits.ts` (new) answers which loop a jump leaves, also where it lands at the end of a
  block that itself jumps on. The old rule took any `br` at the end of a loop for the one that
  goes round.
- A build for size keeps no hints: `optimize.ts` drops those that wasm-opt carries along.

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
main built and which therefore has no hints of the compiler. Negative is faster. Median of
paired blocks, 95 % interval in square brackets (3 pairs of processes).

| Program | Change |
| --- | ---: |
| numbers in arrays, `for … of` | −15.3 % [−26.0 … −3.7] |
| raytrace | −2.9 % [−3.6 … 0.9] |
| Acorn | −1.4 % [−2.2 … −0.6] |
| navier-stokes | −1.1 % [−1.8 … −0.3] |
| deltablue | −0.9 % [−2.0 … 0.8] |
| crypto | −0.2 % [−1.2 … 0.7] |
| richards | 0.0 % [−1.2 … 0.4] |

- Loop exits that still get a guess: 7 of 794 in Acorn (main 689), none of 183 in navier-stokes
  (main 177), none of 206 in raytrace (main 200).
- Finding the hints takes 101 ms for Acorn instead of 65 ms. The whole `-O4` run takes about
  a minute.

### Tried and dropped

The usual answer of the comparison of two values (`index < length` holds, `limit < address` does
not). It changed no program by more than its interval: Acorn −1.9 % with the rules and −1.4 %
without, raytrace −4.0 % and −2.9 %, all others within 0.3 %.

## Review

A review agent with fresh context read the diff and the plan and tried to prove that the goal was
not met. Fixed: only the exits of the innermost jump were recognised as leaving a loop; an
`unreachable` behind a block counted as the end of the function; builds for size kept the hints of
the compiler; two near-identical walks over the exits (now `LoopExits`); the comparison rules had no
measured gain (dropped). Left: `inspectWasmCode` refuses a module that already has a hint section,
which only a caller outside the pipeline can hand it.

## Not covered

- Runtime helpers written by hand do not say `rare` anywhere. With measured directions for
  all branches Acorn takes about 3 % less time.
- The check for collected memory in every round of a loop costs the array sum another 9 ms.
