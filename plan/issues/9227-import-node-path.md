---
id: 9227
title: "import … from \"node:path\" in an ordinary compile on the IR path"
status: done
assignee: ttraenkler/claude-node-path
created: 2026-12-25
updated: 2026-12-28
completed: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: node-builtins
goal: node-compatibility
sprint: current
parent: 9038
depends_on: [9098, 9206]
related: [8802, 8635, 9188, 9177]
---

# #9227 — `import path from "node:path"`

## Problem

Node's own library runs on the IR path, but only the scripts that measure Node's tests could join it to a program. An
ordinary `compile(source, { ir: true })` with `import path from "node:path"` was refused, so the switch of the default to
the IR path has to send such programs to the direct path.

`path` with all it loads is 7,000 lines and took 181 s to compile (2026-12-25, 41d010ca37 plus the branches of #9038).

## Implementation Plan

- **Structure.** The code that turns Node's files into program text moves from `scripts/node-lib/` to
  `src/node-library/`, because the compiler needs it now. The scripts keep the part that reads a checkout of Node
  (`lib-source.mts`) and the checks a build makes (`program.mts`). One class, `LibraryFiles`, has two sources: the
  checkout and the generated file.
- **Cut** (`outline.ts`, `cut-files.ts`). A top-level declaration of a file runs only for the names it declares, a
  statement that only fills in one of them goes with it (`X.prototype.y = …`), an error's text with its code, an export
  with a module that takes it. Names are compared without scopes and a module used as a value keeps all exports, so a
  mistake keeps too much, not too little.
- **Generated file** (`scripts/build-node-library.mts`): those texts for the modules of `shipped-modules.ts`, from the
  pinned commit of Node. The compiler loads it only for a program that imports one of them.
- **Import** (`module-files.ts`): before the analysis, a small file joins the program for each module; it exports the
  members the program names, with types, and the import resolves to it. All such files share one library. An import of
  types alone does not load the library.
- **One compile, not two.** A program that prints was compiled again with the console library (#7172) once the first
  compile found that it may print an object. With Node's library in the program, that is decided from the types before.

Acceptance: every kind of import of `path`, `path/posix` and `path/win32` prints what Node prints; Node's own tests give
the same results with and without the cut; no output changes for a program that imports none of them; no second copy of
any of the moved code.

## Result

| Lines of code | before | after the cut |
|---|---:|---:|
| `path` | 4,456 | 2,034 |
| `os` | 3,447 | 1,079 |
| `async_hooks` | 3,936 | 1,551 |
| `util` | 12,131 | 9,540 |
| `url` | 14,618 | 10,800 |
| `stream` | 21,239 | 18,370 |

- 241 of Node's own test files run in Node on the texts with and without the cut: the same result for each (exit code and
  first error). The cut was made safer after that run; what it keeps is a superset, and the same text for `path`.
- The generated file for `path` has 130 kB. A program compiles in 60 to 75 s (Node 22, 4 cores), 0.9 MB for one member, and
  is a compiled library's work to make quick (#8635, #9188).
- Printing: 136 s before and 64 s after for `console.log(path.join(…), path.sep)`.

### Glob matching (2026-12-28)

The pinned checkout now includes Node's bundled `deps/minimatch/index.js`.
A program that names `matchesGlob` can load Node's `internal/fs/glob` and
its matcher. A program that only uses `path.join` keeps neither. The
unit test checks both the dependency choice and the shipped matcher.

## Limits

- `import("node:path")` stays unresolved.
- `require("path")` in a file of the program: the IR path has no CommonJS loader (#8573).
- `path.ParsedPath` as a qualified type name; `import type { ParsedPath }` works.
- `process.cwd()` is `/`.
- In a set of files without a package graph, a file `path.ts` at the top answers `import "path"`, as before; one in a
  directory no longer does, as in Node.
- Other modules follow one by one: each is a name in `shipped-modules.ts` and a run of the generator.

Test: `tests/issue-9227-node-path-import.test.ts`.
