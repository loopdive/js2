---
id: 10238
title: "Five test262 files that only fail when js2 runs them as files"
status: done
created: 2026-12-28
completed: 2026-12-28
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: compiler
language_feature: modules, dynamic-import, function-constructor
goal: test262-conformance
related: [9316, 9348, 8141, 8894]
---
# #10238 — Five test262 files that only fail when js2 runs them as files

## Problem

Each file, with the harness before it, run through `runProgram` on 2026-12-28 (main of that day):

| File | js2 | Cause |
| --- | --- | --- |
| `module-code/early-dup-export-star-as-dflt.js`, `module-code/parse-err-semi-named-export-from.js` | Cannot find module | The program links a file that does not exist, which was reported before the program was parsed |
| `expressions/dynamic-import/usage-from-eval.js` | Cannot find module | `eval("import('./x.js')")`: only `import()` calls of the source itself were seen |
| `expressions/dynamic-import/eval-self-once-script.js` | Cannot find module | A script that imports its own file: the file was there already, as the script |
| `statements/variable/12.2.1-5-s.js`, strict | not supported yet | `Function("var eval;")` was taken for a text that reads the global `eval` |

## Implementation Plan

- `src/run/program-files.ts` answers what is missing (`ProgramFiles.missing`) instead of throwing, and `buildProgram`
  reports it unless the program fails to parse. A name that a linked file does not export stays behind a missing file:
  a module links after all it requests was loaded (§16.2.1.6.1).
- The walk that looks for `import()` calls also walks the literal texts of `eval` calls. It leaves out `Function` texts and
  computed ones: there an `import()` still rejects with a TypeError.
- What only an `import()` may load never runs at startup, also where the program turns out to hold no such call
  (`importableModules` of `programDynamicImports`; before, the option ended at the pipeline's request).
- The gates of a graph with written evals check a module that a script imports as a module (`forModule`, shared with
  `prepared-module-linking.ts`). As a script it failed them, and every written form of the program was thrown away.
- The entry of a script is no module: what imports its file gets the file again, under its own name, and the script is
  named `<file> (script).js` in that case alone, also in its errors.
- The checker's front end takes each file that another one imports for a module (`isImported` in `checker/index.ts`). A
  script that names its own file became one that way in js2's own test262 runner, and its functions were no longer global.
  With `entryIsScript` the caller says that the entry is a script.
- `leavesOwnScope` treats the name of a variable as it treats the name of a parameter (`namesOwnBinding`).

Acceptance: the five files pass, a plain missing import is still named, and there is no second reader of files or second
rule for `eval` names.

## Results

- A script with an `import()` keeps the evals that are written into their callers. `import("./x.js"); [1].map(() =>
  eval("1 + 1"))` was refused as "not supported yet".
- `runProgram` finds the file of an `import.defer()`, since the walk uses the shared `isImportExpression`.
- The five files pass, each in sloppy and strict mode where the test allows both.
- js2's own test262 runner passes the five files on WasmGC, linear memory and native. `eval-self-once-script.js` failed
  there on main ("the built-in object %GlobalObject%").
- 26 programs with a binding named `eval` in a `Function` text agree with Node or stop with "not supported yet", as before;
  6 of them ran for the first time.
- Still refused in strict code: a text that reads such a variable other than by returning it (`var eval = 3; return eval + 1`).
- One test of #9348 expected a program to stop that QuickJS runs since #10218. It failed on main and compares with Node now.
- Same failures as on main in the related tests: "is refused on the ordinary pipeline" (#9323, twice) and "refuses a
  `Function` text that writes a name the script declares" (#9143).

Tests: `tests/issue-9316-run-program.test.ts`, `tests/issue-9348-function-texts-of-strict-code.test.ts` and
`tests/issue-8894-prepared-dynamic-import.test.ts`, the rows with this number.

## Review

Two rounds with fresh context. The first found two serious faults, both repaired: a text that only mentions `import("./x.js")`
ran that file, and a script that links itself was read without end. The second found none, and asked for the tests and the
words above.
