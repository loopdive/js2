---
id: 9597
title: "Prepared path: the first assignments of a constructor to a wide record are one step"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
area: compiler
goal: performance
related: [9296, 9448, 9525]
---

# #9597: a syntax node is built in one step

## Problem

`function Node(kind, pos, end) { this.pos = pos; … this.emitNode = undefined; }` writes ten keys to a new wide record
(#9448) one by one. Each write finds the next shape, asks the prototypes and publishes the shape and the count (#9525), after
two tries for groups of three keys that never succeed for wide records. V8 allocates the node with all its fields.

## Implementation Plan

Where a function starts with three to 24 assignments of literal keys to one object, and the values are free of effects, the
values are computed first and handed to one function: a record that still has the shape without keys gets all values, the
last shape and the count at once. Everything else takes the code that was there, and then tells the *fill* of this place
which shapes the record went through.

| Module (`src/backend/wasmgc/program/`) | Change |
|---|---|
| `wide-record-runs.ts` (new) | finds the run of assignments and puts the step in front of it |
| `wide-record-fills.ts` (new) | the filler per number of keys, and the function that learns the shapes |
| `wide-record-layout.ts` | the type of a fill; `publishShape`, shared with `wideAppend` |

The prototypes: every shape of a run remembers what `wideAppends` saw of the two prototypes. A fill takes only runs in which
all shapes remember the same, so the filler asks the last shape alone (`provenAbsent`).

Acceptance: every row of `tests/issue-9597-wide-record-fills.test.ts` agrees with node, runs with effects in their values and
programs without wide records get no filler, and nothing gets measurably slower. Code quality: reuses `provenAbsent`,
`guardExtensible`, `predicateUndefinedSource`; one filler for each width, not for each constructor.

## Result

Base: PR 9394 and PR 9428 merged (`97e364fb5b`), 2026-12-25, 4-core cloud box, Node 25.9.

| | before | after |
|---|--:|--:|
| tree of 9,452 nodes: build, best of three processes | 1.27 ms | 0.87 ms |

TypeScript's scan, parse and bind as a whole: see #9614, the gain of this issue alone is within the noise there.
