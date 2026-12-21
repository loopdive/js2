---
id: 8273
title: "Construct numeric TypedArrays through Reflect.construct in standalone IR"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7978, 7979, 8258]
assignee: "ttraenkler/codex"
---

# Construct numeric TypedArrays through Reflect.construct

The Prepared constructor dispatcher rejected built-in targets before
TypedArray allocation. The ES2015 tests exercise the prototype chosen by
newTarget for every argument form, including zero arguments.

## Implementation Plan

- Dispatch by realm constructor identity, sharing the nine element kinds with
  direct construction. Validate newTarget before CreateListFromArrayLike.
  Read the first three values from the fully materialized argument vector.
- Get the prototype once, after ToIndex for a primitive length and before
  accessing an object source. Link a fresh result to an ordinary prototype
  and retain its intrinsic prototype for a primitive. Keep unsupported exotic
  links explicit.
- Copy TypedArray sources by internal length and element type. Ignore any
  shadowing length or iterator and preserve bytes when the element types match.
- Compare with Node and run the unmodified ES5 and ES2015 prototype tests.
  Bound newTarget validation depends on #8258. Cross-realm allocation remains
  separate.

## Verification

Three Prepared comparisons with Node cover prototype selection, element
access, full argument list evaluation and shadowed source properties. Each
also checks that a deliberately incorrect answer throws. The baseline at
4d07433674d0c fails all 21 ES2015 prototype cases in the TypedArray
constructor directories. Report the matched results and separate integration
checks in the PR.
