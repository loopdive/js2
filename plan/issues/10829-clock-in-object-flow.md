---
id: 10829
title: "Object flow: `performance.now()` is known, as `Date.now()` is"
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [9257, 9698, 10137]
layer-budget-allow-middle:
  count: 4
  reason: "2027-01-01: three rows that name `performance` in the tables of what the engine supplies, and the one condition for `timeOrigin`. There is nothing next to them to remove."
---

# #10829 — `performance.now()` is known to the object flow

## Problem

The object flow did not know the global `performance`. So `performance.now()` was a call of code that nobody sees. Such code
can parse a text of the program and hand back what it finds, and then every key that the program does not spell can be
`"constructor"`. In Acorn, `keywords[word]` leads to a built-in that way, which gets the parser: all 11 constructors lose
their structs.

It hits nearly every benchmark: Acorn bundled with the text that it parses and a loop around `performance.now()` took
60 ms per parse, with `Date.now()` in its place 17 ms.

## Implementation Plan

- `engine-properties.ts` lists `performance` beside `console`: js2 supplies both. Its object has `now` and, where the
  program names it, `timeOrigin`.
- `known-types.ts`: the accessor of `timeOrigin` asks `Date.now` and `performance.now`, in whose places the program may
  have put its own, by a read, a copy or a descriptor. A program that names `timeOrigin` runs beside unseen code, as all
  programs with `performance` did before.
- `primitive-results.ts`: `performance.now` gives a number, in the row of `Date.now`.
- `library-proof.mts`: the proof that a library only adds its globals names them as the flow does now.
- Done when a program with `performance.now()` has the same structs as with `Date.now()`, and everything that a program can
  do to the object (another function, accessor or object in its place, properties, what it inherits) answers as before.

## Result

Acorn 8 as one file with its text (230 KB, `--target wasi`, level 3), best of 25 parses, three processes, Node 25,
2027-01-01, main c8fd64c1f8; V8 takes 7.9 to 8.6 ms:

| | before | after |
| --- | --- | --- |
| ms per parse | 58.8 to 62.1 | 17.1 to 19.1 |
| module | 1.73 MB | 1.33 MB |

Wrapped in a function, as most bundlers write it, the module shrinks from 1.74 to 1.14 MB and stays at 61 ms: a class in
such a function is not known yet (#10771, #10808).

The stored proofs (`library-facts.ts`) were out of date for `TextDecoder` and `TextEncoder`, whose texts had changed since.
They are written anew, so programs with these keep what the proof gives them.

## Review

A review with fresh context ran 71 programs on both trees and found one defect: the first version took `timeOrigin` for a
value of an accessor that runs nothing, so that a clock of the program which only that accessor asks counted as never
called, and trapped. Fixed, with four rows in the test. It also asked for one list of paths in `library-proof.mts` and for a
comment that says why `mark` and `measure` are left out. After that, 96 of 110 programs answer as the JS engine does, the
others as before: `timeOrigin` is missing where the program does not name it, and `eval` needs an option.
