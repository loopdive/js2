---
id: 9918
title: "Example: load TypeScript and JavaScript files by URL, compiled as one program on the first request"
status: done
sprint: current
created: 2026-12-27
completed: 2026-12-27
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: feature
area: examples
goal: platform
related: [9067, 9190, 9262]
---

# #9918 — A server for programs of plain source files

## Problem

js2 compiles a program of many files as a whole, without imports, with frozen built-ins and guarded keys. That is enough
to ship packages as plain source files, but nothing shows how: no part follows imports by URL, checks what it gets, or
compiles on demand.

## Implementation Plan

Everything lives in `examples/module-server/`. The compiler does not change.

- `program.ts` follows the imports with `es-module-lexer`, checks each file outside the app's folder against
  `modules.json` and names the program by its sources and its compiler. It needs no compiler, so the Worker runs it.
- `compile.ts` is the only call of the compiler. The compile server and the command for GitHub runners share it.
- `handler.ts` answers requests and knows nothing of Cloudflare. `worker.ts` connects it to R2 and a Container.
- `server.ts` compiles in a thread and is asked for the result again and again, so that a build may take many minutes.
- `host.ts` starts the module through `splitValueBridge`, the bridge that `wrapExports` uses.

Measured first (2026-12-27, main d07391e1f, Node 22): the compiler needs about 110 MB for a program of five small files,
with its library texts cut down and without the optimizer. A Worker has 128 MB, so the compiler runs in a Container.

Acceptance:

- Correctness: a changed package, a package without a hash, a source from elsewhere and `import()` are refused; the
  served module gives the results of the sources. Tests: `tests/issue-9918-module-server.test.ts`.
- Quality: the parts that decide what is safe run without Cloudflare and are tested without it.
