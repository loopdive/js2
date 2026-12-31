---
id: 10758
title: "Octane's Splay: a literal of numbers makes one array for all its runs"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
complexity: S
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: arrays
goal: performance
sprint: current
related: [9115, 9480, 8886]
assignee: "ttraenkler/claude-octane"
---

# Octane's Splay: a literal of numbers makes one array for all its runs

## Problem

Splay took 1.45 ms per run in the median, V8 1.06 ms (2026-12-31, main 383d9596e5). Half of that is the garbage
collector: each of the 2,560 leaves that a run makes has a new `[0, 1, 2, 3, 4, 5, 6, 7, 8, 9]`. V8 shares the elements of
such a literal until one of the arrays changes. Sharing the array by hand saved 0.3 ms.

## Implementation Plan

- The analysis already knows the arrays that nothing changes (`fixed`, #9480). They can still be told apart by `===`, so
  `ArrayUses` also notes the literals of which two arrays are compared: by an equality operator, `indexOf` or `includes`.
  Everything else that shows an identity makes an array an ordinary one before.
- `makeProvenArray` gives a literal of numbers that can be shared as a number buffer with contents (#8886) instead of a new
  array. `buffer.value` can have the type of such an array, and `program-number-buffers.ts` then needs one global alone.
- Quality: no new instruction, one maker of literals, the numbers of a literal come from `tableOf`, with its limit.
- Acceptance: Splay gets faster, all other Octane programs keep their bytes, a program that compares two arrays of one
  literal answers as before.

## Result

Median of 36 samples, two rounds, on the same box (2026-12-31):

| ms | main | here | V8 |
| --- | --- | --- | --- |
| Splay, first round | 1.59 | 1.31 | 1.05 |
| Splay, second round | 1.45 | 1.11 | 1.06 |

Richards, DeltaBlue, RayTrace, Crypto, NavierStokes, Box2D and EarleyBoyer keep their bytes.

Left in Splay: the text of each leaf is copied, where V8 keeps a rope of three parts.
