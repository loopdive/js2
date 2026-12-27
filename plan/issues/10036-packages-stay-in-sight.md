---
id: 10036
title: "Three places where the analysis lost sight of a package's objects"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [9165, 9943, 9999, 10022]
---

# #10036 — Imports that fail, `process`, and what the language passes

## Problem

The object flow drops functions that nothing runs only while it sees who gets an object. Once a package hands its objects
to something unknown, all its functions count as used. Measured on 2026-12-27 on #10022: semver keeps 116 of 173
functions, lru-cache all 111. The causes in lru-cache:

- `import("node:diagnostics_channel")`: an `import()` anywhere kept the analysis from running at all, and what it gave
  counted as unknown. The program holds no such module, so the promise is always rejected.
- That import makes the checker load the types of Node, which declare `process`. So `typeof process` no longer decided
  anything, though a compiled program has no `process`.

In yaml, `toJSON(_, ctx)` got an unknown `ctx`: every method that the language calls by itself got unknown arguments.

## Implementation Plan

- `object-flow/program-modules.ts`: `loadsNothing(call)` for an `import()` with a literal specifier that names no module of
  the program, by the function that the lowering finds them with (`namedModules`). Only other imports refuse the analysis.
- `object-flow/evaluation.ts`: such a call gives a promise that is never fulfilled.
- `object-flow/names.ts`: `isMissing`: a name that only a host has (`isUnheldGlobalName`) and that no library of the
  program supplies is missing, whatever types are loaded.
- `object-flow/outside.ts`: `PASSED`, what the language passes to a method by its name. One map of functions to names
  replaces two sets.
- Quality: no new module, no second list of host names, no second way to find the module of a specifier.

## Result (2026-12-27, `-O3`)

| Bundle | Before | After |
| --- | --- | --- |
| lru-cache | 739 KB | 582 KB |
| yaml | 2,873 KB | 2,873 KB |

yaml, lodash-es and hono have more causes: values read under computed names off built-in prototypes, `Function("return
this")()[name]`, and classes from js2's own library (`Request`), whose code the analysis does not see.

The analysis now also runs for programs with such an import, which costs them build time: with `target: "wasi"` and
`ir: true`, a small program that imports a `node:` module this way brings Node's library and took 200 instead of 121 s
to build and run (one run each on a busy machine). A program without the import paid for the analysis before, too.

Acceptance:

1. `tests/issue-10036-packages-in-sight.test.ts`: 4 programs that leave a function out, 5 that need it. Both backends.
2. Over test262, in Node: no function that counts as never run runs.
