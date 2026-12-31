---
id: 9790
title: "Reject impossible starts before entering a RegExp assertion"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: compiler
language_feature: regexp
goal: performance
---

# Reject impossible starts before entering a RegExp assertion

On 3fa7e6c43f23d the backtracking VM still accounts for 64.46% of
17,694 CPU samples in the dynamic marked WasmGC O4 workload. A frequent
lookahead contains character classes, boundary assertions and an end
anchor. The VM retries those alternatives at successive positions.

## Implementation Plan

Share the existing bounded alternative-start analysis between the
Prepared search and the queued assertion compiler. Store a conservative
set of possible first units in unused assertion flags. Skip recursion
only when the unit cannot start any arm. Preserve the capture proof,
direction, end positions, multiline semantics, work limits, legacy
emission and dynamic fallback. Keep a single class walker. Test both
linkage modes and backends against Node. Measure complete marked runs
alongside V8 and direct Wasm, then count VM entries on a diagnostic copy.

## Implementation

src/runtime/wasmgc/values/regexp-alternative-starts.ts walks the right
spine of SPLITs for both search and forward assertions. Rotating a run
of bits includes every unit of a range, even when it wraps past bit 31.
Wider ranges decline the filter. An assertion can keep only the high
29 bits. Candidates with any of the three reserved residues always go
through the VM, as does end of input. A zero mask disables the filter.
Multiline end anchors and lookbehind also retain full matching.

tests/issue-9728-regexp-anchored-alternatives.test.ts exercises both
assertion signs, adjacent assertions, end positions, multiline mode,
reversed bodies, sticky offsets, wrapping ranges and collisions.

A singleton-only prototype changed no counts. The pattern compiler
already merges adjacent characters into ranges. With ranges, the same
eleven marked documents entered the recursive VM 408 times instead of
859 and took 25,316 steps instead of 30,430 on instrumented WasmGC O4.
The checksum remained 826.
