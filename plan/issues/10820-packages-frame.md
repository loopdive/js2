---
id: 10820
title: "Packages of the repository: the frame, with the C and Rust front ends as the first two"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/claude-slim-down
sprint: current
priority: high
horizon: m
feasibility: medium
reasoning_effort: max
task_type: infrastructure
area: architecture
goal: maintainability
related: [3518, 8614, 9535, 9561, 10761]
depends_on: [10849]
---

## Problem

Project-lead decisions of 2027-01-01: Python, C and Rust become packages of
their own in this repository, and so do the IR, every front end and every
backend. The published package stays the one bundle `@loopdive/js2`.

`src/` is one folder with one set of rules. Nothing says which part may import
which, except the boundary inventory, which lists 990 files one by one. A
package says it in two lines of its manifest: what it uses and what it opens.

This issue builds the frame that every later move uses, and moves the two
smallest parts with it as the pattern: the C and the Rust front end. Their
threads are closed, so no open branch is in the way.

### Measured before planning

On main `0009f7fe39` (2027-01-01), with `scripts/lib/line-counts.mjs` and a read
of every import between the 3,601 files of `src/` (scratch scripts, not
committed; the table is on the coordination PR #8775):

| planned package  | files | code lines |
| ---------------- | ----: | ---------: |
| frontend-js      |   673 |    153,517 |
| backend-wasmgc   |   551 |    103,670 |
| ir               |   871 |     95,668 |
| frontend-python  |   373 |     95,119 |
| driver           |   272 |     36,911 |
| library          |   357 |     31,462 |
| wasm             |   111 |     15,529 |
| backend-linear   |   117 |     14,019 |
| contracts        |   210 |     12,172 |
| frontend-c       |    41 |      4,159 |
| frontend-rust    |    25 |      1,961 |

112 of 18,128 value imports and 140 of 6,525 type-only imports run against this
cut. None of them is in the C or the Rust front end: the two import `src/ir`,
`src/frontend` and `src/shared/contracts`, and only the driver
(`src/compiler/c-program.ts`, `src/compiler/rust-program.ts`) and Python's
kernels (`src/frontend/python/staged/kernels.ts`) import them. Since #10826
Python's kernels are a file of the driver too (`src/compiler/python-kernels.ts`),
so no front end imports another one.

What a move costs elsewhere, same head: 103 of 293 scripts name `src/` paths,
`scripts/compiler-boundaries.json` has 1,652 of them, and 4,480 of 7,264 test
files import from `src/`.

## Implementation Plan

**Order of the whole effort** (agreed on PR #8775): 0 the frame, with Rust and
C (this issue) → 1 Python (its lane) → 2 `wasm`, `backend-linear` → 3
`backend-wasmgc` → 4 the cut through `src/ir` → 5 the driver. Each step is a
move with `git mv` plus import paths, and the emitted Wasm stays the same.

**What a package is.** A folder with a `package.json` (`private`, `exports`,
`dependencies`), its modules in `src/`, and a tracked link
`packages/node_modules/<name>` that leads to the folder. What is still in
`src/` is a package too (`@loopdive/js2-core`, a name for the time of the
migration), so that the packages can import it by a name.

**How a name resolves.** Node, TypeScript, vite and esbuild look for a name in
the `node_modules` folders above the importing file. So a file below
`packages/` imports a package by its name, and a file in `src/`, a test or a
script imports a package's file by its path. Two other places for the links
were tried and dropped:

- the root's `node_modules` (a pnpm workspace): worktrees share that folder
  (`scripts/provision-worktree-deps.sh`), so a link there would lead every
  worktree into the sources of one checkout, and a new package would need an
  install in every checkout;
- a link folder inside `src/`: `readdirSync(…, { recursive: true })` follows
  links, `src/` then lists 78,969 entries, and 111 scripts walk folders that
  way.

**Target structure.**

- `scripts/lib/workspace-packages.mjs` (new): the one definition of the
  packages, read from the links and the manifests. `workspacePackages`,
  `sourceFolders`, `isInSources`, `canNamePackages`, `packageOf`,
  `pathOfModule`, `fileOfModule`, `exportsModule`.
- `scripts/move-to-package.mjs` (new): moves a folder and rewrites every
  import that crosses the new boundary. It finds imports with the scanner of
  the boundary gate (`moduleUsages`), so there is no second notion of what an
  import is.
- `scripts/check-package-imports.mjs` (new, `check:package-imports`): holds
  imports between packages to the manifests. In the pre-push ratchets and the
  merge queue's ratchet lane.
- `scripts/build/declaration-places.mjs` (new): where the declarations of a
  package stand in the published bundle and how they name each other.
- The gates that read "the sources" ask `scripts/lib/sources.mjs`, which asks
  the package list: line and function budgets, layer budget, dead exports,
  coercion sites, oracle ratchet, format gate, lint, typecheck.
- `scripts/lib/prebuilt-src.mjs`: `.test-src/` repeats the layout of the
  repository instead of the layout of `src/`.

**What it reuses, and what it removes.**

- `references` of `scripts/check-compiler-boundaries.mjs` is split into
  `moduleUsages` (the syntax nodes) and the mapping to the gate's records. The
  move tool and the import check use the same scanner as the gate.
- Six places tested `path.startsWith("src/")` on their own (`sources.mjs`,
  four in the dead-export gate, the prebuild plugin). They ask `isInSources`.
- The boundary policy loses the two folder rows and the two README rows of the
  moved front ends and gains one row per package.
- Two tests built scratch packages by hand; `tests/helpers/scratch-packages.ts`
  is the one writer.

**Acceptance criteria.**

1. The C and the Rust front end are packages. No file of theirs is left in
   `src/`, and their tests give the results they gave on main.
2. The published package does not change for its users: every JavaScript file
   of `dist/` is byte-identical to a build of main, and every module that a
   declaration names is a file of `dist/`.
3. A checkout resolves the packages without an install step, and two worktrees
   that share `node_modules` each read their own sources.
4. An import that the manifests do not allow fails `check:package-imports`,
   with the file, the line and the reason.
5. Every gate that covered the moved files still covers them, or the issue
   names it as left for later.
6. Code quality: one definition of the packages, no second import scanner, no
   path test copied into a gate, each new module under 200 lines with one
   concern, and tests for each new module on a scratch root.

## Result

Main `913ed6c94e` plus this branch, 2027-01-01. The branch was based on the
branch of #10849, which has landed since: the pre-push hook and the merge
queue run each changed root test file, and
`tests/issue-9561-rust-frontend.test.ts`, whose import lines change here, had
a red case on main until then.

**Moved.** 41 files of `src/frontend/c` and 25 of `src/frontend/rust`, with the
tool. 6,120 code lines left `src/` (C 4,159, Rust 1,961; counts of main
`0009f7fe39`). No file of the two is left in `src/`.

**CI.** A change to a package reaches every check that a change to `src/`
reaches: the test262 triggers and their path matcher, the speed lane, the
comparison of both compilers, the npm sample calls, the keys of two caches, the
guard of the test262 worker bundle, lint and format. `COMPILER_PATHS` in
`scripts/lib/workspace-packages.mjs` is the one list for the scripts; the
workflows spell out `src packages`. `packages/` also holds the published proxy
`packages/js2wasm/`, which is no part of the compiler: a release PR stays out
of the test262 runs as before (`scripts/manifest-version-only.mjs`).

**Checks.**

- Typecheck with TypeScript 5 and 7: no error.
- Published package, `pnpm run build` on main `913ed6c94e` (which has #10849)
  and on the branch with that main merged in, sha256 of every file of `dist/`:
  all 667 files are identical, the 560 declarations among them. All 2,320
  module names in the declarations lead to a file of `dist/`, besides
  `typescript` and `node:worker_threads`, and no file names a private package.
- The same comparison one main earlier (`ff657ff22f`), when the public API
  still reached the C front end through Python's kernels: of 670 files the 106
  that are not declarations were identical, the six declarations of C stood at
  `dist/packages/frontend-c/`, and three declarations differed, in four module
  names that follow the new places. Since #10826 no declaration of a package
  is published, so that half of `declaration-places.mjs` is held by its test
  on a scratch root until the next package with public types moves.
- Boundary inventory: valid. The 9 imports from `src/` into the two packages,
  all in the driver (`src/compiler/`), are edges to an external package.
- Tests, 20 files: 407 passed, 7 skipped, none failed. Among them the four C
  files, the Rust file, two Python files with C kernels,
  `tests/issue-10820-packages.test.ts` (14 cases, new),
  `tests/issue-8614-prebuilt-src.test.ts` (8 cases, one new) and the tests of
  the gates and hooks that changed. A C program runs through `pnpm run c`.
- Gates: line, function and layer budgets, coercion sites, oracle ratchet, dead
  exports, import cycles, package imports, orphaned scripts, CLAUDE.md paths,
  tracked-and-ignored, flat-directory budget, lint, format.

**Review.** No file under `src/ir/` or `src/backend/` changes, so no review
agent ran. Own review of the whole diff against the plan's code-quality
criterion: two local names in the move tool hid an import and a result field
and were renamed; the guide gained the CI paths and the list of gates that
still measure `src/` only. No finding left open.

**Merges of main.** One conflict in a source file, when #10826 moved Python's
kernels into the driver: main's file was taken as it is and the move tool,
run again, wrote its five imports of the C front end from the new place. That
is the second run that the guide describes for a branch that was open during
a move. The last merge (`913ed6c94e`, 73 commits) had no conflict, and the
tool had nothing to rewrite; the checks above are of that state.

**Red on main, not touched here** (measured on `c8fd64c1f8`): two cases of
`tests/issue-3518-identity-foundation-boundary`, five of
`tests/issue-6651-sn1-reflective-singletons`. One case that was red on main is
green now: the wiring case of `tests/hooks/pre-push-format-gate.test.ts` looked
for a section marker that the hook no longer has.

**A design that was dropped on the way.** The first draft made the packages
members of a pnpm workspace. Its build showed two faults: six declarations of C
were missing from the published package and one named a private package, and
the links in the shared `node_modules` would have crossed worktrees. Hence the
tracked links and `declaration-places.mjs`.

### Left for later

- Gates that still take the compiler to be `src/`, to be taught the packages
  before a folder that they rule moves: `check:import-cycles` and
  `check:prepared-closure` (one graph builder), `check:jstag-seam`,
  `check:ir-layering`, `check:flat-dir-budget`, the prefixes of the layer
  budget, and the boundary inventory itself. The two moved front ends were in
  two of them: the graph of imports, where their files have no cycle (largest
  component 1, measured on the branch), and the boundary inventory, whose rows
  for them gave way to the packages' manifests and two `externalPackages` rows.
- `@loopdive/js2-core` and each front end list each other as a dependency,
  because `src/` holds both the driver and the IR. The check can forbid cycles
  between packages once the driver is a package of its own.
- A checkout needs a file system with symbolic links.
- Publishing a package on its own is a later decision of the project lead.
