---
id: 9544
title: "The clean-up of the IR asks a pass again only where a change gives it something to do"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [9523, 8730, 9191, 1925]
---

# The clean-up of the IR asks a pass again only where a change gives it something to do

## Problem

The clean-up folds constants, reuses values, drops dead code and joins blocks, and repeats all four until a round changes nothing. Measured on
2026-12-25 on main `552b9ba5a3` with Acorn 8.19: 1,261 rounds, of which 800 change nothing. 343 of those are the first look at a function that
another pass has changed. The other 457 only confirm the round in front of them.

The same loop stands in three places: `function-passes.ts` (Prepared path), `program-middleend.ts` (ordinary pipeline) and `build-ir.ts`
(built-ins written in JavaScript).

## Implementation Plan

- New module `src/ir/passes/clean-up.ts` with one loop, `cleanUp`, for all three callers. They choose the registry, what becomes of a decided
  `if`, how values are reused, and where finished functions are remembered.
- After a change, a round starts with the folding. If nothing folds and no blocks are gone, the other three have nothing to do: reusing values
  and dropping dead code each finish in one call.
- `deadCode` does not finish in one call today: a dead instruction inside a loop or an `if` keeps its operands alive until the next round. Each
  nested instruction answers for itself instead.
- What goes away: the second and third copy of the loop; in `deadCode` the separate walks that ask whether something goes, tell the registry and
  build the new buffers; the renumbering of blocks, which `dead-code.ts` and `simplify-cfg.ts` both had (`renumber-blocks.ts`).
- A pass that is skipped wrongly would cost an optimization, never a wrong result.
- Acceptance: same bytes for Acorn, three.js and the programs of `scripts/prepared-byte-identity.mts`; the clean-up takes less time; one loop
  and one renumbering are left.

## Result

Measured on 2026-12-25 on main `552b9ba5a3`, Node 25.9, five compiles of Acorn in one process each, both versions at the same time:

| | Clean-up before | Clean-up after | Bytes |
| --- | --- | --- | --- |
| Acorn 8.19 | 1.39 to 1.56 s | 0.95 to 1.02 s | the same |
| three.js 0.185 core, 60,007 lines | 14.4 s | 8.8 s | the same |

That is about 2 % of a compile of Acorn, which takes 20 s; the whole compile shows no difference beyond the noise.

All 805 programs of `scripts/prepared-byte-identity.mts` give the same line as on main. 187 test files that use these passes fail and pass the
same tests as on main in the same container.

A review with fresh context found that a dead `if` with a statement inside still kept the condition of that statement alive, and the round that
would have dropped it was skipped. `deadCode` now looks inside an instruction only once it stays; a test holds the case.

A first version also skipped the folding after a change. Two of the 805 programs then got other bytes: a global that is written and read again
answers a constant, which only the next folding sees. `tests/issue-9544-clean-up-once.test.ts` holds that case.

Repeated on 2026-12-26 with main `2daf7ee299` merged, which holds PR 9356: all 805 programs again give the same line as main.
