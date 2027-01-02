---
id: 11030
title: "Give the npm packages' own tests directories and the package's files"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: medium
reasoning_effort: medium
task_type: feature
area: npm-compat
goal: npm-library-support
parent: 11027
sprint: Backlog
---

# #11030 — Give the npm packages' own tests directories and the package's files

## Problem

[#11027](11027-npm-own-tests.md) runs the packages' own tests. Two things stop whole test files:

- `testdir` of tap and ubqtest was not in the setup. glob lost 120 tests to it in Node, before js2 was asked.
- A compiled test program had no files. find-up stopped at `fs` of a dependency, which at 2026-12-28
  ([#10253](10253-private-fs-for-package-graphs.md)) the compiler already gives a program that has private files.

## Implementation Plan

- `frameworks/directories.js`: one module makes a directory from an object, for both frameworks. It belongs to a test or
  to the test file, and goes with it.
- The runner compiles every package with `privateFs`. The text files of the package's directory are in it, by the paths
  they have from the repository's root. The program therefore starts at that root, so `__filename` and `import.meta.url`
  name the same files. Symbolic links, which the option does not take, are made by the program's first module.
- `DOGFOOD_PRIVATE_FS`, which the suites already have, takes a JSON file of texts beside `1`.

No compiler change, and no code for a single package.

### Acceptance criteria

- Tests that use `testdir` count in Node and run compiled.
- find-up's tests find the repository's files when compiled.

### Code quality

- `testdir` is one implementation for tap and ubqtest, on the clean-up that `TestRun` has.

## Result

The directories are tested in `tests/issue-11027-npm-own-tests.test.ts`, with the rest of the setup.

Standalone WasmGC, Node 24.24.0, 2027-01-01, main 2429e2ccc and this change:

| Package | Before | Now |
| --- | --- | --- |
| find-up | no result, stopped at `fs` of temp-dir | 96 / 104 |
| isexe | 1 file of 4 counted | 6 / 6, 3 files of 4 |
| glob, tests that count in Node | 212 | 332 |

p-limit 28 / 28, tslib 38 / 38 and eslint-visitor-keys 10 / 10 passed before this change.

Of find-up's 8 failures 2 come from a global `URL` that is not the one of `node:url`
([#11035](11035-global-url-of-node.md)), 6 from a program whose working directory is the root of its files
([#11031](11031-process-chdir.md)). The fourth file of isexe mocks modules.
