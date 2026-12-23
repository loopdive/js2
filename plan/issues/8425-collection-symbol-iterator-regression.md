---
id: 8425
title: "Preserve Map and Set iterator aliases alongside collection tags"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [8291, 8126, 8119]
assignee: "ttraenkler/codex"
---

# Collection iterator regression after #8367

Session C isolated two ES2015 regressions to #8367. On main 3b72c19bb3aaf
both Map and Set prototype Symbol.iterator tests reproduce an unreachable
instruction in js.object.intrinsic with the original Test262 harness.

## Implementation Plan

- Trace the selector passed to js.object.intrinsic and compare its consumer
  with native-realm-requirements.ts and native-realm-catalog.ts.
- Restore consistency at the shared point that selects or retains the required
  intrinsic. Reuse the catalogue and its existing identity rules. Keep the
  trap on genuine misses and avoid a second Map or Set dispatch table.
- Add a Prepared regression with both default aliases and their descriptors.
  Recheck both original tests, live toStringTag and iterator controls. Preserve
  the descriptor flags and the identity of the collection methods.

## Resolution

The native getter identity test compares against both species getters when
only one collection is present. The Map test trapped on selector 452 (the
Set getter), and the Set test on 449 (the Map getter). The live tag change
removed unrelated reads that had kept the other constructor present.

Use one member-only family for directly named symbol functions. The existing
selection retains only emitted identities, without pulling in the other
constructor or its prototype. Symbol reads on a held owner still retain
their targets through the existing symbol-keyed property selection.

## Verification

Both original-harness iterator tests switched from a trap to a pass.
The isolated Prepared tests cover each collection in its own realm and
compare the callable type, alias identity, descriptor and flags against
Node, including a deliberately wrong answer.
