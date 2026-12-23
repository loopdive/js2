---
id: 8127
title: "Prepared IR path: one shared function per iterator-object `next`, called from every protocol step"
status: backlog
assignee: ttraenkler/claude
created: 2026-12-18
updated: 2026-12-18
priority: medium
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: backlog
related: [8126, 8119, 8109, 8097]
---

# #8127 — One shared `next` per iterator-object family on the Prepared path

## Problem

Every protocol step (`iteratorStep`, `dynamic-iterator-protocol.ts`) runs each held built-in `next` in place
(`inPlaceMethods`): %GeneratorPrototype%'s, %ArrayIteratorPrototype%'s and, since #8126, %MapIteratorPrototype%'s and
%SetIteratorPrototype%'s. Each in-place arm is the whole `iteratorObjectNext` algorithm (RequireInternalSlot, the
source's seek, the kind's result, CreateIterResultObject), so a program with several iteration sites and several held
families repeats the same bodies at every site. The realm caller's rungs (`heldIteratorNexts`) add one more copy each.

Measured on the #8126 review (`.tmp/rv/time2.mts`, branch `claude/ir-collection-string-iterators`, 2026-12-18): a
program holding the array and both collection iterator families grows by 17–31 KB over base main `3df23ef29`; the
#8097 generator program grew from 295 KB to 400 KB when the collection families were first held with it.

A related cost found in the same review: a for-of or array pattern that runs by the protocol (`iteratesByProtocol`)
walks a default array iterator slower than the direct walk of a program that does not (base main `3df23ef29`, the
`.tmp/rv/p3.js` loop with `Symbol` named: 134 ms against 84 ms without). #8126 made the element read take the realm
array's own-element path (`elementAt`); the rest of the gap is the per-step record slots and the try/finally the
protocol's IteratorClose needs, measured there at about 15–25 %.

## Implementation Plan (to be measured before work starts)

- Emit each held family's `next` once, as a program function of the legalization (the shape the realm's builtin
  caller already uses for its rungs), and make the in-place arms and the rungs call it instead of inlining it.
- Reuse `iteratorObjectNext` and `IterationSource` unchanged; remove the per-site copies, not the algorithm.
- Acceptance: the #8126 family census and the ES5 guard with no pass → not-pass; the iterator-holding probes of
  #8126 (`p3`, `w2`, `d1`) and the #8097 generator program measured smaller; code quality: one body per family,
  no second copy of the algorithm.
