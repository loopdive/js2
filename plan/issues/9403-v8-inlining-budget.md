---
id: 9403
title: "Functions that nobody calls make V8 inline as much as it can"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-25
priority: high
horizon: s
feasibility: easy
task_type: performance
area: emit
goal: performance
related: [9027, 9059, 9402]
assignee: "ttraenkler/claude"
---

# Functions that nobody calls make V8 inline as much as it can

## Evidence

A change that only removed code from a module (33 small functions that nothing used any
more) made the `crypto` program of Octane 23 to 29 % slower on WasmGC. Its hot functions
were byte for byte the same.

V8 copies functions into their callers while it optimizes. How much it may copy depends
on the whole module (`InliningTree::BudgetScaleFactor` in `src/wasm/inlining-tree.h`,
the same in V8 14.1 of Node 25.9.0 and on V8's main branch on 25 December 2026):

- V8 counts the functions with a body of less than 50 bytes (`kSmallFunctionThreshold`
  in `src/wasm/module-decoder-impl.h`).
- If at least half of all functions are that small, it takes the full budget. If at most
  a quarter are, it takes the smallest one. In between the budget grows evenly.

The reason given there is that a module with few small functions comes from a toolchain
that has inlined already. Ours has: Binaryen copies the small ones and then drops them.
But only V8 knows which of the remaining calls run often, so it still has work to do.

Share of small functions in our `-O4` modules: 40 to 46 % for the programs of Octane on
WasmGC, 35 to 41 % on linear memory, 48 % for Acorn on linear memory.

## Implementation Plan

**Target structure.** One new module, `src/emit/inlining-budget.ts`, called as the last
step of `optimizeBinaryAsync`. It appends functions that nobody calls until half of all
functions are small. V8 compiles a function when it is first called, so they are never
compiled.

- Their body is `unreachable`, which is valid for every type. They take the type of the
  first function, so the type section stays as it is.
- They come after all other functions. No index, name or branch hint changes.
- The code moves by a few bytes, and the source map with it. The code that did this for
  branch hints becomes a function that both use.
- `inspectWasmCode` skips them, so a branch profile still fits.
- `BuildLimits` gets a field for it, `fillsInliningBudget`. Compact builds get none.

**What it removes.** `joinVectors` moves from `append-module.ts` to `wasm-sections.ts`
and serves both. `optimizeBinaryAsync` loses the branch hints to a function of its own.

**Acceptance criteria**

- Clear gains on linear memory, no program slower, at most 0.5 % more bytes.
- Quality: no second reader of sections, no second place that moves a source map.

## Result

Change of CPU time against main (`73bf67aaa`), same `-O4` module without and with the
added functions. 25 December 2026, x64, Node 25.9.0. Negative is faster. Median of paired
samples from 8 pairs of processes (10 for Acorn, 6 for the small programs), 95 % interval in
square brackets.

| Program | linear memory | WasmGC |
| --- | ---: | ---: |
| Fibonacci (`bench_fib`) | **−47.1 % [−48.5 … −45.4]** | nothing to add |
| crypto | **−23.6 % [−24.9 … −21.8]** | −0.1 % [−2.5 … 1.4] |
| navier-stokes | **−7.7 % [−17.2 … −5.1]** | 0.4 % [−5.4 … 7.0] |
| deltablue | **−6.4 % [−21.9 … −0.1]** | −0.5 % [−7.2 … 4.1] |
| richards | −1.2 % [−4.5 … 3.2] | 0.5 % [−0.6 … 5.1] |
| raytrace | −0.1 % [−5.8 … 2.2] | −1.1 % [−3.7 … 3.2] |
| splay | −1.9 % [−10.3 … 11.3] | 2.6 % [−3.1 … 9.0] |
| Acorn | −0.4 % [−1.4 … 2.0] | nothing to add |
| sieve, matrix product, `bench_loop`, `bench_array`, lists | 0.8, −0.4, 1.6, −1.3, 0.3 % | not timed |
| `bench_string` (best time per process) | 3 % | 0 % |

- splay and deltablue on WasmGC were timed a second time, next to the unchanged module
  under another name. That control came out at 2.5 % and −0.8 %, so the differences are
  noise. The first run had said 8.4 % and 1.2 %.
- `bench_fib` on linear memory takes 2.6 ms now, 4.9 ms before. WasmGC takes 2.7 ms.
- Size: 22 to 136 functions of 5 bytes for a program of Octane (0.04 to 0.11 %), 305 bytes
  for Acorn (0.01 %), at most 35 bytes (0.5 %) for a small loop.
- The step takes 1 to 9 ms.
- Start-up, from the bytes to the tenth run in a fresh process: crypto on linear memory
  21 % faster, Acorn 2.5 % faster, deltablue on linear memory 5 ms slower (V8 now optimizes
  bigger functions), the others within 1.5 %.
- WasmGC gains nothing by itself today. It gets the functions all the same, because the
  share of small functions is what a later change of the runtime can lower without notice,
  as the first paragraph shows.
