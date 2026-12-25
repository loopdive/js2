---
id: 9471
title: "Prepared path: a function's own object is made when something first reads it"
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
area: compiler
goal: performance
related: [7354, 8327, 9296, 9448]
---

# #9471: pending function objects

## Problem

Each evaluation of a function expression or an inner declaration makes an ordinary object that holds `length`, `name` and
`prototype`, and for `prototype` a second object with a `constructor`. That is two property tables and four entries for a
function that in most cases is only called. In TypeScript's compiler, compiled with js2, these initializers take 2.3 % of
scan, parse and bind (CPU profile of 2026-12-25), and the garbage they leave costs more than that.

## Implementation Plan

`js.object.init-function` and `js.object.init-source-function` keep their arguments in one small struct in the closure's
bag field. Every read of the field goes through one function, `__function_object`, which makes the object where the struct
still stands there. The initializers only create fresh objects, so a program cannot tell when they run.

- New: `src/backend/wasmgc/program/pending-function-objects.ts`, a pass at the end of `finalizeInternalGcProgram`, because
  the earlier passes know the initializers by their bodies and the bags by their reads. It gets the closure root and the
  initializers from the realm that `builtin-singleton-reads.ts` registers.
- The object gets into the field when it is complete, so that a stack overflow while it is made leaves the arguments for
  the next read.
- Reused: `retypeCode`, `canonicalTypes`. Removed duplicates: five passes worked out a type's supertype, and
  `ascii-dispatch-parent.ts` and `cursor-method-tags.ts` collected the subtypes of a type by hand; now `supertypeOf` and
  `subtypesOf` do it.
- Not covered: the WASI target and programs whose values stay `externref` (they do not come through the pass), and the
  marked methods of `js.object.init-ascii-method`.

Acceptance: a function that is only called gets no object; every way to reach the object answers as node; programs of the
speed guard do not get slower.

## Result
