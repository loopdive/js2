---
id: 8282
title: "Preserve the Annex B function binding under a simple catch parameter"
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
related: [7354, 7363]
assignee: "ttraenkler/codex"
---

# Function declarations below a simple catch parameter

In sloppy function code, a simple catch parameter can hide an Annex B var binding. Ordinary references inside the catch still read the thrown value. Evaluating the nested block function copies its value to the enclosing function variable. Destructuring catch parameters instead suppress that copy.

## Implementation

Preserve the hidden body slot or captured cell on the catch slot. Only the Annex B copy uses that target and still checks the enclosing function body. Repeated simple catch shadowing retains the same target. For a parameterless caller whose only statement is literal direct eval, admit a catch copy when no code can observe the synthetic activation. Refuse delete, other declarations, caller references, nested dynamic code and reflective frame access.

## Validation

On 346804e9cb99b, 2026-12-21, 268 matched standalone IR tests cover Annex B function code, catch cases in eval and ES2015 eval controls. ES5 rises from 160 to 176 of 181. ES2015 stays at 25 of 87. The 16 gains split equally between ordinary functions and eval. Include skipped declarations, nested catches, destructuring, a captured var, incorrect output and refused activations. The pre-existing dead closure test must reach its exact physical cell refusal without an unrelated numeric return conversion error.
