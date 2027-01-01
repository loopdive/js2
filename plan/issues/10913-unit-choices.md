---
id: 10913
title: Resolve read-only assertions after a single unit before saving a choice
status: in-progress
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: high
task_type: performance
area: runtime
goal: performance
related: [10038, 10355, 10636, 10676]
assignee: ttraenkler/codex-astra-unit-choices
---

## Implementation Plan

A renderer profile recorded 1,048,800 visits to a lookahead following
a character class in a preferred alternative. Each visit failed. Check
the existing read-only proof before saving a choice. On a miss, resume
the other arm at the original position. Preserve older choices, captures
and the exact number of charged instructions. Leave ranges, partial
budgets and assertions that write captures on their ordinary paths.

Share the existing assertion evaluation in regexp-vm-arms.ts with
branchStep in regexp-vm-bodies.ts. Reuse scratch slots and simplify
hand-written VM instructions so the runtime shrinks. Keep the eager
frame implementation unchanged. Count dispatches in the existing
assertion tests, check forward and reverse matching against reference
answers and compare both a complete renderer and a parser on three
outputs from a shared preparation.

## Revision

The first version reused the full assertion evaluator at a second
dispatch site. Despite fewer dispatches it added 386 bytes to the GC
module and slowed the parser control in two orders. Keep the existing
indexed path and check only the first literal of a read-only forward
positive assertion when it has no index. On a possible match, keep
normal dispatch. Check the same three outputs against the original
programs again and retain the independent budget check.

## Scope after the paired control

On 2.4 million calls per loop, skipping the initial literal won only
16 of 36 pairs and the indexed lookahead won 30 of 36. Remove the
literal probe. Retain the existing indexed assertion evaluator as the
only guarded path, now also after one non-repeating unit. Check both
the number of executed steps and the number of dispatches. Retain
semantic coverage of literals on the ordinary path.

## Verification

The dispatch test takes nine turns on the original code and eight
on this branch, with the same step count. All 52 cases in ten focused
test files and 24 selected standalone language tests passed.
A separate check of 4,000 pattern and input combinations produced the
same result on all three targets.

Keep this change out of the queue. With 2.4 million calls, the
indexed case improved in 30 of 36 pairs but the literal control
improved in only seven. The complete renderer and parser each ran in
32 paired rounds on all three outputs from a shared preparation.
The native median of paired changes was +0.49% for the renderer
and +0.95% for the parser. The renderer on GC was 2.10% slower
and improved in only eight pairs. The next revision must avoid
extra work on ordinary paths and demonstrate a gain in the complete
workload before release.
