---
id: 10437
title: Reduce short string copying in native concatenation
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: medium
feasibility: medium
task_type: performance
area: compiler
goal: performance
---

## Problem

The array and mixed clsx controls still lose to Bun and V8. The
prepared linear profiles show the binary concatenation helper in the
hot path. Its short-string copy loop was selected for WasmGC, whose
array.copy is a runtime call. A linear destination has checked ranges
and memory.copy. The native optimizer sees the corresponding move.

## Implementation Plan

Use the existing linear copying definition assembled by copyingConcatSlots
and the neutral operations in src/runtime/wasmgc/values/string-unit-copy.ts
and string-concat-bodies.ts. Compare copying each unit with the shared
range copy and check the tradeoff of postponing copying until characters
are needed. Keep the normal WasmGC path, length rules and shared storage
contracts. Factor the common copy operation instead of duplicating a
concat body. Test zero lengths, short slices, different encodings, ropes,
the threshold and repeated use of the original strings. Measure the same
source with the parent and change, alternating order and checking output,
including consumers that read characters. Retain only measured wins.

## Exploratory results

On arm64 macOS at becc07b815, the first series used 25 rotated
rounds of 100,000 calls after one discarded round. Each process
also ran 1,000 untimed calls. There was some background compilation.
All 375 measured warm-up and timed pairs of checksums matched the
independently computed values. Times are medians in milliseconds.

| Policy | clsx arrays | clsx mixed | Read a code unit of joined slices |
| --- | ---: | ---: | ---: |
| Original | 10.729 | 12.103 | 2.080 |
| Copy ranges | 10.789 | 12.103 | 1.921 |
| Always defer nonempty joins | 9.967 | 10.560 | 2.972 |
| Check for flat operands before flattening | 10.533 | 12.044 | 2.036 |
| Flat checks and range copies | 10.914 | 12.000 | 1.871 |

The deferred version won both clsx tests in every round and lost
every character-read round. A short append and a character read
therefore need separate controls. Check a single appended character,
a loop that builds a word one character at a time and the cost of
retaining intermediate values. Try selecting repeated writes at
compile time instead of predicting future uses from operand sizes.

## Selection before lowering

In src/compiler/linear-concat.ts move the existing withCopyingConcat
step out of prepared-lowering.ts. Use walkChildren and rewriteChildren
to identify multiple concat results stored in the same local within
one loop. This is a cost estimate only. No identity, content or use
is discarded. For a selected join with nonempty operands construct
the same immutable pair of strings that the existing helper uses for
long results. Keep the original concat for an empty operand. Reuse
the reserved string types in CopyingConcatSlots. Leave the regular
WasmGC helper and ordinary single joins alone. Validate against the
single append counterexample and both targets, including saved values.

## Final results

Control 0df847d888, arm64 macOS and the same inputs compiled with
--native, Bun 1.5.0 compile or Node 24.24.0. Median milliseconds for
100,000 calls after 1,000 warm-up calls. Each driver ran in a fresh
process per round. Rotate order and seed after a discarded round.
File size and the Mach-O text section are in bytes.

| Workload | main | Change | Bun AOT | Node/V8 | Wins vs main | vs Bun | vs Node | File Δ (B) | Code Δ (B) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| clsx arrays | 11.066 | 10.816 | 5.105 | 6.439 | 20/24 | 0/24 | 0/24 | +16928 | +5796 |
| clsx mixed | 12.710 | 11.271 | 5.133 | 7.448 | 24/24 | 0/24 | 0/24 | +16928 | +5788 |
| Read joined slices | 2.154 | 2.154 | 3.696 | 6.180 | 14/24 | 24/24 | 24/24 | +304 | +4300 |
| Append one character | 1.663 | 1.608 | 2.573 | 1.814 | 16/24 | 24/24 | 20/24 | +304 | +4300 |
| Build a 12-character word | 14.151 | 14.276 | 2.229 | 7.582 | 14/24 | 0/24 | 0/24 | +304 | +4296 |

The change wins 24/24 mixed and 20/24 array pairs against main. Bun and Node still win all pairs on both workloads. The one-character and slice-read controls already led both engines. For the word built from twelve characters, the unpaired medians differ by 0.9% in the slower direction, while the paired median ratio is 0.998 and 14/24 pairs favor the change. There is no reliable improvement there. The native binaries grow because selected sites carry checks and storage instructions. The main measurement is runtime, and there is no claim of faster builds or smaller files.

All 480 measured processes matched both predictions. A background test run was possible while preparing the executables. The final comparison ran the compiled programs serially. All 258 tests in the string-output, shared-tail and lowering suites passed with allocation verification. The five prepared WasmGC modules for clsx with fixed and changing strings, numbers, arrays and mixed values were byte-identical.

## Correctness

The array control supplies [input, 0, false] and [index % 2, "npm"] to the original clsx 2.1.1 export. The mixed control alternates an array and a number next to an object with a changing field. The other programs read a code unit of two joined slices, a word with an appended punctuation mark and a word built in a twelve-iteration loop. They vary character position with the seed. A separate calculation using UTF-16 code units and the input values checked both warm-up and timed results, including the runs with Bun and Node.

The tests cover empty pieces, saved intermediate strings, nonzero offsets, isolated surrogate halves and both sides of the short-string limit. A neutral module tests the copy path on either side at offset zero, repeated positions of one shared call instruction, a shared loop body, mixed function handles and a recursive type group. The module runs as emitted and after packing and local sharing.

No full local Test262 run.
