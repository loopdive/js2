---
id: 7872
title: "Split the prepared async frame engine by concern (byte-identical)"
status: done
completed: 2026-12-06
sprint: current
created: 2026-12-06
updated: 2026-12-06
priority: high
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
language_feature: generators
goal: ir-full-coverage
assignee: "ttraenkler/L7704"
parent: 7848
related: [7850, 7873, 3527]
---

# Split the prepared async frame engine by concern (byte-identical)

Child B2b of [#7848](./7848-ir-standalone-native-generators.md). Narrowed on 2026-12-06 by lead decision, after a
fresh plan review found that a per-kind seam has one user until the generator engine (B2c, #7873) exists. B2b is a
byte-identical refactor with **no seam**; B2c adds the seam together with its second user.

## Implementation Plan

Measured on main `e327ab41`, 2026-12-06.

### Where things are

- `src/runtime/wasmgc/async/prepared-async-frame-engine.ts` is 419 lines.
  - `emitPreparedFrame` (L157-419) is 263 lines. That is under the 300-line function budget, with no baseline entry.
  - Its one caller is `backend/wasmgc/async/prepared-async-frame-adapter.ts:293`.
  - The policy classes the file `clean`, `native-runtime`.
- About 160 of the 263 lines are async-only. The suspend terminator alone is about 70 lines (L248-319): a host branch
  (`resolve`/`wrap`/`react`) and a native branch (`buildNativeAwaitClassification` plus the reaction install).
- Emitter helpers inside `emitPreparedFrame` (L161-212):
  - `call`, `field`, `store`, `stateTo`;
  - the local allocator and `local(id)`;
  - `operationCall` and `operation()` (`PreparedFrameEmission`);
  - `hydrate`, `spill`.

### Change

The emitter helpers (L161-212) stay in the engine. They close over `bound`, `r`, `plan`, `locals` and `values`, and
they call each other. Moving them would need a factory, which is a new interface with one user. B2c extracts them
together with their second user, the generator engine.

1. **Split the suspend arm by concern.** `term.awaited(...)` and `set(awaited)` stay in the caller, and so does the
   pure `park = [...stateTo(term.next), ...spill(term.live)]`, computed before the call. The output stays identical.
   Two module-level functions take the rest, moved verbatim:
   - `suspendHost(rt, call, awaited, pending, park)` (L251-262);
   - `suspendNative(rt, r, bound, awaited, pending, suspended, store, park)` (L264-318), where `store` serves only
     `setThrowMode`. `rt` is passed narrowed because `PreparedFrameResources` is not a union, so the caller's
     `r.runtime.kind` test does not narrow `r`.

   The two signatures differ on purpose. No shared locals record is used, so neither function has a dead parameter.
2. **Extract the entry builder** (L362-389) as `entryBody(plan, r, bound, call)`, and **the post-emission allocator
   check** (L404-417) as `assertAllocatorUnchanged(plan, r, bound)`. Each takes only what it reads.
3. **Engine-output A/B harness and pinning test.**
   - New `tests/helpers/prepared-frame-emission-fixtures.ts` holds synthetic plans covering every terminator kind
     (`resolve`, `goto`, `branch`, `suspend`), host and native. Existing fixtures do not reach `goto`/`branch`.
   - Host resources come from the private `harness().make` (`tests/issue-3527-prepared-frame-runtime.test.ts:34-215`).
     That builder moves into the new helper, and that test imports it from there; nothing is copied. Native resources
     come from `nativePreparedFrameKernel` (`tests/helpers/native-prepared-frame-kernel.ts:52`).
   - Each fixture is published as a module, run through `WebAssembly.validate`, and its `emitBinary` bytes are hashed.
     Hashing the binary, not the JSON of the `Instr` objects, makes property order irrelevant.
   - The scratch A/B compares the hashes on base and head. The committed test pins them, with the hashes taken on
     base, and B2c reuses it.

### Byte identity

- The engine-output A/B above must show no difference, on every fixture, host and native.
- The engine tests keep their main results:
  - `issue-3527-native-frame-{execution,resolution,plan}`;
  - `issue-3527-prepared-frame-{runtime,import-boundary}`;
  - `issue-7139-native-frame-runtime`;
  - `issue-3518-compiler-boundaries`.
- `check:prepared-bytes` is identical, though it cannot reach the engine: the proving corpus has 805 programs and
  none of them uses `async`. That gap is #7879 (filed on a docs PR).
- gc `byte-diff-corpus --corpus sample` is identical, and acorn M1/M2 is unchanged.

### Acceptance (code quality)

- `emitPreparedFrame` shrinks from 263 to about 155 lines. This is an estimate: about 66 lines from the suspend split
  and about 40 from steps 2. The PR reports the measured number. Measured: `emitPreparedFrame` 263 → 160,
  `suspendHost` 15, `suspendNative` 63 (52-line verbatim body plus prettier-split parameters), `entryBody` 36,
  `assertAllocatorUnchanged` 20.
- No new interface, factory or seam. Every moved block is verbatim apart from its indentation and argument passing.
  The PR body shows `git diff --color-moved=dimmed-zebra` evidence for each moved block.
- No new import edge from `runtime/` into `ir/` or `backend/` (`check:import-cycles`).
- No `loc-budget-allow` or `func-budget-allow`.

## Progress (2026-12-06)

Done on this branch, byte-identical (engine-output A/B on base `e327ab41` and head, every fixture):

- Step 3: `tests/helpers/prepared-frame-emission-fixtures.ts` holds the host module builder moved out of
  `tests/issue-3527-prepared-frame-runtime.test.ts` (`make` and `publish`, which `make`'s items need to reach a
  module) and five fixtures: `host-await`, `host-control`, `native-await`, `native-return`, `native-control`. The
  control plans reach `goto`, `branch`, `suspend` and `resolve`. `nativePreparedFrameKernel().publish` takes an
  optional plan so a native fixture can use the kernel's resources with its own states.
  `tests/issue-7872-prepared-frame-emission.test.ts` pins the SHA-256 of each module, taken on base.
- Step 2: `entryBody(plan, r, bound, call)` and `assertAllocatorUnchanged(plan, r, bound)`, moved verbatim.
  `entryBody` 36 lines, `assertAllocatorUnchanged` 20.
- Step 1 landed: `suspendHost(rt, call, awaited, pending, park)` and
  `suspendNative(rt, r, bound, awaited, pending, suspended, store, park)`, moved verbatim. `emitPreparedFrame` is 160
  lines (from 263); `suspendHost` 15, `suspendNative` 63.

### Step 1 signature (lead decision, 2026-12-06)

The first plan's `suspendNative(r, bound, ...)` cannot type-check with a verbatim body. The block reads
`rt.resolveValue`, `rt.enqueue` and `rt.markHandled` through `const rt = r.runtime`, which is narrowed only by the
caller's `r.runtime.kind` test. TypeScript does not narrow `r` itself through a nested discriminant
(`PreparedFrameResources` is not a union), so inside the new function `rt` is the whole `PreparedFrameRuntime` union:
TS2339 on all four reads. A cast or a `kind` check that cannot fail was excluded, so the narrowed `rt` is passed,
mirroring `suspendHost(rt, ...)`. Prettier puts the eight parameters on their own lines, so `suspendNative` (52-line
moved body) is 63 lines; the lead accepted that over the original "under 60 lines" target.
