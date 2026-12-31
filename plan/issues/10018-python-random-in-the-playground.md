---
id: 10018
title: "Python's random in the playground, from CPython's own random.py"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: frontend, website
language_feature: python
goal: ir-full-coverage
sprint: current
depends_on: [9886, 9892]
related: [9550, 9621, 9877]
loc-budget-allow:
  # 2026-12-27: a generated file with the text of CPython's library; random.py and string.py are added unchanged.
  - src/stdlib/generated/python-library.ts
---

# #10018 — Python's `random` in the playground, from CPython's own `random.py`

## Problem

`import random` was refused. It is in many first Python programs: dice, shuffling, guessing games, estimating pi. Its values
exist only when the program runs, and the evaluation of programs without types ([#9550](./9550-nanogpt-evaluated-python.md))
refused most of what such programs do with them: a list whose items or length they decide, `break`, `continue` and
`return` under a condition on them, and an index that is one.

## Implementation Plan

CPython's `random.py` stays unchanged. Only what it takes from C is ours.

| Where | What |
| --- | --- |
| `third_party/cpython/Lib/` | `random.py`, `string.py` |
| `random-code.ts` | the Mersenne Twister in typed Python, for both backends; `library.ts` offers it as an own module |
| `math-code.ts` | `log`, `log2`, `exp`, `acos`, `ceil`, `fabs`, `isfinite` and `**` of floats, with CPython's exceptions |
| `staged/standard/random.ts` | the class `Random` of `_randommodule.c` and the few names of `os`, `itertools`, `operator` that `random.py` imports |
| `staged/lists.ts` | a list whose content the run decides becomes a list of the residual program |
| `staged/completions.ts` | how a block ends (`break`, `continue`, `return` or its end) as a value, where the run decides |
| `staged/comprehensions.ts` | moved out of `expressions.ts`; a comprehension becomes a loop like that of `for`, which replaces `collected` |
| `staged/iteration.ts` | the values of `enumerate`, `zip` and `map` by their places, for a loop over a list of the residual program |
| `runtime/python-run.ts`, `standalone-embedder.ts` | the import `env.__random_bits`, for a program without a seed |

**Acceptance.** A seeded program prints what CPython 3.13 prints, on both backends; nanoGPT and the other evaluated programs
compile as before; a program that is not supported is refused with its line.

**Code quality.** One place decides whether a list belongs to the evaluation or to the residual program (`ListObject.content`); one way
for loops and comprehensions; no second copy of `random`'s algorithms.

## Result

As planned: `tests/issue-10018-python-random.test.ts` runs 34 programs on both backends, and the playground has the example
`dice.py`. One difference is known: `betavariate(2, 3)` had another last digit, because `log` and `exp` are not the C library's.

**Not taken.** New keys of dicts and sets that only the run knows (`counts[roll] = …`, `sample` of a few values from a
long range), a random one of several objects, texts as seeds (they need SHA-512 and integers of 512 bits), `SystemRandom`.

**Next:** dicts and sets of the residual program, in the way of `lists.ts`.
