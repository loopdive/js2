---
id: 9103
title: "Prepared path: a proxy as text, as a number and in JSON.stringify"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [7354, 7777, 8039, 8363, 8541, 9082]
---

# #9103 — ToPrimitive and JSON.stringify of a proxy

## Problem

`"" + proxy`, `proxy * 2`, `proxy == 3` and `JSON.stringify(proxy)` end at a run-time abort: the chains of the
conversions refuse the proxy kind, and the serializer reads its container by the realm's bodies.

## Implementation Plan

- ToPrimitive is one shared function per receiver kind and hint (`to-primitive-variants.ts`). A proxy becomes a third
  receiver: the same OrdinaryToPrimitive (`ordinary-to-primitive.ts`), whose [[Get]] is the shared operation of #8541.
  The proxy family implies the Object family, so the root holds the conversion methods a proxy forwards to.
- The built-in methods a conversion may find answer a proxy as `this`: Object.prototype.valueOf returns it,
  Function.prototype.toString uses the algorithm its own call has (`functionToString`).
- `JSON.stringify` reads a container by the helpers that already answer proxies (`isArrayValue`, `ownPropertyKeys`,
  `objectOperation`), instead of the realm's bodies. One container body serves objects, arrays and proxies.

Acceptance: answers and the order of traps equal node's; no test262 file is lost; no second conversion or serializer
body for proxies; programs without a proxy keep their bytes, but for those that serialize JSON.
