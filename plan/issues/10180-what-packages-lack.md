---
id: 10180
title: "A package that mentions something js2 lacks stops the whole program"
status: done
created: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
goal: npm-library-support
related: [9177, 10057, 10158]
---

# #10180 — what only a package lacks is a warning

## Problem

Without `--ir`, js2 refuses a program that names something it does not support (#9177). It counted the files of installed
packages as the program's own code, so React was refused for `MessageChannel` and classnames for `window`, both in
branches that never run outside a browser. The author of the program cannot change that code. Seven of the 134 packages
of the npm corpus were refused for this and print what Node prints with `--ir`: classnames, js-md5, react, diff, moment,
lodash.merge, yargs-parser (`scripts/npm-corpus/command-line.mts --packages all`, 2026-12-27, branch of #10158).

## Implementation Plan

- `src/ir-option/compile.ts`: `programLacks` stays the one list. A lack whose place is in a package's file is a warning,
  each other one an error as before. The code itself already throws when it is reached, as with `--ir`.
- `src/ir-option/program-needs.ts`: a need is listed once for the program itself and once for each package, so a warning
  never hides the error. `areMetInNode` becomes `isMetInNode`, for one need.
- `src/resolve/module-specifiers.ts`: `packageOfFile` replaces the private `isPackageFile` of `cjs-loader-graph.ts`.
- `src/ir-option/options.ts`: the sentence of the warning, beside that of the error. A call that a source rewrite wrote
  for something unsupported is named by what it stands for, not by js2's own `js2-unsupported:` scheme.
- No new list of allowed names, and no second analysis of what is reachable.

## Acceptance criteria

- The seven packages compile without `--ir` and print what Node prints.
- The program's own use of the same global is still an error, also when a package uses it too.
- The warning names the package, the missing thing and its place.
- Programs without packages compile to the same code.

## Result

`tests/issue-10180-what-packages-lack.test.ts`. 2026-12-27, `scripts/npm-corpus/command-line.mts --packages all`, WASI,
`-O0`, without `--ir`: 130 of 134 packages print what they print in Node, 120 before (that run is of the same day, before
main was merged). The seven are among them, and so are minimatch and papaparse,
whose earlier failures no change here explains (minimatch stopped the compiler then; it does not now). The
others:

- is-regex answers `false` for a regular expression.
- argparse and yaml: `import of __cjs_dep… resolves to no binding`, WASI only.
- fflate: `createRequire` at the top of the module.
