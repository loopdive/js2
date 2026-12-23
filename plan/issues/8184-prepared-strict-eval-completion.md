---
id: 8184
title: "Preserve undefined completion for strict direct literal eval in Prepared IR"
status: done
completed: 2026-12-20
created: 2026-12-20
updated: 2026-12-20
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
sprint: current
goal: ir-full-coverage
related: [8042, 7980]
assignee: "ttraenkler/codex"
---

# Strict eval with an empty completion

Nine ES5 files rejected on dd3c7898 inherit strict mode from the caller.
The injected directive was mistaken for a source expression when proving
the result of the evaluated script.

## Implementation Plan

- In `src/ir/eval/literal-dynamic-code.ts`, reuse the parsed original statements
  and `completesWithUndefined` to prove the completion inside `evalScriptText`.
  Preserve the inherited directive and explicit source expressions. Keep
  all scope, syntax and declaration gates before admitting a separate unit.
- Add an explicit undefined result only for the inherited case that needs it.
  End any trailing line comment first. Check the actual prefix including
  the directive and separator with the shared module initializer planner.
- Extend `tests/issue-8042-prepared-eval-completion-script-vars.test.ts`
  with strict and abrupt completions, a one-shot effect, a real directive
  and both sides of the 16-entry boundary. Compare against Node and rerun
  the affected Test262 files on the standalone Prepared path.

## Validation

The 64 focused tests and typecheck passed. All nine previously rejected
ES5 files passed with verified IR execution on the pinned b363f29d corpus.
