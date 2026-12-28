---
id: 10343
title: "Fail the library build on declaration errors and clear the TypeScript 5 diagnostics"
status: in-review
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: tooling
goal: ci-hardening
parent: 10339
related: [1029]
assignee: "ttraenkler/codex"
---

# Fail the library build on declaration errors and clear the TypeScript 5 diagnostics

## Problem

On d06378f37a, `pnpm run typecheck` with TypeScript 7.1.2 passed. `pnpm run build` exited zero despite 17 TypeScript 5.9.3 diagnostics. Six concern inferred types in `src/frontend/python/staged/whole-program.ts`. Ten concern WebAssembly exceptions and tags in `src/runtime.ts`, `src/native/observed-program.ts` and `src/run/run-program.ts`. One concerns the runtime function identifier in `src/backend/wasmgc/resources/native-source-objects.ts`. The CI comment in `.github/workflows/ci.yml` assumes the declaration pass protects publication.

## Implementation Plan

- Reproduce with the pinned compiler versions. Resolve the real typing problems without silencing errors or changing emitted runtime behavior.
- Make the declaration build reject errors, using the existing `vite.config.lib.ts` declaration stage when possible. Preserve declaration-only and packaged entry points. Do not add a duplicate whole-tree typecheck if the diagnostics are already available.
- Verify both typechecks, the package build and an isolated failing diagnostic. Check a consumer of the published types independently of user-program declarations.

## Result

Both compilers now preserve the two recursive Python emitter types and the literal feature keys of the stateful number reservations. A narrow, lazy view of the host exception API in `src/shared/contracts/thrown-value-abi.ts` covers the constructors absent from TypeScript 5's DOM library. It leaves the global declarations alone. The declaration plugin now rejects errors after logging the diagnostics. It uses the build's existing program.

TypeScript 5.9.3 reproduced all 17 errors before the change. Both `pnpm run typecheck:ts5` and `pnpm run typecheck` now pass. `pnpm run build` finished without diagnostics and retained 505 reachable declaration files from four package entries. A strict consumer of `@loopdive/js2` and `@loopdive/js2/runtime` passed on both versions with `skipLibCheck: false` and an expected negative assignment.

The real parent and child builds in `tests/issue-10343-library-declarations.test.ts` failed on TS2322 and passed with the corrected entry. Four checks of the built runtime covered matching and foreign exception tags, an ordinary error and a missing tag.
