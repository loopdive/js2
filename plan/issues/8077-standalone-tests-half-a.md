---
id: 8077
title: "Root tests half A run on the standalone target (slice 2 of #8057)"
status: in-progress
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: tests
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
related: [8081, 8082]
assignee: "ttraenkler/claude-js-host-tests-a"
---

# Root tests half A run on the standalone target (slice 2 of #8057)

Slice 3 of #8057 makes standalone the default target and the gc target a
compile error. This slice prepares half A of the root `tests/*.test.ts` files
that compile on the default (gc) target, so the flip does not break them.

## Implementation Plan

Measure, per test file, which files pass on main but fail once the default
target is standalone, then fix each one in its own file:

- **Measure.** Run the 973 files of half A with vitest in two trees: main, and
  main plus the default-flip patch (`resolveCompileTargetProfile` and
  `checkPreparedPresentationProfile` default to `standalone`). A file that
  fails on both trees is pre-existing (Node 22 on the dev box vs Node 25 in
  CI) and is left alone; a case that fails only in the flip run is in scope.
- **Retarget (no new helpers).** A language test whose harness assumed gc
  switches to the existing standalone harness:
  `tests/equivalence/standalone-helpers.ts` (`compile`, `compileToWasm`,
  `instantiateWithRuntime`, `jsFacingExports`, `readStandaloneStdout`). Its
  `compile` passes `target: "standalone"` explicitly, so the file passes
  before and after the flip. `console.log` captures read the host-free
  stdout sink instead of stubbing `env.console_log_*`. Direct
  `compileProject` / `compileMulti` / `compile` calls get
  `target: "standalone"`.
- **Delete host-only cases.** Host imports, the `buildImports` value bridge,
  `--host-accelerator`, loader-injected values and gc-only exports leave with
  the JS host.
