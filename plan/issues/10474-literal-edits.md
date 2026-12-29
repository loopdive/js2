---
id: 10474
title: Fold unobserved deletes and writes into fresh literal definitions
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
goal: performance
area: compiler
---

## Problem

Deleting and replacing a field immediately after a literal makes its
initial state and intermediate table visible to the optimizer, even
when JavaScript cannot observe either. Both key placement and scalar
replacement lose the final set of fields.

## Implementation Plan

Use the existing fresh record walk in dynamic-fresh-ordinary-record.ts.
Keep the proof in literal-edits.ts. Recognize an unobserved prefix of a
fresh default object, full descriptor definitions, a box and literal
edits before any other instruction can hand the record on. Keep all
operand evaluations. Delete all earlier definitions of a deleted key
and preserve the Boolean result. Only turn additions into own fields
where the closed prototype proof holds and the name lies outside the
root catalogue. Reuse the dynamic key and descriptor helpers and avoid
an extra pass over functions. Preserve later field order, duplicate
names, prototype setters, getters and identity. Compare both targets
to Node, check emitted calls, measure standalone and combined native
code with the enumeration optimization.

## Acceptance

Reuse expectSameNumber for the Node comparisons, the existing WAT
helpers for positive evidence and the existing forced-miss runner.
Both backends must preserve observed key order, successful delete
results, and setter effects. Require the optimized body to lose its
delete call and the direct loop to use a local field. Keep the edit
recognizer within the existing fresh record walk and all file and
function budgets.

## Verification

The reviewed pass shares the literal text reader and excludes diagnostic
strings. The focused run passed 146 cases, followed by 56 checks for the
revised order test and prepared deletes. The direct loop took 2.391 ms
instead of 16.612 ms per million iterations in the 42-pair native run.
Counting with #10470 took 0.755 ms instead of 23.137 ms. Direct reads
remain slower than Bun. See the pull request for all controls.
