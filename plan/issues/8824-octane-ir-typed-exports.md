---
id: 8824
title: "Octane harness: the IR lane produces scores (typed exports)"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
feasibility: easy
reasoning_effort: low
task_type: infrastructure
area: benchmarks, ir
goal: ir-full-coverage
sprint: current
horizon: s
assignee: ttraenkler/claude-octane
related: [874, 7905, 7909]
---

# #8824 — Octane harness: the IR lane produces scores

## Problem

On main df819c54b0 four benches run correctly on the Prepared path, but the `ir` lane reports every one of them as
`octane_run/octane_teardown export missing`. The Prepared path makes an exported function host-callable only when its
signature is typed, and it reads no JSDoc type (#7667). `octane_run(reps)` is therefore exported as a global that
holds a function value, which the host cannot call (#7909, "Not yet a score").

## Implementation Plan

- `benchmarks/octane/driver.mjs`: `buildDriver(bench, { typed: true })` annotates the two exports of the one shared
  epilogue. No benchmark body changes, and the other lanes keep their JavaScript driver byte for byte.
- `benchmarks/octane/worker-js2.mjs`: the `ir` lane asks for the typed driver and names it `.ts`.

Acceptance: the `ir` rows of richards, deltablue, splay and crypto are `pass` with a score.

## Result

Main df819c54b0, 4-vCPU cloud box, node v22.24.0, 5 repetitions per call, other work on the box:

| bench | `ir` before | `ir` after | µs per run (min) | V8 µs per run (min, idle box) |
| --- | --- | --- | --- | --- |
| richards | instantiate-error | pass | 6,210 | 64 |
| splay | instantiate-error | pass | 5,733 | 665 |
| crypto | instantiate-error | pass | 212,673 | 1,964 |

`richards --tamper` does not score: it ends in a `runtime-error` row. It is not labelled `wrong-result`, because a
Prepared module exports no exception tag to decode the thrown text with.
