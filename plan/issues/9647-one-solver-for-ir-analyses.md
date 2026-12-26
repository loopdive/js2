---
id: 9647
title: "One solver for all IR analyses, and one place that knows where a value comes from"
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: medium
horizon: m
feasibility: medium
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
related: [9523, 9544, 9583, 9638]
---

# One solver for all IR analyses, and one place that knows where a value comes from

## Problem

About sixty files under `src/ir/` and `src/backend/` iterate to a fixpoint, most with a worklist, a map of readers and a
join of their own. Four of them walk the same control flow to find where a value comes from:
`prepared-call-effects.ts` (which argument a function returns), `prepared-return-facts.ts` (the same question again, and
the kind of the result), `prepared-integer-contexts.ts` (on the graph of the second) and `carrier-kind-flow.ts`.

## Implementation Plan

The model is MLIR's `DataFlowSolver`: an analysis states what an answer follows from and how answers join, the solver
keeps the dependencies and the order.

- `src/ir/analysis/least-fixpoint.ts`: `leastAnswers(answers, answer)` generalizes `leastFixpoint` from yes/no to any
  answer that only grows. `leastFixpoint` is its case for yes/no, so its eighteen users stay as they are.
- `src/ir/analysis/value-sources.ts`: `ValueSources` says for each value whether it is a parameter, one of other values
  (block arguments, `if`, `select`, locals, conversions that keep the value), or the result of an instruction.
- The four analyses above become `answer` functions on both. The first question is asked once
  (`preparedReturnedArguments` reads the answer of `preparedResults`), and the closing passes over ungrounded cycles go.
- Later, each on its own: `prepared-value-flow.ts` (kinds), `value-ranges.ts` and `program-ranges.ts` (which also
  narrow), parameter escapes (the same graph backwards), and the places of the linear backend (issue 9617).

## Acceptance criteria

- The 805 programs of `scripts/prepared-byte-identity.mts` and Acorn keep their bytes, or a difference is explained.
- Fewer lines in total; no analysis among the four has a worklist of its own.
- Compile time of Acorn does not grow.
