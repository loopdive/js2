---
id: 8187
title: "Preserve receiver and method identity in array string conversions"
status: done
created: 2026-12-20
updated: 2026-12-20
completed: 2026-12-20
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
sprint: current
goal: ir-full-coverage
related: [8070, 8168, 8186]
assignee: "ttraenkler/codex"
---

# Share Array.prototype.toString with TypedArray

The Prepared realm listed the key without its callable value. Sharing the
Array intrinsic fixes its identity and constructibility. The implicit call
to the original TypedArray join still reached the unsupported dispatcher
on a detached view.

## Implementation Plan

- Hold the Array family and reference its existing function on the shared
  TypedArray prototype. Preserve the property order and attributes.
- Read join once. Select the TypedArray algorithm only by function identity.
  Reuse its receiver and bounds checks and internal length. Respect borrowed
  Array join, user methods and the non-callable tag fallback.
- Exercise a shadowed length, a getter returning a replacement method,
  a rejected receiver and the two ES2015 Test262 toString cases.

## Validation

Compare the Prepared program to Node including the number of observable
getter calls. Check the standalone IR Test262 selection across ES5 and
ES2015 including Array conversions and detached TypedArray buffers.

## Array locale conversion

The same element loop snapshots length and reads each property once.
For locale conversion, invoke the live method with the original receiver
and convert its result before the next read. Retain the primitive wrappers
even when the source never names their constructors. Nested arrays use a
shared recursive helper. The standalone realm uses decimal number text
without Intl. This does not add locale negotiation or spread-call lowering.

Check getter order, mutations, holes, nested arrays, primitive receivers
and abrupt completion. Keep the unsupported-method control on TypedArray.at
now that sort and user iterators execute, and assert their actual results.
