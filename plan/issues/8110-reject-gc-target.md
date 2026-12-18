---
id: 8110
title: "target gc and the JS-host CLI flags become compile errors naming branch js-host-mode (slice 3b of #8057)"
status: done
created: 2026-12-17
updated: 2026-12-17
completed: 2026-12-17
assignee: ttraenkler/claude-js-host-reject
priority: high
horizon: m
feasibility: medium
task_type: refactor
area: compiler, cli, docs, tests
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
depends_on: [8111]
related: [8089, 8082, 6978, 1491]
---

# #8110 — The JS host mode is a compile error on main

Slice 3b of [#8057](./8057-remove-js-host-mode-from-main.md). After #8089
made standalone the default, `target: "gc"` and the CLI's
`--target gc|web|node|deno` still selected the JS host mode. They now fail
with a message that names branch `js-host-mode`, where that mode lives.
The test files that pinned `target: "gc"` are retargeted or deleted by
[#8111](./8111-retarget-gc-pinned-tests.md), which lands first.

## Implementation Plan

- **One error, one place.** `src/target-profile.ts` gets
  `JS_HOST_MODE_BRANCH` and `jsHostModeRemovedError(spelling)`.
  `resolveCompileTargetProfile` throws it for an explicit `target: "gc"`
  (every public entry point resolves the profile, so `compile`,
  `compileProject`, `compileMulti`, `compileToObject` and the Prepared entry
  all reject). The internal CodegenOptions projection (`standalone: false`)
  is untouched: its users go with the host code in slice 4.
- **Options that only the JS host had.** `hostAccelerators` (any non-empty
  list) and `allowFs: true` throw the same error. The accelerator validator
  (`resolveHostAccelerators`, `PENDING_HOST_ACCELERATORS`) is replaced by
  `rejectHostAccelerators`; the profile's `accelerators` field and its
  readers stay for slice 4.
- **Object route.** `compileToObjectSource` sends every target through the
  shared pipeline (#8082's `relocatableObject` flag). The legacy JS-host
  route `compileHostObjectSource` (`src/compiler/output.ts`) is deleted;
  wasi and linear objects, which it used to build without their codegen
  options, now come from their own pipeline.
- **CLI.** `--target gc|web|node|deno`, `--allow-fs` and
  `--host-accelerator` exit 1 with the same message. The `platform`
  variable, the JS-host run hint and the `--allow-fs` conflict check go;
  help text, README and CLAUDE.md "CLI Flags" follow
  (`scripts/check-claude-md-paths.mjs` passes).
- **Gc-only script.** `scripts/check-host-import-policy.ts` (already out of
  `quality` since #8057 slice 1) measured the JS-environment build only:
  deleted with its `package.json` entry.

Acceptance: correctness — the new `tests/issue-8110-reject-gc-target.test.ts`
and every changed test pass; equivalence and test262 gates already run
standalone. Quality — the error text exists once; no dead validator left.

## Result

Measured 2026-12-17 on the 4-core Node 22 box, base main `dcec14cf`, with
#8111 applied: the 9 test files this PR changes pass (42 tests), including
the new `issue-8110-reject-gc-target` (compile/object/profile rejections,
`allowFs`, accelerators, six CLI spellings, standalone/wasi/linear objects
validate). Gates: loc/func budgets, coercion sites, oracle ratchet,
dead exports, `check-claude-md-paths`, compiler-boundaries inventory and
typecheck pass. Standalone output is unchanged (only rejection paths and the
object route change), so the equivalence and test262 gates are unaffected.

The gc-pinned test files #8111 could not move ([#8112](./8112-gc-pinned-tests-failing-follow-up.md))
now fail with the `js-host-mode` message instead of their earlier gc
results; most of them already failed on main on this box.

Tests changed here (all host-only):

| file | change | reason |
|---|---|---|
| `issue-1554-cli-flag-exclusion` | deleted | `--allow-fs` is an error now; covered by #8110's test |
| `issue-1533` | deleted | Node API host imports (node:process / crypto / console via JS host); every case already failed on main |
| `issue-1575` | deleted | survey of opaque `__node_<module>` host imports; 3 of its cases already failed on main |
| `stress/eslint-tier1` | deleted | needs `allowFs` on the JS host |
| `issue-1491`, `issue-2647`, `real-world-modules`, `real-world-node-deno` | `allowFs: true` / host-import cases deleted | JS-host fs / host imports |
| `issue-1590-cli-run-hint`, `issue-2736-target-axis` | gc / deno / node CLI cases deleted | covered by #8110's CLI cases |
| `issue-6978-host-accelerators` | only the host-import classifier case kept | accelerators are an error |
| `issue-6986-intl-regime` | only the standalone/WASI compile-error case kept | the `intl` accelerator and the JS-environment cases are gone (they already failed on main) |

## Left for slice 4

- `CompileTarget` still contains `"gc"`; every `target === "gc"` /
  `!ctx.standalone` arm, the `accelerators` profile field and
  `hasHostAccelerator` readers, `directEval: "reified-host"`, `allowFs` in
  CodegenOptions, `src/runtime.ts` host imports, the `platform` option.
- `check:ir-only` still has its `single-host` lane (it compiles the default
  target, so it is standalone in practice) and the #3520 ABI tests on it.
- Messages that still name `--host-accelerator intl` or `--allow-fs`
  (`call-identifier.ts`, the Intl refusal).
