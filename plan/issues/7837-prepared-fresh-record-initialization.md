---
id: 7837
title: "perf(ir): batch initial writes to fresh ordinary records"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-06
updated: 2026-12-25
priority: high
horizon: m
feasibility: medium
task_type: performance
area: ir, compiler, runtime
goal: performance
parent: 4157
depends_on: []
assignee: "ttraenkler/codex-acorn-record-init"
---

# Batch initial writes to fresh ordinary records

Acorn creates 7,252 short-lived grammar error records during the full warm
self-parse. Each constructor assigns five literal keys. The local Wasm
experiment built the same ordinary table in a single operation. It improved
the full Acorn benchmark by 1.89% and Deno core by 1.18%, measured against the
faster of two identical controls per process rotation. Both results improved
in all four rotations. The measured experiment is recorded in the
[coordination PR](https://github.com/loopdive/js2/pull/7526#issuecomment-7452316111).

## Implementation Plan

- Derive an initialization plan from a bounded run of consecutive writes to
  the same ordinary receiver. Start with distinct constant non-index keys and
  pure constant values. Preserve the JavaScript assignment order, including
  the right-to-left order of chained assignments. Refuse when a dynamic key,
  observable evaluation, control-flow join, or unproved receiver alias
  interrupts the run.
- Feed the same plan to Prepared selection and WasmGC lowering. Check that the
  actual receiver is an extensible fresh ordinary object. Prove through the
  live prototype chain that every batched key would create an own writable,
  enumerable, configurable data property. Finish every runtime check before
  performing the first write.
- Build the canonical ordinary table with the existing key hash, bucket
  placement, attribute flags, and insertion sequence. Leave the receiver
  identity intact. Keep the original write sequence on the general branch,
  including effects and exceptions from inherited setters.
- Coordinate the legalization and native resource hooks with the Acorn
  convergence PR and the ordinary data operations grouping PR. The batch
  initializer has its own matcher and body and uses the existing general
  Get/Set behavior at the fallback.

## Acceptance

- Prove use through the regular Prepared Standalone entry point with source
  fixtures. Check descriptors, enumeration order, inherited setters, inherited
  nonwritable properties, detached objects, altered prototypes, repeated keys,
  arbitrary callers, and partial effects at the first failing assignment.
- Inspect the emitted Wasm. On the admitted path a single table initialization
  replaces the individual setter and insertion calls. The original setter
  sequence remains available on the fallback.
- Rebuild pinned Acorn and check the full reference corpus, complete Acorn and
  Deno token traces, and Deno AST. Measure the warm Acorn self-parse with resident
  input and the complete Deno fixture using isolated, rotated processes. Compare
  the change alone and with the eligible staged optimizations.

## Representation alternatives

A separate local Wasm experiment placed the five markers in WasmGC fields.
It kept ordinary descriptor creation on the existing guarded method
fallback, before a replacement parser method received the record. The full
Acorn run avoided 7,252 tables, served 82,918 reads and 7,061 later writes
directly, and required zero materializations. A real replacement method
observed the record's own keys and installed an accessor before forwarding
it. This fixture, the inherited-setter fixture, and all exact AST and token
comparisons passed.

The compact layout with reused method guards was 1.68% slower than the
batch-initialized descriptor control in the warm Acorn self-parse. Adding
the shared prototype lookup shortcut reduced the total penalty to 1.67%.
Every prototype shortcut taken in the audit agreed with the ordinary search.
The control took about 36.0–36.1 ms, and V8 took 3.01 ms in this series.
Implement the ordinary initializer first. The compact layout stays an
experimental representation with its own performance evidence.

## Source verification

The regular Prepared Standalone source fixture selects the native initializer.
Independent instrumentation in generated Wasm observed the direct return for a
fresh receiver and the original strict write failure for an inherited read-only
property. Additional probes checked colliding and Unicode keys, enumeration
order, descriptor attributes, borrowed receivers, null prototypes, inherited
setter effects, and rejection of a projected key with a matching altered slot.

The pinned source compiler reproduced Acorn using the same staged Standalone
composition for control and candidate. The complete candidate matched all 23
exact AST cases, Deno core's full AST, and both complete token traces. It used the
initializer on all 7,252 Acorn records and all 927 Deno records. The additional
projection validation reproduced the timed raw Wasm byte for byte.

Over four isolated process rotations the median elapsed improvement against the
faster of two identical controls was 1.09% for Acorn and 1.19% for Deno. Both
improved in every rotation. Median warm Acorn elapsed time was 36.68 ms versus
3.02 ms on native V8. The optimized Wasm grew by 428 bytes.

## Three ordered initial assignments

The Prepared initializer also accepts three distinct keys with precomputed
values. The guarded fallback performs each assignment in source order so an
inherited setter sees earlier writes and a strict write error occurs at the
original assignment. Four focused tests and the type check passed.

On the staged Standalone build, all 23 AST comparisons and all 41,890 token
labels and spans matched. In four interleaved processes the paired median
thread CPU improvement for the warm Acorn 8.16.0 self-parse was 3.57%.
Absolute medians were 34.95 ms for this change, 35.95 and 36.09 ms for two
identical controls, and 3.16 ms for stock V8.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `970251167a` (2026-12-06).
