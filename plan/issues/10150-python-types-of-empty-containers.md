---
id: 10150
title: "Python lists, dictionaries and sets that start empty get their types from what comes into them"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9882, 10087]
import-cycles-allow:
  - frontend->ir: 59 # 2026-12-27 (#10150): the grant of #10087, restated; this change adds no edge
---

# Python containers that start empty get their types from what comes into them

## Problem

`counts = {}` and `out = []` are how most Python programs begin a result. Since #10087 a function has types without
annotations, but such a container was still an object of CPython, and with it all that came out of it. So was a list
that holds an integer without a bound, which `counts[word] += 1` gives. Word count: 27 ms against CPython's 6 ms.

## Implementation Plan

1. **Open types** (`open-types.ts`). An empty literal gets an `OpenType` for each part. Where two types meet (`adapted`
   for values, `add` for results), `match` finds what is open in one of them and decides it by the other one;
   the translation starts again with that knowledge, as for the other facts of `ObjectKnowledge`. What nothing decides is
   an `int` that nobody sees. No second pass over the syntax, so nothing can disagree with the translation.
2. **Containers of `INTEGER`.** One that gets an integer without a bound has room for them from the next translation on.
   This holds for the type, not for one literal, so that two lists of one type stay of one type, and also for declared
   types, because Python's `int` has no bound. A list counts the references of long integers; what a container that dies
   still holds is never freed.
3. What generated programs showed to be refused most often: `xs[a:b:c]`, comparing lists, powers up to 1024, integer literals of
   any length, functions without a type for the result, `%d` of a long integer.

Structure: `lengthened` decides whether a container type is longer, and every place that makes a type for the program without a
wanted one asks it; `empty-literals.ts` has the types of the three empty literals; `heldBy` puts a value into a part of a container. `lowerPart` is `lowerAs` for a part. `sliced` has one bound check for all slices.

Acceptance: programs with empty containers print what CPython prints; programs with types keep their bytes; no leak
beyond the one above; the word count at least twice as fast; no new import cycle, each rule in one place (`inside` and
`containing` belong to the types, so `type-parts.ts` goes away).

## Result

Node 24, WasmGC, best of 5, 2026-12-27, all programs without annotations:

| Program | before | now | CPython 3.14 |
| --- | --- | --- | --- |
| word count | 27 ms | 11 ms | 6 ms |
| quicksort | 192 ms | 53 ms | 83 ms |
| primes below 1,000,000 | 34 ms | 26 ms | 57 ms |

The word count is still slower than CPython, whose strings know their hash.

Compared with CPython 3.14: 1,150 generated programs with lists, dictionaries, sets and tuples, of which 1,149 print the
same, and one shows a set of integers beyond 2^53 − 1 in another order (a known limit of #9708). Of 908 programs
of earlier reviews 701 instead of 694, none worse. An independent review ran 1,700 more and found no wrong value, but an endless
translation (`unique([])`), a crash (`[[]]` from two empty lists), a refused join of lists and a wrong `OverflowError` for a
long literal in `d.get()`. All are fixed, and `MAX_COPIES` ends any translation whose types grow. Tests: `tests/issue-9882-python-objects.test.ts` with the fixtures `empty-containers`,
`empty-arguments`, `missing-keys`, `long-integers-in-containers`, `long-literals`, `steps` and `integers-in-lists`.
