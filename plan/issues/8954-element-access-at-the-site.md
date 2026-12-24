---
id: 8954
title: "Prepared path: a site whose key is a Number reads the element of an object itself"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
assignee: ttraenkler/claude-octane
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [8536, 8552, 8863, 8946]
---

# #8954 — An element at a Number is read at the site

`a[i++]` on an untyped `a` and a Number `i` wrote out the access for every kind of receiver: seven tests of `a` before the
read of the element, which is the last arm, and about 3 KB with the errors. #8863 keeps such a site whole because its
key has one kind, and measured that a plain call of the shared function is slower.

## Implementation Plan

- The site asks two things in one branch: the key is an integer index, and the receiver is an ordinary object. Then it reads
  or writes the element. Everything else is the shared function's of #8863, which begins with the same arm for a key it
  has to test.
- `dynamic-index-operations.ts`: `whereIndex` can ask for the ordinary object too, so there is one test of an index.
- `dynamic-member-access.ts`: `elementOr` is that arm. `accessProperty` is the access by a converted key, which was a closure
  inside `computedAccess`; both use it.
- A program with TypedArrays converts the value of a write by its receiver, and a proxy takes a key: no arm for these.

**Acceptance:** node's answers and errors for every kind of receiver and every kind of Number; the operands evaluated once
and in order; a site is smaller than before; no other access changes.

## Result

Octane crypto is 404,989 bytes instead of 436,431 on main 685d94bc61. Together with #8946, #8881 and #8882 the arm
takes crypto from 58.2 to 54.7 ms of CPU time per run (best of 6 runs of each, alternating, load about 40, 2026-12-24); that is
within the noise of this box, so the size is the certain gain.

A program with few such sites that had no shared function before now holds one, about 2 KB (#8863).

## Review (2026-12-24, fresh context)

About 480 accesses compared with node and with main (24 kinds of receiver, 18 Numbers; reads, writes, `+=`, `++`, `delete`,
`in`, `?.`, calls, the order of the operands, TypedArrays, proxies): the answers are node's, and what the path does not support
(a write to a string, a Number as the receiver) ends as on main. Found and fixed:

- **Needless branch:** `whereIndex` made two values it did not always use and then asked for the length of a list to choose
  the condition: `andOrdinary`.
- **Comment:** the one of `sharesOperands` had lost its order when the Number was added.
- **Tests:** TypedArrays and proxies, for which the arm is left out, String objects, classes, a null prototype, and getters,
  setters and read-only properties at an index of a prototype.

The access an object gets is in a shared function twice: in the arm in front and in the general access behind it, which a key of
another kind needs. That is once per program, not per site.
