---
id: 9051
title: "IR effects name the kinds of memory an instruction reads and writes, and reads are reused until their kind is written"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
goal: performance
related: [2134, 4424, 7359, 8865, 9050, 9052, 9053]
---

# #9051 — Effects by kind of memory

## Problem

`effectsOf` (`src/ir/analysis/effects.ts`) had two flags for all memory: `readsHeap` and `writesHeap`. A store into one
global looked like it could change every field, element and other global. So the emission schedule gave reads a local
that they do not need, and no pass could answer "is the value I loaded still the one in memory?". Value numbering
(`gvn-core.ts`, #4424) left reads out altogether, and it was switched off.

```js
if (a[j] > a[j + 1]) { const t = a[j]; ... } // the compare has read a[j]
```

## Implementation Plan

1. `src/ir/analysis/memory-kinds.ts` (new): the kinds (`global <binding>`, `field <name>`, `cell`, `capture`,
   `vector length`, `vector elements`, `buffer <id>`), and `"any"` for code the IR does not see. Two locations of
   different kinds never overlap. Fields go by name alone, because a value may be seen as an object and as a class
   instance.
2. `effects.ts`: `reads` and `writes` replace the two flags. `throw`, `br.label`, `early.return` and `string.repeat`
   write nothing; `control` alone keeps them in place, as before. The walk through nested buffers, written out for each
   structural instruction, becomes one loop over `forEachNestedBuffer`, which leaves `ownEffectsOf` for an instruction
   without its buffers. `creates` marks allocations, so that two of them are never merged.
3. `gvn-core.ts`: the key of a read names the state of the memory it reads (`memory-versions.ts`). A write answers the
   next read of its location (`stored-reads.ts`).
4. The Prepared path numbers values by default (`JS2WASM_IR_GVN=0` switches it off). The ordinary pipeline does not
   change.

**Reused:** `forEachNestedBuffer`, `stateSlotsOf`, `isLoop`, `dominanceOf`, `irValueTypes`. **Removed:** the second list
of nested buffers in `effectsOf`.

**Correctness:** `tests/issue-9051-memory-kinds.test.ts` checks each rule on a small function (what lets a read through,
what stops it: an arm, a loop that writes further down, a join, a suspension) and six programs against JavaScript on both
backends. **Quality:** one description of what an instruction touches, asked by all passes.

## Results (2026-12-24, base `ebafc811a`, four-core cloud VM)

- **Found on the way.** The key of value numbering took `-0` for `0`, and NaN for an infinity (`JSON.stringify`). It never
  showed while the pass was off; `issue-8369` and `issue-8886` caught it. Fixed, with its own test.
- **Compile time.** The pass counted a repeat that `deadCode` keeps as a change, so 104 functions of a test262 program ran
  all ten hygiene rounds (11 s to 21 s). Only a redirected use counts now; the pass takes 0.3 s there.
- **Speed.** Fifteen programs, both backends, minimum of three interleaved rounds, geometric mean new / base: 1.00 on
  WasmGC, 0.99 on linear memory. Neutral, and the reason is measured: the dynamic runtime operations are calls that count
  as `any`, so few reads are repeated without one in between. #9052 describes those operations; #9053 makes loop
  variables values.
- **Size** after `wasm-opt -O3`: 0.1 to 3 % smaller for most of them. `mapset.js` on WasmGC is 2.2 % larger (0.1 %
  before `wasm-opt`).
- **What stays at its use.** A test for the kind of a value (`KIND_QUESTIONS`) and `coerce.to_externref` are not merged:
  a local for the answer costs as much, and the passes behind the lowering look for them in front of the branch that
  asks. With them merged, `number-regions.ts` and `method-region.ts` found none of their regions and `cold-branches.ts`
  stopped outlining (`richards` + 3 %). The merge queue saw it (`issue-8069`, `issue-8102`), this issue's own selection
  of tests had not contained those files. The first repair, for `cold-branches.ts` alone, is withdrawn.
- **test262.** 714 paths, every 60th of the corpus, standalone IR path: 660 of 708 counted rows pass, and the other 48 give
  the same status and the same error on the base commit.
- **Contract.** `docs/ir/ir-contract.md` publishes the classification, so the format version goes to 5.5. No serialized
  shape changes.
- **Scheduling on both pipelines.** `throw`, a jump and `string.repeat` no longer count as writes. They stay ordered with
  every access to memory; two of them stay in order too.

## Review (fresh context, 2026-12-24)

No wrong value found (21 programs written to break it, 38 of 41 runs matched JavaScript, 3 were refused at compile time;
generators therefore only by the unit test). Fixed: stale contract document, a second count of predecessors, a second copy
of the pass description in `gvn.ts`, three nits. Kept: `ownEffectsOf` is
exported before its first other user, the loop versioning of #9025, which waits for it.
