---
id: 10664
title: Leave RegExp capture initialization to the search
status: done
completed: 2026-12-30
created: 2026-12-30
updated: 2026-12-30
priority: high
horizon: s
feasibility: high
task_type: performance
area: runtime
goal: performance
related: [8988, 9736, 9965, 10587]
assignee: ttraenkler/codex-astra-regexp-captures
---

## Implementation Plan

In native-realm-regexp.ts use the default word array constructor for the
output of a built-in search. The interpreter resets the active range before
each attempt. Direct matchers publish all slot locals on success, the
linear search copies its winning thread, and literal alternatives write
the whole match. A failed search does not consume any group. Leave the
separate initialization of interpreter and thread state intact.

Use the same zero-initialized output in the native RegExp search fixture.
Check that a nonparticipating capture gets two negative bounds even when
the full match and the next group start at zero.

## Acceptance

- The ordinary arm beside the indexed Boolean shortcut has no fill value.
- Direct and interpreted searches agree on absent and empty captures.
  Check lastIndex, named captures, replacement and match indices on both
  memory models.
- Measure an unchanged complete program on all three targets before and
  after the change, with identical answers on the first and second calls.

## Verification

The built-in path now allocates default words. Direct and interpreted
searches write both bounds for absent as well as participating groups.
The prepared module test checks the ordinary allocation beside the
indexed shortcut. The direct matcher test checks absent and empty groups
at offset zero. All 82 tests in 13 RegExp files passed. A separate
comparison of 4,324 searches found the same results for three initial
word values. The native median improved in a full parser workload in
15 of 16 warm pairs and all 16 first calls.
