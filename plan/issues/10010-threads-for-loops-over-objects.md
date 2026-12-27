---
id: 10010
title: "Threads for long loops that read fields of objects, getters and methods"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: m
complexity: L
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
language_feature: loops, classes
es_edition: multi
goal: ir-full-coverage
depends_on: [9566, 9857]
related: [9018, 9025, 9936]
origin: "Project lead, 2026-12-26: the compiler can know whether a property has a getter, and look through it"
---

# #10010 — Threads for loops over objects

## Problem

#9566 divides a long loop between threads if its passes only compute and use typed arrays. A single read of a field keeps
the loop on one thread, although most such loops read objects that are the same in all passes:

    for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) out[y * s.w + x] = s.at(x, y) + s.lens.twice;

Of 19 small programs of this kind, main (32591eeb4a) divides none.

## Implementation Plan

What reads objects runs once in front of the loop, and the passes get the numbers. A pass itself still knows only numbers
and typed arrays, so nothing changes for the helpers.

| Step | Where |
|---|---|
| What is the same in all passes, now also fields of such objects and choices between them | `src/ir/analysis/loop-constants.ts` |
| Which reads can run in front, and what has to hold for that | new, `src/ir/analysis/loop-reads.ts` |
| The loop without them is what has to be independent | `src/ir/analysis/divisible-loop.ts` |
| Asks whether that holds, then hands over what they read | `src/ir/passes/divide-loops.ts` |
| Runs the reads, and what is computed from them, in front | new, `src/ir/passes/constants-in-front.ts` |
| Takes all that the passes do not compute as parameters | `src/ir/passes/loop-passes-function.ts` |

- **A loop writes no fields**, only variables and elements of typed arrays. So a field of an object that stays the same
  has the same value in all passes. A loop that writes fields stays on one thread.
- **Getters and methods** are inlined before this pass (#9857 says what those do that are not). Nothing here knows of them.
- **A read must not fail in front of the loop** where the loop would not have come to it. It fails only for an object of
  another class than the code expects. So the program asks for the class first, and runs the old loop if it is another one.
- **`s instanceof Square ? s.side : s.k`**, the form of a getter that a subclass overrides, runs in front as a whole. The
  question is then whether `s` is one of the two classes.
- **`s instanceof Scene ? s.k : …`** with something behind it that no pass may do, such as a read by name, counts as the
  read. That is right because there are only two ways: the program asks for the class in front, or the choice stays in the
  loop, which is not divided then (`isGuard`).
- **An error that a pass would throw for what stays the same**, such as the one for reading a field of `undefined`, is a
  question too. If it is true, the old loop throws it in the right pass.

Reused: the class tests of the IR (`class.instanceof`), the captures and questions of #9566. What a pass may contain is one
question now (`mayBeInPass`), for the loop and for the choices in it. Removed: the separate way in which globals got into
the passes, as they are reads like others, and a second copy of the question whether a cast only changes the type
(`isView`).

### Acceptance

- The results of JavaScript, bit for bit, with and without helpers, also for objects of other classes and for `undefined`.
- Same bytes with the option off.
- Code quality: a value counts as the same in all passes in one module, and what the program has to ask for that is
  collected in one other; no second copy of the capture of values.

## Result

Seven of the 19 programs get a divided loop now: fields of a parameter and of a module variable, a method, a getter, one
that a subclass overrides, an object in a field, and an object that may be `undefined`. All 19 give the results of Node.

Measured 2026-12-27 on this branch: Node 25.9, four virtual cores, `optimize: 3`, median of 25 runs in turns, in ms.

| Program | V8 | js2, option off | option on, no helper | 3 helpers |
|---|--:|--:|--:|--:|
| Mandelbrot set, size, place and depth in an object | 11.1 | 10.1 | 10.1 | 3.1 |
| A lit ball, a scene with objects in fields and getters | 2.9 | 4.3 | 4.3 | 1.9 |

Checked:

- 409 random programs with 3,272 functions, whose loops read fields, getters and methods of two classes, one below the
  other, of objects in their fields, of a module variable and sometimes of `undefined` or an object of a third class, also
  in choices that build on each other. In 1,722 of the functions a loop was divided, and those ran again with a real helper.
  No wrong answer. The last 90 of them ran on the final code. Without the question for the class, 7 of 17 such programs stop
  with a trap.
- The first of these programs found a crash of the compiler: a condition that lost a read inside it counted as computed
  outside the loop.
- With the option off, none of the changed code runs, except `isView`, which is the old test under a name.

### Review

A fresh reader wrote about 75 programs and found, only with the option on:

- **Wrong numbers, a lost error, and a loop divided whose passes store the same element.** All three came from
  `lens instanceof Lens ? 1 : x * 3`, the form of a method that two classes have. It counted as a guard whose second arm
  never runs, although a pass may well do that arm. A guard needs a second arm that no pass may do now.
- **A compile time that doubled with each choice** that uses the one before in both arms: 58 s and 3.1 MB for 16 of them.
  What both arms use is computed once, in front of the choice. 24 take as long as without the option now.
- While repairing that: a choice with a variable written in its second arm could have lost the write.
- Structure: copying what stays the same is a module of its own now; the question what a read needs has no side effects any
  more; the classes are looked up where they are asked for; an error behind `else` counts, too.

Each has a test. Neither the reader's random programs nor mine had found the first one. Mine do now: on the version before
the repair, 2 of 42 programs give wrong numbers.

Not followed: `divisible-loop.ts` keeps the loop with and without its reads. What is known about slots names the
instructions of the old loop, so the proof has to walk through that one.

### Not covered

- Typed arrays in fields (`this.data[i]`) and typed arrays as parameters of methods are dynamic values, slow on one thread
  too. They are the next part.
- Methods too large to inline. The functions that a pass may call take only numbers and arrays.
- A bound that is a field with fractions somewhere (`new Scene(W - 1, H)`, whose field is no `int32` for the compiler): the
  counter stays an `f64`, and such loops are not divided.
- A method that two classes have if both arms read fields and compute with the counter (`shape.distance(x, y)`). Each arm
  asks for its own class, so the program never divides that loop.
- An object in a field that only one of two classes has, read by a getter that the other one overrides.
- Objects from arrays (`balls[i].x`), objects made in a pass, and fields that hold numbers or strings.
