---
id: 11093
title: "Octane: Mandreel's largest function takes in 53,000 small copies"
status: done
sprint: current
completed: 2027-01-02
created: 2027-01-02
updated: 2027-01-02
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: codegen
goal: performance
related: [8888, 9138, 11084]
---

# Octane: Mandreel's largest function takes in 53,000 small copies

After #11084 the compile of Mandreel still did not end. One function of the program, `global_init`, has about 140,000
lines and calls `emit_32(constant)` 53,527 times. The size budget of `inlineSmall` is four times the caller's own size,
so a caller that is already very large took in all of them, and every pass behind it held the slots and values of a
function of several times the size.

The next profile showed a second cause: `slot-ssa.ts` copied an array with all slots at each branch and compared all of
them where the ways join. That is slots times branches, for an answer that many passes ask for.

## Implementation Plan

- `src/ir/passes/inline-small.ts`: the one size budget of a caller gets a second limit. Growing fourfold ends at
  `MAX_GROWN_CALLER_INSTRS` instructions. A caller beyond that takes in only what the floor for tiny callers allows.
- `src/ir/analysis/slot-state.ts`: the state of all slots at one place. Copies share the parts that none of them has
  written, and a join looks only at parts that differ. `slot-ssa.ts` keeps its walk and its rules for definitions.
- `benchmarks/octane/run.mjs` and `benchmark-refresh.yml`: time and memory for such a compile.
- `listUnder` (#11084) takes the place of 28 hand-written copies of itself under `src/ir/`. The copies in `async`,
  `eval`, `modules` and `realm` stay for a change there.
- Acceptance: the other Octane programs compile to the same bytes, the layer gets no larger, no name or shape of a
  program in a rule, and Mandreel's compile ends.

## Result

Mandreel's compile ends and the program runs: 30 minutes to compile beside other builds, 39 of processor time, with up
to 9.5 GB. Before it was in the optimizer at that time. One run takes 2.2 s (WasmGC, score 753). What is left is spread
over all passes.

Binaryen does not finish its `-O3` of that module within its 10 minutes, mostly in `ssa-nomerge` and `merge-locals` on
the one large function, so the module ships without it. The refresh on GitHub stopped a program after 10 minutes and
8 GB. It now gives an hour and 12 GB, and the job four hours in place of two.

Richards, Box2D, EarleyBoyer, Crypto, RegExp and zlib compile to the same bytes as on main.

The walk over the slots with two copies, one write and a join for each branch, 2 January 2027, busy machine:

| slots | branches | before | after |
| --- | --- | --- | --- |
| 5 | 100,000 | 14 ms | 65 ms |
| 40 | 100,000 | 77 ms | 109 ms |
| 20,000 | 1,000 | 479 ms | 24 ms |

Half a microsecond more for a branch of a small function does not show in a compile: Crypto takes 64 s of processor time before and 60 s after.

Tests: `tests/issue-11093-slot-state.test.ts` (20,000 slots and branches: 14 s before, 0.8 s now) and
`tests/issue-8888-inline-nested-calls.test.ts`, "a small function a few times only, where the caller is very large
already".
