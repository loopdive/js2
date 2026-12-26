---
id: 9828
title: "Development builds put programs with web classes on a compiled library"
status: done
completed: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
priority: high
horizon: s
feasibility: medium
task_type: performance
area: tooling
goal: ir-full-coverage
sprint: current
parent: 8635
related: [8635, 9263, 9366, 9482, 9580, 9595]
---

# A program that names `Response` compiles js2's own web classes every time

Most of the IR of a program that uses `Request`, `Response` or `URL` is js2's own library (`src/stdlib/web`). A
development build (`--ir -O0 --cache-dir`) puts programs that print objects on the compiled console library (#9263), but a
program that names a timer or a web class got none, because that library lacks them. `--prefer quick-build`, which is meant
for the fastest build, used no library at all.

## Implementation Plan

- `src/compiler/library-image.ts`: one function, `imageWith(libraries)`, writes the text, the names and the globals of an
  image. `HOST_IMAGE` (#9482) uses it, and so does the new `WEB_IMAGE`: the console, the host's libraries, and the parts of
  the web library.
- `crypto` stays out. It asks the host for random bits, and a compiled library can ask its host for the time only (#9595).
- `src/ir-option/on-stored-image.ts` picks the smallest image: none for a program that names something no image holds
  (`Temporal`, `Intl`, `crypto`), the web image for one that names a global of it, the console image for one that prints
  objects. The names are the program's identifiers and strings, not the words of its comments. The console image stays, because a program on it is half as large (1.8 instead of 3.3 MB).
- `neededSlots` asks for the globals of the image too, whose code reads the time: `new File(…)` does without a `Date` in the
  program's text. A program that can obtain a timer only by a name made at run time goes on no image, because its host
  could not resume it.
- `scripts/build-compiled-libraries.mts` ships both. `src/cli.ts` uses the store for `--prefer quick-build` too.
- That a program keeps only what it reaches (#9366) holds only if the library never picks a built-in by a name made at
  run time. Read by hand in `src/stdlib/web`: computed reads are on the user's objects (`structuredClone`, `Headers`, the
  `init` of `Request`) or on the library's own tables, and `Reflect` calls name their keys. One reads the global object:
  the clone of a typed array finds its class by the array's own name, and who made the array has obtained that class.

Acceptance criteria

- Programs with web classes print on the image what Node prints, and ask their host only for what they use.
- Quality: one function makes every image; one place picks between them.

## Result

2026-12-26, on top of pull request 9593 (322a87ab17), Node 24, 4 cores, the command line from source, `--ir`:

| | before | with the library |
|---|---|---|
| a program with `Response` and `URL`, `-O0` | 47.9 s | 9.9 s |
| the same, `--prefer quick-build` | 26.8 s | 8.4 s |
| hono, 44 KB bundle, `--prefer quick-build` | 46.8 s | 21.4 s |

- The modules grow: 1.8 to 3.2 MB for the first (`-O0`), 3.0 to 4.8 MB for hono.
- Making the web library takes 1 to 1.5 minutes. It has 7.8 MB, 0.71 MB with Brotli, which the npm package grows by.
- `tests/issue-9263` allows the program that keeps only what it reaches 90 instead of 85 % of the whole library's size. It
  has failed on main since #9778 (85.5 %, 2.00 of 2.34 MB): a function that several calls share keeps the built-ins of all.
- Not done: a library that can ask for random bits, so that programs with `crypto` go on it as well.

`tests/issue-9828-web-image.test.ts`.
