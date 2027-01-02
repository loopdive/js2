---
id: 11050
title: "The npm packages' own tests: import() of a name that the test computes"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: medium
reasoning_effort: medium
task_type: feature
area: npm-compat
goal: npm-library-support
parent: 11027
sprint: Backlog
---

# #11050 — `import()` of a name that the test computes

## Problem

[#11027](11027-npm-own-tests.md) runs the packages' own tests compiled. A compiled program holds the modules that its text
names. Two packages name theirs while they run, so all of their tests failed:

- supports-color: `` import(`${moduleName}?${randomInt(100_000_000)}`) ``, a new instance of `./index.js` for each of its
  55 tests, as the query makes another module of it in Node.
- emoji-regex: `` import(`${unicodeDataPackage}/Sequence_Property/RGI_Emoji/index.mjs`) ``, data of a package whose name it
  reads from `package.json`, for 4,123 tests.

## Implementation Plan

Node runs the tests first, to say which ones count. So it can also say which modules these calls ask for.

- `tests/dogfood/own-tests/computed-imports.mjs`: each `import()` in the tests' files whose name is no literal calls a
  module beside the file, where names mean the same. In Node that module imports the name and writes it down.
- Before the compile, the module gets an `import()` with a literal for each name that Node wrote down. The compiler
  follows those since [#11046](11046-import-of-project-files.md).
- A name with a query gets the function for new instances that mocks have (`instanceSource` in `mocks.mjs`,
  [#11029](11029-own-tests-snapshots-and-mocks.md)), called once for each query.

A name that Node did not ask for, or could not import, is an error that says so. No compiler change, and no code for a single package.

### Acceptance criteria

- The tests count in Node as before (4,123 and 55).
- Both packages' tests run compiled.

### Code quality

- Placing a line behind `"use strict"`, and the path from one file to another, are one function each, also for mocks and
  frameworks. A CommonJS test with mocks was sloppy before.
- The edits of a test file's text and the line that loads a module into it are shared with `mocks.mjs`.

## Result

Measured on 2027-01-02 with [#11046](11046-import-of-project-files.md) and the other fixes of that day. All tests count in
Node as before.

- emoji-regex: its program compiles (375 s) and has the modules. They read their data with Node's `brotliDecompressSync`,
  which js2 lacks, so 0 of 4,123 tests pass until that is there.
- supports-color: 55 of 55 pass compiled (141 s). It was 0.

The test in `tests/issue-11027-npm-own-tests.test.ts` runs both phases in Node: literal names, queries, a name that is
not found, a `file:` URL and a CommonJS file.

The same runs showed one more gap of the setup: a repository's symbolic link in a folder without text files (commander's)
stopped the program, as the folder was not there. The program now makes it first.

Left as it is: an instance per query has its own copy of the module alone. In Node a CommonJS module is shared by all
queries, and `import.meta.url` has the query. No test of these packages sees the difference.
