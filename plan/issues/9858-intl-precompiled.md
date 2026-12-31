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
  its own like each library, because `Intl` declares some of the same names. The whole stays a Module.
- `src/ir-option/on-stored-image.ts`: `imageFor` asks the rule of the ordinary build (`demandedLibraries`) what a program
  needs, and takes the first image that holds it. So `n.toLocaleString("de")` gets the image without naming `Intl`, and
  `{ Intl: 1 }` or a type does not.
- The compile of an image demanded the libraries that its text names once more, so it held and ran each twice.
  `heldLibraries` hands them over without code, by the way a caller's library takes the place of js2's own (#9390).
- The clock: `Temporal` keeps `Date.now` as a value, so `readsClock` looks for the function, not for a call of it.
- Size: the compiled library stored every long text three times more, in the keys of its entries. A text of more than 80
  characters is now named by its beginning, length and digest (`string-literal-bodies.ts`), behind another prefix than a
  whole text. Short texts stay as they are: `library-links.ts` finds the names of built-ins by them.
- That a program keeps only what it reaches (#9366) holds only if the library picks no built-in by a name made at run time.
  All computed reads with a composed key in both texts are on the library's own tables, and what they read of prototypes
  they name.
- `scripts/build-compiled-libraries.mts` ships the image.

Acceptance criteria

- Programs with `Intl` and `Temporal` print on the image what Node prints; programs without a library stay byte-identical.
- Quality: `imageWith` makes every image, `imageFor` alone picks one, and one rule says what a program demands.

## Result

2026-12-26, on top of issue 9294's branch (55fb3a1fa3), 4 cores, the command line from source, `--ir -O0`:

| a program with | before | with the library |
|---|---|---|
| `Intl.NumberFormat` | 29.1 s, 0.13 MB | 12.2 s, 11.5 MB |
| `Intl.DateTimeFormat` | 60.6 s, 2.3 MB | 11.3 s, 11.5 MB |
| `Temporal` | 21.1 s, 0.12 MB | 12.0 s, 11.5 MB |
| `URL` and `Intl.NumberFormat` | 42.1 s, 0.18 MB | 10.3 s, 11.5 MB |

- The library has 18.4 MB, 2.46 MB with Brotli, which the npm package grows by. It was 32.0 and 4.0 MB with whole texts in
  the keys and every library twice.
- Making it takes about 2.5 minutes and up to 4 GB.
- A program on it starts in 0.2 s, one that formats dates in 0.9 s (0.3 s without the library).
- 18 programs over all types of `Intl`, `Temporal`, timers and web classes print what Node prints (`Temporal`, which that
  Node lacks, checked by hand), but for a language without data (Swedish), as without the library.
- Such a development build has all languages, a release build those that the program spells. The warning about a language
  known only at run time stays for that reason (docs/cli.md).
- Four programs without a library were compiled before and after the change of the keys: the same bytes.
- Not done: a program that imports modules of Node and uses `Intl` too is on no library.

2026-12-27, merged with #9862 (PR 9661): `--library-link dynamic` works with this library too; one program of the test is linked so.
