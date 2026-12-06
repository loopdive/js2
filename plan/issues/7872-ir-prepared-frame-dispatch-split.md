---
id: 7872
title: "Split the kind-neutral frame dispatch out of the prepared async frame engine"
status: in-progress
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

# Split the kind-neutral frame dispatch out of the prepared async frame engine

Child B2b of [#7848](./7848-ir-standalone-native-generators.md). The #7850 split, lead decision 2026-12-06. It
lands before B2c (#7873), which adds the generator engine on top.

## Scope

`emitPreparedFrame` (`runtime/wasmgc/async/prepared-async-frame-engine.ts`, about 260 lines) mixes the state
machine every resumable frame needs with the Promise edges only async needs. This issue moves the kind-neutral part,
verbatim, to `runtime/wasmgc/frame/prepared-frame-dispatch.ts`:
- the locals, `operation()`, and `hydrate`/`spill`;
- the body, `goto` and `branch` state arms;
- the dispatch loop and the `try_table` shell.

It is parameterised by a state cell (read and write) and a per-kind `edges` object: suspend, resolve, reject,
rejected-resume, entry. The async engine passes its frame field and its current Promise edges.

## Acceptance

- `check:prepared-bytes` identical; gc `byte-diff-corpus --corpus sample` identical; acorn M1/M2 unchanged.
- The existing native frame kernel tests (`tests/issue-3527-native-frame-*.test.ts`) keep their results.
- Code quality: no behaviour change, no new parameter without a second user planned in #7873, and both functions under
  the function budget without a grant.

## Implementation Plan

Measured on main `e327ab41`, 2026-12-06.

### Where things are

- `src/runtime/wasmgc/async/prepared-async-frame-engine.ts`: 419 lines. `emitPreparedFrame` (L157-419) is 263 lines,
  under the 300-line function budget, and has no baseline entry. Its one caller is
  `backend/wasmgc/async/prepared-async-frame-adapter.ts:293` (`emitPreparedIrAsyncFrame`). Its plan and resource
  types are in `prepared-async-frame-types.ts` (147 lines). The policy classes it `clean`, `native-runtime`.
- What in `emitPreparedFrame` is **kind-neutral** (a generator frame needs it unchanged):
  - the `call`/`field`/`store`/`stateTo` helpers and the local allocator;
  - one local per plan value, plus `local(id)`;
  - `operation()` (`PreparedFrameEmission`: `local`, `call`, `resumeValue`, `convert`, `undefinedValue`);
  - `hydrate` and `spill`;
  - per state arm: restore, `state.body`, and the `goto`/`branch` terminators;
  - the `loop` dispatch with its trailing `unreachable`, and the `buildStandardTryTable` shell;
  - the closing allocator re-check (`preflightPreparedFrame` → `resources` → compare → `assertCurrent`).
- What is **async-only** (the Promise edges):
  - the `result`/`awaited`/`pending`/`suspended`/`reason` locals;
  - the resume-mode check (mode 2 → reject) before `state.resume`;
  - the `resolve` terminator (`fulfill`/`resolveValue`);
  - the `suspend` terminator (host `react` or native await classification);
  - the `reject` sequence, the catch handlers, the resume prologue (`result` load, native `pending` seed);
  - `entry` (Promise creation, frame `struct.new`, first resume) and the fulfil/reject `step`s.

### Change

- New `src/runtime/wasmgc/frame/prepared-frame-dispatch.ts`. Policy: `clean`, `native-runtime`, the same as the
  engine; the frame folder is new. It holds one exported function, `emitPreparedFrameDispatch(plan, r, edges)`, built
  from the kind-neutral parts above, moved verbatim. It returns `{ locals, resumeBody }` plus the bound helpers the
  edges need (`get`/`field`/`store`/`stateTo`/`call`/`bound`/`alloc`).
- `edges` is a per-kind object with exactly the async-only arms:
  - `locals(alloc)`: allocates the kind's extra locals;
  - `resumeCheck(body, operation)`: the code before `state.resume`;
  - `resolve(term, operation, body)`;
  - `suspend(term, operation, body)`;
  - `prologue()`: the instructions before the `try_table`;
  - `catches()`: the try_table catch list.
- Each member exists because both kinds need it. The generator variants are in #7850's plan, "How a generator resume
  differs".
- `emitPreparedFrame` keeps its signature and its `entry` and `step` builders. It calls the dispatch with the async
  edges and then runs the final allocator re-check. The re-check moves into the dispatch only if both kinds end with
  it the same way.
- The state cell stays frame field 0 for async. The generator's local state cell (`$at`) is B2c's change. B2b does
  not parameterise it, because B2c is the only user.

### Byte identity (the prepared-bytes corpus has no async program)

`tests/fixtures/prepared-proving-programs.json` holds 805 programs and none of them uses `async`, so
`check:prepared-bytes` does not reach the engine. The proof is therefore:
- a scratch A/B: serialise `emitPreparedFrame`'s output (`entry`, `resume`, `fulfillStep`, `rejectStep` as JSON) for
  every frame the native-frame tests build. These are `tests/helpers/native-prepared-frame-kernel.ts` and the fixtures
  of `issue-3527-native-frame-*.test.ts`, `issue-3527-prepared-frame-runtime`, `issue-7139-native-frame-runtime`, host
  and native. Run it on base and head and diff: it must be identical;
- the engine tests keep their main results:
  - `issue-3527-native-frame-{execution,resolution,plan}`;
  - `issue-3527-prepared-frame-{runtime,import-boundary}`;
  - `issue-7139-native-frame-runtime`;
  - `issue-3518-compiler-boundaries`;
- `check:prepared-bytes` and gc `byte-diff-corpus --corpus sample` identical, and acorn M1/M2 unchanged, as for every
  child.

### Acceptance (code quality)

- `emitPreparedFrame` + `emitPreparedFrameDispatch` hold no duplicated instruction sequence. Each is under 200 lines.
  The engine file shrinks.
- No `edges` member that the async engine does not use, and none whose generator use #7850's plan does not name.
- No new import edge from `runtime/` into `ir/` or `backend/` (`check:import-cycles`). The new module is classified
  in `scripts/compiler-boundaries.json`.
- No `loc-budget-allow` or `func-budget-allow`.
