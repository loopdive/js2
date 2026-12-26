---
id: 9562
title: "Loop over the elements of a number vector, add up popped elements, use elements as indexes"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-26
completed: 2026-12-26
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
# 2026-12-26: hooks only, 30 lines; the proofs and the loop are in src/ir/dynamic and src/ir/arrays.
loc-budget-allow:
  - src/ir/from-ast.ts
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
- **`counts[keys[i]]++`.** `src/ir/dynamic/element-ranges.ts` (new) gives the range of everything the program stores into
  the vectors of a group: constants, counters, masks, and remainders of what the index proof finds to be a natural number.
  An element has this range if its array is proven to be a vector without holes and the read surely finds one. The index
  proof (#9238) then takes it as it takes the range of a constant. These questions rest on each other and on the proof
  that the array is a vector, so the fixpoint of all of them answers each once. A proof that is being answered answers no
  second question.

Code quality: the walk over the uses of a vector (`someVectorUse`) and the list of what is stored into one
(`storedValues`, which the question for gaps now uses too) move to `vector-uses.ts`. The loop reuses the frame and the
head of the dynamic `for-of`.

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

A review with fresh context found that the range was taken of arrays that were not proven to be vectors (`delete p[1]`,
a `pop` in another function, a head whose name takes another value), and proofs that asked each other again and again: 12
arrays, each the key of the next, took 21 s to compile. Both are fixed: that program takes 0.6 s, as before the change.

A second review found no wrong answer, but more arrays that are vectors reach an old fault: `monomorphize` cloned a
function that neither reads its parameter nor returns anything, and then aborted. It now leaves such a function alone.

Merged with main on 2026-12-26, where the types of JavaScript files come from js2's own flow (#9554). Two repairs were
needed:

- `src/ir/functions/found-types.ts`: the element that a `for-of` head names, and what an array's `pop` and `shift`
  answer, are numbers that may be missing, as an element read under a key already was.
- A program with an object literal that is a struct and `a.pop()` on a number vector did not compile, on main too: the
  facts of the whole program took the call for theirs. Four tests of #8369 failed for that reason and pass again.

## Not covered

- `const [i, x] of a.entries()`, spread (`[...a]`, `Math.max(...a)`), `shift` and `join` keep the hash table.
- A key that is in range because a read of the same place was compared before (`if (dist[k] < 0) dist[k] = …`).
- Arrays of arrays, and arrays that a nested function captures.
