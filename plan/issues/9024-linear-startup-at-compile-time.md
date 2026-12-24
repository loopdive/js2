---
id: 9024
title: "Linear backend: top-level code runs while compiling, and the module begins with its result"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: performance
area: compiler
goal: performance
related: [6936, 8381, 8513, 8531]
---

# #9024: run a linear program's start while compiling

This is part 2 of #6936, which left it to an issue of its own.

## Problem

Each instance of a module builds the realm and runs the program's top-level code again, with the same result every
time. Acorn's setup (token tables, keyword patterns, Unicode tables) takes longer than parsing a small file with it.

## Implementation Plan

A linear module has no imports (`lowerToLinearMemory` refuses them). So it reads no clock, no input and no entropy, and
its start always leaves the same state. Nothing has to be proven about the source: the compiler starts the module once
and stores what is left.

| Module | Change |
|---|---|
| `linear/evaluated-startup.ts` | new: starts a copy of the module that exports its state and counts its steps, then writes the new module without the start function and without the code only it needed |
| `linear/live-heap.ts` | new: copies the objects that can still be reached, with the declared types, and moves them together behind the static data |
| `linear/memory-image.ts` | new: growing a memory image and cutting it into segments, split off from `static-image.ts`, which now shares it |
| `linear/module-lowering.ts` | says what the globals and the memory of the started program mean |
| `linear/declared-types.ts` | `isReference` moves here from `memory-regions.ts`; the copy needs it, too |
| `compiler/prepared-lowering.ts` | emits and instantiates the copy; without WebAssembly in the host the start stays where it is |

The start stays at run time when it

- throws or traps;
- takes more than 400 million instructions (64 copied bytes count as one) or 256 MiB;
- leaves objects that would add more than a third to the module. 64 KiB are always allowed, 1 MiB is the most.

The size limit weighs bytes against time: a string of 9,000 pieces saved 3.7 ms of start for 844 kB. A build option for
compact output can set it to zero.

The limits count instructions and bytes, not time, so machines agree on them. Two things still depend on the compiler's
host: without WebAssembly, or when deep recursion overflows its stack, the start stays at run time. Both modules behave
the same.

A copy without the garbage is necessary: Acorn's start leaves 3.2 MB in memory, of which 1.0 MB is in use, static data
included.

Not covered: WasmGC output, whose objects a host cannot read back; `deferTopLevelInit`, where the host decides when
top-level code runs; programs without any object, which have no memory.

Acceptance:

- programs of every kind agree with Node over several calls, and a second instance begins like the first;
- a start that must stay at run time does;
- WasmGC output is unchanged;
- code quality: one concern per module, and the segment splitting and the reference test exist once.

## Result

Median of 15 instances, cloud VM with 4 cores, main `781884879`, module as emitted (no wasm-opt). "Start" is
instantiation including top-level code. The program parses one line with Acorn 8.

| | Before | After |
|---|---|---|
| Acorn, Node 22: start | 29.5 ms | 0.5 ms |
| Acorn, Node 22: compile, start and first parse | 105 ms | 56 ms |
| Acorn, Wasmtime 51: start | 2.87 ms | 0.05 ms |
| Acorn, module | 2,565 kB (483 kB gzip) | 2,805 kB (513 kB gzip) |
| CRC table, Node 22: start | 0.25 ms | 0.08 ms |
| CRC table, module | 40.9 kB | 32.0 kB |

The compile time of Acorn does not change measurably (39 to 43 s before, 35 to 38 s after, noise included).
Acorn parses its own source to the same tree as in Node.

## Review

A review with fresh context ran 34 programs against Node and found no wrong result that the unchanged compiler does not
have, too. Fixed from it: steps were counted per loop pass, so a long loop body could compile for 113 s (now 1.5 s); the
size limit came after the copy (1.5 million objects: 15 s, now 0.6 s); the size limit had no relation to the module;
`constant`, page count and buffer growth existed twice; a compiler error in the started copy was swallowed.

Kept: `withoutUnreachableCode` resembles the sweep in `src/codegen/function-reachability-sweep.ts`. That one belongs to
the direct code generator, which is being removed, changes its module in place and resolves another kind of handle.
