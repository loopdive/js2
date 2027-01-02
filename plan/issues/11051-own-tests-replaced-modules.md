---
id: 11051
title: "The npm packages' own tests: replaced modules and inline snapshots of Vitest and Jest"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: medium
task_type: test
area: npm-compat
goal: npm-library-support
parent: 11027
depends_on: [11029]
related: [11029, 11030]
---

# Replaced modules and inline snapshots

The setup for the packages' own tests (#11027) left out each test file that calls `vi.mock` or `jest.mock`, and compared
inline snapshots as JSON. Measured in Node on 2027-01-02, on `claude/sdk-own-tests` (2ae2a9de0): 252 tests of zod failed,
almost all at an inline snapshot, and 4 of 5 test files of the Codex SDK could not start.

## Implementation Plan

- `frameworks/inline-snapshots.js` writes a value as `pretty-format` does with the settings of Vitest and Jest: sorted
  keys, one entry on each line, class names, `Map`, `Set`, errors. The shared `expect` asks the framework to compare;
  the suites that have no such framework compare as before.
- `replaced-modules.mjs` writes a test file that reaches `vi.mock(name, factory)`, `jest.mock(name, factory)` or
  `vi.hoisted` as one module with its own copies of the modules that reach a replaced one, as both frameworks give each
  test file modules of its own. Everything else is the program's. What a file hoists becomes a module that it imports
  first; the two import what they use of each other, so the file's own imports stay as they are.
- `frameworks/replacements.js` holds the factories of one test file. Each runs when its module is first loaded, and the
  exports are read when they are used. The rules for a default or a missing export are the framework's.
- `importActual`, `requireActual` and the factory's `importOriginal` answer the module itself.
- It reuses `mocks.mjs` (#11029): the graph, the choice of the copies and the plugin that places each module. What both
  share there is exported, not copied.
- Not supported, each with a clear message: a replacement without a factory, `doMock`, a file that replaces modules and
  also calls `vi.resetModules()`, property matchers in inline snapshots. No test of the pinned packages counts on them.
- Packages that reach no replaced module run before hoisted code, unlike in the frameworks.
- Three gaps in tap's mocks, found with readable-stream: a module named by a constant was not seen, a `'use strict'`
  without a semicolon broke the file, and a mock was merged with the real module. tap hands over the very object that it
  is given (`buildSrc` in `@tapjs/mock`); only `t.createMock` merges.

## Acceptance

- `tests/issue-11027-npm-own-tests.test.ts` checks both in Vitest and Jest: a module of the project, one of Node, a
  replacement in a helper file, the original module, a second test file that keeps the real one.
- No test file of the pinned packages is left out because it replaces modules.

## Result

In Node, 2027-01-02: zod 2,812 of 2,812 (before: 2,560), Codex SDK 23 of 54 (before: 0; 29 need the program `codex`, a
Rust build, and 2 the harness of the MCP conformance tests).
