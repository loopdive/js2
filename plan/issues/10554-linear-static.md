---
id: 10554
title: "Linear memory: omit static blocks without outgoing references from collection"
status: done
completed: 2026-12-30
sprint: current
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: medium
task_type: performance
area: backend
goal: performance
related: [9441, 9466, 10228, 10549, 10598]
assignee: ttraenkler/codex
---

# Reduce work on the permanent part of the linear heap

The experimental native TypeScript 5.9.3 program built over
`94a46f0e` starts with 68,657,472 bytes before the variable part
of the heap. In the first warm single-unit profile the block visitor
accounted for 422 of 3,416 samples. That includes all visits to
objects, so first measure the part attributable to the static data.

## Implementation Plan

- Inspect the final image and the warmed visitor for the same program.
  Measure the actual number and distribution of blocks and outgoing
  references. Compare with the staged three-unit LLVM profile build.
- Keep all addresses and root semantics. A static cache, a mutable
  reference field or a sequence of references can still lead to a
  moving object. No exemption based only on what an object contains
  at startup. Keep dynamic old blocks and compaction correct.
- Reduce work only where layout proves it unnecessary. Check both
  startup modes, global mutation, collection in loops and at host
  boundaries, the native path and the cost in build time and bytes.
- This is independent of the paused generational collection experiment
  in [Old objects stay in place](https://github.com/loopdive/js2/pull/9982).
  Keep collection frequency unchanged. Track only reference writes that
  may target the literal prefix. The new bound applies only to copying
  collection. During compaction the existing marking pass scans every
  older block. The relocation pass can skip the longest range that
  marking found to have no references into the moving heap.

- Keep the prefix bound in `StaticImage`. Use the existing record write
  barrier in `MemoryRegions` and preserve the boundary in `LiveHeap`.
  Move layout matching to `reference-run.ts` and share the collector's
  scan loop between arrays and groups of fields. Keep one slot visitor
  for both tagged values and direct addresses.

## Evidence and bounds

On the three-unit profile build the visitor accounts for 663 of 5,457
samples across four runs. Of 161,905 permanent blocks, the first 123,746
are 61,873 pairs of string data and strings. After initialization 20
strings had nonzero memo fields at addresses between 3,218,592 and
4,455,936. Skipping every string would lose live references.

For copying collection, scan from the image base through the highest
address of a literal that received a reference. Resume at the original end of the literal
prefix. All initial references are to permanent addresses. Preserve the
split when coalescing unused blocks in an evaluated start image. A fresh
start image has its own permanent base. The library key depends on the
sorted set of relevant types. Each program builds its own write helper
with the image boundary, so programs with different text sizes can share
their lowered library code.

## Checks on 5ed2ed3b177291

- Reserve the extra scan only for at least 1,024 flat strings in an
  uninterrupted prefix containing only string records and arrays of
  nonreferences. Below the threshold the 25-literal test emits the
  same 122,724 bytes of Wasm. With 4,096 literals the module grows from
  672,472 to 672,562 bytes. Both native executables are 754,416 bytes.
- Keep the upper bound monotonic across writes. Exercise two actual
  split memos, allocation pressure, and freshly returned arrays after
  relocation. The dead-block pass now uses one traversal without
  materializing the list of blocks. Test fillers on both sides.
- Compare fresh and reused library outputs at 1,023, 1,024, 1,025,
  1,024 and 1,023 literals. Verify that a writer is reused above the
  threshold even when the image length changes.

The 4,096-literal fixture exercises split, mutation of the result and
allocation pressure in native code with LLVM. With alternating order in
16 pairs, median CPU time per process fell 6.46% (12 of 16). The warm
elapsed times varied widely (9 of 16). The single-build totals on this
busy host were 5.88 + 5.47 s before and 10.25 + 9.10 s after for Wasm
and LLVM, respectively. These samples do not isolate build overhead.
All 120 test262 files in `built-ins/String/prototype/split` passed on
linear memory.

## Native TypeScript experiment, separate from the fixture

Reused the archived TypeScript 5.9.3 program and the trained LLVM units
001 and 002. In unit 004 the two split memo writes raise the upper bound
and the collector skips the unmodified suffix. These are edits to staged
LLVM for this experiment. A clean native build of the full package with
the new compiler is still outstanding.

The first trial lost two profiles to control-flow changes. Retrained
004 with the original input and verified every object and profile
before measuring. The comparison build and trial agree byte for byte
on 1,573 UTF-16 results. An equal-length one-unit corruption was detected.
The executable shrank from 229,573,984 to 229,524,128 bytes.

With six fresh processes and 42 alternating pairs per process (110
`transpileModule` calls per batch after 60 warmup batches), the median
of paired elapsed time ratios was 0.9373 (143/252 wins) and CPU time
0.9307 (159/252 wins). Five of six elapsed medians and all six CPU
medians improved. Separate warm elapsed medians were 379.83 and 356.35
microseconds per transpile. Short declarations varied in their comments.
This covers the complete transpilation of those inputs, not type checking
an entire project. Host load varied substantially.

## Integrated visitor and checks on 7c947d44

In an earlier TypeScript artifact, 19,763 of 32,358 move sites were
in sequences of at least six fields of the same representation.
The collector now shares a loop for these runs and for repeated single
fields or pairs separated by a word. It visits only traced slots, in
layout order. The filler pass streams block starts and splits gaps at
the text boundary.

All 38 tests passed across seven files, including fresh and reused
libraries, evaluated images, split memos, mixed fields, copying and
compaction. An extra local control kept a mixed record reachable only
through the memo of a high literal, then updated a lower literal.
Across four cycles the 6 MiB heap completed seven compactions and the
12 MiB heap completed seven copying collections. Each read checked
typed fields, tagged addresses, immediate integers and intervening words.

The uninstrumented control with 1,060 literals shrank by 553 bytes
on each heap (146,004 to 145,451 bytes at 6 MiB and 146,006 to 145,453
at 12 MiB). Under Node 25.9.0, after eight warmups, the median paired
elapsed ratios over 24 alternating pairs were 0.978 and 1.011 respectively.
Each batch was under a millisecond at the median. No clear timing effect
was established. Full native checker measurements remain separate.
