---
id: 7772
title: "Pass private invocation context through demand-selected Wasm call edges"
status: done
sprint: current
created: 2026-12-04
updated: 2026-12-08
completed: 2026-12-08
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7684
depends_on: [7769]
assignee: "ttraenkler/codex"
---

# Pass private invocation context through demand-selected Wasm call edges

## Implementation Plan

Prepared native invocation owns a receiver, an argument count and a vector of extra
arguments. Propagate demand for these fields from reads through direct calls and
typed closure families. Keep the public scalar ABI and native exception identity.
Preserve publisher effects between sibling calls and private restoration on throws.

Measure the source-built compiler on the same Acorn corpus as its parent. Record
compiler, harness and steady-state parser time separately. Compare the full AST and
test local calls, typed indirect calls, nested exceptions and independent entry calls.

## Implementation and evidence

The resource owner records its three global slots and the handles for native
dispatchers and argument helpers. The closed-module pass follows direct calls
and canonical typed-call families. It passes only the fields read along those
edges. An owned frame may discard its save/restore handler when all three
fields are private, its protected expression has only internal branches, and
its outer code exclusively saves and restores those fields. Count publication
remains ambient when the caller can observe its effects after a child returns
or throws. Numeric host entry wrappers retain their original canonical types.

On 2026-12-03 UTC the required Standalone compiler built pinned Acorn 8.16.0
and its corpus driver. The source and driver SHA-256 values were
`efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f` and
`2d627d62409ca2a8d5dd6ea3d10b4826c42503e601870458d0ac4a5bf86d0d11`.
The matched build includes the Session B Acorn integration and the private-GC
carrier change in PR #7807. Both modules have zero imports. Both the raw
candidate and its Binaryen O4 result reproduced 23/23 complete reference ASTs.
The candidate raw SHA-256 is
`25f3067c45972896040bba34b72257e4690e81d160f18ea9278adba468f43aff`.
The O4 pair was `c11f841c7e8c` (parent) and `ed05eff996ca` (candidate).

| Warm Acorn self-parse, median per call | Parent O4 | Candidate O4 |
| --- | ---: | ---: |
| Forward | 135.647 ms | 123.595 ms |
| Reverse | 136.512 ms | 123.016 ms |

The runner used fresh Node 25.9.0 processes, 22 warmups per lane and direction,
two parses per lane per block and 32 rotating blocks per direction. The paired
geometric mean elapsed time fell 9.79% (within-direction bootstrap 95% interval
8.36–11.22%). The candidate won 61/64 blocks. Current-thread CPU fell 9.34%
(8.15–10.52%). A separate Test262 worker remained active. The artifact is
Standalone WasmGC, hosted in V8 by Node for this runtime comparison.

The source compiler took 359.316 s for this build; no matched source-compile
speedup was measured. Setup and the first call were recorded independently:

| Host timing, forward / reverse | Parent | Candidate |
| --- | ---: | ---: |
| File read and hash | 14.1 / 13.1 ms | 12.6 / 12.0 ms |
| Wasm module compilation | 18.1 / 19.9 ms | 22.6 / 19.9 ms |
| Instantiation and module init | 40.2 / 42.1 ms | 43.7 / 43.1 ms |
| First parse | 663.2 / 655.0 ms | 729.5 / 642.4 ms |

Original JavaScript controls exercised nested receivers, throws and object
identity, arguments consumption, apply, recursion and method replacement.
The old direct Standalone and JavaScript-host controls remained byte-identical.
The focused regression suite also covers a prologue supplying a live local, a
write-only argument vector, a partially restored frame publishing its count,
and host reentry after a Wasm trap. The optimizer retains an ambient field if a
public entry can observe it, and accepts only the native single-tag frame.

The broader invocation substrate and consumer suites passed 98/106 on the
signed parent and on the candidate. The same eight pre-existing failures involve
one frontend-free replay and seven substrate mutation/ownership checks.
