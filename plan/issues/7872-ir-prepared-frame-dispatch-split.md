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
   Two module-level functions take the rest. Their instruction sequences are unchanged; they return them directly:
   - `suspendHost(rt, call, awaited, pending, park)` (L251-262);
   - `suspendNative(rt, r, bound, awaited, pending, suspended, park)` (L264-318). `rt` is passed narrowed because
     `PreparedFrameResources` is not a union, so the caller's `r.runtime.kind` test does not narrow `r`.
     `setThrowMode` is built inline from `bound.frame`: `buildNativeAwaitClassification` reads it only when
     `alwaysAsync` is false, and this call passes `true`, so a `store` parameter would be dead.

   The two signatures differ on purpose. No shared locals record is used, and neither function has a dead parameter.
2. **Extract the entry builder** (L362-389) as `entryBody(plan, r, bound)`, and **the post-emission allocator
   check** (L404-417) as `assertAllocatorUnchanged(plan, r, bound)`. Each takes only what it reads; `entryBody` derives
   `call` from `bound` with the same `callFor(bound)` builder `emitPreparedFrame` uses.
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
   - `assertAllocatorUnchanged` emits nothing, so the hash harness cannot pin it. The existing `allocator changed
     during emission` test in `tests/issue-3527-prepared-frame-runtime.test.ts` guards it.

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

- Measured line counts (the plan estimated about 155 for `emitPreparedFrame`): `emitPreparedFrame` 263 → 160,
  `suspendHost` 24, `suspendNative` 60 (50-line body plus prettier-split parameters), `entryBody` 32,
  `assertAllocatorUnchanged` 20, `callFor` 3.
- No new interface, factory or seam. Every extracted unit produces byte-identical output (pinned by the six fixture
  hashes); the code differs from the original only in argument passing, direct returns and the shared `callFor`.
  The PR body shows `git diff --color-moved=dimmed-zebra` evidence for each moved block.
- No new import edge from `runtime/` into `ir/` or `backend/` (`check:import-cycles`).
- No `loc-budget-allow` or `func-budget-allow`.

## Progress (2026-12-06)

Done on this branch, byte-identical (engine-output A/B on base `e327ab41` and head, every fixture):

- Step 3: `tests/helpers/prepared-frame-emission-fixtures.ts` holds the host module builder moved out of
  `tests/issue-3527-prepared-frame-runtime.test.ts` (`make` and `publish`, which `make`'s items need to reach a
  module) and six fixtures: `host-await`, `host-control`, `native-await`, `native-return`, `native-control`,
  `native-mark-handled`. The control plans reach `goto`, `branch`, `suspend` and `resolve`; `native-mark-handled`
  gives the runtime a `markHandled` function, so `markRejectionHandledFuncIdx` is pinned (forcing it to -1 flips that
  hash). `nativePreparedFrameKernel().publish` takes an optional plan so a native fixture can use the kernel's
  resources with its own states; it throws if a source frame is also set. `tests/issue-7872-prepared-frame-emission.test.ts`
  pins the SHA-256 of each module, taken on base (the first five on `e327ab41`, `native-mark-handled` on `b5158cde`).
- Step 2: `entryBody(plan, r, bound)` and `assertAllocatorUnchanged(plan, r, bound)`, extracted with byte-identical output.
  `entryBody` 32 lines, `assertAllocatorUnchanged` 20.
- Step 1 landed: `suspendHost(rt, call, awaited, pending, park)` and
  `suspendNative(rt, r, bound, awaited, pending, suspended, park)`. Both return their sequence directly instead of
  pushing into a local. `emitPreparedFrame` is 160 lines (from 263); `suspendHost` 24, `suspendNative` 60.

### Step 1 signature (lead decision, 2026-12-06)

The first plan's `suspendNative(r, bound, ...)` cannot type-check with a verbatim body. The block reads
`rt.resolveValue`, `rt.enqueue` and `rt.markHandled` through `const rt = r.runtime`, which is narrowed only by the
caller's `r.runtime.kind` test. TypeScript does not narrow `r` itself through a nested discriminant
(`PreparedFrameResources` is not a union), so inside the new function `rt` is the whole `PreparedFrameRuntime` union:
TS2339 on all four reads. A cast or a `kind` check that cannot fail was excluded, so the narrowed `rt` is passed,
mirroring `suspendHost(rt, ...)`. The lead accepted the measured sizes over the original "under 60 lines" target.
