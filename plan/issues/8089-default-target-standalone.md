---
id: 8089
title: "Standalone becomes the default compile target (slice 3a of #8057)"
status: in-progress
created: 2026-12-16
updated: 2026-12-16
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
related: [8066, 8077, 8082]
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

(filled in below)
