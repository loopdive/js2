---
id: 9956
title: "Reuse constant property hashes across checked context reads"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: s
feasibility: high
reasoning_effort: high
task_type: refactor
area: ir
goal: ir-full-coverage
related: [7682]
---

## Implementation Plan

Use the canonical string decoder and the existing UTF-16 property hash
in specializeContextFields in src/backend/wasmgc/program/context-fields.ts.
Keep the mask from the live table and validate each descriptor and exact
key. Leave the runtime hash load in place for unrecognised initializers.
Reuse the runtime's conditional builder for the integer arms.

Exercise the emitted code in tests/prepared-context-fields.test.ts.
Require three fewer hash loads on canonical input and the original load
for a noncanonical key. Cover collisions, different table lengths, deleted
entries, accessors and single evaluation on the callback and store paths.
Compare the externally profiled warm Acorn self-parse against a matched
control and check ASTs, tokens, mutations and module size.

## Result

The preflight computes each known literal's hash at emission and keeps
the live table mask. It still checks entry presence, descriptor flags
and the exact key. Integer branches share i32If. The false-value test
has its own function and the local branch builder has been removed.

Five focused tests passed, including hits at three capacities, a collision
resolved by growth, a noncanonical initializer and a successful direct
store. The baseline and candidate each matched 23 ASTs, all 41,890
tokens including EOF, two APIs and 231 mutations before optimization,
after O3 and with external profiles. Separate callback, method and AST
cases passed at all three stages.

The full Acorn 8.16.0 warm self-parse loaded the input at runtime.
Training used esbuild and Axios. The profiled build executed 104,983
fewer struct reads and 209,966 fewer Wasm operations. Module size fell
from 1,687,929 to 1,687,896 bytes. Raw size was unchanged.

On ARM64 with Node 26.15.1, ten paired groups of 72 warmups and 30
two-parse blocks gave +0.65% wall time (MAD 2.63 percentage points)
and -0.08% thread CPU (MAD 0.96 points). The change in time is within
the spread. The measurable gain here is less generated work.
