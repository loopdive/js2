---
id: 8308
title: "Lower direct escape and unescape calls in standalone Prepared IR"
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
related: [8307, 7697, 3064]
loc-budget-allow:
  - src/backend/wasmgc/resources/native-source-objects.ts
assignee: "ttraenkler/codex"
---

# Direct Annex B escape and unescape calls

The realm can expose both functions but the standalone compiler refuses
their direct calls. Resolve the library binding at the actual call site.
Refuse ambiguous receiver writes and with scopes. Evaluate all arguments
before ToString, including the omitted argument case.

Move the UTF-16 instruction builders into the runtime. Both callers supply
their own flattening instructions and string layout. The Prepared path
binds the two native operations directly and receives a string in its
dynamic carrier. The backend allowance covers registration and shared
string bindings in the existing source object table.

## Validation

Compare the same 40 ES5 and ES2015 files with plan 8307 at 17ee88ed4f974.
ES5 moves from 5 to 7 of 7 and ES2015 from 10 to 27 of 33. All 19 gains
use verified IR. Six ES2015 cases involving Symbol and Symbol.toPrimitive
remain outside the guarded plan. Preserve the refusal for overwritten
global functions. Check malformed escapes, surrogate code units, missing
arguments, evaluation order and local shadowing against Node.
