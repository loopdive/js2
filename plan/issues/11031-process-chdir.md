---
id: 11031
title: "process.chdir and process.umask for a program with files of its own"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: node-library
goal: npm-library-support
related: [11027, 11030, 10253]
sprint: Backlog
---

# #11031 — process.chdir and process.umask for a program with files of its own

## Problem

A standalone program for Node can have files of its own (`privateFs`, [#10253](10253-private-fs-for-package-graphs.md)),
but `process.chdir` throws "js2 does not provide process.chdir": only a WASI command had it. So a program always works in
the root of its files. The npm packages' own tests need another place: in six of find-up's tests the package must not be
above `/tmp`, and files of glob change the directory themselves.

## Implementation Plan

`chdir` and `umask` ask nothing of a command. They move from `entry.js`, which only a command runs, to `process.js`, which
every program has. A member there costs a program that does not read it nothing (`outline.ts`).

They are moved, not copied. `chdir` sets the one variable that `process.cwd` reads. It used to replace that function, and
a `cwd` imported by its name then went on answering the old directory.

### Acceptance criteria

- `chdir`, relative paths after it, `umask` and their errors answer as Node does on Linux.
- A WASI command answers as before.

## Result

Both hold (`tests/issue-11031-process-chdir.test.ts`).

## Still open

A WASI command opens a relative path from the directory it was started in, also after `chdir`. It did so before this
change (main 2429e2ccc), and nothing of it changes here.

`umask` has no effect on the permissions of a WASI command's files: WASI neither sets nor tells them.
