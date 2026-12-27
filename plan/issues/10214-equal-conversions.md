---
id: 10214
title: "What is computed from two equal conversions is computed twice"
status: done
created: 2026-12-27
completed: 2026-12-27
priority: medium
feasibility: easy
reasoning_effort: low
task_type: performance
area: ir
language_feature: compiler-internals
goal: performance
related: [4424, 9480, 10111]
---
# #10214 — What is computed from two equal conversions is computed twice

## Problem

    for (var i = 0; i < 2; i++) sum += row.boxes[i].v + row.boxes[i].twice();   // twice() { return this.v * 2; }

The value numbering (`passes/gvn-core.ts`) sees that both `row.boxes[i]` are one value. Each is then converted
(`coerce.to_externref`, which costs nothing), and a conversion was not numbered, as it is not worth a local. So the cast
behind the second one counted as another value, and so did the read of `v`. The same holds for tests of a value's kind.
A row of `tests/issue-9480-arrays-without-a-header.test.ts` is red on main since the loop has a copy for its usual passes
(#10111).

## Implementation Plan

`passes/gvn-core.ts` only: number such an instruction too, leave its uses as they are, and use the earlier equal one in the
keys of what is computed from it. No new pass, no new flag.

## Acceptance criteria

- The loop above reads the element and `v` once in each of its two loops.
- Code quality: one rule in the pass that exists.

## Results

Octane's eight programs, WasmGC, Node 22, main 875a6fee61 without and with this change: every module gets 0.05 to 0.6 %
smaller (raytrace 206,184 to 205,538 bytes), and no time per run differs beyond the noise.

## Review by a fresh agent

No wrong program found: 108 random ones answer the same with and without the change and in Node, none got larger beyond
4 bytes.

| Finding | Result |
| --- | --- |
| The keys of stores looked up equal conversions, which cannot occur there | removed |
| The header still said that uses are always renamed; one sentence hard to read | repaired |
