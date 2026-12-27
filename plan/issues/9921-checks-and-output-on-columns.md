---
id: 9921
title: "The checks before the output and the Wasm output read the columns of a function"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: l
feasibility: medium
reasoning_effort: high
task_type: refactor
area: codegen
goal: performance
parent: 9375
related: [9375, 9853, 9868, 9908]
assignee: "ttraenkler/claude-output-on-columns"
---

# #9921 — The checks before the output and the Wasm output read the columns of a function

A child of [9375](9375-rebuild-only-what-changed.md), on top of [9908](9908-functions-on-shared-columns.md): the third
piece of the migration to columns of numbers.

## Problem

Profile of the second Acorn build in a process, 2026-12-27, head 1fd53519a, as an esbuild bundle under Node 24 (running the
sources with tsx adds about 1.5 s of its own): 18.7 s in all, `acceptPreparedIrProgram` 1.33 s, `emitAcceptedIrProgram`
0.98 s. Of that:

- `lowerIrFunctionBody` 0.45 s, of which 0.33 s decide where each value is computed. That part is 350 lines in the middle
  of a function of 1,300 lines, with about fifteen maps from values to other things, filled by three walks over the objects.
- Physical validation 0.17 s. It belongs to the final steps on Wasm code, another piece.
- Acceptance is flat. Its consumers walk the same list of all instructions again and again, mostly to find a few kinds.

## Implementation Plan

Target structure:

- `src/ir/packed/by-part.ts`: `askedByPart(ask)` asks a question that only the fixed part of an instruction decides once
  per part. `regions.ts` says which operands are read before the buffers and at the end of which buffer the others are;
  `row-effects.ts` is `effectsOf` for rows. All are for any reader of columns.
- `src/ir/analysis/value-places.ts`: one number per value for where it is computed (`atUse`, `kept`, `stored`), from
  one walk over the rows. `emission-schedule.ts` finds what may not wait for its use, `nested-stackification.ts` and
  the splitting of deep trees work on the same columns. `emission-schedule-check.ts` stays an independent check.
- `src/ir/lowering/value-placement.ts` runs these steps in order. `lower-generic.ts` only asks for the answer.
- `backend-legality.ts` checks each fixed part once per backend, and only what is not legal by itself with the resolver.

Removed: `lowering/buffer-walks.ts`, the adapter `src/ir/nested-stackification.ts`, two copies of the code that emits
the instructions of a block and of a buffer.

Quality: no map from values where a column does; one place that decides between stack and local, one that emits by it;
plain loops over numbers, so that they read the same in any C-like language.

## Acceptance criteria

- The same bytes for the 805 programs of `scripts/prepared-byte-identity.mts`, also with the self-checks on, and for
  Acorn (sha256 `efe0120408b7…`).
- Acorn's whole build before and after, three processes each.
- `lower-generic.ts` is shorter, and no new function is longer than what it replaces.

## Result (2026-12-27)

- The WasmGC output places values with columns of numbers (`ValuePlaces`, `scheduleBlocks`) instead of maps and sets.
- The legality check reads the columns once per function.
- The census keeps the number of every instruction's kind, so a requirement visits only the kinds it asks about
  (`occurrencesOfKind`). The producers of an owner's values are found once per census, not once per requirement.
- Acorn, branch base (`claude/shared-columns` merged with main `69bdfd201`) against this change, same machine, three
  processes each, alternating: 23.21, 23.27, 23.74 s against 21.76, 21.96, 23.01 s. Same bytes.
- 805 programs of `scripts/prepared-byte-identity.mts` with `JS2WASM_VALIDATE_PREPARED=1`: same output.
- Left: a projected function is read into columns again after the freeze has copied its types (about 0.4 s for Acorn).
  Keeping the columns from the last optimizer step to the output removes it, once all steps work on them.
- One intended difference, in no program above: a pure value that a loop reads as its condition and once more at the end
  of the same buffer (`do { n += was ? y : x } while ((was = x > y * 2))`) was computed twice and is now kept in a local.
- The search for the consumer of a value (`consumes`) and the independent check of the schedule still use a small set for
  each question.

After the removal of the older compiler (merged 2026-12-27), `src/ir/effects.ts`,
which only passed names on, had no user left and is gone. The 805 programs and
Acorn give the same bytes as main at b16cd780a.
