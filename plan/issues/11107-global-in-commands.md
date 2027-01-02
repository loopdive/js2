---
id: 11107
title: "Node's `global` in programs for the command line"
status: done
sprint: current
completed: 2027-01-02
created: 2027-01-02
updated: 2027-01-02
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: compiler
goal: npm-library-support
related: [10057, 11100]
---

# Node's `global` in programs for the command line

`js2 app.js` refuses a program that reads `global`, and a package that reads it throws when the code is reached. graceful-fs
reads it while it loads, so nothing that uses graceful-fs starts, jest among them. Only with `platform: "node"` was the
name there.

## Implementation Plan

- `joinNodeModules` (`src/node-library/module-files.ts`) adds the alias where a program has Node's globals at all
  (`hasNodeGlobals`), the rule that `process` and `Buffer` already follow, in place of a narrower one of its own.
- The alias is a line of its own, so it is no reason to take Node's compiled library (over 1 MB) in place of js2's own
  small `process`.
- `program-needs.ts`: a program for no named platform that reads `global` is made for Node, as for `process`.
- Acceptance: a command and Node print the same; a program with a `global` of its own stays as it is.

## Result

The first lines of graceful-fs run in a command. Test: `tests/issue-11107-global-in-commands.test.ts`.
