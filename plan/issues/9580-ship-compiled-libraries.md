---
id: 9580
title: "The compiled console library ships with js2, so that no build has to make it"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: s
feasibility: easy
task_type: performance
area: tooling
goal: ir-full-coverage
sprint: current
parent: 8635
related: [8635, 9263, 9294, 9366]
---

# The first development build compiles the console library

With `--ir -O0 --cache-dir <dir>` a program that prints objects goes on a compiled library (#9263). The first such build
makes the library: 40 s for a program of two lines, once per cache directory and js2 version. Every
continuous-integration run with an empty cache pays it again. Node's library (#9294) takes 7 minutes and 9 GB.

A library depends on its text and on the compiler only, so the compiler's package can hold it. Compressed with Brotli the
console library has 0.45 MB of 5.1 and unpacks in 11 ms; the package has 22 MB (0.71.0).

## Implementation Plan

- `src/cli-library-store.ts`: the command line's library store reads `dist/libraries/<hash of the text>.wasm.br` first, then
  the cache directory as before. `src/ir-option/compiled-library-store.ts` stays as it is.
- `scripts/build-compiled-libraries.mts` writes these files after the build of `dist`, which empties the directory, so a
  library and the compiler beside it are always from the same source. `prepublishOnly` runs it. An ordinary
  `pnpm run build` does not: without the files the command line makes the library as before.
- The script runs with `--max-semi-space-size=128`. A library build makes many short-lived objects; for Node's `path` and
  `util` together (24,700 lines) that takes 232 to 164 s and 5.8 to 4.1 GB. Node ignores the flag once it runs, so the
  compiler cannot set it for itself.

Acceptance criteria

- With the built package, the first build with an empty cache directory takes as long as every later one.
- Quality: one store with one place that knows the file name, used by the script and the command line.

## Result

2026-12-25, main 4ecd46473, Node 22, 4 cores, the built `dist/cli.js`, a program that prints a class instance and a Map:

| | first build | later builds | package |
|---|---|---|---|
| before | 40.6 s | 6.5 s | 7.1 MB packed |
| after | 7.2 s | 6.1 s | 7.6 MB packed |

The program has the same size, 1,817,943 bytes. `build:compiled-libraries` takes 43 s.

`tests/issue-9580-shipped-libraries.test.ts`.
