---
id: 11037
title: "The file system follows process.chdir also where a package replaced process.cwd"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: low
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: node-library
goal: npm-library-support
related: [11031]
sprint: Backlog
---

# #11037 — The file system follows process.chdir also where a package replaced process.cwd

## Problem

js2's file system of a program for Node asks `process.cwd()` for the directory of a relative path. A package can put a
function of its own there, one that remembers the answer. After `process.chdir` the files are then looked for in the old
directory. Node's file system asks the operating system and no function of the program.

## Implementation Plan

The library has the directory as `library.cwd` already, next to `library.fileMask`. It only passed it on to `process.js`
as a parameter, which kept a variable of its own. Now it is the one place: `process.chdir` sets it, and `process.cwd`, the
file system and the start of child programs read it. The extra parameter of `process.js` goes.

### Acceptance criteria

- A relative path is looked for in the directory that `chdir` set, whatever `process.cwd` is.

## Result

It holds (`tests/issue-11031-process-chdir.test.ts`).
