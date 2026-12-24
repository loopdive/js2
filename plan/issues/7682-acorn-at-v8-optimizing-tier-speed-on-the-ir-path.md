---
id: 7682
title: "umbrella: Acorn at V8 optimizing-tier speed on the IR path"
status: ready
sprint: current
created: 2026-12-02
updated: 2026-12-02
priority: critical
horizon: xl
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir, compiler
goal: performance
related: [4157, 3780, 7354, 743]
assignee: "ttraenkler/claude-perf"
---

# #7682 — Acorn at V8 optimizing-tier speed on the IR path

Project-lead goal, 2026-12-02: compiled Acorn parses as fast as Acorn running
in V8's optimizing JIT, or faster. Standalone target, IR path. The decisions
that permit the means are in
[ADR-0023](../../docs/adr/0023-loop-carried-ssa-and-guarded-speculation.md).

This issue only lists the children and the measurements they are ranked by.
[#4157](./4157-close-the-acorn-node-performance-gap.md) holds the earlier
analysis on the legacy compiler; its findings are inputs here, its flags are
not carried over.

## Acceptance

Acorn 8.16 parsing its own 226 KB bundle, lane `standalone-dynamic`
(`scripts/generate-npm-compat-report.mjs --only acorn --perf-only --lane
standalone-dynamic`), compiled through the Prepared IR path: time per parse at
or below the JavaScript time of the same run, on the CI runner.

## Baseline

| Measurement | Wasm | JavaScript in V8 | Ratio | Source |
| --- | --- | --- | --- | --- |
| CI | 104.6 ms | 7.5 ms | 14.0× slower | `benchmarks/results/npm-compat-perf.json`, committed 2026-12-02 |
| This session | n/a | n/a | 14.6× slower | same command, head `7d8783b6`, 2026-12-02, Node 22.23.5, 4 cores |

Both rows are the ordinary pipeline, where the legacy compiler emits most of
Acorn. **On the Prepared IR path Acorn does not compile yet** (it stops at
`keywordRelationalOperator` per the coordination thread, 2026-12-02), so the
figure this issue is judged by does not exist yet.

Self-time profile of the same run (100 parses, this session):

| Bucket | Share |
| --- | --- |
| compiled Acorn code | 45.9 % |
| dynamic property lookup | 13.4 % |
| other runtime helpers | 10.2 % |
| call dispatch | 9.3 % |
| boxing and conversion | 9.0 % |
| garbage collection | 2.9 % |
| regular expressions | 2.7 % |
| string runtime | 2.5 % |
| allocation helpers | 2.1 % |
| dynamic equality | 2.0 % |

Hottest frames: `isIdentifierChar` 6.8 %, `__to_primitive` 5.5 %,
`__extern_get` 5.3 %, `__unbox_number` 2.9 %, `__extern_get_idx` 2.8 %.

Reading: about 44 % of the time is helpers that exist because a type, a shape
or a call target was not known at the use site, and #4157 measured that
deleting every helper still leaves about 3× inside the compiled functions.
Both halves must be attacked.

## Children, in order

Each child gets its own issue with an implementation plan when it is next in
line; ids are allocated then.

| # | Child | Attacks | Depends on |
| - | ----- | ------- | ---------- |
| 0 | Acorn compiles and self-parses on the Prepared path | prerequisite for every measurement | other lane, in progress |
| 1 | [#7683](./7683-ir-slot-ssa-view-and-counter-narrowing.md) SSA view over slots, IR counter analysis | compiled code: integer loops; foundation for 3, 6, 7 | none |
| 2 | Profile Acorn on the Prepared path and re-rank 3 to 8 from it | planning | 0 |
| 3 | Unbox once: keep a value's proven or guarded primitive type across loops and joins | boxing and conversion, `__to_primitive`, `__unbox_number` | 1 |
| 4 | Closed shapes for constructor-function instances and direct calls to prototype methods never reassigned | dynamic lookup, call dispatch | 0 |
| 5 | Inlining of callees with nested buffers and early returns | compiled code: `finishToken`, `fullCharCodeAtPos`, `eat` class of helpers | none |
| 6 | Guarded shape and call-target speculation where 4 cannot prove the fact (inline cache with the general path as fallback) | dynamic lookup, call dispatch on AST node objects | 2, 4 |
| 7 | Character loops on the flat string storage (`charCodeAt`, `length`) | `__extern_get_idx`, `__str_flatten`, `__extern_length` | 0 |
| 8 | Specialization of callees that use their parameters; loop-invariant code motion | compiled code | 1, 5 |

Rule for every child: its plan carries a measurement on current main with date
and head, and its PR reports the Acorn ratio before and after once child 0
has landed.

## What the passes cost at compile time

Measured on 2026-12-24 with the compiler bundles of main `494cd6c78` and of this
stack: 14 test262 files, each compiled three times in one process, CPU time per
file. The first round takes 13 to 18 % longer than on main (3.8 s against
4.3 s), the third one 5 to 10 %. Two thirds of the difference are
`carryLocalReferenceFacts`, which copies its three maps at every branch. Copying
them at the first write instead is the next step to take there. The shared
instruction walkers no longer allocate for an instruction without nested lists,
which saved 2 to 3 %.

[Prepared optimization roadmap](../design/7682-prepared-optimization-roadmap.md)
