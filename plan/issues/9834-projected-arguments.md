---
id: 9834
title: "Skip unused argument vectors after dispatcher projection"
status: done
completed: 2026-12-26
sprint: current
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [7682, 9731]
---

## Implementation Plan

A projected dispatcher tests only a function reference. The planner for
zero-formal targets expects a separate carrier test and misses that form.
In typed-context-calls.ts share one decoder between the single-argument
and zero-formal paths. Recover a missing carrier from the same fresh
allocations that qualify for specialization. Require a unique parent, the
existing signature and layout, a verified dispatcher body and an unused
count and extras vector. Keep the ordinary path when any premise fails.

Run the Wasm tests on both dispatch forms with an argument reader, an
argument-ignoring callback, an identity miss and extra observable work.
Check ambiguous allocations. Compare allocation counts, native code and
paired warm Acorn self-parse with and without offline profiling. Keep the
existing representation, call order and receiver identity. One shared arm
decoder and one allocation scan should suffice.

## Results

Both dispatcher forms use one decoder. The tagged path can reuse the
signature without a plain allocation. It checks the closure hierarchy
and self type before bypassing the dispatcher. The untagged path uses a
single allocation scan and declines ambiguous parents.

On the complete runtime-input Acorn 8.16.0 self-parse with external
branch profiling, allocation operations fell from 128,339 to 118,019.
The 5,160 omitted argument lists each avoid a sequence and its wrapper.
The native updateContext body shrank from 4,984 to 3,888 bytes.
Indirect calls were unchanged. Paired wall time improved by 1.37% with
the profile and 1.18% without it. Identical control copies differed by
up to 1.49%, so the timing evidence is inconclusive.

Tests exercise projected and explicit checks, readers, ambiguous
allocations, additional side effects, tagged targets and a foreign
closure outside the expected hierarchy.
