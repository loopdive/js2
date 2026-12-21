---
id: 8298
title: "Resolve lexical reads in direct and indirect eval inside Script blocks"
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
related: [7363, 8243, 8244]
assignee: "ttraenkler/codex"
---

# Preserve the lexical environment of eval in a Script block

Direct eval observes the nearest binding. Indirect eval starts in the
global environment even when the caller has a same-name block binding.
Both must read the live value at the call, including after assignment.

Record the declaration identity for a literal identifier completion with
optional strict directives. Require initialized declarations in the Script
and its immediate block before the assignment. Keep the existing pristine
callee proof. Only authenticated reads may bypass the block's eval refusal.
Retain the hidden Script binding for indirect reads. Leave early reads,
other effects, shadowed callees and ambiguous scopes to existing rules.

## Verification

On 2026-12-21, baseline b33adaad10dd combines PRs #8326 and #8370.
With Test262 b363f29d3c43 the standalone IR branch passes 14/14 ES2015
lexical eval files. With #8371 applied to both sides, the matched set
moves from 50 to 52 of 52. Both lex-env-heritage cases execute on verified
IR. All 38 ES5 object literal controls still pass, including nine verified
front-end negatives. Typecheck and 35 unit controls pass, including fresh
Node comparisons for mutable and immutable lexical bindings.
