---
id: 10383
title: Share sealed fields across the receivers that have them
status: done
completed: 2026-12-28
updated: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: npm-library-support
related: [9151, 9433, 10010]
---

## Problem

The field read in the dynamic `mime-db` operation sees both objects with
`extensions` and objects without it. A common struct across the entire
receiver set cannot give that field a slot. The compiler tests individual
constructors even when many use the same storage. In an O4 diagnostic
with function names, the benchmark closure on b40d99c3 had 1,047
`ref.test` instructions targeting numbered types.

## Implementation Plan

- In `src/ir/classes/sealed-families.ts` consider the holders of the
  requested field after considering complete receiver sets. Keep the
  existing type joins, prefer previously shared slots, reject overlapping
  groups that cannot form a hierarchy and bound the depth for WasmGC.
- In `src/ir/classes/sealed-shapes.ts` retain the shape that declared
  each inherited slot. Each constructor still initializes its own fields.
- In `src/ir/classes/sealed-members.ts` emit one alternative per declaring
  shape. Keep accessors specific to their receiver. A missing field must
  still reach the prototype, even when only one field alternative remains.
- Compare observable reads and writes with Node. Check constructor identity,
  aliasing, nullish receivers, getter and setter effects, crossing sets of
  keys, incompatible storage and depth. The small regression should need
  one type test, a shared field load and the prototype load on a miss.

## Results on 2026-12-28

The old small regression needed five struct reads. The new one needs two.
The named O4 diagnostic has 33 reference tests targeting numbered types
in the same closure. These are static counts. In the 11-operation control,
both modules still called the general dynamic member reader 11 times.

For timing, compile the pinned `mime-db` 1.54.0 dynamic standalone npm
operation with the regular 120 s budget, no debug names, Node 25.9.0.
Both builds selected O4. The control was an archive of b40d99c3. The
release modules began with SHA-256 0d383a5ca5b3 and 91b29ec6f687.
Both had zero imports. Each instance matched Node for 84 length and seed
combinations and for the timed checksum of 33,110.

Run eight processes with opposite initial orders, two instances per
module and Node, rotating the order in ten-batch blocks. Drop the first
120 batches per process and time 340 batches of 9,933 operations each
with seed 4381. Take the median of the paired savings within each block
and then across the 272 blocks. Bootstrap blocks within each process.

| Measurement | Control | Shared slots | Node |
| --- | ---: | ---: | ---: |
| Warm median, ns per operation, duplicate mean per batch | 447.86 | 26.79 | 6.07 |
| Prepared compile, s | 12.74 | 15.55 | — |
| Binaryen O4, s | 4.02 | 2.66 | — |
| Raw module, bytes | 568,274 | 537,871 | — |
| O4 module, bytes | 488,417 | 463,867 | — |
| Harness setup, ms | 5.29 | 4.15 | 3.19 |
| File read, ms | 0.18 | 0.13 | — |
| Module compilation or JS import, ms | 2.25 | 1.64 | 1.97 |
| Instantiation, ms | 20.74 | 19.86 | — |
| Separate initialization, ms | 0.00 | 0.00 | — |
| First 11 operations, ms | 1.68 | 0.52 | 0.03 |
| Process and harness remainder, ms | 1,753.23 | 1,739.72 | 44.07 |

The grouped paired wall reduction was 94.50% (approximate 95% interval
94.44–94.61%), and thread CPU fell 94.25%. These are paired statistics,
so they differ from dividing the table medians. Startup figures use six
fresh processes per variant and compiler figures use one build each on
a shared machine. Treat them as observations. The separate regular npm
harness reported 0.024× and 0.468× Node on its two nine-round runs.
The implementation still trails Node. No package code, benchmark inputs
or published results were changed.

## Queue regression on 2026-12-28

On Node 25.9.0 with one Vitest worker, the 25 object-loop tests in
`tests/issue-10010-threads-for-objects.test.ts` pass on main 1f69e085.
At 9e41b685 the seven partial-family tests still pass, but two object
loops run serially. For both Shape and Square the answer matches Node,
yet the loop counter advances by zero instead of one.

Compare the inferred receivers inside the two overridden getters with
the field read in their caller. Keep the most specific proven receiver
when no dispatch alternatives need merging. Check that sharing a field
among only some receivers still saves tests, that overridden getters
keep their behavior, and that eligible loops still run across threads.

The reduced case showed that an inlined `this.k` in the Shape getter
cast to SealedFamily, even though its receiver was known to be Shape.
The loop analysis could no longer match the reference cast to the class
checked by that arm. Restoring the concrete receivers alone let both
loops open to helpers, with answers 3 and 27 as in Node.

`SealedMember.placesOf` now returns the closest common shape directly
for an already resolved field or accessor. Only split dispatch groups
fields by the ancestor that declares their slot. This removes the
per-access accessor set and avoids constructing duplicate alternatives.
The new test checks that reading and writing a known receiver uses one
struct type even when a separate site groups some rows by a shared key.
Before the fix the same test saw two types.

All 116 tests in seven files passed on Node 25.9.0 with one Vitest
worker (#9151 shared slots, #9512, #9589, #10010, #10028, #10123 and
#10383). The partial-read case still uses one type test and two struct
reads. The timing table above predates this correction.

## Recheck after the thread fix

On 2026-12-28 the same eight-process comparison against main `1f69e085`
ran 2,720 paired batches with Node 25.9.0. All 84 controls per Wasm
instance matched, as did the timed checksum of 33,110. Both standalone
O4 modules passed three API inputs and imported nothing.

| Per operation | Main | Corrected | Node |
| --- | ---: | ---: | ---: |
| Wall time (ns) | 972.55 | 32.26 | 14.87 |
| Thread CPU (ns) | 460.21 | 24.56 | 10.07 |
| Wasm bytes | 500,745 | 476,195 | — |

Other tasks ran concurrently. Prefer the paired CPU reduction of
94.54% (block bootstrap interval 94.45% to 94.67%) over comparing
wall times to earlier runs. This lookup still trails Node. The separate
standard dynamic harness reported 0.031× and 0.591× Node.
The SHA-256 prefixes of the measured modules are `9722d7dfefaa` and
`0e814beb8f4f`. The two family kinds now use the same group key helper.
