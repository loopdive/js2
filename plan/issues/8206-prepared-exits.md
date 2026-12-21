---
id: 8206
title: "Preserve function entry bindings across unreachable Prepared statements"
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
related: [7354, 8135]
assignee: "ttraenkler/codex"
---

# Unconditional function exits

Some ES5 with statements return or throw before declarations. Their var
bindings exist at function entry even though their initializers cannot run.
The previous lowering could try to read unavailable globals in dead code
or decline a function whose return was followed by an unused variable.

## Implementation Plan

Use function-hoisting.ts for slot discovery and binding proofs. Reuse
statementsThroughReturn for the top-level and nested statement lists, with
an explicit predicate for direct exits. Preserve the existing conservative
checks for lexical declarations and block functions. A var sharing a simple
formal keeps the incoming binding. A with record may hide an entry slot, so
check the entry scopes against the same owning function body.

Keep statement selection out of the instruction emitter. Do not treat
conditional returns as exits of an enclosing block. Check capture, throw,
parameter reuse, untaken branches and finally against Node. Compare the
146-file with selection to the ES5 measurement at 623f37c and require every
previously passing case to stay green.
