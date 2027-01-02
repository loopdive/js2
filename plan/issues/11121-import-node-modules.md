---
id: 11121
title: "`import()` of Node's own modules"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: s
complexity: S
feasibility: easy
task_type: feature
area: modules
goal: npm-library-support
sprint: current
related: [11038, 11108, 10925]
assignee: "ttraenkler/claude-own-tests"
---

# `import()` of Node's own modules

## Problem

`await import("node:path")` in a program for Node threw `TypeError: Cannot find module`. `import * as path from
"node:path"` worked. `joinNodeModules` and the pass for `node:worker_threads` looked at import statements and `require`
only.

316 of the 341 tests in `tests/tools/` of the Claude SDK failed of it (2027-01-02, main of that morning with #11108,
#11110 and #11116): the file's `vi.mock("node:worker_threads", …)` asks for the original module.

## Implementation Plan

- `src/node-library/module-files.ts`, `nodeImports`: an `import()` whose specifier is a literal is one more import of the
  module, which takes its whole namespace. The rest of the file (names, the library, the added file) needs no change, and
  the IR already answers an `import()` of any file of the program.
- The question which module a specifier means was written three times with the same four arguments. It is `shippedId` now.
- `src/node-library/vm-module.ts`: an `import()` of `vm` takes Node's own `vm`, as its uses are not known. Scripts that
  another file runs by an import keep their realms.
- `src/compiler/worker-programs.ts`, `withGlobal`: `import()` of `node:worker_threads` is a promise of the members of the
  global that stands for the module. A local `require` hides calls of `require` only.
- Not in here: a specifier that is computed, and taking only the members that are read of the promise's value.

## Acceptance criteria

- `tests/issue-11121-import-node-modules.test.ts`: the namespace is that of `import * as`, for each spelling of the name;
  a file that is not there is still refused.
- Code quality: no second way from a specifier to a module of Node.
