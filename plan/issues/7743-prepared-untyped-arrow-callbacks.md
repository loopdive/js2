---
id: 7743
title: "Lower unannotated synchronous arrow callbacks through the Prepared function ABI"
status: done
completed: 2026-12-25
updated: 2026-12-25
created: 2026-12-03
assignee: ttraenkler/codex
priority: high
goal: core-semantics
related: [7268, 7603, 7716]
---

# Prepared unannotated arrow callbacks

Several ES5 originals use synchronous arrow callbacks to check exception
behavior. Prepared currently rejects the arrow for a missing TypeScript
return annotation, so the callback never reaches the assertion.

## Implementation Plan

Reuse the native dynamic signature for synchronous arrows with ordinary
unannotated parameters. The existing function object gives an arrow its name
and arity without a constructor prototype. Use the same dynamic home and
return coercion for arrow expressions and the existing function values.

Record lexical `this` as a capture where it resolves to an enclosing function,
and keep the existing script or module binding when the arrow has no enclosing
receiver. Leave the existing unresolved lexical arguments cases visible.
Verify both concise and block bodies, ordinary captures and receiver identity,
and replay the original exception tests under the required WasmGC harness.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 7945 (`e3b361430e`, 2026-12-07).
