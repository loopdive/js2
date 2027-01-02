---
id: 11065
title: "require() and require.resolve() of a name that only run time knows find no JSON file"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: bug
area: resolver
goal: npm-library-support
sprint: Backlog
related: [10257, 11039, 11059]
---

# #11065 — `require` of a JSON file whose name the program computes

## Problem

```js
const require = createRequire(import.meta.url);
const options = require(require.resolve(folder + "/options")); // js2 does not support require of a computed name
```

A data file needs no compiler, and a program with files can read it. `@babel/helper-fixtures`, which the tests of
`@babel/types` and `@babel/parser` use, loads each fixture's `options.json` this way.

## Implementation Plan

- New `src/cjs-run-time-files.ts`: the text of a module that looks for a name in the files of the program as Node does
  (extensions, folders, `main` of a package.json, links) and loads a JSON file, once for each path. It also knows the modules
  that the program contains, which are no files when it runs.
- A file that asks for a computed name imports it. The uses that it answers are a table, `RUN_TIME_LOOKUPS`; `Aborts` gives
  them a function that looks first, and ends the program by name as before where there is no answer: for code, for a
  package, and for a relative name that leads out of the program's root.
- Only a program with files gets the module: a WASI command, or one with private files.
- `CommonJsLinks` gets `hasFiles`; `CreatedRequire.link` takes the links as `loadedCommonJs` does, in place of two of them.
- `isCalled` replaces two copies of the same test in `src/cjs-wrapper-names.ts`.

### Acceptance criteria

- The values, paths, codes and messages of Node in the test, for `createRequire` in an ES module and `require` in CommonJS.
- No change for programs without files, and for those without computed names.
- One lookup for `require` and `require.resolve`.

## Result

Test: `tests/issue-11065-require-data-at-run-time.test.ts`.

Left: a CommonJS file that starts the program and requires only computed names still has no `require` at all, as before.
Packages by a computed name, and code that no import names, need a compiler at run time.
