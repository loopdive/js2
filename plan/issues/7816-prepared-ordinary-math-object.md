---
id: 7816
title: "Prepared standalone: give an escaping Math object its ordinary properties"
status: done
completed: 2026-12-25
created: 2026-12-05
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir, compiler
goal: ir-full-coverage
es_edition: ES5
related: [7350, 7564]
---

# Ordinary properties on the Math singleton

A program that passes the pristine global Math to Object operations needs its actual identity and storage.
The old object-selection rule only held Math when the source also contained a property named pow.
The standalone realm already stores properties and links the singleton to Object.prototype.

The ES2026 Math catalog supplies its eight immutable numeric constants and the list of initial string
properties. For a partially materialized singleton, a stored property wins. A miss can proceed to
its actual prototype when the string is absent from the initial shape or its modeled property was
deleted. Omitted standard properties and symbol-key misses retain their guard. An unsupported
direct mathematical method continues to refuse during compilation. The shape proof does not grant
permission to return an incomplete list of own keys.

## Implementation Plan

Use the existing plain-object catalog and property storage introduced on main. The source walk selects
the ordinary property contract when the pristine Math value escapes or its shape can be observed.
The Prepared intrinsic selector requests the same runtime singleton as the identity path. The realm
seeds its numeric constants and guards the names of omitted functions only for that access contract.
Reuse the existing ordinary lookup, mutation, descriptor and prototype operations. Keep method
dispatch restricted to function-valued catalog entries. Acceptance requires a real standalone
execution gain, preserved descriptor and prototype semantics, and identical Wasm for a common
program that needs only the supported pow function.

## Measured impact

Intersect the 8,062-pass published ES5 checkpoint with the first diagnostic on public main
`1ba9fbbc6dbf`: 83 files first reported an unbound Math identifier. On the exact
`7488b2fed49f` control all 83 still ended in compile errors. The isolated composition of that main
and PR #7745 passed two of these files (the Math.min and Math.max NaN cases).

The comparison was repeated after the console carrier landed on main (`dc0d5ce23752`, #7759).
All 83 files still failed compilation on that baseline. With the ordinary Math value, 50 passed the
original standalone test under WasmGC, including 41 Object tests. Of the remaining 33, 22 failed
at runtime and 11 at compilation. Both the baseline and the candidate used test262 `b363f29d3c43`.

An independent check replaced Math.pow through an alias, once by assignment and once by
Object.defineProperty. The subsequent direct call returned 19 in Wasm in both cases, and
an assertion expecting a different answer threw. For Math.abs the initial prototype emitted
Wasm that trapped during the replacement because that method has no first-class function yet.
The reviewed implementation refuses the dynamic call during compilation, before emitting any bytes.
Folded calls with an unchanged method retain their existing intrinsic path.

Objects built with Math as their prototype inherit its Symbol.toStringTag. This was an
independent-review counterexample: Object.prototype.toString.call(Object.create(Math)) used to
return "[object Object]". The object-tag operation now uses the realm's existing prototype walk.
A direct child, grandchild and user constructor with Math as its prototype all returned
"[object Math]" in executed Wasm. Ordinary and null-prototype control objects retained
"[object Object]". A separate control verifies the early refusal for bracketed literal expressions
such as Math[('abs')] and Math['a'+'bs']; calls use the shared member-access recognizer.

The ES5 getYear control with original propertyHelper.js compiled to identical 278,057-byte Wasm
on both sides (SHA-256 `e0dd0b35b3bc7252aa4aaa17a96f92d825be404b1b1d4ebb6d1c5a81c86cbdb7`).
The positive and negative Math controls plus the incoming console tests passed 30/30. Seven
inputs compiled through default JS host, direct JS host, and direct standalone produced 21
byte-for-byte identical artifacts. These results cover specific inputs and do not update a website score.

[Original public main result](https://github.com/loopdive/js2/actions/runs/47547168776) ·
[Frozen checkpoint](https://github.com/loopdive/js2/pull/7809) ·
[ECMA-262 2026 Math object](https://tc39.es/ecma262/2026/multipage/numbers-and-dates.html#sec-math-object)

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 7946 (`c1a1758ac5`, 2026-12-07).
