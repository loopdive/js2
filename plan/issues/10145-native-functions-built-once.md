---
id: 10145
title: "The full test262 run builds a library's native functions once"
status: done
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: medium
task_type: performance
area: backend, testing
goal: test262-conformance
sprint: current
parent: 8538
related: [9357, 9668, 9840, 9904]
---

# clang builds what the tests on a library share once

Project-lead request of 2026-12-27: the full test262 run on all three targets should take less time, and what is the same
for each target should run once.

## Measurement before (2026-12-27, main c6ae3daf1, container with 4 cores, 3 workers, clang 18)

CPU profiles of the workers, share of the time by step:

| | 120 ordinary files | 36 files of Temporal and Intl |
| --- | ---: | ---: |
| Seconds per file | 6.2 | 35.8 |
| Up to the shared program | 47 % | 22 % |
| Finishing WasmGC, with its last optimizer steps | 21 % | 4 % |
| Lowering to linear memory | 4 % | 12 % |
| Native: translation to LLVM and clang | 18 % | 51 % |

The 7,970 files of Temporal and Intl take about half of the run. Each of their programs has all 7,800 functions of the
library, 105 MB of LLVM text, and clang took about 15 s for them. Between two such programs 94 % of the functions are the
same but for the numbers of other functions and globals.

## Implementation Plan

- **`src/native/stable-names.ts`** (new): a function is named after its name in the module, and a global after the first
  function that uses it. The numbers of a module shift with the program, these names do not.
- **`src/native/llvm-definitions.ts`** (new): how a function or variable is defined or only declared, in one place.
  `module-to-llvm.ts` answers with the parts instead of one text.
- **`src/native/shared-functions.ts`** (new): the first large program's functions become an object on disk, all weak. A
  later program is linked with it and defines only the functions whose LLVM text differs, which then replace the weak
  ones. Equal text means equal code, so there is nothing to invalidate. If more than half differs, a new object is made.
- **`src/native/observed-program.ts`** uses it for test262 programs with more than 20 MB of text. `js2 --native` does not.
- **`src/test262/same-bytes.ts`** (new) replaces two loops that compared modules byte by byte, 0.7 s for a test on the
  library.

Acceptance: the same verdict for each file and target; programs of `js2 --native` as before; one place that knows how
definitions are written.

## Result

The same files, container and number of workers:

| | before | after |
| --- | ---: | ---: |
| 36 files of Temporal and Intl, native programs | 683 s | 299 and 322 s |
| the same, whole run | 441 s | 285 and 300 s |
| 120 ordinary files, whole run | 269 s with the profiler | 209 s without |

All 468 rows pass before and after. The ordinary files gain nothing from this change beyond the byte comparison.

## Limits

- Each machine of the run builds the object once, or once per worker if they begin at the same time. That is the time
  that the first program took anyway.
- About a fifth of the text still differs, because the numbers of types shift with the types of the program.
- Not on macOS, whose linker wants every name defined.

Test: `tests/issue-10145-native-functions-built-once.test.ts`.
