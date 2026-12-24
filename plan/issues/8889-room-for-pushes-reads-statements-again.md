---
id: 8889
title: "Compile time of the room for pushes still grows faster than the program in two shapes"
status: ready
created: 2026-12-24
updated: 2026-12-24
priority: low
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
language_feature: arrays
goal: ir-full-coverage
sprint: current
related: [8666, 8513]
---

# #8889 — statements are read again for each vector and each level

## Problem

Found in the review of #8666 (state b0ad07cd19). Compile time in ms, WasmGC, one pass each, before #8666 → with it:

| Shape | Size | Before | With #8666 |
| --- | ---: | ---: | ---: |
| `const` vectors in one block, each filled by a loop | 800 | 4065 | 4661 |
| the same, all declared first | 800 | 4581, 4720 | 5763, 6176 |
| loops nested in each other, a vector in each | 40 | 71, 139 | 112, 174 |
| the same | 80 | 222 | 526 |
| the same | 120 | 409 | 1330 |

Smallest program of the second shape:

```js
for (let i = 0; i < 2; i++) { const v1 = []; v1.push(1); for (let j = 0; j < 2; j++) { const v2 = []; v2.push(1); /* … */ } }
```

No answer is wrong, and no program of a usual size is slow. The first shape grew faster than the program before #8666, too.

## Likely cause

By reading, not measured:

- `normalCompletion` (`src/ir/dynamic/normal-completion.ts`) settles only the direct statements of a block once. What is inside them
  is walked again at each level.
- `surePushes` (`src/ir/arrays/array-length-proof.ts`) walks all statements behind each vector to count its pushes.

## Acceptance

- Twice the depth, or twice the vectors, takes about twice as many lookups. The test "grows with the program, not with its square" in
  `tests/issue-8666-vector-room.test.ts` shows how to count them.
- The modules of `benchmarks/suites` stay byte for byte the same.
