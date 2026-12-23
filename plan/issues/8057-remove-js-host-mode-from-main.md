---
id: 8057
title: "Remove JS host mode (gc target) from main; preserved on branch js-host-mode"
status: in-progress
created: 2026-12-16
updated: 2026-12-16
assignee: ttraenkler/claude-js-host-removal
priority: high
horizon: xl
feasibility: hard
task_type: refactor
area: compiler, runtime, cli, ci, docs, tests, website
language_feature: compiler-internals
goal: architecture
sprint: current
related: [7143, 6979, 6708, 8043]
---

# #8057 — Remove JS host mode (gc target) from main

## Decision (project lead, 2026-12-16)

Thomas: "Js Host Mode (GC) bitte in einem branch js-host-mode parken und aus
Main entfernen." The JS host mode is preserved unchanged on branch
[`js-host-mode`](https://github.com/loopdive/js2/tree/js-host-mode), cut from
main `8705b0ba` (2026-12-16). On main, standalone (and the linear/WASI backend)
become the only targets.

This **reverses D1 of #7143** (2026-10-25: "the gc target in a JS environment
stays"). From now on the CLAUDE.md rule "keep gc output byte-identical when you
change shared code" no longer binds new work; open questions of the form "fix
gc and standalone, or standalone only?" (e.g. #8043) are answered "standalone
only".

## Measured scope (main `8705b0ba`, 2026-12-16)

- 1,648 `tests/*.test.ts` files compile on the default (gc) target.
- A random sample of 80 of them, run with the default flipped to standalone:
  13 files go from pass to fail (~16 %); the rest pass or fail identically.
- Required gates on gc: `equivalence-gate` (tests/equivalence via
  tests/helpers/compile.ts, default target) and `check:ir-fallbacks` (part of
  `quality`, compiles with `target: "gc"`, `jsHostExterns: true`).
- Playground (`website/playground/`) compiles gc and uses DOM/timers/Date;
  standalone has a DOM capability ABI (`src/dom-capability-contract.ts`).
- Host test262 CI jobs are already `if: false` since 2026-10-12.

## Slices (each its own PR, each mergeable alone, standalone/IR results must not regress)

1. **Gates**: equivalence suite and `check:ir-fallbacks` run standalone.
2. **Tests**: every test that only passes on gc is retargeted to standalone
   (explicit option) with the correct expectation, or deleted when it tests
   host-only behaviour (value bridge, host imports, `buildImports`); a real
   standalone gap is filed as its own issue.
3. **Surface**: default target becomes standalone; `target: "gc"`, `--target
   web|node|deno|gc` become compile errors that name the `js-host-mode` branch;
   playground moves to standalone + capability embedder.
4. **Code**: delete what only the gc target reached (`src/runtime.ts` host
   imports, `!ctx.standalone` arms, host accelerators, value adapter), directory
   by directory, with `check:standalone-arms` banking each PR.
5. **CI/docs**: delete the dead `if: false` host jobs and host-only scripts,
   README/docs/CLAUDE.md say standalone only.

## Implementation Plan

Children carry their own issue files and reference this one as `parent: 8057`.
Each slice PR states the standalone test262 ES5/ES2015 IR result unchanged
(merge queue gate) and lists deleted tests with the reason.

## Slice 1 result

Branch `claude/8057-gates-standalone`, base main `8705b0ba`, measured
2026-12-16 on the 4-core dev box (`VITEST_MAX_FORKS=2`, 8 shards merged).

### `equivalence-gate` runs standalone

- `tests/equivalence/standalone-helpers.ts` (new): the suite's compile and
  instantiate helpers with the same export names as `helpers.ts`. Every
  compile passes `target: "standalone"` and `hostBridge: "always"` (the
  harness opt-in the standalone test262 runner uses: boundary readers, still
  zero imports); a module is instantiated with an empty import object. Every
  equivalence file now imports from it (plain `compile` from `src/index.js`
  and `compileAndRunIRVariant` from `tests/helpers/compile.ts` included).
  `tests/equivalence/helpers.ts` keeps the gc variant for the ~500 root tests
  that import it (slice 2); its `assertEquivalent` now delegates to a shared
  `assertEquivalentWith`. `compileAndRunIRVariant` moved out of
  `tests/helpers/compile.ts` (its only users were the six `ir-slice*` files).
- `tests/equivalence/standalone-text-bridge.ts` (new): a standalone module has
  no JS string bridge (`__str_from_extern` / `__str_to_extern` need the
  `wasm:js-string` imports), so a `string` or `any` value could not cross the
  export boundary. When an export takes or returns one, the harness appends a
  small prelude (build a native string one code unit at a time, `typeof`
  probe, an echo / hold slot, and a throwing anchor that gives the module the
  `$exc` tag) and reads text out through `__exn_render_prepare` /
  `__exn_render_char`. Every other build is the plain standalone output.
- `readStandaloneStdout` reads `console.log` output from the host-free sink
  (`__stdout_prepare` / `__stdout_char`); `optimize-differential`,
  `issue-6996` and `issue-7159` use it instead of spying on the host console.
- `scripts/equivalence-baseline.json` (project-lead-approved retarget, banked
  with `MERGE_PARTIALS_DIR=… --update` from the full 8-shard run):

  | field | before (main) | after |
  |---|---|---|
  | `passingFloor` | 1740 | 4230 |
  | `fileCount` | 223 | 273 |
  | `knownFailures` | 22 | 22 |

  The "before" floors are main's committed (raise-only, stale) numbers, not a
  gc run of this date. The standalone run: 4230 passing, 22 failing, 273
  files, no file-level failure.

  knownFailures changes:
  - removed, pass on standalone: `delete-sentinel.test.ts :: … delete string
    property makes it undefined`; `reflect-api.test.ts :: … Reflect.construct
    creates a new instance`.
  - added, real standalone gap (kept as tests): the two
    `await-settled-operand-yields.test.ts` (#6780) rows: `await <settled>`
    does not yield a microtask turn on standalone yet. This is the open
    #6996 (its standalone rows are already `it.fails`).

### Deleted tests (host-only behaviour)

| file / case | reason |
|---|---|
| `element-access-externref.test.ts` (4 tests) | reads properties of JS objects passed in as `any` (host value bridge) |
| `element-assignment-externref.test.ts` (4) | writes into JS objects passed in |
| `compound-assignment-externref-element.test.ts` (6) | compound assignment on JS objects passed in |
| `compound-assignment-nonref-element.test.ts` (3) | same, `+=` / `*=` / `^=` |
| `issue-1454.test.ts` (11) | JS iterables / host iterator protocol through the externref destructure path |
| `import-meta.test.ts`: 2 `import.meta.url` cases | the URL is injected by the JS loader (`deps.importMetaUrl`) |
| `issue-7157`, `issue-7159`: the `gc native-first` printed-output cases (3 each) | capture the host `console` of the gc build |
| `issue-6996`: `gc native semantic core matches node` (4) | gc lane only |
| `issue-6993`, `issue-6994`: the `gc:` twin of every case | gc lane only; each `standalone:` twin stays |
| the `gc` / `gc (default)` lane of the multi-lane files: 6798, 6991, 6992, 7000, 7002, 7003, 7145, 7146, 7147, 7152, 7154 (both), 7156, 7158, 7159, 7160, 7161, 7162, 7164 harness (3 files), 7165, 7166, 7167, 7199, 7200, 7201, 7214, 7215, 7216, 7223, 7227, 7233, 7234, 7241, 7242, 7243, 7244, 7251, 7252, 7253, 7465 | gc lane only; the standalone (and wasi) lanes stay |

`issue-7214`'s wasi exclusion was index-based (`LANES.slice(0, 2)`); it now
filters by lane name.

### `check:ir-fallbacks` runs standalone

`scripts/check-ir-fallbacks.ts` plans with `jsHostExterns: false`,
`allowHostExterns: false`, `allowBuiltinMapExtern: false`,
`allowNativeMapStorage: true` (no host void-callback / Date-snapshot
resolvers), and both production compiles use `target: "standalone"`. The
`#3214 A+B1` invariant (the DOM benchmark entries' `main` emitted through IR
via host externs) was JS-host only and is gone; in its place the gate fails on
any `invariant` IR outcome in the production compile of any example (so
`tests/issue-1923.test.ts`'s injected-throw check still fails the gate).
`scripts/ir-fallback-baseline.json` regenerated with `-- --update`:

| bucket | before (gc) | after (standalone) |
|---|---|---|
| unintended `body-shape-rejected` | 0 | 3 |
| unintended `call-graph-closure` | 0 | 12 |
| deferred `host-surface-unavailable` | 0 | 18 |
| deferred `string-builder-candidate` | 2 | 1 |
| deferred `primitive-method-unsupported` | 0 | 1 |
| moduleLevel `date-constructor-unsupported` | 0 | 1 |
| postClaim | 0 | 0 |

(The gc run of main also showed 4 informational `async-function` deferrals,
not banked.) The growth is the playground's DOM / host-surface code
(`benchmarks/*`, `dom/calendar.ts`, `js/*`) that the standalone selector does
not claim; it is the new zero line, to be ratcheted down from here.

### Other `quality` scripts

| script | gc-only? | change |
|---|---|---|
| `check:host-import-policy` | yes: it measures host imports of the JS-environment build (accelerator probes are a compile error on standalone) | step removed from the `quality` `ir` lane; the script stays for slice 5 |
| `check:stack-balance` | default target | retargeted; baseline `--update`: `drop-excess` 11→12, `default-value-lossy` 57→3, `call-arg-coerce` 1248→1244 |
| `check:codegen-fallbacks` | default target | retargeted; no change (0 files with hits) |
| `check:harness-compile-budget` | default target | retargeted; measured 241671 (gc) → 253428 (standalone), budget 231951, ceiling 266744: within budget, past the half-margin warning line |

### Follow-ups (bigger than this slice)

- `check:ir-only` still has a `single-host` (gc) lane next to its standalone
  lane, with tests built on `observeSingleHostLane`
  (`tests/issue-3519-ir-only-gate.test.ts` and the #3520 ABI tests): drop the
  lane with slice 2/4.
- The `quality` `guards` / `lint` lanes run root tests that compile on gc
  (`tests/playground-example.test.ts`, `tests/host-import-allowlist-*.test.ts`,
  `tests/issue-3004.test.ts`, `tests/issue-3303.test.ts`,
  `tests/issue-1580.test.ts`, `scripts/run-guard-suite.mjs`): slice 2.
- Dead gc-only checks left in multi-lane equivalence files
  (`gcRawExports` in `issue-7227` / `issue-7233`): delete with slice 4.
- `tests/equivalence/helpers.ts` (gc) stays until the root tests that import
  it are retargeted (slice 2).
