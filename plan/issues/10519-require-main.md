---
id: 10519
title: "Answer `require.main` in the main file of a program"
status: done
completed: 2026-12-29
created: 2026-12-29
priority: high
feasibility: easy
goal: node-compatibility
related: [8815, 10280, 10436, 10439]
---

## Problem

`if (require.main === module) main();` in the file that js2 compiles stopped with "ReferenceError: require is not
defined": nothing linked `require.main` in an entry (measured at 4336d63c7, 2026-12-29). Behind an early `return` it stopped with "Not
supported by js2". In the trial of 24 of Node's own tests of 2026-12-29 (b600a52af5) five stopped there, because Node's
`common.skip` reads `require.main?.filename`.

## Implementation Plan

- `mainEdits` in `src/cjs-module-loader.ts` is the one answer for every CommonJS file, the entry included, and takes the
  place of the arm in `linkSource`. A comparison with the file's `module` becomes `true` or `false`, a read of `filename` the
  guest filename (#10436), any other read an object with that name. Other members and writes keep the abort.
- `CjsLoaderGraph.mainModule` says what the main module is. A WASI command runs its CommonJS entry. In any other program
  the entry's exports are for its host, which loads it as a library, so `require.main` is undefined there and a
  package's `if (require.main === module)` stays quiet.
- Files that a CommonJS entry loads now see that entry's filename. Before, `require.main` was undefined there.
- An entry gets its answers before `rewriteCjsRequire`, which exports no names of a file that uses `module` as a value, as
  the comparison does. So a package with that line keeps its named exports.
- Code quality: `isEqualityTest` replaces the private copy in `src/reach/direct-uses.ts`; `CommonJsLinks.main` replaces the
  flag `entryIsEsModule`.

## Not included

`typeof require` in an entry still answers "undefined" (#10307), and `require.main` in a TypeScript entry is unchanged.

## Verification

`tests/issue-10519-require-main.test.ts` compares with Node on WasmGC and linear memory.

`parallel/test-http2-server-setLocalWindowSize.js` of Node v24.24.0, bundled, ends with exit code 0 as a command (2026-12-29,
source build). It prints "1..0 # Skipped: missing crypto": it gets past `require.main`, and shows nothing about http2.
