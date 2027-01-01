---
id: 10805
title: "A program for Node with http keeps Node's server and may load its own JSON"
status: done
assignee: ttraenkler/npm
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: host-interop
language_feature: node-builtins
goal: npm-library-support
sprint: current
related: [9510, 10778]
---

# A program for Node with http keeps Node's server and may load its own JSON

Two faults of programs that load `http`, found while compiling webpack for Node on 2027-01-01:

- The compiler stops with "Debug Failure. Expected d.json === ./d.json" when the program requires a JSON file of its own
  project. To choose between Node's `http` and the lean one, js2 parses all files of the program. A `.json` file holds
  the loader of the data by then, which the parser takes for broken JSON.
- Since issue 10778 a standalone program with `platform: "node"` can load `http`. It got the lean server, which waits
  for connections through the system, and has none: the program stops when it loads `http`.

## Implementation Plan

- `sourcesOf` in `src/node-library/module-files.ts` leaves out data, which names no module.
- Only a command, which has a system, gets the lean server. Any other program keeps Node's.
- Acceptance: such a program compiles, and a server and a client in it reach each other without a system.

## Test Results

2027-01-01: a standalone program (`platform: "node"`, `privateFs`, `prefer: "quick-build"`) that requires a JSON file,
starts a server with `http.createServer` and asks it with `http.get` compiled in 108 s (11.9 MB) and got its answer. Two
tests in `tests/issue-10708-lean-buffer.test.ts` say which server a program gets.
