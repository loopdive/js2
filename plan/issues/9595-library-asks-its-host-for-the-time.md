---
id: 9595
title: "A program on a compiled library can ask its host for the time"
status: in-progress
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: s
feasibility: medium
task_type: bug
area: ir
goal: ir-full-coverage
sprint: current
parent: 8635
related: [8635, 9257, 9263, 9294, 9366]
---

# Time stands still on a compiled library

A development build with a library store (`--ir -O0 --cache-dir`, #9263) puts a program that prints objects on the compiled console
library. A library cannot import anything, because an import would move every function index of it. Measured on 2026-12-25 at
`42e7ee0bfdb`:

- `console.log([new Date().getFullYear()])` prints `[ 1970 ]`, and `Date.now()` stands still;
- a wait (`Atomics.waitAsync`) is over at once, because no host is asked to wake the program;
- a WASI command does not start, because the library knows nothing of the memory it shares with its host.

## Implementation Plan

- The library's first three functions stand for the hosts it may ask: `__date_now`, `__monotonic_now` and `__wake_after`
  (`withHostSlots` in `src/runtime/platform/embedder/host-services.ts`). A program that needs the first `n` of them imports those in
  their place, and the others stay functions that answer 0, so no index moves (`onHostSlots`, and `imported` in
  `src/emit/append-module.ts`).
- The library's record names the functions that ask and how many slots each needs (`asks`, format 3). The links of #9366 tell
  which of them a program reaches. The console library never reads the time of its own accord (`keepsNoTime`), so there only
  what the program's own code reaches counts: a program without dates needs no import.
- Library and program both leave a wait to the host (`yieldsToHost`), so that the agent's record has the same form in both.
- A WASI command is compiled as ever, without a library.
- Reused: the services, the import of host functions and the start that reads the clock are those of a program without a
  library; `serve` and `importHosts` are split out of `withHostServices`.
- Quality: no second description of a host service, and no test for words of the source text.

## State when this was paused (2026-12-25)

New pull requests are paused, so this is a branch without one. All of the above is written and works in the trial programs. Open:

1. A program with a promise, a class it constructs through a value, or a read of `constructor` also imports `__date_now`,
   although it never reads the time: `%Date%` counts as reached by the text `constructor`, and `__construct*` holds a copy of its
   algorithm. An embedder that passes no `dateNow` then gets an error from `buildCompiledImports`, which the same program without a
   library does not give. This has to be solved first. Tried: `%Date%` brought by the text `Date` instead of `constructor`, and
   `__construct*` not counted. That is not enough, because the console library itself holds the text `Date`
   (`src/stdlib/console/ordinary/kinds.ts`), so then every program imports the clock.
2. A review with fresh context, and the comparison of programs without a library with main (their bytes must not change).
3. #9294 builds on this: the check for programs that ask for the time goes away there.

Tests: `tests/issue-9263-compiled-console.test.ts` (dates, a wait, a WASI command) and `tests/issue-8635-append-module.test.ts`.
