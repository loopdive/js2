---
id: 9923
title: "Final steps search the finished Wasm code in columns of numbers"
status: in-progress
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: performance
area: codegen
goal: performance
parent: 9375
related: [9375, 9807, 9783, 9908]
assignee: "ttraenkler/claude-wasm-columns"
---

# #9923 — Final steps search the finished Wasm code in columns of numbers

A child of [9375](9375-rebuild-only-what-changed.md). Replaces what [9807](9807-final-passes-know-what-code-contains.md)
built.

## Problem

About 75 files in `src/backend/wasmgc/program` work on the finished neutral Wasm code. For Acorn (2,576 functions,
326,431 instructions) they visit instructions 24 million times in a build, although only 1.75 million different ones
exist in all versions of the code. Each visit follows pointers through separate objects and costs about 180 ns.

## Implementation Plan

- `src/wasm/physical/code-columns.ts` replaces `body-contents.ts`: a list of instructions is written down once, as rows of
  32-bit words in the memory of `src/shared/contracts/word-memory.ts` (operation, first operand, second one, nested
  lists). Passes rewrite without touching what they read, so a list that stays keeps its rows. Per list, six words say
  which operations and functions occur anywhere below it.
- A pass names what it looks for (`seek`) and goes over the rows (`rowsOf`) in a plain loop. The search passes over every
  list that holds nothing of it. An instruction object is needed only where a pass writes a new one.
- A rewriting pass leaves a list alone that holds nothing of what it changes (`mayContain`); `projectionRewriter` takes
  that as a parameter, and `lowerBoundFieldReads` uses it instead of its own copy of the same traversal.
- `sharedIn` and `localsWritten` replace the walks that four passes had of their own.
- The columns hold no reference to a JavaScript value. The instruction objects stay beside them for the passes that
  write TypeScript objects, in one place (`buffers`, `siteAt`).

Acceptance: the same bytes for the 805 programs of `scripts/prepared-byte-identity.mts` and for Acorn; the final steps on
Acorn are measurably faster; no second traversal with the same job as an existing one.
