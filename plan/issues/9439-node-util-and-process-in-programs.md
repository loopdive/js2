---
id: 9439
title: "`util` and `process` of Node in a program and in its CommonJS packages"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: stdlib
language_feature: node-builtins
goal: npm-library-support
parent: 9038
depends_on: [9227, 9405]
related: [8815, 8802, 9155, 9319]
---

# #9439: `util` and `process` in programs and packages

## Problem

A program could import `path` (#9227) and nothing else of Node. Five of the packages of `scripts/npm-corpus` stop at
`require("util")` or at the global `process`: braces, fill-range, micromatch, parse-json, qs.

`util` added to `shipped-modules.ts` alone works, but every program that names it holds 15,400 lines of Node's library:
`inspect` of three values took 171 s to compile (2026-12-25, 4 cores).

## Implementation Plan

- **What a program takes** (`outline.ts`, `moduleUsesOf`): the outline that already says what a file of `lib/` takes of a
  module reads the program's files too, with `import`, `export … from` and a linked `require`. The library is cut to
  these members instead of to whole modules.
- **What js2's part takes** (`cut-files.ts`): a binding comes with the first file that asks for it; before, what all 40
  bindings ask for was kept. A member of `process` brings what it alone asks for: `process.js` is an object whose
  members the outline sees one by one.
- **Stand-ins** ship beside Node's own file, so that a program without `URL` does not hold Node's `internal/url`.
- **`require`** (`cjs-loader-graph.ts`): a specifier of a shipped module stays in the graph as an import, which
  `withNodeModules` answers. A CommonJS file that reads the global `process` imports `node:process`.
- **Which name is a module** (`module-names.ts`) and **what an import takes** (`module-statements.ts`) are modules of their
  own, used for Node's files and the program's.
- `scripts/npm-corpus` and the npm benchmark make their program with one function (`scripts/lib/resolved-program.mjs`).
- Removed: `bindingsOf` with its pattern over texts, `isExportsValue`, a second copy of the import scan.

Acceptance: `util` prints what Node prints; the packages above give Node's results but for what stops them elsewhere; no
call of the corpus is lost; a program without these modules is unchanged. Quality: one reader of module uses for Node's
files and the program's; no list of what a binding or a member needs.

## Result

| program | lines of Node's library | compile |
| --- | ---: | ---: |
| `util.inspect`, before | 15,400 | 171 s |
| `util.inspect` | 10,100 | 89 s |
| `util.types` | 245 | 25 s |
| `process.argv`, `process.platform` | 0 | |

Measured 2026-12-25 on 4 cores. In the npm corpus braces, fill-range, micromatch and parse-json now give Node's results.
Of its 134 packages 111 give Node's results in every call, 228 of 264 calls; no call that matched in the published run
of 2026-12-24 (81 packages, main 251ba16bf3) is lost. The other gains come from main.

Each of the 181 members of the shipped modules, alone in its cut library, answers 22 argument lists as in the whole
library, in Node.

A review with fresh context found ten ways to write a program whose members were cut away, each now a test: a module
passed on by an exported variable or function, one name for two modules, `default` of a namespace, a pattern whose value
is used. Scopes are not told apart, so such a name takes the module whole. A namespace that is passed on reads
`undefined` for a member whose module the program lacks, because it names it nowhere.

Not there: a global `process` in an ES module or in the program's own files (`import process from "node:process"`
works); `qs` waits for `Object.prototype.__proto__` (#9155).
