---
id: 10069
title: "Setup code that computes a large table runs at build time"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: backend
goal: performance
related: [9024, 9059]
---

# #10069 — Setup code that computes a large table runs at build time

## Problem

A module's setup runs while compiling (#9024, #9059), and the module holds what it made. The whole setup stays at run time
where one part of it goes over a limit, and a computed table does so easily. Measured on 2026-12-27, main 04ad1b5559:

- `const T = new Uint8Array(11000)` with a loop that fills it: a constant expression can list 10,000 elements only.
- `new Uint8Array(65536)`, one entry for each UTF-16 unit: each byte counted as three, and 64 KiB were allowed.
- A loop over all UTF-16 units with a regular expression: 400,000,000 steps were meant to be a second. They are 0.03 s.

## Implementation Plan

- `startup/constant-objects.ts`: an array of numbers that is too long to list begins as zeros (`array.new_default` is a
  constant expression) and is `unfilled`.
- `startup/object-loader.ts`: the start function copies the numbers of such arrays from the data segment that it has for
  arrays anyway. Zeros at the end are not stored.
- `startup/started-heap.ts`: the room is in bytes. An element of an array of numbers takes its real size, by the one table
  of sizes that the writer uses (`numberBytes`).
- `wasm/physical/started-module.ts`: eight times the steps, for computing only. What an object, an array or a copy costs
  is eight times as much, so a setup can keep no more memory and copy no more than before. A division, a square root and
  a `throw` pay what they take, the `throw` where it happens. 192 KiB are always allowed.
- Quality: no second data segment, no second writer for numbers.

## Result (2026-12-27, `-O3`, Node 25, first instance of a module in a process, several runs)

| Program | Start before | Start after | Size before | Size after |
| --- | --- | --- | --- | --- |
| Acorn with its own source as a text of 230 KB | 34 to 39 ms | 13 to 19 ms | 1,608 KB | 2,224 KB |
| The same with a bit table for letters outside ASCII | 63 to 83 ms | 6 to 12 ms | 1,267 KB | 1,591 KB |

Acorn parses as fast as before (0.98 and 1.05 of the time in two tests). marked, semver, minimatch, yaml, hono, lodash-es
and a js-yaml with seven tables of 64 KB, which stay too large, keep their size. Endless setup code holds up a
build for some tenths of a second: `while (true) n++` 0.15 s.

An array of f64 takes 8 bytes of the room for each element, where it took 3. So a program much larger than 192 KB can
keep fewer of them than before: a third of its size, at most 1 MiB. Zeros at the end of an array count as well.

Acceptance: `tests/helpers/evaluated-startup.ts`, three more programs, on both backends.
