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

Base is main `89807192de`, 2026-12-25, x64 cloud box, Node 25.9.

| | main | this change |
|---|--:|--:|
| make and call a function 100,000 times | 10.3 ms | 1.5 ms |
| make a class 100,000 times | 23.4 ms | 19.9 ms |
| TypeScript 5.9.3 scan, parse, bind, one round (V8: 190 ms) | 1.29 to 1.41 s | 1.24 to 1.30 s |

- Two hot reads got slower in loops that do nothing else: a static property's write by 12 %, its read by 5 %; `new` of a
  constructor takes 4 to 7 % longer there. The speed guard shows Acorn and five of six Octane
  programs within 2 %. Splay took 1 to 9 % longer in four runs, on a box whose base runs differ by 4 %.
- A read tests for the arguments where it stands and calls only to make the object. With a call at each read, Acorn lost 2
  to 6 %. Reads through the closure types of built-in functions stay as they are: they meet no arguments, and testing them
  let V8 take 1.4 GB instead of 0.8 GB to optimize the function that holds hundreds of them.
- The 777 programs of `scripts/prepared-byte-identity.mts` kept their bytes with the pass switched off, so the shared type
  helpers changed nothing.
