---
id: 9388
title: "IR: a stored function is a block of words instead of JSON text"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
parent: 8538
related: [9188, 9376]
---

# Flat bytes for stored functions

A child of [8538](8538-prepared-compile-time.md), on top of [9188](9188-link-stored-functions-before-the-whole-program-passes.md)
and [9376](9376-stored-functions-survive-edits-elsewhere.md).

## Problem

A function from the store saves its passes, but its JSON text costs a good part of that. Acorn with every function stored
(1,401 questions, Node 24, 2026-12-25): 1.0 s to write the questions, 0.9 s to read the answers, 0.2 s to hash and load
88 MB of text, together 2.1 of 32 s.

The project lead agreed on 2026-12-25 to one flat form for stored functions that can also lie in shared memory, so that
threads can read it later.

## Implementation Plan

| Module | Change |
| --- | --- |
| `src/ir/function-objects/flat-data.ts` (new) | plain data as 32-bit words and back; knows nothing of functions |
| `src/ir/function-objects/relocatable-function.ts` | says which fields are numbered; its spelling of values in JSON strings goes |
| `src/ir/function-objects/function-stage.ts` | question and answer are one block each; the JSON around the function goes |
| `src/cli-function-store.ts`, `src/cli-cache-directory.ts` | a question may be bytes |

What stays: fields decide what is numbered, never the look of a string; the rules of #9376; the result is frozen from the
leaves up; a function that holds something the form cannot say is compiled as before.

What is new:

- Equal types are written once per function and found by their words, not by the object. So the address does not depend on
  which objects a pass shares.
- All tables belong to one function. What else is in the program does not change its bytes.
- A checksum tells a damaged file.

Acceptance: the 805 proving programs have the same bytes without a store, while it fills and from it; the hits after an edit
stay as in #9376; the three steps take less than half the time.

## Result

Acorn on main `552b9ba5a3`, 2026-12-25, Node 24, 4 cores, 1,872 questions, milliseconds in one build:

| | JSON text | Words |
| --- | --- | --- |
| Every function stored: write questions, read answers, hash and load | 2,420 | 1,040 |
| No function stored: write questions and answers, hash and save | 2,530 | 1,170 |
| Files on disk | 77 MB | 23 MB |

So a build of Acorn (about 34 s) gets about 1.4 s faster with `--cache-dir`; builds without it do not change. The 805 proving
programs have the same bytes without a store, while it fills and from it. No thread uses the form yet: threads for the
per-function passes were measured and save less than 1 s.

## Review

A reviewer with fresh context found one wrong result: the room for words was checked for a value before its parts were
written, so what followed a very long part could be lost, and two functions could get the same bytes. Room is now checked
where a word is written; `tests/issue-9388-flat-data.test.ts` fails with the old check. The reviewer's 60,000 random values
showed no dependence on shared objects, and every flipped bit was noticed. Two smaller points on the interface are fixed.
