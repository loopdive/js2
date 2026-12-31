---
id: 9549
title: "Intl formats the objects of Temporal"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: runtime
language_feature: Intl
goal: ir-full-coverage
parent: 9333
related: [8373, 8873, 9333, 9515]
---

# Intl formats the objects of Temporal

## Problem

`new Intl.DateTimeFormat("en").format(new Temporal.PlainDate(2020, 1, 2))` throws a `TypeError`, and `DurationFormat` refuses the text of a
duration (`"PT1H2M"`). FormatJS supports both: when it starts, it takes the functions that read the objects from `globalThis.Temporal`. In
a program with both libraries it found nothing there, for two reasons:

1. The library of `Intl` came before the one of `Temporal`.
2. The order given did not matter. Startup runs the sources that nothing imports in the order of their names, so `intl` ran before `temporal`.

## Implementation Plan

- `src/compiler/realm-library-supply.ts`: the name of a library's source begins with its place, so libraries start in the order in which they
  are supplied. That also makes `uses` ("one that uses another is after it") true by rule, not by luck of the names.
- `src/test262/test262-prepared-entry.ts`: `Intl` is the last library.
- `ToTemporalDurationRecord.js`: the text of a duration is read by the parser of `src/stdlib/temporal`, so also where the program does not name Temporal.
- `scripts/lib/temporal-library.mjs`: one text that defines the global `Temporal`, for the worker and for the tests in node.

## Acceptance criteria

- [x] The files of `intl402/DateTimeFormat` and `intl402/DurationFormat` that need nothing but Temporal pass in node and compiled.
- [x] A program with one library or none keeps its bytes.
- [x] No second copy of the text that defines `Temporal`.
