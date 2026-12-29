---
id: 10444
title: Initialize short dense array literals in one allocation sequence
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: medium
feasibility: medium
task_type: performance
area: compiler
goal: performance
---

## Problem

The two short literals in the clsx array workload run five general index
definitions per call. Their elements are available before the fresh arrays
are published. Only complete arrays can use the filled storage representation.

## Implementation Plan

Share a proof of consecutive constant indices and exact length between
dynamic-array-constructors and fixed-member-pairs in src/ir/program.
Let the ordinary-object callable table and its effect and realm requirements
use one bounded list of arities in src/shared/contracts. Emit on demand in
native-realm-arrays. Reuse newArray and share array creation operands in
realm-array-bodies between length and filled construction. Leave holes,
empty arrays, spreads and larger literals on existing paths.

Check both WasmGC and linear against Node for descriptors, mutations,
prototypes, evaluation order, exceptions, aliases and ArraySetLength.
Assert call selection and fallback in the final IR. Compare the native
build with the parent on the same clsx inputs, Bun and V8. Require a
measured gain on dense inputs, no arity-specific copies of the body,
and a single shared proof and layout.

## Results

The complete literals use one creation call. The native clsx two-array loop
on arm64 took 89.69 ns per call against 105.21 on eb25f229f0, with 15 wins
in 16 paired rounds. Bun 1.5.0 and Node 24.24.0 remain faster on this input.
The string and number controls retained byte-identical native text.

Check both backends and keep the source length conversion test isolated.
Removing the new creation names from invocation requirements causes both
backends to trap on that test. The older Array suite expected eight now
supported operations to fail on main. Exercise those operations against
Node for constructed arrays and literals, including wrong-answer controls.
