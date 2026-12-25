---
id: 9437
title: "js2 --keep-warm: a compiler that stays in the background for the next call"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: medium
task_type: performance
area: cli
goal: test262-conformance
sprint: current
related: [9316, 9338, 9354]
---

# A compiler that stays in the background for the next call

A runner such as test262.fyi starts `js2` once per test. Each start stores nothing for the next: the snapshot of #9316
holds the compiler's data and bytecode, but V8 cannot store the machine code it makes while it runs.

## Implementation Plan

- `src/run/warm-compiler.ts`: a process that builds programs for other calls and ends after `s` seconds without one.
  One build at a time; the name of its socket says whether it is free, and renaming the file claims it. A call that finds
  no free one starts another, so there are as many as there are calls at the same time.
- **Only compiling happens there.** The program runs in the called process, so a test sees a new process as before, and
  one that never ends or runs out of memory harms nothing else.
- `src/run/run-program.ts` is cut in two for that: `buildProgram` answers plain data, `runProgram` runs it. Both ways of
  building share the rest.
- Off by default. A command that leaves a process behind has to be asked to.
- Limits of the runner still hold: a signal to the call (the time limit) ends its build too, and `ps` shows the compiled
  file as the name of the process in the background, which is how test262.fyi's memory guard finds a test.

Acceptance: same output and exit code as without the option; no process is left after the idle time.

## Result (2026-12-25, 4-core cloud container, Node 25.9, on the branch of #9354, `--prefer quick-build`)

- **99 test262 files** (every 490th, no modules), three at a time: same exit code, stdout and stderr for all 99. Wall
  time 103 s without, 82 s with (20 % less); median per file 2.2 and 1.6 s.
- **No more passes:** 4 files take over 10 seconds, with and without. They spend it in the compile itself.
- test262.fyi's own runner, unchanged, 37 files: the same 30 pass, 79 and 73 s.
- One small file again and again: 1.3 s for the first call, 0.8 to 1.0 s from the second on. In one process without the
  cleaning of memory it would be 0.6 s.

What does not help a new process: 14 V8 options (compilers, garbage collection), and compiling more programs while the
executable is built. Its snapshot already holds all that can be stored.

Cleaning memory after every build costs 40 % of the gain, because V8 drops optimized code together with the objects it was
made for. So it happens from 256 MB of heap on. The process then stays at about 750 MB, a fresh one reaches 660 MB.

## Limits

- Linux and macOS. On macOS `ps` does not show the changed process name, so a guard that looks for the file there does not
  see the memory of the process in the background.
- The memory of earlier builds counts for a test as well: one of the 37 files went over 1 GB only with the option.
- Times measured with it are those of a warm compiler. A comparison with engines that start anew for each test has to say so.
