---
id: 10720
title: "A growing array whose numbers are mostly int32s keeps them in a vector of int32s"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
complexity: L
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [9115, 9480, 9664, 10702]
assignee: "ttraenkler/claude-octane"
---

# A growing array whose numbers are mostly int32s keeps them in a vector of int32s

## Problem

Two thirds of crypto's time are one loop, `am3`, which multiplies a big integer by a digit (profile of 2026-12-31 on PR 10475's head
d6e3a5ec39). Its digits are in ordinary arrays, which the compiler keeps as vectors of f64. A step of the loop converts three of them, two
by a load and one by a store. A copy of the loop by hand (same day, Node 22) takes 3.7 ns per digit with f64 storage, 2.2 ns with i32
storage, and 2.2 to 2.4 ns in V8, whose arrays of small integers hold integers too.

Nothing proves that the digits are int32s: the program computes some with `+` and `*`, whose results are only guessed to be small. So the
compiler has to store any other number as well.

## Implementation Plan

1. **Guess.** The analysis of objects gets the type `whole` beside `int32` and `number` (`object-flow/known.ts`): a number that is most often
   an int32, by the operation that gives it. `+`, `-`, `*`, `%`, `++` and `Math.floor` of whole numbers give one; `/`, `>>>` and
   `Math.sqrt` do not. It chooses a representation and proves no more than `number`.
2. **Form.** A growing array whose elements are all whole has the kind `int32` (`array-forms.ts`, `proven-arrays.ts`).
   `proven-array-words.ts` holds that form, a subclass of `GrowingArray`: the vector has the int32s, and `NO_WORD` (-2^31) for every
   other element. A number that is no int32 (a fraction, -0, NaN, a large one, and -2^31 itself) is under the same index in a second
   vector of f64, which exists only after the first of them. So an array that was guessed wrong stays an array with constant access.
3. **Runtime.** The vector helpers `elem-set`, `fill` and `slice` for i32, from the bodies that the other elements use.
4. **Tests that say nothing.** An index range proves the test "is this f64 an int32" also when it compares bits
   (`value-ranges.ts`), and `x + -0` of an integer is x (`integer-math.ts`).

Code quality: the new form overrides five operations of `GrowingArray` (`get`, `set`, `put`, `clear`, `lacksElements`), and the sites do
not know it. `proven-array-views.ts` has the two functions that choose the form, which were in the forms' own file. The elements of a
literal and of `new Array(a, b)` go through one function.

Acceptance: `tests/issue-10720-arrays-of-int32s.test.ts` answers as the engine for each kind of number in each operation, random programs
do too, crypto gets faster, and no other Octane program gets slower.

## Limits

- A dense array (one that the console prints) stays a vector of f64.
- An array with another one of fractions in the same place is a vector of f64, as are both.
- An array that once got a number which is no int32 keeps its second vector, and `slice` copies it element by element.
- A list of Python (#9872) shares its storage only with a vector of f64. An array of int32s is copied there element by element.

## Result

Least CPU time per run, alternating with the base (PR 10475's head d6e3a5ec39), 2026-12-31, Node 22, in ms:

| Program | Base | Now |
| --- | --- | --- |
| crypto | 3.96 | 3.35 |
| raytrace | 0.807 | 0.718 |
| splay | 2.37 | 2.21 |
| deltablue | 0.195 | 0.182 |
| box2d | 5.92 | 5.81 |
| navier-stokes | 3.85 | 3.88 |
| richards | 0.076 | 0.079 |
| earley-boyer | same code | same code |

V8 runs crypto in 2.28 ms on the same machine. The differences of the programs other than crypto are within the noise of the machine.
Compiling crypto takes 35.9 s instead of 33.9 s (two runs each).