- **Gaps.** A real standalone gap keeps its test, marked `it.fails` (the
  repo's pattern for known gaps) with a `(#8081)` note; a gap with no
  standalone path at all stays on `target: "gc"` explicitly and is listed as
  blocking slice 3 (#8082).
- **Harness change (shared, reused).** `textBridgePrelude` gains an
  annotation-free prelude for a JavaScript entry, so a `.js` / `.mjs` test
  reads string results through the same bridge a `.ts` test uses (before, a
  JS entry got no bridge at all).

Acceptance: every touched file passes on main and with the flip patch, with
no case failing that passed on main before (except the deleted host-only
ones); the JS-entry equivalence files keep their verdicts.

## Result

Measured 2026-12-16 on the 4-core dev box, Node 22, `VITEST_MAX_FORKS=2`.
Flip run of half A: 971 of 973 files (main `8705b0ba` for the first 530,
`2ef14b46` for the rest; `issue-3520-runtime-consumer-wiring` no longer
exists, `issue-2688` runs out of memory on both trees). 395 files failed in
the flip run; 230 of them fail on main too (pre-existing). **165 newly
failing files** (127 whole-file, 38 with some cases).

The table counts all 162 edited files; 124 are in this PR, 38 are in the
patch below.

| outcome | files |
|---|---|
| retargeted to standalone (import / harness switch) | 148 |
| of those, with cases marked `it.fails` (#8081) | 6 (17 cases) |
| host-only cases deleted (rest of the file passes) | 13 |
| whole file deleted (host-only) | 2 |
| case kept on `target: "gc"`, blocks slice 3 (#8082) | 1 |

All 162 edited files were re-run on main and with the flip patch; no case that
passed on main fails in either tree (cases that already failed on main are
unchanged). The 40 equivalence files with a JS entry keep their verdicts
(only the four `knownFailures` rows fail).

### Retargeted

112 files imported the gc `tests/equivalence/helpers.ts`; they now import
`tests/equivalence/standalone-helpers.ts` (the plain `compile` from
`src/index.js` moved to it too). 36 more files had their own harness:

- `compile` + `buildImports` / `importObject` + `wrapExports` →
  standalone `compile` + `jsFacingExports` (text bridge): 2035, 2656, 2659,
  2662, 2663, 2664, 2671-json-replacer, 2671-promise-executor, 2671-regexp,
  2679, 2731, 2739, 2805, 2806, 3033, 3084, 3227-s3, 3471, 3481 (×4), 3486,
  4616, 1058-array-filter, 1691, 1712;
  `compileAndRunHost` → `compileToWasm`: 1993, 2756.
- `console.log` captured through `env.console_log_*` →
  `readStandaloneStdout`: 1215, 2176, 2788, 2795, 2899 (sloppy runner),
  3144.
- `compileProject` / `compileMulti` with explicit `target: "standalone"`:
  class-method-own-property-shadow (was explicitly `gc`; the entry gets the
  text-bridge prelude), 1058-runtime-namespace, 1279 (the JSON-forward case
  compares the string in Wasm).
- String arrays and an `export { test }` clause cannot cross the boundary:
  1157 joins the array in Wasm; 1443 uses `export function test`.

### Deleted (host-only)

| file / case | reason |
|---|---|
| `issue-1070.test.ts` (5) | `Intl.*` through `--host-accelerator intl` |
| `host-import-wrapper-arity.test.ts` (1) | extern-class host import wrapper |
| `closed-imports`: console_log manifest case | asserts a host import descriptor |
| `issue-1533`: console.error / console.warn (2) | `console_log` host import variants |
| `issue-1490`: process.argv / process.env (2) | Node `process.*` host imports |
| `issue-1494`: import.meta.url (2) | URL injected by the JS loader (same as slice 1) |
| `issue-1501`: DOM-global shim, setTimeout dispatch (2) | browser timer host imports |
| `issue-1503`: randomUUID distinct, getRandomValues (3) | Web Crypto host imports |
| `issue-1504`: array / closure / primitive return (3) | host `wrapExports` marshalling |
| `issue-1636-s1`: `__call_fn_method_N` (5) | host-supplied `this` exports |
| `issue-1794`: EventEmitter (3) | `node:events` host import |
| `issue-2794`: `__is_data_struct` | host-proxy export |
| `issue-3325`: string dep | ambient host dependency |
| `issue-3518`: raw struct method fallback (×2 lanes) | host coercion Get |
| `issue-3522`: Builtins value tree render | DOM `document` host dependency |

### Not in this PR: 38 files the pre-push hook cannot pass on this box

The hook runs every changed root test file in isolation and needs it fully
green. These 38 files already fail some cases on main on the dev box (Node 22
and Node 24; CI runs Node 25), so a commit touching them is refused here even
though their slice-2 edits are done and verified (no case that passes on main
fails after the edit, on main or with the flip patch). The finished edits are
saved as `slice2-A-hook-blocked.patch` (project files, `js-host-removal/`);
they land from a box where these files pass, or after their pre-existing
failures are fixed or deleted. They include the host-only deletions of
closed-imports, 1490, 1494, 1501, 1503, 1504, 1533, 1636-s1, 1794, 2794,
3518, 3522, the `it.fails` marks of 2967 and 3481-cause2, and the
`target: "gc"` pin of `error-reporting-catchpaths.test.ts` (#8082; its first
case times out at 35 s on this loaded box, on main too).

`class-method-own-property-shadow.test.ts`, `closed-imports.test.ts`, `imported-string-constants.test.ts`, `issue-1118.test.ts`, `issue-1342-json.test.ts`, `issue-1436.test.ts`, `issue-1445.test.ts`, `issue-1461.test.ts`, `issue-1467.test.ts`, `issue-1490.test.ts`, `issue-1494.test.ts`, `issue-1501.test.ts`, `issue-1503.test.ts`, `issue-1504.test.ts`, `issue-1533.test.ts`, `issue-1636-json-stringify.test.ts`, `issue-1636-s1-tojson-this.test.ts`, `issue-1637.test.ts`, `issue-1794.test.ts`, `issue-2671-json-replacer.test.ts`, `issue-2671-promise-executor.test.ts`, `issue-2679-toprimitive-this.test.ts`, `issue-2739.test.ts`, `issue-2770.test.ts`, `issue-2794.test.ts`, `issue-2806.test.ts`, `issue-2899.test.ts`, `issue-2967-engine-convergence.test.ts`, `issue-3144-ir-class-claims.test.ts`, `issue-3481-cause2-error-message-tostring.test.ts`, `issue-3481-step2-symbol-arg-revalidation.test.ts`, `issue-3481-symbol-keyfor-narrowed-any.test.ts`, `issue-3481-toprimitive-wrapper-unwrap.test.ts`, `issue-3486-fnctor-constructor-identity.test.ts`, `issue-3518-host-coercion-get-abrupt.test.ts`, `issue-3522-ir-builtins-retirement.test.ts`, `issue-4616-rest-dispatch-inline-new.test.ts`

### Gaps

- [#8081](8081-standalone-gaps-root-tests-half-a.md) — `it.fails` on
  standalone: Promise<string> results (1313 ×7, 1999 ×1), error message /
  class lost at the boundary (1253 ×3, 1644-sliceb ×2, 2967 ×1),
  `new Error({ toString: undefined, valueOf: undefined })` does not throw
  (3481-cause2 ×1).
- [#8082](8082-compile-to-object-standalone.md) — **blocks slice 3**:
  `compileToObject` refuses `target: "standalone"`;
  `error-reporting-catchpaths` "anchors object emit throws in compileToObject"
  stays on `target: "gc"` explicitly.
