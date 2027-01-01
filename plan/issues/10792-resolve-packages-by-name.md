---
id: 10792
title: "require.resolve answers for packages that the program holds"
status: done
assignee: ttraenkler/npm
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: host-interop
language_feature: commonjs
goal: npm-library-support
sprint: current
related: [10257, 10286, 10422]
---

# require.resolve answers for packages that the program holds

A build with webpack 5.109.2, compiled with js2, stops with "Not supported by js2: require.resolve". Its defaults
(`lib/config/defaults.js`) look for the directory of installed packages with `require.resolve("watchpack")`. js2
answered `require.resolve` only for a relative path to a file of the project.

## Implementation Plan

- `pathRead` in `src/cjs-module-loader.ts` hands every literal that is not an absolute path to the resolver of the file.
- `CjsLoaderGraph.emitCommonJs`: a file whose lookup finds nothing in the project is written once more after the
  dependencies have their names (issue 10286), as the files of the dependencies are already. `dependentPaths` answers
  with the name of a file that the program holds.
- What stays refused: a package that the program does not hold, a built-in module, an absolute path, a computed name.
  A lookup never loads its target.
- Acceptance: a lookup gives the same name as `__filename` in the file found, no path of the machine gets into the
  program, and the refusals of issues 10257 and 10286 stay.

## Test Results

2026-12-31: `tests/issue-10286-dependency-filenames.test.ts` compiles a program that looks up a package, a file in it,
the package from within itself, a package of the project that is not loaded, and one outside it that is not loaded. The
tests of issues 8815, 10257, 10286 and 10436 pass (124).
