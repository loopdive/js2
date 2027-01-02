---
id: 11059
title: "createRequire(import.meta.url).resolve answers like require.resolve"
status: done
assignee: ttraenkler/claude
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: host-interop
language_feature: commonjs
goal: npm-library-support
sprint: 79
related: [9551, 10257, 10792, 11027]
---

# createRequire(import.meta.url).resolve answers like require.resolve

`test/basic.test.ts` of lru-cache compares what `createRequire(import.meta.url).resolve` says of two files of the
package. js2 stops there with "Not supported by js2: require.resolve". A CommonJS file has had the answer since
issue 10257.

## Implementation Plan

- One rule for both: `wrapperEdits` (`src/cjs-module-loader.ts`) replaces a `require.resolve` of a literal name by the
  program's name of the file, and everything else by an abort. `CreatedRequire.link` uses it in place of its own loop.
- The graph gives an ES module that creates a `require` the names of its files (`entryPaths`), as it does for an entry.
- `createRequire(import.meta.url).resolve("x")` without a constant in between counted as a `require` passed on. It is
  now read as any other member.

Acceptance: both spellings answer; a computed name, a replaced method, a missing file, and a program without private
files still end in the abort. No layer of the compiler grows.

## Limits

- A module that gets its file name only after the whole graph is known (a package outside the project) still aborts.
- A missing file aborts, where Node throws `MODULE_NOT_FOUND`, as in a CommonJS file.

## Result

Test: `tests/issue-11059-resolve-of-created-require.test.ts`.
