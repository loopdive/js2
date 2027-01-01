---
id: 10824
title: "Preserve bytes between active segments when a WASI worker starts"
status: done
sprint: current
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: codegen
language_feature: none
goal: correctness
related: [10448, 10752]
---

## Problem

A WASI worker gets a fresh module instance over the parent's shared memory.
Packing active segments into one page-rounded image fills the holes with zeros.
The next instance then overwrites bytes the parent wrote in those holes.
Even an original page-sized segment needs its source again on the next instance.

## Implementation Plan

- In `src/native/decode-module.ts` share the existing import reader with
  `src/native/memory-image.ts` so imported shared memory keeps its segment boundaries.
- In `src/native/initialize-data.ts` copy active segments into shared memory
  without moving or replacing pages.
- In `tests/issue-10824-native-worker-shared-segments.test.ts` compare native
  worker initialization with two WebAssembly instances over the same memory.
  Check that active data is restored while a byte in a gap survives, that a large
  shared segment remains reusable and that private memory still uses the image.

## Verification

Before the change the native worker saw 0 where the parent wrote 121. V8 kept 121.
The focused native suites for worker state, memory images, command data and this
regression now pass all 17 tests on Darwin arm64. The shared segment test also
checks the LLVM copy instruction because Linux can move the source mapping.
