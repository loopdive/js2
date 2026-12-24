---
id: 9052
title: "One description per IR operation: what it reads, writes, creates and throws answers every pass"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir
goal: maintainability
related: [2134, 7359, 7269, 7486, 9025, 9051, 9053]
---

# #9052 — One description per operation

## Problem

Two tables said what an IR instruction does. `effectsOf` answered the emission schedule and value numbering;
`isSideEffecting`, a list of about 60 kinds, answered dead-code elimination. They disagreed: `extern.regex` was kept
because it may throw, and could be moved past a store because it was "pure" (#2134, slice 3). The run-time abort had the
same gap. And a `call` was `any` for both, although most calls of the Prepared path are operations of our own runtime
that run no user code, for example the test whether a value is an ordinary object.

## Implementation Plan

1. `effects.ts`: a facet `throws`, for an instruction that may throw or end the program. It is kept, and stays in order
   with writes, slots, jumps and other throws, because a `catch` sees what was written before. A read or a pure value may
   pass it. `string.repeat`, `extern.regex` and the run-time abort have it.
2. `isSideEffecting` follows from `effectsOf`; its list goes. What is left of its policy: a read may go, also one that
   would trap, and a statement that runs nested buffers stays.
3. `src/ir/analysis/runtime-operations.ts` (new): one row for each runtime operation that runs no user code, with what it
   reads, whether it creates an object and whether it throws. An operation without a row still counts as code the IR does
   not see. Both backends run the same native bodies; the rows follow them. The reads share one kind of
   memory, `object state`.
4. `dyn.current_this`, `dyn.global_object`, `iter.done` and `iter.value` only read; they no longer count as writes.

**Reused:** the kinds of memory and `effectsConflict` of #9051. **Removed:** the second table, and the re-export of
`isSideEffecting` from `dead-code.ts`.

**Correctness:** `tests/issue-9052-one-effect-description.test.ts` checks each rule, and which operations read what an
object holds. Ten programs run against JavaScript on both backends; they are a smoke test, not the guard of the table: the
review made rows wrong on purpose and nine still answered right. **Quality:** a new instruction kind is described in one
place, or it does not compile.

## Results (2026-12-24, on top of #9051, four-core cloud VM)

- **Speed: no measurable change.** Thirteen programs, minimum of interleaved rounds, geometric mean new / base: 1.00 on
  WasmGC, 0.99 on linear memory. An earlier run said 0.98; more runs showed that this was noise (`nbody` has the same
  minimum on both, and medians that differ by up to 9 % from run to run).
- **Size** after `wasm-opt`: 0.4 % smaller to 0.4 % larger (`richards`).
- **test262 found one mistake.** The first sample (every 60th path, standalone IR path) lost
  `Array/prototype/Symbol.unscopables/array-find-from-last.js`. `js.object.intrinsic` had a row, so the unread `Symbol` in
  `Array.prototype[Symbol.unscopables]` was dropped, and the realm, which builds what the program names, left the
  property out. The two rows that name realm objects are gone, with the reason in the file and the program in the tests.
  Now 1,454 paths in two samples (the second without Temporal and Intl, which run out of memory here on main as well)
  give the same verdict as main.
- **Kind tests stay at their use.** The rule of #9051 also covers the operations whose row says they only ask for a
  kind or a brand (`asksKind`). With them merged, `bound-groups.ts` found no pair of writes (`issue-8102`).
- **A new object goes straight to its use.** `record-construction.ts` knew only the form with a local in between and
  stopped specializing constructors (`issue-8084`). It now takes the direct form, the only one that is left.
- **What changes in the output.** An unused `Object.create(null)` or `{}` is no longer created. Test programs that relied
  on one staying now read it. The run-time abort no longer counts as pure, so a conditional that holds one is computed at
  its place, into a local: small programs grow by up to 0.7 % (review).

## Review (fresh context, 2026-12-24)

No wrong value found: 81 programs on both backends, 123 of 162 results match JavaScript, 27 were refused at compile time,
12 differ in the same way on the base. Every kind on the removed list is still kept, except calls the new table describes.
Fixed: too few rows had a direct test, the frozen effect facts did not carry `throws`, the evidence for intrinsics
overwrote a facet, a second "has nested buffers" question, stale comments, no figures in this file.
