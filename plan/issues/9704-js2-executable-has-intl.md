---
id: 9704
title: "The js2 executable has Intl compiled in"
status: done
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
priority: medium
horizon: s
feasibility: medium
task_type: performance
area: tooling
goal: test262-conformance
sprint: current
parent: 8635
related: [9316, 9338, 9390, 9858]
---

# `js2 file.js` compiles Intl again for every program that names it

The executable (#9316) had only `Temporal` compiled in. A program with `Intl` compiled the library's text each time, 13 to
34 seconds. test262.fyi stops a test after 10 seconds, so most tests of `intl402` counted as failed under its limits. CI's
own runs have used one compiled library with both objects since #9390.

## Implementation Plan

- `scripts/build-js2-executable.mjs` makes the library with `wholeRealmLibraries`, the function that CI uses, compiles it
  and puts it into the executable as a file (an asset of Node's single executable applications). As part of the startup
  snapshot, where Temporal was, every start would read it: a trial took 290 ms instead of 215 ms to start.
- `src/compiler/realm-library-supply.ts`: a program that needs more than the compiled library, such as timers or the console
  library, is compiled with texts. That was the whole text the library was made of. A compiled supply now has `sources`
  instead of `text`: only those that the program names join it.
- `src/test262/test262-prepared-entry.ts` (`suppliesOf`) already knows which of the compiler's own libraries a supply takes
  the place of. Those are the sources, with only the parts of Intl that the program reaches, so no caller passes texts.

Acceptance criteria: programs print the same as before; none starts or compiles slower; quality: one function makes the
library for CI and the executable, and one rule says what a program names.

## Result

2026-12-31, main c3ff185da4, 4 cores, Node 25.9, one run each, compile time as `js2 --times` prints it:

| a program with | before | after |
|---|---|---|
| `Intl.NumberFormat`, no output | 13.4 s | 4.3 s |
| `Temporal` and `Intl`, no output | 33.8 s | 4.3 s |
| `(1234.5).toLocaleString("de")`, printed | 25.0 s | 2.2 s |
| `Temporal`, printed as a string | 4.3 s | 4.6 s |
| `Intl` and an object printed (texts) | 21.4 s | 17.3 s |
| `Intl` in a timer (texts) | 23.8 s | 25.4 s |
| `1 + 1` | 0.15 s | 0.14 s |

- `js2 --version` takes 0.18 s instead of 0.21 s (three runs each), because Temporal left the snapshot.
- A program on the library starts later: 0.1 s instead of 0.03 s with Temporal, 0.16 s with Intl.
- The file grew from 238 to 244 MB. Building it took 3.5 minutes, as before.
- All programs printed the same with both executables. Of test262, 120 files pass with the compiled library of CI: tests
  that name Intl, a locale method, timers or Temporal.
- Not done: a program that prints an unknown value with `Intl` needs the console library beside it and is on texts.
