---
id: 9805
title: "Inline known leaf callbacks through small higher-order functions"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: ir
language_feature: functions
goal: performance
related: [9173, 8530, 9800]
---

# Inline known leaf callbacks through small higher-order functions

An imported function can call a fresh local callback with more arguments
than it declares. The source proof for a whole family of closures does
not apply to that edge. The Prepared IR still names the exact literal at
the caller. Lit 3.3.3's when invokes one of two callbacks this way.

## Implementation Plan

Use the shared standalone Prepared middle end in
`src/ir/prepared-program/program-middleend-ir.ts`. In
`src/ir/passes/inline-callbacks.ts` follow fresh closures through carrier
conversions to the receiver-independent leaf that a dispatcher would run.
Expose small forwarding bodies and substitute the callback using the
ordinary inliner in `src/ir/passes/inline-small.ts`. Keep arguments in
evaluation order, including surplus ones. Do not copy a body that needs
the frame, self, hidden arguments, a realm change or a type conversion.

Reuse the local-literal use analysis in `src/ir/passes/scalar-records.ts`
to discard initialization only when no other operation can observe that
function object. Preserve escaped identities. Retain one implementation
of cloning, allocation tracking and literal alias discovery. Keep the
work bounded and independent of package, syntax spelling and backend.

Compare both backends with Node for extra arguments, optional calls,
captures, exceptions and escaping functions. Check generated calls and
allocations as well as the complete dynamic workload with V8 and legacy
controls. Keep the JS environment unchanged.

## Result

Standalone Prepared IR copies only short, frame-independent leaves with
compatible lifted signatures. It reserves a bounded budget for the
dispatches before copying a helper. All copies precede retirement of the
original sites. Only copied callbacks become candidates for removing
unobserved function initialization. Escapes still keep their identity.

On 2026-12-26 with Node 25.9.0, base 1b66e99256f32 and the dynamic Lit
3.3.3 driver from #9567, six processes measured medians of 13.50 to
0.88 ns per operation for WasmGC and 11.72 to 1.54 ns for Linear.
Native JavaScript ran the same loop in 1.52 ns. The O4 modules shrank
from 14,233 to 417 and 28,873 to 10,128 bytes respectively. This is the
public when directive with alternating callbacks, not rendering. The
legacy module threw on execution after initialization.

The 21 focused tests include both module orders, incompatible metadata,
missing arguments, evaluation effects, escaping identity and both
backends. A separate standalone IR sample passed all 133 call, arrow,
optional chaining and parameter cases.
