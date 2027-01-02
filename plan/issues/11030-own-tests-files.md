---
id: 11030
title: "Give the npm packages' own tests directories and the package's files"
status: in-progress
created: 2027-01-01
updated: 2027-01-01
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
