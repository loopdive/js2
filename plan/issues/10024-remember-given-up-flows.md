---
id: 10024
title: "The object flow does not try again what it gave up on in the same compile"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [7172, 9554, 9782, 9942]
assignee: "ttraenkler/claude-large-bundles"
---

# #10024 — The object flow does not try again what it gave up on in the same compile

## Problem

The object flow gives up after 2 million calls (`MOST_CALLS`), about 6 s. Profile of 2026-12-27 of a bundle cut to 618 KB
(224 s): it gave up four times, 26 s together. The whole program and the one large file are two questions. Both are asked
again when the program is analysed beside the console library, with new syntax trees of the same texts.

## Implementation Plan

- `GivenUp` (`src/ir/analysis/object-flow/given-up.ts`) holds the questions without an answer, by the names and texts of the
  files. The syntax trees are new in each analysis, and must not be kept alive.
- One compile (`present` in `src/test262/test262-prepared-entry.ts`) has one `GivenUp` and hands it to each `standaloneSourceAnalysis`. `programTypes`,
  `declaredFlow` and the proofs of parameter types ask through it. For a run that was skipped, `programTypes` records that
  nothing was found, so the search for object layouts at the end asks no more than before.
- `provenTypes` gets the flow to ask instead of a map to fill.

A library beside the program changes little of what the flow follows: only which globals exist. If the flow would find an
answer after all, the program loses types that make it faster, never a right answer. The proofs of parameter types and the
types of a file ask about the same file alone, so one of them is enough to know.

Not covered: the search for object layouts of a program of one file asks about the whole program by itself, without the
record, so that question still comes up in both analyses.

Acceptance: the record is a module of its own, which every repeated question goes through; `tests/issue-10024-given-up-flows.test.ts`; same bytes for the proving programs, Acorn and the bundle.

## Result

Measured on 2026-12-27 on `640cf13277`, Node 24, one run each, one after the other: the bundle cut to 618 KB compiles in
268 instead of 301 s, with the same bytes. Acorn and the 805 programs of `scripts/prepared-byte-identity.mts` keep theirs.
