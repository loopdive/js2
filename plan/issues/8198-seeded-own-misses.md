---
id: 8198
title: "Recognize deleted own properties on partially modelled builtin functions"
status: done
completed: 2026-12-20
created: 2026-12-20
updated: 2026-12-20
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
sprint: current
goal: ir-full-coverage
related: [8098, 7580]
assignee: "ttraenkler/codex"
---

# Deleted properties on builtin functions

The ES2015 TypedArray/of/prop-desc.js test reaches a runtime abort in
findOwn after verifyProperty successfully deletes %TypedArray%.of.
The receiver is partially modelled, but the realm initialized this key.

## Implementation Plan

- Preserve the normal live lookup and its precedence over absence.
- Extend the exact singleton miss proof with configurable string keys
  initialized on its bag and the standard length and name seeds.
  Keep unrequested catalog properties and symbol identities out.
- Check deletion, repeated lookup, redefinition, sibling receivers and
  the unknown-key boundary. Compare standalone IR ES2015 and ES5 cases.

## Verification

On 2026-12-20 against 4f145df7ef384, all 21 selected ES2015 cases
changed from verified IR runtime failures to passes. These cover the
from and of descriptors of %TypedArray%, Promise all, race, reject and
resolve, ArrayBuffer.isView and the name and length descriptors of
ArrayBuffer, DataView, Map, Set, WeakMap, WeakSet and Promise.

The original Test262 harness ran in standalone IR with two workers
and a 90-second local compile limit on both sides. All 72 additional
controls passed (36 ES5 and 36 ES2015). These are targeted results.
Two focused unit tests cover deletion, redefinition, receiver isolation
and the retained unknown-key abort. Typecheck passed again after
fast-forwarding to 25d0f10475df8.
