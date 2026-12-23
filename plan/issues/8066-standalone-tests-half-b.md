---
id: 8066
title: "Retarget root tests to standalone, half B (slice 2 of #8057)"
status: done
created: 2026-12-16
updated: 2026-12-16
completed: 2026-12-16
assignee: ttraenkler/claude-s2b
priority: high
horizon: l
feasibility: medium
task_type: test
area: tests
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
related: [8074, 8075, 8076]
---

# #8066 — Retarget root tests to standalone, half B

Slice 2 of [#8057](./8057-remove-js-host-mode-from-main.md): make the 675 test
files of half B (`slice2-list-B.txt`) pass when the default target is
standalone, so slice 3 (gc becomes a compile error) does not break them. No
compiler change.

## Implementation Plan

- **Measure.** Run half B on main `2ef14b46` (base) and on main plus the flip
  patch (standalone default, `src/target-profile.ts` and
  `src/compiler/prepared-pipeline-boundary.ts`). A file or case counts only
  when it passes on base and fails in the flip; failures on both are ignored.
- **Per failing file or case:**
  - host-only behaviour (host imports, DOM, timers, crypto, console as a
    value, `declare function`, the linked host-bridge lane) → delete the case,
    or the file when nothing remains;
  - a language test whose harness assumed gc → target standalone explicitly,
    through `tests/equivalence/standalone-helpers.ts` (`compile`,
    `instantiateWithRuntime`, `compileToWasm`, `readStandaloneStdout`);
  - a real standalone gap → keep it on standalone as `it.fails` with a
    `// standalone gap #NNNN: <gap>` line, grouped into child issues.
- **Shared helpers, not new ones.** Extend `standalone-helpers.ts` instead of
  adding per-file shims: `compileMulti` and `compileProject` wrappers, and the
  text bridge for JavaScript entries.
- **Verify** every touched file on base and in the flip.
- Code-quality acceptance: no new helper outside `tests/equivalence/`, no
  per-file copy of the instantiate or stdout plumbing.

## Measurement (local, 2026-12-16, main `2ef14b46`, Node 22)

| | Count |
|---|---|
| Files in half B | 675 |
| Newly failing in the flip, whole file | 105 |
| Newly failing in the flip, some cases only | 37 |
| **Newly failing, total** | **142** |

## Result

| | Count |
|---|---|
| Test files edited (retargeted, cases deleted or marked) | 127 |
| Test files deleted (host-only) | 15 |
| Cases deleted (host-only) in kept files | about 37 |
| Cases kept on standalone as `it.fails`, standalone gaps | 56 (#8074: 3, #8075: 27, #8076: 26) |
| Cases marked `it.fails`, pre-existing on main | 12 (#8076) |
| Files kept on gc | 1 (`tests/object-file.test.ts`, blocks slice 3) |

Verification: every touched file passes on base and in the flip, with the same
result on both. The 40 equivalence files that use the changed helpers (1632
cases) give the same verdict with the old and the new helpers.

### Shared helper changes

- `tests/equivalence/standalone-helpers.ts`: `compile` appends the text-bridge
  prelude only for `target: "standalone"` (the wasi lane stays untouched),
  untyped for a `.js` entry; new `compileMulti` and `compileProject` that put
  the prelude in the entry file; prelude diagnostics are filtered out.
- `tests/equivalence/standalone-text-bridge.ts`: `textBridgePrelude` takes the
  entry name; `isTextBridgeDiagnostic`.

### Deleted files (host-only)

| File | Reason |
|---|---|
| issue-3657 | ambient `declare function` host predicate |
| issue-4150-declared-global-cache | host `document` |
| issue-4611-host-struct-value-view | host object view |
| issue-5161-native-string-error-message | host compile configurations |
| issue-5362-compiled-typed-array-host-boundary | typed-array host boundary |
| issue-5370-typed-array-carrier-host-boundary | typed-array host boundary |
| issue-5372-await-in-conditional-operand | host `setTimeout` and async host boundary |
| issue-6417-axios-residual-mechanisms | host mechanisms, `env` import |
| issue-642-deno-loader | Deno host loader |
| issue-6491-linked-under-applied-consumer-call | linked host-bridge lane (`buildImports`, host console) |
| issue-6749-crypto-regime | host crypto imports |
| issue-6792-domroot-containment | DOM `domRoot` imports |
| issue-6890-regime-console-value | host console as a value |
| issue-7095-declared-function-marshal | `declare function` embedder dependencies |
| object-member-callable-param-host-callback | host JS callbacks |

### Deleted cases (host-only) in kept files

3637 (`__vec_len` export marshalling), 3529 (externref console boundary),
3904 (host-call lane rows), 4383 (`crypto.getRandomValues`), 4394 error
instanceof / ctor identity (asserted host `Error` identity, false in plain JS),
4527 (2, `__extern_get` / `__call_dyn_1` imports), 4616-process (host
`process`), 4618-scoped-same-name-classes (6, host callbacks and host-side tag
dispatch), 4644 (host `undefined` import), 4787 (2, host Temporal), 5159
(import-shape assertion), 5361 / 6411 / 6415 (host externref receivers), 6413
(gc WAT shape), 7337 (2, host console ordering), package-linking (4 host
adapter cases), real-world-web-apis (5: fetch, TextEncoder globals,
`crypto.randomUUID`, base64 globals, host document), strings (console import
name).

### Gaps (child issues)

- [#8074](./8074-standalone-async-export-promise-boundary.md): async export
  results do not cross the standalone boundary.
- [#8075](./8075-standalone-error-cause-and-subclass-fields.md): Error
  `cause`, Error-subclass fields, bare `AggregateError`.
- [#8076](./8076-standalone-semantic-gaps-root-tests-half-b.md): the other
  semantic gaps, `object-file` on gc (blocks slice 3), and 12 cases that
  already fail on main.

### Not covered

- Failures present on both base and flip (Node 22 here vs Node 25 in CI) were
  not triaged. `tests/issue-3899*` hangs on both and was not run to the end.
