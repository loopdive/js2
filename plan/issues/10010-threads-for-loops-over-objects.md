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
| Asks whether that holds, then runs the reads and hands over what they read | `src/ir/passes/divide-loops.ts` |
| Takes all that the passes do not compute as parameters | `src/ir/passes/loop-passes-function.ts` |

- **A loop writes no fields**, only variables and elements of typed arrays. So a field of an object that stays the same
  has the same value in all passes. A loop that writes fields stays on one thread.
- **Getters and methods** are inlined before this pass (#9857 says what those do that are not). Nothing here knows of them.
- **A read must not fail in front of the loop** where the loop would not have come to it. It fails only for an object of
  another class than the code expects. So the program asks for the class first, and runs the old loop if it is another one.
- **`s instanceof Square ? s.side : s.k`**, the form of a getter that a subclass overrides, runs in front as a whole. The
  question is then whether `s` is one of the two classes.
- **An error that a pass would throw for what stays the same**, such as the one for reading a field of `undefined`, is a
  question too. If it is true, the old loop throws it in the right pass.

Reused: the class tests of the IR (`class.instanceof`), the captures and questions of #9566. Removed: the separate way in
which globals got into the passes; they are reads like others now.

### Acceptance

- The results of JavaScript, bit for bit, with and without helpers, also for objects of other classes and for `undefined`.
- Same bytes with the option off.
- Code quality: what may run in front of a loop is decided in one module; no second copy of the capture of values.

## Result

Seven of the 19 programs get a divided loop now: fields of a parameter and of a module variable, a method, a getter, one
that a subclass overrides, an object in a field, and an object that may be `undefined`. All 19 give the results of Node.

Measured 2026-12-27 on this branch: Node 25.9, four virtual cores, `optimize: 3`, median of 25 runs in turns, in ms.

| Program | V8 | js2, option off | option on, no helper | 3 helpers |
|---|--:|--:|--:|--:|
| Mandelbrot set, size, place and depth in an object | 11.3 | 10.4 | 10.4 | 3.2 |
| A lit ball, a scene with objects in fields and getters | 2.9 | 4.3 | 4.3 | 2.0 |

Checked:

- 249 random programs with 1,992 functions, whose loops read fields, getters and methods of two classes, one below the
  other, of objects in their fields, of a module variable and sometimes of `undefined` or an object of a third class. In
  1,301 of the functions a loop was divided, and those ran again with a real helper. No wrong answer. Without the question
  for the class, 7 of the first 17 programs stop with a trap.
- The first of these programs found a crash of the compiler: a condition that lost a read inside it counted as computed
  outside the loop.
- With the option off, none of the changed modules runs.

### Not covered

- Typed arrays in fields (`this.data[i]`) and typed arrays as parameters of methods are dynamic values, slow on one thread
  too. They are the next part.
- Methods too large to inline. The functions that a pass may call take only numbers and arrays.
- A bound that is a field with fractions somewhere (`new Scene(W - 1, H)`, whose field is no `int32` for the compiler): the
  counter stays an `f64`, and such loops are not divided.
- An object in a field that only one of two classes has, read by a getter that the other one overrides.
- Objects from arrays (`balls[i].x`), objects made in a pass, and fields that hold numbers or strings.
