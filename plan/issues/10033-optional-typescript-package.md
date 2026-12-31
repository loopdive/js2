---
id: 10033
title: "js2 works without the package `typescript`, which only --check-types needs"
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
feasibility: medium
reasoning_effort: medium
task_type: refactor
area: frontend, packaging
goal: ir-full-coverage
sprint: current
related: [9862, 9863, 9870, 9988, 10009]
---

# #10033 — An optional `typescript` package

## Problem

Since #10009 no compile asks TypeScript's checker, unless the caller wants type errors. The package (23 MB on the disk) was
still a dependency and was loaded at every start, for four reasons:

- `type-checker.ts` imported it statically.
- The declarations of the built-ins (`lib.*.d.ts`) were read from its folder. Four places brought them along where that
  folder is missing: the playground (two loaders), the bundled command line and the `js2` executable.
- `sloppyScriptCertainlyParses`, a proof about the texts of `eval` and `Function`, made a program of the text to ask for
  the checker's errors.
- `packageReach` (#9859) made a program of a package and asked TypeScript's checker for its names, and TypeScript's emitter
  for the JavaScript of TypeScript files.

## Implementation Plan

- `scripts/import-typescript-syntax.mjs` also writes `library.js`: the declarations that js2 uses, without comments.
  `src/checker/library-text.ts` is the one place that hands them out. The four loaders and `preloadLibFiles` go.
- `src/frontend/typescript-package.ts` loads the package at the first use, checks its version and says what to install.
  `compile` awaits it with `checkTypes`, so that a page's bundler can load it on demand too.
- The proof about texts keeps js2's own checks; who runs a text asks `isValidScript` as well, as before.
- `src/reach/link-package.ts` asks js2's own checker (#10009) and takes the types out with `typeErasure` (#9854). A
  CommonJS form of TypeScript (`import a = require("b")`, `export = a`) becomes the one of a module before.
- `package.json`: an optional peer dependency instead of a dependency.
- Quality: `src/checker/index.ts` loses the library's names and files (300 lines); no second list of the library's files.

## Result

- A test compiles TypeScript and JavaScript while an import of the package throws, and checks both error texts.
- `library.js` has the same tokens as the files of the package (150,890 compared) in 0.78 MB instead of 2.4 MB.
- The built npm package, installed without `typescript`, compiles `.ts`, `.js` and Node modules for all targets.
- `packageReach` gives the same lists as before for 62 npm packages.
- The proof about texts was compared with Node on 23,424 test262 files. Together with js2's early errors it accepts no text
  that Node 22 refuses, except those with `using`, which Node 22 does not know. A review found forms that test262 lacks and
  js2's early errors missed, in every compile: a name bound twice where one is in a pattern (`let [a, a] = []`,
  `let { a } = {}; var a;`), and `await` in the value of a class field. They are errors now. TypeScript's checker had refused some valid
  texts, such as a comparison of a Boolean object with `true`.

Different from before:

- `--check-types` needs `typescript` 5.9 installed beside js2, and says so.
- `packageReach` lists a package whose main file is a declaration file, where TypeScript failed ("Output generation failed").
- `preloadLibFiles` is gone from the API: a page needs no declaration files any more.
- `/// <reference lib="…" />` in a source adds nothing: what js2 supports is always declared.
