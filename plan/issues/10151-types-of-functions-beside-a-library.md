---
id: 10151
title: "A program keeps the proven types of its functions beside setTimeout or TextEncoder"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
language_feature: proven-types
goal: performance
related: [9065, 9417, 10137]
---

# A program keeps the proven types of its functions beside setTimeout or TextEncoder

## Problem

`provenTypes` (#9065) finds the types of parameters and results in JavaScript. It gives up all but the numbers where a
second module does more than pass values, since that module could change the objects and built-ins that the proof reads.
The source of a realm library counts as such a module. So one `setTimeout` in a file takes the types away from all of its
functions. In a script, it takes the numbers as well: the library names `globalThis`, whose properties the script's
functions are.

Measured on 2026-12-27 on the branch of #10137, Node 25.9, `--target wasi -O`: a script that adds up 11 million
`text.charCodeAt(i)` through two functions takes 25 to 30 ms, and with a `setTimeout` at its end 272 to 276 ms.

## Implementation Plan

- `src/ir/functions/proven-types.ts`: a library whose text is proven to leave the built-ins alone (#10137) is no other
  module.
- `src/ir/functions/calls-in-sight.ts`: such a library takes a script's function only by a name that it spells.
  `scripts/lib/library-proof.mts` proves that part, too: the text uses `globalThis` only as `globalThis.name`, or in an
  `Object.defineProperty(globalThis, "name", …)` that runs before the program can replace the method.
- `src/ir/analysis/object-flow/outside.ts`: the object flow counted on code outside the file to store nothing in the
  objects that it gets. A library does: a timer's methods store in their `this`, which can be an object of the program.
  With a library, every object that leaves the file can hold anything from then on (`mayStore`).
- Those questions come before the checker exists, so a library's source has to be marked by then:
  `markSuppliedSource` runs where the front end prepares each source, in place of `markLibrarySources` after the analysis.
- Quality: no second mechanism, the stored fact of #10137 carries both; one place marks a library's source.
- Acceptance: the same types with and without the library; the same bytes for programs on a library without a proof.

## Result

The program with `setTimeout` takes 25 to 26 ms. Programs that print an object, or use `URL`, `Date` printing or
`toLocaleString`, compile to the same bytes as before (four programs compared) and stay slow, since the libraries `console`,
`web` and `intl` have no proof yet.

## Review

A reader with fresh context (2026-12-27) found a program that this change broke at first: an object that inherits from a
timer and calls `close()` on itself got a truth value where a text was proven, and the program trapped. That is where
`mayStore` comes from. Five ways to run a timer's method on an object of the program are tests now, and each fails without
it. The reader also found that the proof accepted `globalThis.self[k]`; it refuses the other names of the global object
now. `markLibrarySources` threw where the graph lacked a library's source; `markSuppliedSource` sees one source at a time
and cannot, and a program without its library fails at the first read of the global.
