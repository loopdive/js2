---
id: 10166
title: "A Python program whose only objects are long integers takes 60 KB in place of 690"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9882, 10087, 10150]
import-cycles-allow:
  - frontend->ir: 59 # 2026-12-27 (#10166): the grant of #10087, restated; this change adds no edge
---

# A small library for programs that need only long integers

## Problem

Without annotations every `+` can exceed 2^53, so nearly every such program refers to CPython's integers, though few ever
come to one. It then took all of CPython's start, its types and its exceptions along: 688 KB for a quicksort.

## Implementation Plan

1. `scripts/cpython-objects/integers.c` has CPython's `longobject.c` and the functions for integers that programs call. It
   is part of `objects.wasm` as before, and with `alone.c` it is `integers.wasm`. `alone.c` has the few things that
   integers need of the rest: memory, a pending exception with a class and a text, a str of digits.
2. Comparison with another integer, `/`, `float()` and the text of an integer have functions of their own (`js2_compare`, `js2_divide`,
   `js2_float_of_integer`, `js2_text_of_integer`). They went through CPython's calls for any object, which would tie an
   integer to all types. So the names that a finished program calls say whether it has other objects.
3. `ObjectLibrary.useOf` takes `integers.wasm` if that defines all of these names. The frontend and the joining do not
   know which of the two it is.

Structure: `CompiledLibrary` has what both have in common, `IntegerLibrary` only its selection of parts.

Acceptance: the same output with both libraries; less than a fifth of the size; nothing slower; no code twice.

## Result

Node 24, 2026-12-27, bytes of the module:

| Program without annotations | before | now |
| --- | --- | --- |
| `fib(30)` | 686,683 (227,490 with gzip) | 60,762 (31,017) |
| quicksort | 688,284 (228,196) | 63,707 (32,300) |
| primes | 687,933 (228,064) | 61,137 (31,167) |

Programs with other objects keep the large library: the word count, which has `None` or a word in one variable, and a
program that compares an integer with a float (`x > 2.5`), which CPython does exactly. All
908 programs of earlier reviews have the same verdict as before. Test: `tests/issue-9882-python-objects.test.ts`,
fixture `integers-alone`. An independent review compared 380 more programs, found no wrong result, no growing memory, and faults of
style, which are fixed.
