---
id: 10465
title: Avoid a second walk over dense enumerable names
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: compiler
goal: performance
---

## Problem

The plain for-in snapshot fills names in creation order and then
walks them a second time to remove gaps. Pure literal records often
have no gaps. An AOT compiler can use the layout and the guarantees
of a complete ordinary property scan to avoid redundant work.

## Implementation Plan

Use arrayIndexOfKey in literal-tables.ts when native-realm.ts links
for-in. Mark the immutable name in the existing descriptor word.
In plain-for-in-keys.ts count names at the store and compact only
when there are gaps. Share scanSlots, entryValue and refuseUnlessName
in plain-own-entries.ts. Remove the separate index check. Keep one
definition of index ordering and one symbol test across list walkers.
Require no extra fields, no new passes and no budget overrides.

Use existing ordinary-object guards and the shared property walker.
Preserve inherited shadowing, symbols, deletions, index ordering,
prototype changes, live value reads and sparse snapshots. Separate
the proof from the return path and share the scan locals. Keep both
the general fallback and the existing descriptor checks. Test on
both targets, measure changing objects and reused objects against
the base and both engines, and verify integration with the pending
for-in and length optimizations.

## Verification

Run the plain for-in, proxy, literal table, computed literal and key
conversion tests on the prepared path. Check changes of enumerability,
colliding names, symbols, deletions, index boundaries and numeric-looking
strings against Node. Use separate fresh processes to compare the
native loop with Node 24 and Bun 1.5.0 on clsx 2.1.1 and a reused
four-field table. Record the measurements in the PR.

On 2026-12-29 against fe7b22281b the PR won 181 of 192 paired runs
of one million calls. With the three pending IR changes the combined
version won 192 of 192 against the same combination without this
change. The mixed clsx loop won 40 of 48 against Node 24 and only
one against Bun. Each driver verifies warm and timed checksums.
