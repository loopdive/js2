---
id: 11064
title: "Compile time: each resumable function goes through all functions of the program"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: compiler
goal: npm-library-support
sprint: Backlog
related: [7874, 11039]
---

# #11064 — Each resumable function goes through all functions of the program

## Problem

An async function or a generator gets a frame. To fill it, `preparedFrameFiller` copied the program's map of functions,
and `retainAssociations` copied it again and compared every entry each time the frame was checked, about six times.
Before that, `FrameDeclarations.add` looked through the program's ABI entries for each of its own, to find a place in the
order that is taken. So the time grows with the number of frames times the number of functions.

Measured 2027-01-02 on main, with CPU profiles:

| program | whole compile | in these places |
| --- | --- | --- |
| `@anthropic-ai/sdk`, no tests (#11039) | 780 s | 65 s |
| 800 classes with two async methods each | 59.2 s | 4.2 s and its garbage |

## Implementation Plan

- A frame's plan names its calls and bridges (`plan.calls`, `plan.bridges`). `retainAssociations`
  (`src/backend/wasmgc/resources/native-frame-resources.ts`) holds and compares those. A change of a function that the
  frame does not use no longer fails it.
- `calls` is the program's own map, not a copy of its functions. That an entry is no import is checked where a plan's
  call is bound.
- `abiEntryIndex` (`src/shared/contracts/abi-entry-index.ts`), which already has the lookups of a program's entries, gets
  the places in the order that they take. `src/ir/program/abi.ts` names a place by the same function.
- `lazily` moves to `src/shared/contracts/`, next to this user: it imports nothing.

### Acceptance criteria

- The same Wasm, byte for byte. The work in these places depends on the frame's own calls alone.
- Fewer code lines in `src/` than before.

## Result

The program of 800 classes takes 46.8 s (59.2 s before), with the same 3,147,577 bytes. The SDK takes 709 s
(780 s before), with other compiles on the machine at the same time. The frames' share is below
what the profile shows.

Tests: `tests/issue-8962-large-program-compile-time.test.ts` (the lookup) and those of the frames, `tests/issue-7873-generator-frame.test.ts`, `tests/issue-7886-native-generator-frame.test.ts`,
`tests/issue-7874-prepared-generator-admission.test.ts` and `tests/issue-8361-prepared-iterator-concat.test.ts`.
