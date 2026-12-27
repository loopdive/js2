---
id: 10158
title: "The command js2 compiles a program without the npm packages it imports"
status: done
created: 2026-12-27
completed: 2026-12-27
priority: critical
feasibility: easy
reasoning_effort: low
task_type: bug
area: cli
goal: npm-library-support
related: [2771, 6855, 9679]
---

# #10158 — npm packages are missing in programs of one file

## Problem

```js
import { parse, version } from "acorn";
console.log(version, parse("a+b", { ecmaVersion: 2020 }).body.length);
```

`js2 main.js` answered `js2 does not support the module "acorn" yet`; with `--ir` it wrote a program of 24 KB that throws
`identifier "version" is not in scope` (main 95f5e2ddc, 2026-12-27; a tree of 2026-12-25 does the same). Two causes:

1. The command read the files of a program only if the entry imports a relative file (#2771). Else it compiled the text of
   the entry alone, on every target. `compileProject` in the API always reads them, and the npm corpus gives the compiler
   a resolved graph, so no measurement showed it.
2. `ModuleResolver` honoured a package's `exports` map only for `--target standalone` (#6855), to leave the JS-host lane as
   it was. For `wasi` and `linear` a package that names its files only there was not found, or resolved to its type
   declarations.

## Implementation Plan

- `src/cli.ts`: always `compileProject`. `entryHasRelativeImports` stays as an export for now: two tests use it, and one of
  them (`tests/native-messaging-matrix.test.ts`) runs for more than 20 minutes, too long for the checks of a pull request
  that changes it.
- `src/cli/source-file.ts`: a project names its files from the directory of the entry; messages and the performance report
  turn that into a path, as they did for a single file.
- `src/resolve.ts`: the `exports` map holds on every target; the field that told targets apart goes.
- `scripts/npm-corpus/command-line.mts` (`check:npm-command`): programs of one file that import a package of the corpus and
  print the results of its calls, through `src/cli.ts`, compared with Node. The npm lane of the merge queue runs five.
- `tests/issue-10158-command-reads-packages.test.ts`: the same with two small packages laid out as npm does.

## Acceptance criteria

- The five packages of `check:npm-command` print what they print in Node (0 of 5 without the change).
- A program that imports nothing compiles to the same code as before.
- One way to compile a file from disk, in the command and in the API.

## Result

2026-12-27, `scripts/npm-corpus/command-line.mts --packages all`, WASI, `-O0`: 120 of 134 packages print what they print
in Node. Without the change none can: the command chose from the text of the entry, before any package was looked for
(5 of 5 tried failed). Acorn also runs from `--target wasi -O3` and `--native`, and compiles for `standalone -O3` and
`linear`. The 14 others:

- Eleven are refused before compiling, because a package mentions something js2 lacks, often in code that never runs:
  `classnames` and `js-md5` (`window`), `react` and `moment` or `diff` (`MessageChannel`, a computed `require`),
  `papaparse`, `argparse`, `yaml`, `lodash.merge`, `yargs-parser`, `fflate`. `--ir` skips that check: then seven of them are right
  too, and 127 of 134 in all with `is-regex`, `zod`, `argparse`, `yaml`, `papaparse`, `minimatch` and `fflate` left.
- `is-regex` and `zod` stop when they run (#10097 has the fix for `zod`).
- `minimatch` ends the compiler: `native source object ABI: inconsistent call signatures`.
