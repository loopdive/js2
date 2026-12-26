---
id: 9693
title: "Python: the methods of lists, del and +="
status: in-progress
created: 2026-12-26
updated: 2026-12-26
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9491, 9657, 9669]
---

# Python: the methods of lists, del and +=

## Problem

Lists have `append`, `insert`, `pop()`, `reverse` and `sort` only. Python's own modules use the others, and `+=` and `del items[0]` are refused.

## Implementation Plan

- **`list-code.ts`** has the methods in Python without types, like those of texts; `list-methods.ts` calls them. Only `append` and `pop()` stay instructions.
- **`+=`** changes the list in place, as `extend` does, so that other names of the same list see it.
- **An `Any`** gets the same: `+=` on a list in it changed no other name of the list before, which was wrong.

Acceptance: random programs print what CPython 3.13 prints on both backends or are refused with the line.

## Result

- 125 random programs with 22 operations each on lists of eight types of elements print the same as CPython 3.13 on both backends; none is refused.

## Simplified

- The table of list methods in `containers.ts` and the special cases in `lowerAttributeCall` are gone, as are `_insert` and `_reverse` in the prelude.

## Review (2026-12-26)

Found by the review described in [#9678](9678-python-texts.md) and fixed:

- `extend` and `+=` took all values before the first one was appended. A generator that looks at the list sees it grow now, as in CPython, and a list is appended without a copy.
- One function bounds all places (`_bound` of the prelude), and `pop` and `del` share their check.

## Not in this issue

- `*=` on lists, slices with a step, assignment to a slice.
