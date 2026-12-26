---
id: 9858
title: "Development builds put programs with Intl or Temporal on a compiled library"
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
related: [8873, 9263, 9366, 9595, 9828]
---

# A program that names `Intl` or `Temporal` compiles js2's own library every time

`Intl` and `Temporal` are libraries of js2 (#8873, #8373), compiled with each program that uses them: 21 to 61 seconds.
The compiled libraries for development builds (#9263, #9828) did not hold them.

## Implementation Plan

- `src/compiler/library-image.ts`: `INTL_IMAGE`, made by `imageWith` like the others: what the web image holds, `Temporal`,
  and `Intl` with all members, languages and methods with a locale. One image instead of two, because a program with `Intl`
  often names a web class too. The text of an image is joined only where one asks for it. The console text gets a block of
  its own like each library: `Intl` declares some of the same names.
- `src/ir-option/on-stored-image.ts`: the image is also for a program that names neither and calls `toTemporalInstant` or
  a method with a locale (`n.toLocaleString("de")`), by the rule of the ordinary build (`methodsWithLocale`).
- The clock: `Temporal` keeps `Date.now` as a value, so `readsClock` looks for the function, not for a call of it.
- Size: the compiled library stored every long text three times more, as the key of its global and of the two functions'
  entries. A key now has the beginning, the length and a digest of a text of more than 80 characters
  (`string-literal-bodies.ts`). Short texts stay as they are: `library-links.ts` finds the names of built-ins by them.
- That a program keeps only what it reaches (#9366) holds only if the library picks no built-in by a name made at run time.
  All computed reads with a composed key in both texts are on the library's own tables, and what they read of prototypes
  they name.
- `scripts/build-compiled-libraries.mts` ships the image.

Acceptance criteria

- Programs with `Intl` and `Temporal` print on the image what Node prints; programs without a library stay byte-identical.
- Quality: `imageWith` makes every image and `imageFor` alone picks one; no second list of what demands `Intl`.

## Result

2026-12-26, on top of pull request 9619 (43fc758532), Node 25.9, 4 cores, the command line from source, `--ir -O0`:

| a program with | before | with the library |
|---|---|---|
| `Intl.NumberFormat` | 29.1 s, 0.13 MB | 10.4 s, 13.1 MB |
| `Intl.DateTimeFormat` | 60.6 s, 2.3 MB | 10.4 s, 13.1 MB |
| `Temporal` | 21.1 s, 0.12 MB | 11.6 s, 13.1 MB |
| `URL` and `Intl.NumberFormat` | 42.1 s, 0.18 MB | 10.4 s, 13.1 MB |

- The library has 21.9 MB, 2.7 MB with Brotli, which the npm package grows by. With the old keys it was 32.0 and 4.0 MB.
- Making it takes about 3 minutes and up to 4 GB.
- A program on it starts in 0.3 s, one that formats dates in 1 s (0.3 s without the library).
- 14 programs over all types of `Intl`, `Temporal`, timers and web classes print what Node 25.9 prints (`Temporal`, which
  that lacks, by hand), but for languages without data (Swedish), as without the library.
- Every development build has all languages, a release build those that the program spells. The warning about a language
  known only at run time stays for that reason (docs/cli.md).
- Four programs without a library were compiled before and after the change of the keys: the same bytes.
