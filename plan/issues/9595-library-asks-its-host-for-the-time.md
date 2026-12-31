---
id: 9595
title: "A program on a compiled library can ask its host for the time"
status: done
loc-budget-allow:
  # 2026-12-26: three lines hand the library and its emitter on; the code is in program-library.ts.
  - src/compiler.ts
completed: 2026-12-26
created: 2026-12-25
updated: 2026-12-26
priority: high
horizon: s
feasibility: medium
task_type: bug
area: ir
goal: ir-full-coverage
sprint: current
parent: 8635
related: [8635, 9257, 9263, 9294, 9366, 9482]
---

# A program on a compiled library has no clock

A development build with a library store (`--ir -O0 --cache-dir`, #9263) puts a program that prints objects on the compiled
console library. A library cannot import anything, because an import would move every function index of it. On 2026-12-25
`console.log([new Date().getFullYear()])` printed `[ 1970 ]` there, and a wait was over at once. Since #9482 a program whose text
has the word `Date` or `Atomics` gets no library, so its answers are right and its build is slow. Node's modules (#9294) read the
time themselves, so that way out is closed to them.

## Implementation Plan

- The library's first three functions stand for the hosts it may ask: `__date_now`, `__monotonic_now` and `__wake_after`
  (`withHostSlots` in `src/runtime/platform/embedder/host-services.ts`). A program that needs the first `n` of them imports those
  in their place, and the others stay functions that answer NaN, so no index moves (`onHostSlots`, and `imported` in
  `src/emit/append-module.ts`).
- The library's record says how many of the slots its functions call (`slots`, format 4). Which of them a program needs
  (`neededSlots` in `src/compiler/library-image.ts`) is told by the globals it may obtain (`obtainableGlobals` in
  `src/compiler/run-time-names.ts`): none, the clock for `Date`, all for `Atomics`. A program that takes properties of the global
  object by a value, or runs code from a text, imports all three.
- Tried and left: the links of #9366 as the source of that. The realm brings `Date` with every `constructor`, and a construction
  through a value holds a copy of its algorithm, so programs that never read the time imported the clock.
- Library and program both leave a wait to the host (`yieldsToHost`), so that the agent's record has the same form in both. A
  library that was compiled for other programs is refused, and the store counts it as missing. A build with `hideTime` gets no
  library now, also where it reads no time: its clock would need slots of another kind.
- Reused: the services, the import of host functions and the start that reads the clock are those of a program without a
  library; `askedOf`, `serve` and `importHosts` are split out of `withHostServices`.
- Quality: no second description of a host service.

## Result

`npx tsx src/cli.ts --ir -O0 --cache-dir` of `console.log([new Date().getFullYear() > 2025, { a: 1 }])` on 2026-12-26 at main
`421c1e7466d`, 4-core cloud container, the second run of two: 16.0 s before, 7.6 s now (the first, which compiles the library,
46 s). The module has 1.6 MB instead of 0.5 MB. The 805 proving programs, none of which is on a library, keep their bytes.

Tests: `tests/issue-9263-compiled-console.test.ts` (dates, a wait, a WASI command) and `tests/issue-8635-append-module.test.ts`.
