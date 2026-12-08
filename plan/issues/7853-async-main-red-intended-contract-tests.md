---
id: 7853
title: "Main red: six async/prepared test files assert contracts that intended changes replaced"
status: done
completed: 2026-12-06
assignee: ttraenkler/T-main-red2
created: 2026-12-06
updated: 2026-12-06
priority: high
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: tests
goal: ir-full-coverage
sprint: current
related: [3518, 3527, 4104, 4110, 1373, 6708, 6979, 7040, 7354, 7380, 7443, 7854]
---

# #7853 — Six async/prepared test files assert replaced contracts

## Measurements (main `3751db78`, 2026-12-06, Node 22.23.5, each file in its own vitest run)

| file | failing | first bad merge (`git bisect --first-parent`) |
| --- | ---: | --- |
| `tests/issue-3518-native-clock-projection.test.ts` | 12 | #7353 `c0d08189` (#7380 step 3) |
| `tests/issue-3527-prepared-async-any-carrier.test.ts` | 8 | #7353 `c0d08189` |
| `tests/issue-3518-provider-verification-ownership.test.ts` | 1 | #7363 `9800adfb` (#7354 M1+M2), then later catalog growth |
| `tests/issue-4104-ir-async-plan-runtime-consumer.test.ts` | 1 | #6739 `727219d8` (#7040 / #7014) |
| `tests/ir/issue-1373b-async-plan.test.ts` | 1 | #6672 `99e6e890` (#6708 native-first default) |
| `tests/issue-4110-ir-fetch-all-parallel.test.ts` | 7 | 1 row: #6394 `9ba8f119`; 6 rows: #6672 `99e6e890` |

No open PR owned these failures (checked 2026-12-06). There are five causes, so no single fix covers them. This issue
fixes the clock-projection, provider-verification, 4104 and 1373b files. The 4110 file moves to #7854, and the 3527
file stays with #7443.

## Root causes and fixes

1. **Clock projection (#7353, intended).** The validator's new stage checks (`assertNoDynamicValues`,
   `assertIntrinsicProviders`) walk each body through `forEachPreparedIrInstruction`. That function authenticates
   the async attachment, including its freeze check, before `assertPreparedIrRuntimeProjection` checks the clocks.
   The test's spread-edited program is not frozen, so it was refused as "contains mutable attachment, plan, or
   manifest state" instead of by the clock check.
   **Fix:** `changeBuffer` returns `frozenFixture(…)`, as every producer of prepared data freezes (#7704). All 12
   mutations are again refused by `/clock projection /`, and the unedited programs still pass.
2. **Provider verification (#7363 and later, intended growth).** `ORDINARY_OBJECT_RUNTIME_PROVIDERS` grew from 8 to
   62 as the IR admitted object operations. The row pinned that length and the semantic table's offset (14).
   **Fix:** the offset of the number-remainder providers is read from the catalogs (`canonicalProviders.length`).
   The row still checks the catalog is not empty, and the position and identity loop over the async, vector and
   ordinary-object providers is unchanged.
3. **4104 dropped authority (#6739, intended).** Since #7014 an `async` function with neither a plan nor a runtime
   is not a prepared async owner: it keeps the direct lowering and requests no prepared host adapter. It no longer
   throws "no valid async plan owner".
   **Fix:** that unit, materialized alone, allocates nothing, while the same unit with its attachment does allocate.
   The half-attachment sub-cases in the row still expect the refusal.
4. **1373b playground family (#6672, intended).** With the native-first default, the JS target refuses `main` at
   selection (`host-surface-unavailable`) and its callers with it (`call-graph-closure`). The host-assisted profile
   was removed by #6979, so it cannot be opted back into. On `--target standalone` all five functions are IR-emitted.
   **Fix:** the row compiles on `standalone`, and its claim is unchanged.
5. **4110 fetchAllParallel:** moved to #7854 (the lead's decision, 2026-12-06); the measurements are in the section below.
6. **3527 async `any` carrier (#7353): not fixed here.** #7353 made "no `dynamic` type survives legalization" hold
   for every projection. It assumed the `wasmgc:host` async dynamic-carrier lane was unreachable, and these rows
   (host target, `any` through async) reach exactly that lane. #7443 owns this.
   - **Minimal fix (a note, not code):** `assertNoDynamicValues` runs only under the validator switch, so exempting
     that lane by name changes no emitted bytes. The exemption: on a `wasmgc:host` projection, skip the bodies that
     `planHostAsyncDynamicUnits(program, projection, setup)` names as host-async dynamic units. Unverified: whether the
     async frame setup it needs is available at the validator stage. Seed `tests/issue-7380-prepared-validator.test.ts`
     with one of these rows as the program that reaches the lane.
   - **Deleting the lane instead** retires JS-host code, which needs its own reviewed change (project owner).

## 4110 fetchAllParallel (moved to #7854, file untouched here)

Since #6672 the `gc` target has no prepared async ownership left: the async function picks the native standalone
runtime, and the host-adapter census refuses that on the JS environment ("selected a native standalone runtime on the
wrong target"). So the near-miss rows that still pass on `gc` (owner "off prepared ownership") are vacuous there.

- **Translates to `standalone` (#7854 retargets these):** the near-miss table (6 of 7 cases hold) and the
  fixed-point row. "projects the unchanged exact owner through the standalone native runtime" was already on
  `standalone`.
- **Host-only rows, left for the project owner (retiring JS-host code needs its own reviewed change):**
  - "emits the exact owner and both helpers once with no direct body": the host `Promise_all_import` index, the host
    box/unbox imports, the host `__async_resume` layout, and the #6394 WAT shape pin;
  - "fans out before settlement and preserves Promise.all input order": patches `env.Promise_all`;
  - "keeps the named materializer and continuation targets stable after a later direct import": the host
    `__extern_is_undefined` late import;
  - "propagates the first aggregate rejection without settling the outer promise from the continuation": the
    `env.Promise_*` settle hooks;
  - "prepares unique string support used only in the post-await IR state": it compiles and is IR-emitted on
    `standalone`, but its execution check needs the host imports, and the tests have no standalone executor for
    timers.
- **Ordinary-array near miss:** on `standalone` the legacy fallback of `Promise.all(number[])` leaks the
  `env.Promise_all` host import. This is a documented gap (`src/codegen/promise-combinators.ts` header: f64-backed
  `number[]` vecs still take the host path). #7854 makes that path refuse at compile time on `standalone`.

## Implementation Plan

- Four test files only, no `src/` change. Each row keeps its original claim where it still holds, and no row becomes a
  tautology: every rewritten row asserts the refusal or the effect, plus a contrast where one is needed.
- Code-quality criterion: reuse `frozenFixture`; no new helpers; comments state why.

## Result

- One file per vitest run: `tests/issue-3518-native-clock-projection.test.ts` 37/37,
  `tests/issue-3518-provider-verification-ownership.test.ts` 33/33,
  `tests/issue-4104-ir-async-plan-runtime-consumer.test.ts` 17/17, `tests/ir/issue-1373b-async-plan.test.ts` 12/12.
- No `src/` or `scripts/` change, so no compiled output can change.
