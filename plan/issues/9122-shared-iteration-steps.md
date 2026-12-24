---
id: 9122
title: "IR Prepared: a program writes the steps of an iteration once"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: iterators
goal: ir-full-coverage
sprint: current
related: [8109, 8374, 8635, 8979, 9009, 9023]
---

# #9122 — a program writes the steps of an iteration once

## Problem (measured 2026-12-24)

Each for-of, array pattern and `yield*` of the source holds GetIterator, IteratorStep and both forms of IteratorClose in
full. Each of these tests its method against that of every kind of iterator the program holds.

| One more function in the program | Alone | On the stored Temporal library (#8635), which holds every kind |
|---|---|---|
| `for (const x of a) x` | 0.7 KB | 19.3 KB |
| `const [x, y] = a` | 1.1 KB | 26.9 KB |

A Temporal test with `temporalHelpers.js` was 3.1 MB of code of its own there and took 66 s of CPU to compile, twice the time
without the library. #9023 gave each built-in one loop. The loops of the source were left.

## Implementation Plan

- **Structure.** `dynamic-shared-iteration.ts` (new) names one family of shared functions, `open`, `step`, `close` and
  `close_throw`, beside the ones for collections (#8979) and lists (#9009). `dynamic-shared-iteration-bodies.ts` (new) has their
  bodies, which are the code that stood at each site. `dynamic-iterator-pair.ts` (new) has the pair of iterator and `next`, which
  the helper objects of `Iterator.prototype` used alone before.
- **Where.** `iteratorStep` and `closeIterator` choose, so every caller has it. A program with fewer than two built-in `next`
  methods keeps its code: there a step is as short as the call.
- **Not in the loop of a built-in.** The program holds that loop once, and #9023 measured 11 to 16 % for a call in each step.
- **Not where the kind is known.** Written out, the loop over a short array literal is an eighth faster (three million
  `for (x of [1, 2])`: 366 to 385 ms, by the call 421 to 422 ms), for 3.5 KB more at the site.
- `open` answers the pair of iterator and `next`, or a Number where the indices are walked in place of an iterator.

**Correctness:** the observable steps and their order stay. **Quality:** one body per step. **Performance:** no loop of the
source is slower by more than the spread of the measurement, with the exceptions named below.

## Result

Base is the branch of PR 8892 (a0f996e427), machine quiet, 2026-12-24.

- **Verdicts:** 915 test262 files that iterate, on the IR path: 888 pass, 17 fail, 10 are refused, the same files on both sides.
- **Ordinary programs:** the 805 of `scripts/prepared-byte-identity.mts` have the same bytes.
- **On the Temporal library:** a test with `temporalHelpers.js` holds 0.9 MB of code of its own instead of 3.1 MB and compiles in
  about 21 s of CPU instead of 69 s. The library is 6.6 MB instead of 9.1 MB and compiles in about 50 s instead of 105 s.
- **Run time**, one program with every kind of iterator (238 KB before, 223 KB after), best of 7 in ms, two runs each:

| Loop | Before | After |
|---|---|---|
| for-of over an Array | 83, 88 | 95, 91 |
| for-of over a Set | 289, 291 | 277, 280 |
| for-of over a generator | 164, 165 | 156, 161 |
| for-of over an own iterator | 160, 157 | 157, 161 |
| for-of over a typed array | 242, 242 | 240, 243 |
| `const [a, b] = array` | 168, 172 | 162, 159 |
| `const [a, b] = set` | 374, 378 | 314, 308 |
| for-of over a Set of two, a million times | 325, 334 | 333, 342 |
| `[...set]` | 298, 299 | 282, 273 |

The for-of over an Array is about 9 % slower in this program. Its loop over the indices is the same code; the function around it
changed. The others above are within 3 % or faster. The review measured two more: `yield*` over an Array and a Set takes a third
of the time (1067 to 353 ms), and `const [a] = own iterator with a return method` is 12 to 20 % slower.

**Limits**

- A `yield*` shares `open` and the closes, but writes its `next`, `throw` and `return` itself: 12.9 KB a site instead of 42.4 KB.
- A `for await` writes all its steps itself, about 112 KB a site in a program with every kind of iterator. Not changed here.
- The abort text of a value the program holds no iterator for names the iteration, no longer the built-in: `iteration over a
  string` instead of `array spread over a string`.
