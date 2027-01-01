---
id: 11033
title: "Own tests of npm packages: a working directory per file, classes in tap's patterns"
status: in-progress
created: 2027-01-01
updated: 2027-01-01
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

Tests that count in Node, measured 2027-01-01 (before: with the directories of [#11030](11030-own-tests-files.md)):

| Package | Before | After |
| ------- | ------ | ----- |
