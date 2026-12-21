---
id: 8210
title: "Distinguish eval reads from script-level declaration sites"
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
related: [8135, 8206]
assignee: "ttraenkler/codex"
---

# Preserve script property bindings around eval references

A reference to eval, even in unreachable statements, currently suppresses
implicit and receiver-backed bindings everywhere in the script.

## Implementation

- Retain the dynamic-code escape flag for every reference. Use the existing
  direct-eval callee analysis for the separate declaration question.
- Keep the activation check and the per-reference lexical and symbol guards.
  Do not admit additional forms of dynamic evaluation.

## Validation

Compare a shadowed name and an absent property after an unconditional break
with Node. Run the existing object environment suite and the ES5 with cases
together with seven additional files combining with and eval.
