---
id: 10768
title: "Node's console, stream/web, test/reporters and the modules with older names"
status: done
completed: 2026-12-31
assignee: ttraenkler/node-thread
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: s
feasibility: medium
task_type: feature
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [7709, 10762]
# 2026-12-31: the generated inventory holds Node's console and four reporters more.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# Node's console, stream/web, test/reporters and the modules with older names

js2's `console` has `log`, `info`, `debug`, `warn`, `error` and `assert`. A command that calls `console.table`, `group`,
`time`, `count`, `dir` or `trace` is compiled and ends at that call with `unreachable`. `import … from "node:console"`
is refused. So are 18 more modules of Node 24.24.0 whose files js2 can compile as they are: `stream/web`,
`test/reporters`, `_stream_*`, `_http_*` and `_tls_*` (measured 2026-12-31 with `missingParts` and `provides` over
`builtinModules`). Of the others, `inspector`, `repl`, `sqlite`, `sea`, `wasi` and `trace_events` need parts that js2
does not have.

## Implementation Plan

- `src/node-library/shipped-modules.ts`: the modules; the older names are made from the module and the part.
- `src/node-library/library-file.ts`: `console` writes to `process.stdout` and `process.stderr` where the program has
  them, else through js2's console, which prints one text as it is. Beside it, `internal/console/global` is Node's own.
- `src/node-library/module-files.ts`: the global `console` is one of the globals that a module of Node is, in a program
  where any file names a member that js2's lacks or imports the module (`node-console.ts`). All files then have the same,
  because `console.group` indents what every file prints.
- `src/node-library/library-text.ts`: what `console.table`, `time`, `clear` and the reporters load at their first use. Node's
  own tests show the same gap in `Readable.toWeb`, `fromWeb` and `CompressionStream`.
- `scripts/node-lib/runtime/process.js`: `process.versions.modules` and `v8`, by which webpack tells the age of Node.

Acceptance: the program of `tests/issue-10768-node-console.test.ts` prints the same as in Node; a program that names
nothing else of `console` is compiled as before; Node's own tests of these modules run in the simulation.

## Result

- `console.table`, `group`, `time`, `count`, `dir`, `trace` and `clear` work in a command, and 18 more modules load.
  The compiled program of `tests/issue-10768-node-console.test.ts` prints the same as Node 24.22.3.
- `console.profile`, `profileEnd` and `timeStamp` are `undefined` instead of the end of the program: webpack asks for them.
- `Readable.toWeb`, `fromWeb`, `CompressionStream` and `DecompressionStream` load what they need.
- A program that only logs has js2's own console as before.

## Limits

- A program that hands its `console` on as a value gets Node's where any file calls a member such as `x.group()` or
  `x.table()`. For `x.trace()`, `x.dir()` and `x.count()`, which loggers and collections have too, and for a computed name
  alone it keeps js2's own, as does one that puts an object of its own in place of `console`.
- A reporter that a program takes by a computed name is not in it, nor is `junit`, which asks for the name of the host.
- js2's own global `ReadableStream` and that of `stream/web` are two classes.
