---
id: 11058
title: "A program can copy a whole module of Node"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: medium
reasoning_effort: medium
task_type: bug
area: node-library
goal: npm-library-support
parent: 11027
related: [10280]
sprint: Backlog
---

# #11058 — A program can copy a whole module of Node

## Problem

js2 leaves out of Node's library what a program does not name. Some members of a module load another file when they are
read, such as `fs.ReadStream`. So this program stopped with "js2 does not provide the module 'internal/fs/streams'",
although it needs no stream:

```js
import fs from "node:fs";
const copyOf = (real) => ({ ...real });
copyOf(fs);
```

Reading every member of 17 modules (main 8a4081d35d) found 19 such members in `async_hooks`, `crypto`, `fs`, `timers` and
`util`. Six of the own tests of glob ([#11027](11027-npm-own-tests.md)) fail for this.

## Implementation Plan

The rule: what js2 left out because the program does not name it fails where it is used, not where it is read.

- `src/node-library/library-text.ts` tells the loader, for each module that the program takes whole, which of the files
  that the module loads later were left out, and the names that these export.
- `scripts/node-lib/runtime/loader.js` answers such a file with a function that stands for it and for each of its
  members. A call of it throws the error of before.
- `buffer` stays as it is: a program that takes it whole holds the files of all its members
  ([#10363](10363-node-buffer-blob.md)). For `fs` that costs too much.

Measured for a small program that hands `fs` to a function:

| Way                                   | Size         | Compile time |
| ------------------------------------- | ------------ | ------------ |
| main                                  | 3,585,683    | 116 s        |
| put the files of all members in       | 8,524,974    | 246 s        |
| a `Proxy` for each file left out      | 4,474,396    | 157 s        |
| a function with the names of the file | 3,596,263    | 96 s         |

The times were taken beside other work and only show the order.

### Acceptance criteria

- `{ ...fs }` and a copy of `util` have all members, and the use of one that is left out fails by name.
- No file of Node is added to a program.

## Result

Tests: `tests/issue-11058-whole-node-module.test.ts`. Reading every member of the 17 modules, and a copy of `http`, stops
no program any more.

A namespace (`import * as fs`) that is used as a value reads its members the same way, so it has the stand-ins too. Before,
it had `undefined` for them.

Known limits, all for members that the program names nowhere:

- `typeof` answers "function", also where Node has an object.
- Members of such an object are `undefined`: those of `promises` in a copy of `fs`, and `subtle` in one of `crypto`. So are
  `WebSocket` and its events in a copy of `http`, whose file js2 does not have.
- `process.getBuiltinModule` with a name made at run time can answer a stand-in where it threw.
