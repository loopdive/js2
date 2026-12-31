---
id: 10669
title: Guard profiled truth tests on Boolean, AnyValue and ordinary object carriers
status: done
completed: 2026-12-31
created: 2026-12-31
updated: 2026-12-31
sprint: current
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: performance
area: compiler
goal: npm-library-support
related: [9722, 10650]
---

## Motivation

In two warm, output-checked runs of the archived TypeScript 418 Linear
module, 956,679 of 2,021,773 general truth tests were at Boolean-only
sites. Another 334,780 tests came from sites that saw ordinary objects
and undefined. An observed type is never proof. A mixed site must
still check the actual value, and a carrier can encode several values.

## Implementation Plan

- Keep the existing opt-in Prepared truth profile. Preserve its 64 Boolean
  sites and the separate ceiling of 16 for the remaining sites. Add an
  optional AnyValue counter to the existing warm edge collector. Accept
  older probes. Validate mutually exclusive counts and source identities.
- In `src/backend/wasmgc/program/truthiness-profile.ts` share guard
  generation across mapping and use. Try the more frequent carrier first.
  Read the actual AnyValue tag with the same helper as general ToBoolean.
  Disable ordinary shortcuts when the program emulates undefined.
  Preserve the evaluated operand for misses and avoid a second evaluation.
- Exercise the real map and shared compilation drivers with unseen
  inputs, stale profiles and observable effects. Require identical default
  modules before and after the patch on both standalone and Linear Memory.
  Verify the existing Boolean budget and bounded growth per trained site.

## Verification

- 141 tests in the Prepared truthiness profile,
  #7258, #7266, #7354 T and #9722 suites passed with IR_VERIFY_ALLOC=1.
  The profile test now counts all warm probes both when the optimizer
  splits the indexed read into two sites and when it keeps a single site.
- For a small side-effecting selector checked against c323220cdec2, default
  outputs and Boolean-trained outputs were byte-identical across the change.
  Default modules were 59,873 bytes on WasmGC and 80,808 on Linear Memory.
  Training the mixed site added 33 and 42 bytes respectively. The trained
  modules contain neither counters nor profiling wrappers.
- A separate native LLVM smoke test measured 100 ordinary and 100 AnyValue
  hits in the training loop. Native builds returned the expected answers for
  object/undefined, Boolean, zero/empty string and string/null inputs,
  including an increment on every call. All three executables were 158,208
  bytes. This checks the mechanism only. The complete TypeScript checker
  needs a fresh profile and a paired end-to-end comparison before reporting
  a performance change.
