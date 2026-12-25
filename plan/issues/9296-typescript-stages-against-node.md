---
id: 9296
title: "Compile the TypeScript compiler's stages on the Prepared path and compare them with Node"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: infrastructure
area: testing
goal: ir-full-coverage
sprint: current
related: [1058, 8538, 9223, 9232, 9255, 9260, 9267]
assignee: "ttraenkler/typescript-compile"
---
# #9296 — TypeScript's stages against Node

## Problem

Compiling the TypeScript compiler (#1058) finds general gaps of the Prepared path, but the whole package needs more
memory than a 16 GB machine has, and a single run says little about where an answer goes wrong. Nothing in the
repository runs a part of it on the Prepared path.

## Implementation Plan

`scripts/typescript-compiler/`:

- `program.mts` cuts the installed `lib/typescript.js` at its file banners, up to the last file a stage needs, and adds
  the stage's driver. It also makes the reduced program of `--called-only`.
- `drivers/{scanner,parser,binder,checker}.js` give one text per input: tokens, tree, symbols and flow, or the errors
  and the emitted files.
- `run.mts` compiles a stage, lists the functions that throw, and compares each text with Node's.

`--called-only` puts a throw in the place of each body the inputs never reach in Node (V8's own coverage). It makes the
checker small enough to compile. What it leaves out is not tested.

Acceptance: the four stages run in Node; the reduced program gives the same texts there (checked for the scanner in
`tests/issue-9296-typescript-stages.test.ts`). The compiles are too large for CI and stay a manual run. Code quality:
one module for the program, one for the run, no compile options outside `run.mts`.

## Result

TypeScript 5.9.3, measured 2026-12-25 on main `89fea0ec9` with the open PRs 8905, 8955, 9062, 9086, 9098, 9137 and
9139 merged, on 4 cores with 16 GB. The last row also has PR 9186 (#9290, less memory), PR 9121, #9321 and #9335. Every answer is the same as Node's.

| Stage | Lines | Inputs | Compile | Peak memory | Wasm |
| --- | --- | --- | --- | --- | --- |
| scanner | 12,400 | 5 | 133 s | 6.5 GB | 3.5 MB |
| parser | 38,000 | 5 | 640 s | 11.4 GB | 8.1 MB |
| binder | 47,000 | 5 | 740 s | 12.4 GB | 8.9 MB |
| checker, `--called-only`, programs 0 to 2 | 70,000 of 136,500 | 3 | 760 s | 11.8 GB | 21.5 MB |
| checker, `--called-only`, programs 3 to 6 | 88,000 of 136,500 | 4 | 841 s | 12.4 GB | 26.4 MB |
| checker, whole | 136,500 | 7 | 951 s | 10.6 GB | 38.9 MB |

The checker's inputs are type-checked against TypeScript's own `lib.es2015` files and emitted, for targets from ES5 to
ESNext. They use decorators, private fields, conditional and template literal types, generators, `async`, JSX, CommonJS,
source maps, JavaScript with JSDoc types, and syntax errors. The first run of each takes 3 to 4 times as long as in Node
(0.4 to 1.2 s).

In the whole compiler five functions throw when called: four that `require` a Node module, and `scanAlternative`
(`Number.parseInt`). So `tsc` with real files does not run yet; the inputs read their files from memory.

All seven programs of the whole checker, in one process: 3.5 s in the first round and 2.5 s from the third on. Node takes
0.8 s and 0.3 to 0.5 s.

The last row is a run of this tool. The others were taken with the same programs before it was cleaned up. It also
compiled the scanner with `--called-only` on main `214fdac77` alone (64 s, 4.9 GB, 5 of
5 answers the same).
