---
id: 10670
title: Keep private instance state with its weak key
status: done
completed: 2026-12-31
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: s
feasibility: high
task_type: performance
area: ir
goal: performance
related: [10059, 7933, 10157]
assignee: ttraenkler/codex-astra-instance-state
---

## Implementation Plan

A closure can hold an empty WeakMap used by a class or by a pair of functions
to keep private state. Ordinary ordered storage can then keep discarded keys
and their entire object graphs alive as long as the closure.

- Check the local declaration and each reference before suggesting storage on a key.
- Carry the hint through dynamic construction and require an actual empty WeakMap.
- Share the private token and existing collection methods. Preserve the token
  across startup and bound the number of local stores on a retained key.
- Compare both lifetime directions, identity, live cyclic values, and whole programs.

## Result

A single constructor write on a base-class receiver and reads on that class
qualify. So do separate local functions that take their key as an argument.
A second write site, an exposed map or another kind of access declines.
The hint only controls storage. It never replaces a call or assumes a constructor
binding is pristine.

A private field keyed by the collection supplies its identity. The loader
leaves this token intact. The token for a local map holds JavaScript undefined,
whereas a token for a permanent map holds a null reference. Only a permanent
token may add a store when there already is one. Check this in the existing
list walk. Class fields and methods can coexist with a store. This prevents a
retained key accumulating one private store per temporary map. A key can retain
one such store after the map dies. A key without a holder continues to use
ordinary storage. This is a partial lifetime improvement.

## Checks

All 57 tests in five suites passed. Six new tests cover eligibility, reentry,
frozen objects, independent maps, receiver cycles and repeated factories.
Five controls with 8,000 iterations gave the expected answers on all three
targets. On linear memory, discarding instances reduced allocation from 566
pages to 17, and from 568 to 17 with a private class method. Discarding function keys reduced it from 596 pages to 19.
Both controls with a long-lived key stayed at 17 pages. Allowing an unbounded
list had grown one of those controls to 863 pages and was discarded.

On a full linter workload the class record and the registered callbacks were
independent paths to the same syntax trees. Changing only the class storage
left the memory high. A check that blocked any existing private list also
missed the class because of a private method. Looking for a weak store during
the existing list walk allowed both paths to release the trees.

Both calls on all three targets gave the same checked output on the original
source. In one process per target on the comparison base c323220cde, peak
resident memory fell from 994 to 322 MiB for native, 2783 to 2116 MiB for
linear and 1876 to 1532 MiB for the GC target. The five smaller programs
also passed after integrating 8211c73d5d with the same linear memory sizes.
