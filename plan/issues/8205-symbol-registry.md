---
id: 8205
title: "Implement Symbol.for and Symbol.keyFor for standalone Prepared programs"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7934, 8204]
assignee: "ttraenkler/codex"
loc-budget-allow:
  # #8205 (+6). Keep the two selector IDs and static member names with the other catalog rows.
  - src/runtime/contracts/native-realm-catalog.ts
  # #8205 (+2). Each new contract needs one entry in the exhaustive source binding table.
  - src/backend/wasmgc/resources/native-source-objects.ts
---

# Registered symbols in standalone IR

The Symbol constructor held by the Prepared realm lacks its registry methods.
The missing operations also block property key and weak collection tests.

## Implementation Plan

- Append selectors for the two functions. Resolve the live method identity at
  the call so an alias retains its behavior after the property is replaced.
- Complete ToString before looking up an entry. Reentrant coercion may insert
  the same key. Compare native strings by content, including the empty string.
- Reuse the Symbol allocator and keep the registered carriers in a separate,
  lazily allocated WasmGC array. Double capacity at exhaustion. Lookup scans
  the occupied prefix. The reverse lookup checks primitive symbol identity
  without converting the input or consulting its description.
- Keep the table local to the standalone instance. The current program has one
  realm. Future support for multiple realms in one agent must share this table
  and the symbol allocator. Independent module instances share no host state.

The algorithm belongs in symbol-realm-bodies.ts. The catalog and source binding
tables contain only declarations. Reuse the existing string comparison and
carrier types without adding a host import or a second symbol ID sequence.

## Validation

Compare with Node for table growth, distinct local symbols, well-known symbols,
saved and overwritten methods, conversion errors and a reentrant lookup.
Check the full Symbol directory plus all matching registry calls across
built-ins, language and Annex B. Preserve every passing verdict.
