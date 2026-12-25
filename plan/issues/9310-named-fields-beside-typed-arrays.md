---
id: 9310
title: "Prepared path: a write to a named field asks whether it is a typed array's element"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: ir-full-coverage
depends_on: [8902, 9207]
related: [8902, 9207]
---

# #9310: named fields beside typed arrays

## Problem

In a program that holds typed arrays, `o.car = x` with an `o` of unknown kind asked the realm for the element that `"car"`
names, and carried the whole conversion of `x` to a Number, once for an object and once for a function. `"car"` is no
canonical numeric string, so it never names one. In Octane's earley-boyer the constructor `sc_Pair`, which writes two fields,
was 939 lines of WAT; it is 92 now.

`whereTypedArrayElement` already leaves the question out for a name it knows, but `typedArrayElementWrite` told it that the
name is unknown.

## Implementation Plan

- `PropertyName` (`dynamic-index-operations.ts`) becomes the existing `OwnPropertyKey`, which carries the text of a known key,
  or an index.
- `constantProperty` (`dynamic-member-access.ts`) fills it in, `typedArrayElementWrite` (`dynamic-typed-array.ts`) hands it
  to `whereTypedArrayElement`. The literal key of `Reflect.set(o, "car", x)` goes the same way.

Acceptance: a named write is the plain write; names like `"1.5"`, `"-0"` and `"NaN"` keep the question. Quality: no new test
of names, the one of #8902 decides.

## Result

2026-12-25, Node 22, main `0bdbd0a569`: earley-boyer 88.5 to 85.0 ms per run (one compile each, least time), 3 to 5 % in
interleaved runs, its module 1,048,757 to 1,031,988 bytes.

A review with fresh context found no wrong result (18 names, each on seven kinds of objects, against Node). Its two points of
quality, the second key type and the literal key of `Reflect.set`, are in.
