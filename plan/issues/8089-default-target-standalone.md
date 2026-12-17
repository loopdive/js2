---
id: 8089
title: "Standalone becomes the default compile target (slice 3a of #8057)"
status: done
created: 2026-12-16
updated: 2026-12-17
completed: 2026-12-17
assignee: ttraenkler/claude-js-host-default
priority: high
horizon: m
feasibility: medium
task_type: refactor
area: compiler, cli, tests, docs
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
related: [8066, 8077, 8082, 8101]
---

# #8089 — Standalone becomes the default compile target

Slice 3a of [#8057](./8057-remove-js-host-mode-from-main.md): a compile that
names no target (API `compile(src)`, CLI `js2wasm file.ts`) builds standalone
instead of the JS-host `gc` target. `target: "gc"` and `--target
gc|web|node|deno` stay accepted; rejecting them is slice 3b.
`compileToObject` (#8082, refuses standalone) is left alone until the project
lead decides whether it is removed or ported.

## Implementation Plan

- **One default, one reader.** `src/target-profile.ts` gets
  `DEFAULT_COMPILE_TARGET = "standalone"` and `requestedCompileTarget(options)`
  (`options.target ?? DEFAULT_COMPILE_TARGET`). `resolveCompileTargetProfile`
  uses the constant. Every site that read `options.target` raw with its own
  `?? "gc"` or `=== "standalone"` test reads the helper or the resolved profile
  instead, so an omitted target means standalone everywhere, not just in the
  profile:
  - `src/compiler.ts` `buildCodegenOptions` option checks
    (`directEval: "reified-host"`, `runtimeEvalProvider`, the
    `standalone*` options), the Prepared backend target and the prepared
    startup finalization;
  - `src/compiler/prepared-pipeline-boundary.ts` (presentation profile);
  - `src/resolve.ts` (standalone package-exports / CJS fold);
  - `src/temporal-provider.ts`, `src/package-linker.ts` (provider source and
    cache fingerprints, runtime-eval provider import).
- **CLI.** `src/cli.ts`: no `--target` → `standalone`; `--target
  web|node|deno` (a JS-host environment) keeps the `gc` backend; help text,
  the `--allow-fs` conflict message and the post-compile run hint follow.
- **Docs.** `CompileOptions.target` doc, CLAUDE.md "CLI Flags", README usage.
- **Tests.** Run the files that compile on the default target
  (`slice2-list-A.txt`, `slice2-list-B.txt`), the CLI tests and
  `tests/issue-3934.test.ts`, before and after the flip. Triage as in slice 2:
  host-only case → delete; harness assumes gc → `standalone-helpers`; real
  standalone gap → `it.fails` + follow-up issue (`parent: 8057`); otherwise pin
  that call to `target: "gc"` and list it.
- **Acceptance.** No newly failing test file versus the base run; test262 IR
  (already standalone) and equivalence gate (already standalone) unaffected.
  Code quality: the default lives in exactly one constant; no remaining raw
  `options.target ?? "gc"` in `src/`.

## Result

Branch `claude/8089-default-standalone`, base main `22c24b25` (after #8180;
the 22 test files main changed up to `b27c8a29` were rerun after merging it),
measured 2026-12-16/17 on the 4-core Node 22 dev box. Base runs used a
worktree of that main commit; branch runs used this branch. Comparison is per
test case: a case is newly failing only if it fails on the branch and passes
on base.

### Source

| place | change |
|---|---|
| `src/target-profile.ts` | `DEFAULT_COMPILE_TARGET = "standalone"`, `requestedCompileTarget()`, `preparedBackendTarget()`; `resolveCompileTargetProfile` keeps the CodegenOptions boolean projection (`standalone: false` without `wasi` is gc) and uses the default only when nothing names a target |
| `src/compiler.ts` | `buildCodegenOptions` option checks and the Prepared backend target / startup read the resolved profile, not `options.target` |
| `src/compiler/prepared-pipeline-boundary.ts`, `src/test262/test262-prepared-entry.ts` | requested target via the helper; the duplicated standalone/wasi/host mapping folded into `preparedBackendTarget` |
| `src/resolve.ts`, `src/temporal-provider.ts`, `src/package-linker.ts`, `src/test262-harness-provider.ts` | resolver flags and provider cache fingerprints use the helper (no `?? "gc"` left in `src/`) |
| `src/cli.ts` | no `--target` → standalone; `--target web|node|deno` keeps gc; help, `--allow-fs` message and run hint |
| `src/index.ts` | `CompileOptions.target` doc |

`compileToObject` is untouched (#8082 pending): with no target it now
refuses (standalone), so its test callers pin `target: "gc"`.

### Tests

1,676 files run (`slice2-list-A.txt` + `slice2-list-B.txt` + 28 more CLI
files) plus `tests/issue-3934.test.ts`. Files that fail identically on base
are pre-existing and untouched. Newly failing under the flip and handled here:

| file | handling |
|---|---|
| `issue-1554-cli-flag-exclusion` | expectation: `--allow-fs` needs `--target node` (standalone default) |
| `issue-1590-cli-run-hint` | expectation: default hints wasmtime; JS-host hint under `--target gc` |
| `issue-5383-standalone-temporal-provider` | cache key: no target is the standalone key; gc key named explicitly |
| `issue-1128` | harness assumed gc → `standalone-helpers` `compileToWasm` |
| `issue-objemit-abstract-heaptype`, `issue-3525-public-prepared-driver` (2 calls) | pinned `target: "gc"`: `compileToObject` has no standalone path (#8082) |
| `issue-2929-async-eval-exception` | `standalone-helpers`; real gap → `it.fails` + [#8101](./8101-standalone-rejection-error-kind.md) |
| `issue-7380-prepared-production-setting` | fixed in `src/` (test262 prepared entry still defaulted to gc) |
| `issue-4585-npm-compat-refresh-resilience` (new on main `b27c8a29`) | `standalone-helpers`; the forged duplicate-import check of the JS-host adapter manifest deleted (a standalone manifest has no imports) |

Not in this PR: the 38 files of #8077's `slice2-A-hook-blocked.patch`. Under
the flip 33 of them fail more cases than on base; with the patch none fails a
case that passes on base. The pre-push hook cannot pass them on this box
(they already fail some cases on main here), so they land from a box where
they pass. The patch applies cleanly on this branch.

Scripts that compile without a target: `check:ir-only` (READY,
`wasmgc/standalone: 41`), `check:harness-compile-budget` (253428, same as the
standalone figure of #8057 slice 1), `check:stack-balance`,
`check:codegen-fallbacks` and `check:ir-fallbacks` all OK. The merge queue's
test262 gate and the equivalence gate already pass `target: "standalone"`.
