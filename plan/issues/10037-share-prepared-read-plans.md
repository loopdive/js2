---
id: 10037
title: "Reuse guarded field reads and direct calls across Prepared program regions"
status: done
created: 2026-12-27
updated: 2026-12-28
completed: 2026-12-28
priority: high
reasoning_effort: high
feasibility: hard
task_type: performance
area: ir, compiler
goal: performance
related: [7682, 7983, 7984, 8430]
---

# #10037 — Reuse guarded field reads and direct calls across Prepared program regions

## Problem

A scanner or tree builder may look up the same object's layout for every field. It can
also read each key through a descriptor after checking the layout. Short helper calls
separate the producer of a number or string from its consumer. Each pass sees only
part of the work that could be removed. The parent goal is [Acorn at V8 speed](./7682-acorn-at-v8-optimizing-tier-speed-on-the-ir-path.md).

## Implementation Plan

- Use one plan in `compact-read-plan.ts` for compact field groups. Keep the tests for
  moving writes and the update sequence in `compact-read-updates.ts`. Preserve the
  original instruction sequence on a miss, including the order of local assignments.
- Share the receiver proof with bound stores, parent records and cursor context
  reads. In `own-data-rows.ts`, tie any extra startup slots to the existing owner
  checks and retirement hooks. Keep one authoritative descriptor for reflective access.
- Carry the scanner's known ASCII range into string and key comparisons. Reach a direct
  method or callback only after checking its identity. Fall back on changed methods,
  missing fields and unexpected representations without evaluating a getter twice.
- Use call and branch profiles to select inlining and outlining opportunities. Keep
  semantic checks independent of profile counts. Count shared instructions once per
  occurrence up to two visits, using one traversal for all consumers.
- Separate planning from emission and keep every function within the project's
  existing limits. Register new physical modules in their owning compiler layer.

## Acceptance

- Exercise ordinary and specialized execution, including callbacks, aliases, changed
  descriptors, missing properties, reentry and non-ASCII input. Check emitted Wasm
  and run the focused Prepared tests.
- Compare the warm self-parse of Acorn 8.16.0 with the upstream compiler and Stock V8.
  Load the input at runtime. Train only on independent inputs. Check the trees and
  token stream separately from the time measurements.
- Run the npm report's standalone dynamic case separately. Its compilation options and
  measurement protocol differ from the profiled comparison.

## Result

Compact records now share a read plan across fields and updates. A startup row
holds references to the original descriptors. Changing a descriptor retires the
row before the flags change. A known ASCII range can flow into a later comparison
and a guarded call can consume the result directly. Predictions still require
a live identity check. Packed key reads require a dominating definition even for
locals written only once. The startup reader and row extension use the same
byte accounting, including numeric arrays.

### Acorn 8.16.0

The comparison uses the unmodified module as runtime input. Only esbuild 0.25.12
and Axios 1.16.1 train the profiles. The control is the upstream compiler at
19fa546883. These counts come from separate instrumented runs.

| Per complete parse | Control | With shared plans |
| --- | ---: | ---: |
| Raw module bytes | 1,347,189 | 1,365,674 |
| O3 module bytes with branch profiles | 1,325,581 | 1,279,019 |
| Executed Wasm operations with branch profiles | 155,834,144 | 131,391,110 |
| Direct calls | 786,894 | 685,887 |
| Indirect calls | 22,247 | 7,090 |
| General property reads | 46,602 | 11,155 |
| General numeric unboxing calls | 38,079 | 10,083 |
| Allocation instructions | 117,003 | 99,896 |

In one warm ARM64 TurboFan disassembly, the 12 sampled functions with matching
names across both builds totalled 155,700 and 121,680 bytes respectively.
Static call sites fell from 2,305 to 1,838. This sample excludes renamed or
missing functions and does not measure total native code size or CPU time.

Raw, O3 and O3 with branch profiles each matched all 23 trees, 41,890 tokens
including EOF, two API cases and three method replacements. Each passed 361
checks covering callbacks, method changes, tree construction and site mutations.
The comparison used the earlier unchanged corpus because a referenced example
is absent from the newer checkout. A separate instance recovered from one
expected syntax exception and handled 38 valid inputs in both orders.

See the PR for paired timing and the independent npm report check. The speed
target remains with the parent issue. No package source, training profiles or
generated binaries are needed by the optimization.
