---
id: 9482
title: "Quick builds put a program on one image of libraries that are compiled once"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: medium
task_type: performance
area: ir, backend
goal: test262-conformance
sprint: current
parent: 8635
related: [9263, 9316, 9354, 9477, 8374]
---

# One image of compiled libraries for quick builds

## Problem

js2 compiles the built-ins of a program with it, again for each program. Most of that is small (60 to 70 ms in a warm
process). The libraries written in JavaScript are not: a quick build of `console.log({ a: 1, b: [1, 2] })` took
3.9 s in the `js2` executable, one of `console.log(2)` 0.8 s. Issue [9263](9263-compiled-console-library-for-development-builds.md)
puts such a program on a compiled console library, but only with `-O0 --cache-dir`, and not beside a second library
(timers). Being on a library was slow too: the program fills the whole runtime again to compare it.

## Implementation Plan

- `src/compiler/library-image.ts`: `HOST_IMAGE` is the console library and those of every host (timers, microtasks,
  `performance`, `TextEncoder`, `TextDecoder`) as one Module. `imageOf` answers the image that holds all a program needs.
- `test262-prepared-entry.ts` takes `libraryImages` and decides from the demand it computes anyway. A program that does
  not fit is compiled from the texts, with a warning.
- The `js2` executable has the image in its startup snapshot and uses it with `--prefer quick-build`. The command line's
  development builds take the console library from their cache by the same way (`on-stored-image.ts`). They connect a
  program to its host, which a finished library has no part in: a program that may need the clock gets no library. Before,
  such a program that printed an object saw the year 1970, and one for WASI had no `_start`.
- A Script that declares one of the image's globals as a function goes on no image.
- Being on a library, and any build that shares the code:
  - bodies are compared by a digest of the data, not of a text of it (`dataDigest`; library format 3);
  - a type the library holds is not checked again against all types;
  - the closure recipe is derived once, not three times: a frozen plan that was issued here is what it declares;
  - the operand record of the built-in kernel is built once per realm, not once per body;
  - the check of all resources looks a type up by its index instead of walking the list.

**Why only quick builds.** A program on a library may run code the compiler has not seen, so it loses proofs. In a
default build nine compute programs that also print an object ran up to 3.6 times slower on the image.

## Result (2026-12-25, 4-core cloud container, Node 25.9)

`js2 --prefer quick-build`, compile time in a fresh process, median of three:

| Program | before | after |
| --- | ---: | ---: |
| `console.log({ a: 1, b: [1, 2] })` | 3,449 ms | 1,369 ms |
| `setTimeout` that prints a text | 1,452 ms | 1,361 ms |
| `console.log(2)` | 340 ms | 344 ms |
| 20 lines without objects printed | 1,013 ms | 1,000 ms |

In a warm process the first takes 0.9 s instead of 2.7 s. The module has 2.4 MB instead of 0.5 MB and starts 30 ms later
where it needs only timers. The executable has 252 MB instead of 243 MB and takes longer to build (3.5 minutes in all).

30 programs with objects, timers, encoders, changed built-ins and dynamic code print the same with and without the image.
398 other programs (161 proving programs, 237 test262 files) have the same bytes as before.

**Temporal (2026-12-26).** On main `4e2d6133c` the executable could not be built: `append` of the Temporal library got its
type from the calls that can run, and `splitList`, which only the Intl library uses, passes a text. The joined library
now leaves out the functions that nothing in it names (two of them), and `tests/issue-9482-temporal-library.test.ts`
compiles it.

## Left

The program still fills the runtime again to compare it, now about 0.45 of 0.9 s (issue 8374, step 5). Most bodies cannot
depend on the program; the few that do stand in the way of leaving the comparison out.
