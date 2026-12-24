---
id: 9091
title: "A typed array a function allocates is memory of numbers, also where functions pass it on"
status: done
created: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
language_feature: typed-arrays
goal: performance
related: [8886, 8369, 8993, 9065]
---
# #9091 — A typed array a function allocates is memory of numbers, also where functions pass it on

## Problem

#8886 made a module's typed arrays of a constant length memory of numbers. A typed array that a function allocates, takes
as a parameter or returns stayed an object of the realm: every element access boxes a number and goes through the general
property code. A SHA-256 written with `sha256(data)`, a `Uint8Array` buffer, a `Uint32Array` schedule and the digest as
its result took 9.8 s for 64 KiB × 50 (WasmGC, main of 2026-12-24, 9b3145dd9), against 0.15 s in Node 26.

## Implementation Plan

1. **Where typed arrays go** — `src/ir/functions/typed-array-flow.ts`, syntactic. From each `new X(…)` follow the value
   into variables that keep their initializer, parameters of functions all of whose calls are in sight
   (`calls-in-sight.ts`) and results of such functions. What reaches a common place is one group; a group holds arrays of
   one type and nothing else, or it is none.
2. **The checker's types** — `proven-types.ts` (#9065) declares the parameters and results of a group as that type, so
   `a[i]` is a number to the checker in a helper too. `number-parameters.ts` asks the groups as well.
3. **The proof of the uses** — `dynamic/source-number-buffers.ts` already proves it for a module's buffers. Its subject
   becomes *memory*: a buffer, or a group. Every value of a group is read, stored or measured as a buffer's name is, or
   goes on to a place of the group. Anything else (a property, a closure, a comparison, a generator, another method)
   keeps the realm's array for the whole group.
4. **The representation** — a vector (`vec`) that never grows, its elements packed as `BUFFER_LAYOUTS` says. No new IR
   type or instruction: `vec.get` / `vec.set` / `vec.len`, and one helper per element type that allocates the zeros.
   The linear backend gets it from the WasmGC module.
5. **The lowering** — `arrays/number-memory-access.ts` is the one place that tells a buffer from a vector. Reads, stores,
   updates and fills in `number-buffer-lowering.ts` are shared. `arrays/typed-array-allocation-lowering.ts` allocates.

Duplicates removed: the allocation syntax moves out of `source-number-buffers.ts` into `number-memory-allocations.ts` for
both users; the list of vector elements the native lane lays out is asked in one place (`isVectorCallableElement`); the
realm's longest buffer is one constant.

Code quality: no second copy of the element semantics (wrapping, missing elements, range checks); `from-ast.ts` gets one
call and no logic.

### Semantics

- `new X(n)`: ToIndex of a number, and the realm's RangeError for a negative or too large one.
- `new X([…])`: a literal of numbers without holes, while the array iterator is the realm's.
- A store under a key that may be a missing element would create the property "undefined"; a value has no place for it, so
  such a group keeps the realm's array. Reads under such a key find nothing.

## Result

Prepared path, standalone, SHA-256 of 64 KiB × 50, 4-core cloud machine, 2026-12-24:

| | before (9b3145dd9) | after |
| --- | --- | --- |
| WasmGC | 9,800 ms | 129 ms |
| linear | 10,680 ms | 128 ms |
| Node 26 on the same machine | 146 ms | |

The WasmGC module is 1.7 kB, the linear one 5.5 kB: neither holds the realm any more.

## Review

A review with fresh context ran about 300 programs and as many random ones against the commit before. It found no wrong
answer, but programs that stopped working, all fixed here with a test each: a length computed from other lengths; an
element compared with `undefined`; an element stored in a number variable (`if (a[i] < m) m = a[i]`), or taken by `||` and
`??`; a use before the declaration or in another `case`; a helper module with its own `class Uint8Array`; a parameter
annotated as something else. The flow resolved each name once per place: 400 helpers took 21.5 s to compile, now 7.0 s
(18.8 s before this issue). Also from it: one predicate for "used as memory is" and one `when`; the proof hands the lowering
what an allocation is made of.

Left as it is: `realm/throw-type-error.ts` keeps its name, although it throws a RangeError too: 25 modules import it.
`yield` of a number in a generator that a `for…of` reads traps, as before; a helper whose result is now a number reaches
that too.

## Not in here

- A typed array in a module's variable that is passed to a function (a value in a global).
- `new X(other)`, `subarray`, `slice`, `set`, `copyWithin`; `Uint8ClampedArray`; variables that take another array.
- Typed arrays captured by closures or held in objects.
