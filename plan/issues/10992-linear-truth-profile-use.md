---
id: 10992
title: Apply guarded Prepared truthiness profiles when building directly for linear memory
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: optimization
area: compiler
goal: npm-library-support
related: [10669, 10957]
---

## Implementation Plan

Use the Prepared truthiness sites already shared by the standalone and linear
emitters. A full TypeScript 5.9.3 check and emit on 50924a48323b reached the
generic helper 1,260,401 times per warm invocation. A separate experiment on
the resulting Wasm used guards at 192 physical sites and avoided 803,185
helper calls. Those counts establish a reason to test earlier specialization.
They do not measure a speedup or predict how many Prepared sites will match.

Let buildPrepared in src/benchmarks/prepared-compile.ts accept a completed
truthiness profile for a direct linear build. Keep collection on standalone
WasmGC and retain the page, instrumentation and call-target restrictions.
In src/compiler/ir-program-presentation.ts reuse preparedBackendOptions and
the existing source-hash validation, ranking, guards and general continuation.
Keep one implementation for both emitters and avoid a second site table.

Exercise the direct linear consumer in tests/prepared-linear-truthiness.test.ts.
Keep the shared target tests with #10708 so each change can land independently. Require a real module change for matching input, no probes
in the result, no specialization on a stale source, and correct results with
exactly one evaluation even on untrained inputs. Verify no change for a
default build. Report module bytes separately from runtime.

## Verification

The original two suites passed 29 cases before the test split. After the split
the direct and call-training suites passed 15 cases. An isolated integration
with #10708 passed all 31 cases across the three suites. A native
LLVM smoke test evaluated the selector once for each of eight inputs and
returned the same answers with and without training. On this fixture linear
Wasm grew from 5,471 to 5,508 bytes. Both executables were 55,904 bytes.
The untrained linear and standalone modules and the standalone collection
module matched 51888110a2c3 byte for byte. These are correctness and size
checks. The end-to-end TypeScript timing still needs a matching profile.
