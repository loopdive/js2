---
id: 10582
title: Sum exact own integer fields without materializing Object.keys
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
reasoning_effort: high
feasibility: high
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

The mixed two- and three-field total takes 20.290 ms for 400,000 calls after
#10577, versus 7.038 ms on Node and 4.017 ms on Bun. TurboFan inlined the
helper into its caller. The JS2 trace still builds a key array, reads length
and performs two indexed reads per field.

Recognize a complete single-receiver reduction over a proven Object.keys
helper in enumerable-numbers.ts. Share the guarded slot update and original
loop fallback with enumerable-counts.ts. Keep count metadata separate in
dynamic-value-legalization.ts. Register a probe in ordinary-object-callables,
the manifest and native-realm-arrays. Use own-integer-sum.ts beside plain-own-lists with the ordinary
entry guards. Accept only integer data for which every intermediate sum is
exact in any table order. Decline exotics, module bindings, getters, boxed
decimals and symbol keys before any user code.

Check both backends, forced misses, observable effects and near misses,
and pin the runtime contract. Compare rotating fresh processes against
the parent, Node and Bun with checksums. Run TS, format, size, repository
quality gates and independent review. Coordinate shared files on #8775.

## Evidence

Baseline from 2026-12-30 on faad32e5f4, the entries driver in the #10577
comparison. It calls a helper that adds the values of a private Object.keys
list by index, alternating {x: 1, y: seed} and {x: 2, z: 5, y: seed}.
The seed comes from argv. An IR trace showed both an unboxed f64 slot
and a dynamic addition with a boxed initial value. Both use the same
unit scan and retain the whole source loop on a miss.

In the fresh paired comparison on 2026-12-30, the same base took 26.784 ms
and the native candidate took 3.523 ms, against Node 24.24.0 at 8.998 ms
and Bun 1.5.0 compiled at 5.436 ms. All 32 rotating groups favored the
candidate after 1,000 warmups per fresh process. Times exclude process
startup and builds. Each invocation checks warm and measured answers.
The two fast-deep-equal 3.1.3 controls (200,000 calls) won 17/32 and
16/32 against the base and remained slower than Node and Bun.

## Checks

All 20 new WasmGC and linear cases passed with allocation verification,
including an accessor deleting itself, coercion changing a later field,
string addition and forced misses. The probe occurs once in each admitted
effect case. A separate native run confirmed all 180 answers for zero, odd
and small iteration counts across four variants. After extending the
matcher to an already boxed return, rebuilding all three drivers produced
identical machine instruction sections.
