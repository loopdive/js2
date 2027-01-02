---
id: 11029
title: "The npm packages' own tests get stored snapshots and mocked modules"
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
sprint: Backlog
parent: 11027
---

# #11029 — The npm packages' own tests get stored snapshots and mocked modules

## Problem

The runner of [#11027](11027-npm-own-tests.md) has neither stored snapshots (`assert.snapshot` of ubqtest) nor modules
with mocked imports (`mockImport` of ubqtest and tap, `t.mock`, `vi.resetModules`). In Node 139 tests of lru-cache and
113 of minimatch fail for that reason, so they do not count.

## Implementation Plan

- `snapshots.mjs` reads the stored texts of a test file. The module that announces the file hands them to
  `frameworks/snapshots.js`, which writes a value as `util.inspect` does with the settings of ubqtest.
- `mocks.mjs`: a compiled program has each module once and no loader. So each call for a module with mocks gets a
  function of its own before the program is built. esbuild, which the repository already has, finds the modules that a
  mock reaches and writes them as one module. The TypeScript parser turns that into a function: each call makes new
  instances. Modules that no mock reaches stay the ones that the test has too.
- All frameworks use the same function. `vi.resetModules()` is the case without a mock and with all files new.
- `mocha` by name is the same module as its globals (the stream tests of iconv-lite).

- A package can have one file for `import` and one for `require`: a mock stands for both (isexe, which).
- A compiled program starts from the files that Node could run together, so that files which disturb each other in
  Node are not put into one program first.
- The log of a failed compile names the first error, not a warning before it.

- One generated module holds all that a test file loads after `vi.resetModules()`, so those modules share their state
  until the next reset. A mock that the setup did not see makes the call fail instead of being left out.

### Acceptance criteria

- No code for a single package. What a mocking call replaces is read from the test file. Where the file does not say
  it, the call fails in Node, so the test does not count.
- The same setup runs in Node and compiled.

## Result

Tests that run in Node and count, 2027-01-01 on f4fa6d17e:

| Package      | Before | After |
| ------------ | ------ | ----- |
| lru-cache    | 388    | 515   |
| minimatch    | 389    | 501   |
| magic-string | 582    | 586   |
| iconv-lite   | 112    | 148   |
| isexe        | 0      | 10    |
| which        | 0      | 11    |

Test: `tests/issue-11027-npm-own-tests.test.ts`.

## Still open

- Stored snapshots of tap (`tap-snapshots/`, semver and signal-exit): their tests start processes.
- 10 tests of lru-cache fail in Node because the diagnostics of another test file stay on in the same program.
