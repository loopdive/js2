---
id: 11042
title: "CommonJS files may require a path made from their own folder"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: high
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: resolve
goal: npm-library-support
sprint: Backlog
parent: 11027
---

# #11042 — CommonJS files may require a path made from their own folder

## Problem

All own tests of iconv-lite (148 in Node, 2027-01-01) start with `require(join(__dirname, "/../"))`. js2 stopped the
program there: "Not supported by js2: require of a computed name".

## Implementation Plan

js2 already finds the constant paths that a file makes from `__dirname`, for the text files that a package reads
(#10926, `pathMadeOf` in `src/resolve/package-data.ts`).

- `pathsRequired` uses the same reader for the argument of a `require`. Such a path only names a module that the call
  can load: the program still evaluates the argument, and the file's `require` compares the result. So a wrong guess (a
  function `join` of the file's own) links an unused module, never a wrong one.
- The file on disk gives the module, the file's guest name gives the text that the program will compare with.

### Acceptance criteria

- One reader of constant paths, for files and for modules.
- A dependency in `node_modules` works as the program's own files do.

## Result

Test: `tests/issue-11042-require-of-computed-paths.test.ts`.

## Not covered

- The entry of a program, where that is CommonJS itself.
- A path that leaves the folders of the program: `/` has no parent folder there, so such a call stops as before.
- Names that only run time knows, such as those of a folder's files (`require(path + "/" + file)`, one test of mime-db).
