---
id: 7737
title: "Bind this on named calls through the Prepared dispatcher"
status: done
completed: 2026-12-25
updated: 2026-12-25
created: 2026-12-03
assignee: ttraenkler/codex
priority: high
goal: core-semantics
related: [6436, 7609]
---

# Bind this on named calls through the Prepared dispatcher

## Implementation Plan

Use the source callable identity to allocate an ordinary function home
when a declaration reads its own receiver and is called by name. Consult
that home in the existing direct-call planner so named calls follow the
same dispatcher as value calls. A certified literal dynamic source reads
the startup script's home and keeps the original startup ordering.

Keep the direct path for other declarations. In OrdinaryCallBindThis
reuse the realm global object and the existing ToObject wrapper rule.
Record both results in the source object plan so tag and property operations
account for values created by receiver binding. The realm still lacks
virtual String indices. Guard indexed reads and writes by walking the
prototype chain, and keep the receiver-only check for own-property operations.

Verify strict, sloppy, method, recursion and throwing calls with the
original Test262 harness and compare the neighboring ES5 function-code files.
The source and runtime must share one dispatch route, one ToObject conversion
and one String index guard for constant and computed accesses. Keep the
existing size budgets and check that ordinary and shadowing properties remain
readable and writable when an implicit wrapper is possible.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with PR 7981 (`a364d3aed6`, 2026-12-08).
