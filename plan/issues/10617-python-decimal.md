---
id: 10617
title: "Python AOT: parse Unicode decimal digits in int and float"
status: in-review
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [9678, 10578]
---

## Problem

The typed Python frontend rejects int("١٢") with an unsupported-feature
error and float("٣.١٤") never reaches numeric conversion. CPython 3.14.6
test_int and test_float both exercise non-ASCII decimal characters.
Python also distinguishes whitespace accepted by its number parsers
from the four additional ASCII separators recognized by str.strip.

## Implementation plan

Reuse the existing property search and decimal table in
src/frontend/python/prelude.ts. Convert decimal digits in strings
before parsing the integer or float grammar and keep the original
string for ValueError. Keep the staged str methods in sync. Cover
all 370 decimal characters in the typed frontend's BMP range, signs,
spacing, underscores, exponents, rejected numeric characters and
the CPython examples on the linear and WasmGC backends. Compare
against a local CPython and keep this separate from interpreter results.

Extend the same text parser for bases 2 through 36, prefix detection
with base zero, keyword arguments, and the underscore after a prefix.
Extract the Python helpers into number-text.ts so the staged evaluator
can run the same code. Check the original test_int conversion vectors
against CPython and verify syntax errors before accumulation, including
invalid prefixes, mixed alphabets and leading zeros.
Check the numeric conversion protocol for user-defined bases and
call errors. Test the order of positional and keyword evaluation
before an exception, and that type errors are catchable in Python.

## Results

The new test reproduced the unsupported-feature error on both backends
before the change. The same Python program now prints the same bytes
on WasmGC, linear Wasm, native macOS ARM64 -O3, and CPython 3.14.6 and
3.14.7. It checks all 370 decimal characters, mixed scripts, exponent
signs, negative zero and invalid forms. Invalid input keeps its original
spelling in the exception. Both str predicates and numeric conversion
use a single binary search over the existing Unicode table.

The same parser now handles int(text, base) including keyword arguments
and base zero. The new class tests check __index__ as the base protocol
and the precedence of __int__ and __float__ for the value. Invalid calls
evaluate their arguments before raising a catchable TypeError.
Both modes now validate numeric method results after calling the method.
The regression checks the method's printed output before the exception
and the error text for invalid integer, float and index results.

The direct typed and staged comparisons matched CPython for 378 inputs
from test_int, test_float and test.support.numbers. The two large integers
and one isolated surrogate outside the typed representation were checked
in WasmGC object mode, which matched all 381 inputs. These are diagnostic
vectors. The separate linked ARM64 build passed all 52 test_int and 54
test_float cases with CPython's original object semantics. The direct
typed frontend still restricts strings to the BMP and integers to the
existing safe range.

The staged evaluator now accepts ASCII bytes, including values constructed
by the program. It preserves the bytes representation in ValueError and
raises catchable TypeError for objects without numeric methods. Both
conversions share the same method and argument handling. A string or base
computed at run time uses the typed conversion. Runtime bytes still need
the WasmGC object library.

Staged conversions also read bytearrays and contiguous unsigned byte
views. Byte buffers share one implementation of indexing and slice
normalization with ordinary sequences. Array writes and view release
participate in the evaluator's heap tracking. A view and its read-only
or sliced children share the exporter and have independent lifetimes.
Issue 10623 follows active exports through names and containers, including
sequence iterators. Resizing raises BufferError for a live view and succeeds
after the last provable reference goes away. Ambiguous lifetimes still stop
compilation. The evaluator does not model general finalization, other
element formats or addresses
in a view's repr. The new tests cover mutation through aliases, invalid
input, and the difference between codec callbacks receiving the original
argument and those receiving a temporary read-only view.

The staged evaluator keeps known integers exact across the scalar
boundary. Bit operations, products, divmod and decimal accumulation
can return a wide value. A small result rejoins the scalar representation.
True division rounds the exact quotient to the nearest float, breaking
ties toward an even significand. These operations support the integer
cookies of CPython's text streams. Runtime parameters with an explicit
int type keep their existing bounds.
