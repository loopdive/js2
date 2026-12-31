---
id: 9535
title: "C on the shared IR: Karpathy's train_gpt2.c runs unchanged"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: l
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: c
goal: ir-full-coverage
sprint: current
related: [9491, 8495, 8837]
import-cycles-allow:
  - frontend->ir: 52 # 2026-12-25 (#9535): +7 on main's 45; a frontend builds IR; nothing in src/ir imports src/frontend/c, so no cycle of files grows
loc-budget-allow:
  # 2026-12-25: +45, the interfaces of memory.load/store/bulk/grow; the kind gate reads all instructions from this file.
  - src/ir/core/nodes.ts
  # 2026-12-25: +1, the four memory methods are made up for by shorter vector methods.
  - src/ir/builder.ts
---

# C on the shared IR

## Problem

The project lead asked for Karpathy's GPT in C (llm.c, partly CUDA) to be compiled through our IR. The first step is the
CPU program, `train_gpt2.c`, without a change to it. The second, the CUDA version on WebGPU, builds on the same
frontend and has its own issue.

The IR had what JavaScript needs: `f64`, `i32`, objects. C needs `f32`, whole 64-bit integers, and memory that it
addresses itself.

## Implementation Plan

**The core gets what every language with numbers of a width needs**, not something for C:

- `src/ir/core/machine-operators.ts`: one table of operators with their operand and result kinds. The verifier and
  the speculation analysis read it. An operator is one row there, one in the folds and one in the opcode tables.
- `src/ir/core/memory-access.ts`, and the instructions `memory.load`, `memory.store`, `memory.bulk`, `memory.grow`. The
  memory is the module's own. No object of the runtime lies in it, so an address and a reference never name the same
  place, and the effects have one memory kind, `addressed`.
- Linear memory only for programs without heap objects. The backend refuses the mixture.

**The frontend** `src/frontend/c/` has one module for each concern (see its README). The C library is C, over WASI.

**Shared with the Python frontend.** `src/frontend/program-input.ts` (inventory, start-up and callables of a source that
is not TypeScript) and `src/compiler/source-program.ts` (prepare and emit it). `compilePython` uses the second one from
here on. Its frontend can take the first once #9497 and #9504, which rewrite `python/program.ts`, are on main.

**Simplified on the way.** The operator kinds leave `verify.ts` for `operator-kinds.ts`; the runtime calls in
`lowerIrFunctionBody`, the dependency cases of `extern.*` and the vector methods of the builder lose their duplicates.

**Acceptance.**

1. `train_gpt2.c` compiles unchanged and its loss at every step is that of clang's program.
2. The fixtures print what clang's programs print, as Wasm and as native programs.
3. What is not supported is refused with its place.
4. JavaScript output stays byte-identical.
5. Code quality: one concern per module, tables instead of repeated branches, no function near the size budget.

## Result (2026-12-25, base cbd3e5fb)

- `train_gpt2.c` (llm.c, unchanged) trains 41 steps. With a small model (2 layers, 64 channels, random weights) every
  loss is within 0.000001 of the program of clang 18; 41 of the 46 lines are equal, and the rest differs by the last bit of `exp`,
  `pow` and `tanh`. The sampled text is the same.
- Median time of a step in ms, programs run in turn, a cloud box with 4 cores, one thread, timing varies by some ms:

| | clang -O3 -march=native | our native program | our Wasm in Node 22 |
| --- | ---: | ---: | ---: |
| first version | 30–31 | 46–53 | 107–128 |
| after the work on speed | 33 | 34 | 93 |

  clang ran with `-fno-math-errno -ffp-contract=off`. Compiling takes 3 s. Wasm has no vectors yet; that is #8495.
- With the full size of GPT-2 (124M parameters, random weights) the losses agree with clang's to 0.000001 as well.
- 1,500 random expressions of all arithmetic types print what clang prints, on variables and on constants.
- The comparison found a fault of the core: `i32.mul` on two constants rounded its product to 53 bits before it took the
  low 32. The fold now uses `Math.imul`.
- JavaScript output: all 805 programs of `scripts/prepared-byte-identity.mts` have the same outcome as on the base.
- Tests: `tests/issue-9535-c-frontend.test.ts`.

### Where the first version lost its time

Measured per function over 41 steps, in ms:

| function | clang | first version | now | cause |
| --- | ---: | ---: | ---: | --- |
| `gpt2_update` | 11 | 427 | 10 | `powf(beta, t)` and the pointers of the model again for every weight |
| `matmul_forward` | 2281 | 3008 | 2378 | eight sums in an array in memory, which the other pointers could reach |
| `softmax_forward` | 237 | 787 | 462 | `expf` calculated a full `double` result |

- **Alias.** `memory.load` and `memory.store` take `alias: "same"`, the promise that only accesses of the same store
  instruction touch the place. Effects have one memory kind for each. The default promises nothing.
- **Hoisting.** `hoist-invariants.ts` moves a load behind the test whether the loop runs, as it did for intrinsics.
- **Inlining.** A function that returns at its end does so with the block's terminator, which the inliner needs. Changes
  of a float's width do not count towards its limit, so `powf` fits.
- **Small arrays** become variables in the frontend, because only there it is known that no pointer reaches them.

### Review

A reviewer with fresh context looked for programs that go wrong, and found 13 that were accepted with a wrong result and
five that were refused or trapped. The shared passes of the IR were sound; the faults lay in the frontend and its
library. All but two are fixed, with a test in `tests/fixtures/c/rules.c`: variables are told apart by an identity
instead of their name, `strtod` is exact, `#if` has 64 bits, clang's order of evaluation holds. The two that stay are in
the README: constants of `float` round twice, and a `switch` over 64 bits is refused.

Findings that were not followed: the casts of an operator to `Instr` in the emitters stay, because TypeScript does not
compare a union of so many operators with the instructions; an integer division by a constant is not hoisted on its own,
because engines multiply instead.
