---
id: 8280
title: "Reject restricted global functions before eval creates any binding"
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
related: [7363, 8134]
assignee: "ttraenkler/codex"
---

# Restricted functions during global eval

EvalDeclarationInstantiation must check every global function name before installing any declaration. A function or generator cannot replace a non-configurable, non-writable global constant. Throw the realm TypeError at the call without creating earlier names. A malformed Script takes precedence.

## Scope

Use the existing unshadowed eval and pristine-global checks. Accept a simple sloppy declaration list with an empty function body, including a generator. Direct calls require a global variable environment. Indirect eval runs in the global environment even inside a callback. Leave strict eval, possible lexical conflicts, typed declarations and unsupported bodies out of the proof. Reject missing var declarators during syntax checking.

## Validation

Compare exception classes with fresh Node contexts. Check publication separately against Test262 because Node may create earlier bindings even when the call throws. Include an intentionally wrong exception check and negative admission controls. On 346804e9cb99b, 2026-12-21, the matched standalone IR controls start at 22/58 ES5 and 25/85 ES2015, including two syntax negatives. Keep the tests and harness unchanged.
