---
id: 9188
title: "IR: functions compiled once are stored and linked before the whole-program passes"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [8635, 8584, 9187]
assignee: "ttraenkler/claude-function-objects"
# 2026-12-25: the command line opens the store where it reads its other options.
loc-budget-allow:
  - src/cli.ts
---

# #9188 — Link stored functions before the whole-program passes

Request (project lead, 2026-12-25): split the precompiled runtime into several
objects that are linked fine grained, with the same whole-program optimizations
as a normal build. Dependencies such as Node's modules and npm packages follow
the same way.

## Problem

Every build makes the runtime again. Measured 2026-12-25 on main `8f11aa5af`
(Node 22.24, 4 cores), a cold build of a program that prints one object takes
18.8 s, nearly all of it for the console library.

Linking finished Wasm avoids that, but the optimizer no longer sees across the
border: no inlining, no types from the caller, no removal of what only the
other side could prove unused. PR 8706 stores a library as a module prefix and
has to skip the last passes for that reason.

## Design

**The object is one function in the compiler's own IR, not Wasm.** The linker
is the compiler, and it links before the passes that look at the whole program.
This is the split that ThinLTO makes.

| Part | Role in a linker |
| --- | --- |
| text of a function (`relocatable-function.ts`) | section content |
| numbers for unit, binding and class identities and allocation sites | relocations |
| `FunctionSymbols` | symbol table |
| hash of stage, choices and text | content address, so equal functions are one object |
| `FunctionStore` | archive; one file per function on disk |

A *stage* is a run of passes that reads one function and nothing else. With a
store it answers from there. What reads the whole program (inlining, call
frequencies, integer ranges, tagged unions, unused functions) is not a stage
and always runs. So the output is the same by construction: a stored answer is
exactly what the stage would have returned for that input, and the input of
each stage already contains the effect of the whole-program passes before it.

A stage also changes three things beside the function, and its answer carries
them: allocation sites that are retired or merged, the GVN counters, and
whether the function is finished. A function with something the text cannot say
(a map, a recursive class shape) is compiled as before.

With `JS2WASM_VALIDATE_PREPARED=1` every hit is computed again and compared.

## Implementation Plan

1. `src/ir/function-objects/relocatable-function.ts`: text and back.
2. `src/ir/function-objects/function-stage.ts`: the store contract and
   `functionStage`.
3. `program-middleend-ir.ts`: the two inline `map` bodies become the stages
   "before inlining" and "after inlining". Their choices are listed in one
   place and are part of the key.
4. `src/cli-function-store.ts`: one directory per compiler build, one file per
   function. `--ir --cache-dir <dir>` turns it on.

Acceptance: byte-identical output with and without the store on both backends;
one mechanism for every stage and no copy of a pass; the pass order stays in
the middle end.

## Result

- The 805 proving programs (`tests/helpers/prepared-proving-programs.ts`) have
  the same bytes without a store, while it fills, and from it. The first build
  of a program finds about half of its functions already there (2,208 of 4,554
  questions over all programs).
- Size and speed of the output are therefore those of a whole-program build.
- Build time, 2026-12-25, in one process: printing one object 13.0 to 14.6 s
  without and 11.2 s with stored functions; Acorn 28.1 and 24.7 s. On the
  command line, start included: 16.7 and 15.1 s. A build that only fills the
  store takes as long as before.

Two findings on the way:

- Decoded functions are frozen from the leaves up. Sealing passes frozen data
  on by reference; without it the copy cost as much as the stage saved.
- The bytes of a program that folds `0 / 0` depend on the processor: x86 gives
  a NaN with the sign bit set, others do not, and the encoder writes either.
  The store keeps the bits. The compiler itself is unchanged here.

## Next

The two stages were 3.6 of 16.5 s. In order of measured size:

1. IR to neutral Wasm code per function (`fillPrimaryBody`) and the runtime's
   own functions in the physical ledger, which already have content keys
   (#8584) that are equal on both backends.
2. Source to IR, keyed by the source and the program facts it asks for.
3. Dispatch functions that list all built-ins of a program (`initialize`,
   `match`) differ in every program. Built from rows, the rows can be shared.
4. The first package: Node's `path`. Development builds link finished Wasm
   (#8635), optimizing builds take this way.
5. The directory is never cleaned: each compiler build adds one. Clean it when
   the store is on by default.
