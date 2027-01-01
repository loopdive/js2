---
id: 11033
title: "Own tests of npm packages: a working directory per file, classes in tap's patterns"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bug
area: npm-compat
goal: npm-library-support
parent: 11027
sprint: Backlog
---

# #11033 — Own tests of npm packages: a working directory per file, classes in tap's patterns

## Problem

[#11027](11027-npm-own-tests.md) runs all test files of a package in one program. Tests of glob and semver fail in Node
there, so they do not count:

- Test files of glob call `process.chdir` when they load. The last call then holds for the tests of all files.
- tap's `match` takes a class for the type of a value (`{ MAX_LENGTH: Number }`) and a missing property for `undefined`.
- ubqtest hands `skip` to a test.
- Two files of glob are not tests: a table of results, and a script that compares Node's own `fs.glob`.

## Implementation Plan

- `registry.mjs`: `beginFile` starts each file in the directory where the program started, and a first `beforeAll` of the
  file goes back to the directory that the file left. No framework needs to know.
- `checks.js`: `looksLike` gets tap's two rules under the flag that it already has for tap.
- `ubqtest.js`: `skip` ends the test. It fails in Node too, so it does not count.
- `directories.js`: the place of test directories is fixed when the program starts. Before, a test that had changed the
  working directory to its fixtures found the directories of other tests in them.
- `packages.json`: the pattern of glob leaves out the two files that hold no tests.

### Acceptance criteria

- The tests of glob that fail in Node are only those that need mocks or snapshots, or skip themselves.
- No code for a single package.

## Result

Tests that count in Node, measured 2027-01-01 (before: b7fb5c9e64, which has the mocks of
[#11029](11029-own-tests-snapshots-and-mocks.md)):

| Package | Before | After | Of  |
| ------- | ------ | ----- | --- |
| glob    | 344    | 370   | 373 |
| semver  | 132    | 135   | 139 |

- The three of glob that stay out: two compare with a snapshot that holds the name of ubqtest's own test directory, and
  one skips itself.
- The four of semver compare with stored snapshots of a started process.
- minimatch (501) and picomatch (1,983) count as many as before.
- Test: `tests/issue-11027-npm-own-tests.test.ts`.
