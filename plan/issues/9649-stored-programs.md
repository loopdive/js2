---
id: 9649
title: "js2 --cache: a program that did not change is not compiled again"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
feasibility: easy
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
depends_on: [9643]
related: [9437, 9482]
---

# #9649 `js2 --cache`: a program that did not change is not compiled again

## Problem

Porffor keeps the machine code of its C compiler by content. `js2 file.js` compiles an unchanged file again at every call: 0.4 s for
one line, several seconds for a file of a few hundred lines.

## Implementation Plan

- One store: `answersIn(directory)` in `cli-cache-directory.ts` is the reading and writing that the function store and the library
  store of the command line already have. New there: reading notes the time, and `forget` removes what nobody read for a while.
- `src/run/private-folder.ts`: a folder that only this user can write to, because what is in it is run, and a key that names the
  executable. `warm-compiler.ts` had both of its own and takes them from there.
- `src/run/stored-builds.ts`: `withStoredBuilds(build)` asks `build` only for programs that are not stored. The key is made from the
  options and the texts of all files of the program. It goes around a compile in this process and around `--keep-warm` alike.
- Off by default: a benchmark of compile times must not meet it by accident.

Acceptance: a changed file, option or executable compiles again; a stored program behaves as at its first run; a damaged file and a
folder that others can write to do no harm.

## Next

V8's machine code can be stored the same way (`CompiledWasmModule::Serialize`), but Node offers no way to it without a C++ addon.
Tried on 2026-12-26 with Node 25.9, one run each: a program with `URL`, module to end of run, 124 ms without and 71 ms with the
functions V8 had optimized in the first run; a one-line program 39 and 24 ms.
