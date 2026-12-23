---
id: 8103
title: "issue-tests gate: four root tests raise unhandled errors on the standalone default (slice 2 of #8057)"
status: done
created: 2026-12-17
updated: 2026-12-17
completed: 2026-12-17
assignee: ttraenkler/claude-fix-issue-tests
priority: high
horizon: s
feasibility: easy
task_type: bugfix
area: tests
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
related: [8089, 8104, 8105, 8106, 1501, 2701, 2856, 3982, 4573]
---

# #8103 — issue-tests gate: unhandled errors from four root tests on the standalone default

Since #8089 made standalone the default target, the post-merge `issue-tests`
gate on main fails its run-integrity step: run 49986316204 (head f8bd650f7c,
job 154143730805) has 191 unhandled run errors, and any unhandled error fails
the whole run regardless of the known-failures baseline.

| file | run errors | message |
|---|---|---|
| `tests/issue-1501.test.ts` | 187 | `standalone timer callback dispatcher is not available` |
| `tests/issue-3982.test.ts` | 1 | same |
| `tests/issue-2856-async-delay-ir.test.ts` | 1 | same |
| `tests/issue-2701.test.ts` | 2 | `"path" argument must be of type string … Received [Object: null prototype] {}` |

## Root cause

- **Timers (1501, 3982, 2856).** A standalone module that calls
  `setTimeout`/`setInterval` imports the `__timer_*` platform capability, but
  codegen publishes the timer callback dispatcher only for the IR native
  Promise-delay slice (`requiresStandaloneTimerCallbackDispatch`, set in
  `src/codegen/ir-native-promise-delay.ts`). An ordinary callback therefore
  reaches the host as a wrapper that throws when the timer fires, outside any
  test. In addition, the host timer handle does not round-trip: the module
  stores it as a number and passes `clearTimeout`/`clearInterval` a boxed
  native number struct, which the host ignores, so nothing is ever cancelled.
  The 187 errors in 1501 are the `setInterval(() => {}, 2)` its classification
  test runs in the module's start function: the interval cannot be cleared and
  throws every 2 ms for the rest of the file. Both gaps are #8104.
- **2701.** The `node:fs/promises` path argument reaches Node as a native
  string struct (the standalone module strips the exports
  `_nativePrimitiveToHost` needs), so `stat`/`readFile` reject; the module
  does not observe that rejection, so it escapes as unhandled. Gap #8105.
  The harness also read raw exports, so the async export returned a native
  promise struct rather than a JS Promise.

## Implementation Plan

Slice-2 triage rules of #8057: a host-only case is deleted, a harness that
assumes gc moves to the standalone path, a real standalone gap becomes
`it.fails` with a follow-up issue. No `src/` change: the bridge itself
behaves as designed (it refuses to dispatch without a published dispatcher);
the gaps are in codegen and the capability adapters, filed separately.

- `tests/issue-1501.test.ts`: the harness instantiates through `setInstance`
  and passes tracked timers as deps: each callback's exception is recorded,
  every handle is cleared in `afterEach`, so no timer outlives its test.
  Delete "keeps DOM globals available…" (asserts the host `global_document`
  import). The three runtime-dispatch cases become `it.fails` (#8104); the
  clearTimeout case now also asserts that the scheduled timer was actually
  cancelled, since before it passed only because the callback could never run.
- `tests/issue-3982.test.ts`: stub the incidental timer of "registers a bare
  Map constructor…". Delete three host-only cases (a jsdom cross-realm
  constructor through raw exports, a jsdom `document` passed as a host
  import, the `global_window` host import). The five remaining failures are
  plain-JS programs that miscompile on standalone: `it.fails`, #8106.
- `tests/issue-2856-async-delay-ir.test.ts`: delete. It specifies the JS-host
  IR Promise-delay slice (asserts host imports `Promise_new`, `__box_number`,
  `__call_1_f64`, `__make_callback`, and that the slice stays disabled on
  standalone, which #4573 superseded). Standalone coverage of the same
  `delay` shape is `tests/issue-4573-standalone-native-promise-delay.test.ts`.
- `tests/issue-2701.test.ts`: harness uses `setInstance` and `wrapExports`
  (the value adapter), so the async export returns a JS Promise; the host
  fs functions get a no-op rejection observer; the two runtime cases are
  `it.fails` (#8105).

Acceptance: each of the four files passes alone with zero unhandled errors.
Code quality: no new shared helper (the tracked timers are local to the one
file that needs them); no `src/` change.

## Result

Local, Node 22 (`npx vitest run <file>`), after the change:

| file | tests | unhandled errors |
|---|---|---|
| `tests/issue-1501.test.ts` | 10 passed (3 `it.fails`) | 0 |
| `tests/issue-3982.test.ts` | 34 passed, 2 skipped (5 `it.fails`) | 0 |
| `tests/issue-2701.test.ts` | 3 passed (2 `it.fails`) | 0 |
| `tests/issue-2856-async-delay-ir.test.ts` | deleted | — |

Deleted tests and why:

- 1501 "keeps DOM globals available when the timer shim forces TypeScript
  grammar": asserts the host `env.global_document` import descriptor.
- 3982 "marshals array-like arguments for a cross-realm dynamic TypedArray
  constructor": passes a jsdom realm constructor through raw exports (value
  bridge).
- 3982 "reads an attribute through Element.firstChild after a DOM mutation":
  jsdom `document` as a host import; standalone DOM uses the capability ABI.
- 3982 "resolves lib.dom's window intersection as an ambient host global":
  asserts the host `env.global_window` import.
- `tests/issue-2856-async-delay-ir.test.ts` (whole file): JS-host IR slice,
  see the plan.
