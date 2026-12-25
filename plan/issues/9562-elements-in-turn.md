---
id: 9562
title: "Loop over the elements of a number vector, add up popped elements, use elements as indexes"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: arrays
es_edition: multi
goal: performance
related: [8369, 8537, 9237, 9238, 9393]
depends_on: [9393]
---

# #9562 — Loop over the elements of a number vector, add up popped elements, use elements as indexes

Twelve small programs over plain arrays, measured on 2026-12-25 on top of #9393, best of up to 60 runs in one process:
eleven still made hash tables of the realm. Three uses that none of the proofs knew stood behind several of them.

## Implementation Plan

- **`for (const x of a)`.** `src/ir/dynamic/vector-iteration.ts` (new) names the loops whose head is one name for each
  element. The array stays a vector if it has no hole and nothing else is stored into the name; the name then is a number
  like the parameter of a callback put in place (#8537). `mayReplaceArrayIterator`, which spread arguments ask already,
  says whether the program changes the iterator. The loop (`lowerForOfNumbers`, next to `lowerForOfDynamic` and in the
  same frame) asks for the length before each step, as the iterator does, so the body may change the array.
- **`s.push(s.pop() + s.pop())`.** What `pop` answers has the type `number | undefined`, or none where the array's own
  type rests on it. The proof (`provenNumbers`) and the operands of `+` in `from-ast.ts` now take the vector's word first,
  and `element-locals.ts` declares a local that starts with it.
- **`counts[keys[i]]++`.** `src/ir/dynamic/element-ranges.ts` (new) collects what the program stores into the vectors of a
  group. If each value has a range (a constant, a counter, a mask, or a remainder of what the index proof finds to be a
  natural number), an element that is surely found has the union of them, and the index proof (#9238) takes it as it takes
  the range of a constant. An index into the first vector may ask about the second one and come back, so a proof that is
  being answered answers a second question with "not found".

Code quality: `someVectorUse`, the walk that three modules share, moves to `vector-uses.ts`. Each question lives in a module of its own beside its siblings; the loop reuses the frame and the head of
the dynamic `for-of`; no second walk over the uses of a vector (`someVectorUse`).

## Acceptance criteria

- The programs of `tests/issue-9562-elements-in-turn.test.ts` answer as in Node on both backends, and are vectors or not
  as the test says.
- No change of the verdicts of the older tests of number vectors.

## Results

Best of up to 60 runs in one process, 2026-12-25, V8 of Node 22.24, in ms:

| Program | V8 | standalone before | after | linear before | after |
| --- | --- | --- | --- | --- | --- |
| a stack, 200,000 pushes, every third adds up two popped | 1.6 | 11.4 | 1.4 | 11.9 | 1.5 |
| 200,000 keys counted in 64 places | 1.6 | 9.6 | 0.9 | 11.2 | 0.8 |
| 200,000 elements added up in five loops `for (const x of a)` | 2.4 | 17.6 | 0.9 | 16.5 | 1.0 |

## Not covered

- `const [i, x] of a.entries()`, spread (`[...a]`, `Math.max(...a)`), `shift` and `join` keep the hash table.
- A key that is in range because a read of the same place was compared before (`if (dist[k] < 0) dist[k] = …`).
- Arrays of arrays, and arrays that a nested function captures.
