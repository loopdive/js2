---
id: 7956
title: "Check Acorn expression and token locations in the Prepared Standalone corpus"
status: done
completed: 2026-12-12
created: 2026-12-12
updated: 2026-12-12
priority: medium
feasibility: easy
reasoning_effort: medium
horizon: s
sprint: current
task_type: implementation
area: dogfood, ir
goal: ir-full-coverage
related: [7782, 7826]
---

# Check Acorn expression and token locations in the Prepared Standalone corpus

The 23 corpus inputs start the public parser at offset zero. On public main
`838d7d6b`, a separate import-free Prepared WasmGC program calls
`parseExpressionAt` after a CRLF and returns the correct expression, offsets and
line and column. The previous December 5 compiler trapped on this entry.

## Implementation Plan

Run the pinned package's public `parseExpressionAt` and `tokenizer` APIs on the
same two-line input in the corpus. Compare the complete expression AST and
token positions with native Acorn, using a fresh Wasm instance for each
comparison. Keep the 23 existing whole-program parser cases recognizable in
the report and distinguish historical replay artifacts that lack the new entry
exports.


## Verification

The public-entry comparison checks all 37 own enumerable fields across the
expression AST and its locations. Six token records, including end of input,
match Acorn on type label, value, offsets and locations (72 fields). All
23 whole-program syntax trees pass independently. The older 23-entry replay
artifact still passes its 23 cases and reports its original driver digest
with the two new checks unavailable.
