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

- New `src/shared/cjs-run-time-files.ts`: the text of a module that looks for a name in the files of the program as Node does
  (extensions, folders, `main` of a package.json, links) and loads a JSON file, once for each path. It also knows the modules
  that the program contains, which are no files when it runs.
- A file that asks for a computed name imports it. The uses that it answers are a table, `RUN_TIME_LOOKUPS`; `Aborts` gives
  them a function that looks first, and ends the program by name as before where there is no answer: for a file of code,
  for a package, and for a relative name that leads out of the program's root.
- Only a program with files gets the module: a WASI command, or one with private files. It needs Node's library for files,
  which is large. So it looks for names only where the program itself imports (`import()` included) or requires `fs`; otherwise a computed name
  ends the program as before.
- `CommonJsLinks` gets `findsFiles`, which also says which file needs the module; `CreatedRequire.link` takes the links as `loadedCommonJs` does, in place of two of them.
- `isCalled` replaces two copies of the same test in `src/cjs-wrapper-names.ts`.

### Acceptance criteria

- The values, paths, codes and messages of Node in the test (without the "Require stack"), for `createRequire` in an ES module and `require` in CommonJS.
- No change for programs without files, and for those without computed names.
- One lookup for `require` and `require.resolve`.

## Result

Test: `tests/issue-11065-require-data-at-run-time.test.ts`.

Left:

- With private files, the program's own files are there only if it contains them. A computed name of another one, or of a
  folder with nothing but a package.json that names a `main` elsewhere, gives `MODULE_NOT_FOUND`, which a program can
  catch. Before, the program ended by name.
- `require.resolve` of a computed name still ends the program where the file also hands `require` on as a value, because
  other code may then replace `resolve`.
- A CommonJS file that starts the program and requires only computed names still has no `require` at all, as before.
- A program that gets `fs` only by `process.getBuiltinModule` does not look for names.
- Packages by a computed name, and code that no import names, need a compiler at run time.
