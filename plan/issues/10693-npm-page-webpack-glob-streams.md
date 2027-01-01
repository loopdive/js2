---
id: 10693
title: "npm page: webpack does not parse, glob and readable-stream stop at their start"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bug
area: compiler
goal: npm-library-support
related: [1043, 10244, 10390, 10278]
---

# A define is code, and two packages need Node around them

## Problem

The npm page of 2026-12-31 (06:22 UTC, `benchmarks/results/npm-compat.json`) has these rows:

- **webpack**: "':' expected" in `WebpackOptionsApply.js` and in `WebpackOptions.json` after 19 s. js2 replaces the names
  of `define` in the text before it parses, also inside quotes: `"process.env.NODE_ENV": defValue` became
  `""test"": defValue`.
- **glob** and **readable-stream**: `[object WebAssembly.Exception]`. Read with the module's own tag, these say
  `identifier "s" is not in scope`, a name glob imports from `node:fs`, and `global is not defined`. Both are packages
  for Node, but the report compiles them without Node's globals and modules. postcss, TypeScript and jsdom get those.
- **postcss** and **iconv-lite**: the static driver runs out of its 120 s, the dynamic one, which has more, is measured.

ws (`https`) waits for the Node modules' own work. esbuild starts a native program, which no Wasm program can.

## Implementation Plan

- `src/compiler/define-substitution.ts`: a match counts where a node of the parsed text begins at it. Texts, templates,
  regular expressions and comments begin elsewhere. The parse runs only for a text with a match. The search for the
  innermost node at a place moves from `checker/index.ts` to `shared/syntax-nodes.ts`; both use it.
- `tests/dogfood/popular/operations.mjs`: glob and readable-stream use `privateNodeSpec`, as does find-up, which wrote
  the same out by hand.
- `scripts/lib/npm-compat-limits.mjs`: glob, postcss and iconv-lite get the limits of the large packages.

## Acceptance criteria

- webpack's entry has no syntax errors; glob and readable-stream answer as Node does for their three inputs.
- `tests/issue-10693-define-only-in-code.test.ts` passes, and no other byte changes.

## Result

Own runs on 2026-12-31, on 4 cores with other compiles beside them:

- glob: 4, 8 and 6, as Node; 177 s to compile. readable-stream: 1, 5 and 6, as Node; 261 s.
- webpack's entry parses. The compile then does not end: after 18 minutes it is still in the first round of the object
  flow, which the question for the program's page starts. That is the next obstacle, with an issue of its own to come.
- The 805 programs of the byte comparison keep their bytes. They use no `define`.
