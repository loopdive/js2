---
id: 9745
title: "Keep one RegExp backtrack target in locals until its captures can change"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
language_feature: regexp
goal: performance
related: [9736, 9744]
---

# Keep one RegExp backtrack target in locals until its captures can change

A probe of the O4 WasmGC marked dynamic driver at c1943e2d2f07a (seed
4381, 11 inputs) counted 11,654 splits in 40,104 instructions. 5,452
preferred branches failed on the next instruction. 5,914 failed before
another split, a capture change or a recursive assertion.

## Implementation Plan

Keep the newest alternative's PC and position local to the current
invocation of the Prepared RegExp VM. Reuse the existing stack growth
and snapshot helpers in src/runtime/wasmgc/values/regexp-vm-arms.ts
when another split, SAVE, CLEAR or LOOKAROUND needs the pending frame
on the stack. On failure in regexp-vm-bodies.ts retry the local target
before touching older frames. Do not copy the matcher predicates, change
the bytecode, move budget checks, or add target-specific implementations.
Keep legacy output stable. Verify against Node on both targets including
repeated captures, lookarounds, failed alternatives and stack growth.
Measure pushes on instrumented binaries and end-to-end warm times on
unmodified builds. Compare against main, V8 and the direct path.

## Verification

The dynamic patterns in `tests/issue-9736-regexp-frame-capture-storage.test.ts`
exercise retries after consumption, nested alternatives, capture clearing,
assertions, backreferences, Unicode, lastIndex and stack growth on both
targets. A separate differential run compared 12,768 cases against Node,
including group boundaries. All agreed. All 184 selected standalone IR
Test262 RegExp cases passed.

On 11 marked inputs, instrumented copies of O4 WasmGC counted 11,654 →
5,707 frame pushes and 539,152 → 290,120 bytes copied for stack capture
saves and restores. This excludes assertion snapshots and other allocation.
The local comparison used uninstrumented builds from c1943e2d2f07a,
Node 25.9.0 arm64, marked 18.0.2, seed 4381, 32 rotating pairs of 660
dynamic operations after warmup. WasmGC took 35.55 → 33.25 µs and Linear
38.48 → 32.03 µs per operation. Median paired changes were −6.1% and
−16.9%. Modules grew by 49 and 53 bytes. V8 took 2.46 and 2.42 µs.
With #9744 already applied, deferring frames saved a further 7.0% and
11.0% in the same experiment. All 11 HTML outputs matched Node on both
targets for the combined build. The direct emitter retains eager frames.
