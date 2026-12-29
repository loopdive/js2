---
id: 10479
title: Reduce repeated string work when consumers read the full text
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
goal: performance
area: compiler
---

## Implementation Plan

Inspect the prepared IR for a UTF-16 walk over a dynamic string. Separate
the costs of building the value, reading one unit and consuming every unit.
Reuse the existing string proofs and packed instruction editing support in
src/ir/passes. Keep the ordinary path for mutable inputs and observable
conversions. Check correctness on both standalone backends against Node,
including empty strings, surrogate code units, aliases and mutations.
Compare native output on the same drivers with Bun and Node, with independent
checksums. Share recognition with related passes and avoid a second lowering.

## Implementation

- In the immutable concat pass, match a conditional delimiter write followed by
  a private append from a different local. A falsy primitive string is empty.
  Return the piece on that arm. Give the existing batcher the entire expression
  on the nonempty arm. Keep both allocation sites until DCE.
- Share the guarded projection with nested length reduction. The snapshot of
  a direct for-in yields strings. Count checked projections as text while
  rejecting self-appends in length-only copies.
- Keep the fallback of a matched Has/Get pair in the shared member helper
  when several receiver kinds are possible. Ordinary access sites and
  Reflect.get retain their previous decisions. No size budget changed.

## Validation

The initial key fact expanded the fallback on a polymorphic receiver and
prevented nested length specialization. Sharing the fallback reduced the IR
value count of the general renderer in the UTF-16 dispatch case from 314 to
216. The array-only test for simultaneous length and text uses also fits the
existing budget (210 values in that renderer). All 68 tests across #10457,
#10460, #10479 and #9835 pass with allocation verification. All 26 #10457
tests also pass on isolated main. Paired guards, forced misses, aliasing,
getters, an explicit proxy, symbol filtering and full text are covered.

Static review prompted a shared projection check, isolation of the proxy
fixture and restriction of fallback sharing to the paired loop read. The
final review reported no blockers. Typecheck, lint, formatting, compiler
boundary inventory, size budgets, coercion, oracle and dead-export checks passed.

## Warm native measurements

One million calls after 1,000 warmups on Apple Silicon. Medians in milliseconds for the measured loop, excluding startup and compilation. Two series with opposite starting orders, each with 12 rounds and rotating fresh processes. Warm and timed checksums were independently verified for every run. JS2 --native without training, Node 24.24.0 and Bun 1.5.0 build --compile. Some previously started validations may have overlapped the runs.

For clsx 2.1.1 the second argument is a new object with two flags, one toggled on every call. The direct scan uses the same strings without clsx. The independent enumeration test selects two or three keys. Wins are paired, out of 24.

| Workload | main d6ef6aa90c | PR d0f797d13d | V8 | Bun | Wins vs main | vs V8 | vs Bun |
|---|---:|---:|---:|---:|---:|---:|---:|
| clsx full UTF-16 sum | 72.511 | 61.127 | 42.301 | 48.524 | 24 | 0 | 3 |
| clsx final code unit | 74.873 | 55.973 | 30.723 | 48.759 | 24 | 0 | 0 |
| Three flags and a two-unit delimiter | 88.305 | 57.812 | 50.919 | 40.729 | 24 | 0 | 0 |
| Direct string selection and full scan | 15.171 | 15.279 | 17.520 | 6.200 | 11 | 23 | 0 |
| clsx string, length | 31.848 | 31.267 | 38.329 | 26.092 | 19 | 23 | 0 |
| clsx false, length | 29.868 | 29.622 | 18.186 | 21.540 | 16 | 0 | 1 |
| clsx number or array, length | 44.120 | 44.106 | 52.372 | 46.293 | 14 | 24 | 21 |
The direct scan control was byte-identical in the native text section. Both engines still lead on full output.
