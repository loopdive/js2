---
id: 9174
title: "IR path: large source files compile twice and keep data nothing reads"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: medium
task_type: performance
area: ir
goal: spec-completeness
related: [8962, 7172, 7380]
loc-budget-allow:
  - src/ir/core/nodes.ts
  - src/compiler.ts
---

# #9174 — Compile time and memory of large files on the IR path

## Problem

All of three.js (core 0.185.1, about 50,000 lines in one file) compiles, but on main `3c14229844` it takes 504 s and
8.3 GB of memory (container with 4 cores, no other load). Profiles and heap marks name four causes:

| Cause | Cost |
| --- | --- |
| A program that prints an object is compiled completely, and then completely again with the console library (#7172) | almost half of the time |
| `symbolReads` walks the whole file for each class | grows with classes times file size |
| The physical ledger takes a snapshot of each function and row for an audit that is off in normal compiles (#7380) | as large as the module |
| The string output requirements keep several closures for each allocation, to recheck data that is frozen | as many as the allocations |

## Implementation Plan

- `src/test262/test262-prepared-entry.ts`: the abort sites are known once the sources are lowered. Where they ask for
  the console library, the first compile ends there (`onSourcesLowered` of the preparation input). If the library cannot
  join, the program is compiled without it, as before.
- `src/ir/classes/class-binding-reads.ts`: `bindingReadsUnder` asks the file's existing name index through
  `referencesTo`, which moves beside that index. It replaces `symbolReads`.
- `src/wasm/physical/module-reservations.ts`: no snapshot where the audit does not run.
- `src/ir/program/native-string-output-requirements.ts`: the metadata closures go. Settled data never reached them.
- `src/ir/core/nodes.ts`: one list of nested buffers for the shallow and the deep walk, without closures.
- `src/ir/classes/prepared-class-refusals.ts`: `ClassBindingReads.reads` was never read; one answer is left.

Acceptance:

- Correctness: three.js gives the same bytes as on main; the programs of `scripts/prepared-byte-identity.mts` too.
- Quality: no new index and no new module; each cause is removed and not cached.

Budget: `src/ir/core/nodes.ts` and `src/compiler.ts` grow by a few lines (2026-12-25). The first gains the list both
walks share, the second passes one input on.

## Result (2026-12-25, container with 4 cores)

All of three.js on main `28c6ba0ef8` and on this branch with that main merged, one compile at a time, Node 25:

| | main | this change |
| --- | ---: | ---: |
| Wall time | 593 s | 265 s |
| CPU time | 804 s | 348 s |
| Garbage collection | 85 s | 27 s |
| Peak memory | 8.8 GB | 6.3 GB |

- Both give the same 13,275,569 bytes (SHA-256 `b39ed59e14f7edab…`), and the module parses three.js itself correctly.
- All 805 programs of `scripts/prepared-byte-identity.mts` give the same outcome and bytes as on that main.

- One verdict changes. The checker resolves no name in the body of a `with`, so `symbolReads` took every name there for a
  read of the class, and `with (o) { class C extends B {} }` refused the whole program. Now only its function aborts, as
  for a class without `extends`.
- Tests: `tests/issue-9174-compile-time-of-large-files.test.ts`.
- Left: the remaining time is spread out. The largest single steps are the proven types of functions (about 15 s) and
  freezing the prepared program (about 13 s).
