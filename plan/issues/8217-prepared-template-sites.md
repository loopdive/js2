---
id: 8217
title: "Build frozen template objects at single-evaluation Script sites"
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
related: [7350, 7557, 7579, 8215]
loc-budget-allow:
  - src/ir/from-ast.ts
assignee: "ttraenkler/codex"
---

# Tagged template sites in standalone IR

The ES2015 template tests require both the cooked and raw strings, the
receiver of a member tag and the actual substitution values. Ordinary
untagged template concatenation cannot supply those semantics.

## Implementation Plan

- Put the lowering beside Prepared array literals. Reuse realm array creation,
  data descriptors, integrity levels and the existing closure dispatcher.
  The driver allowance is for the import and expression dispatch only.
- Resolve the tag before building either argument array. Preserve member
  receivers, normalize CR and CRLF in raw text, and represent invalid cooked
  escapes with undefined. Freeze both arrays before evaluating substitutions.
- Admit only expression statements at script level through parentheses and
  calls. Sites inside functions or loops need a per-realm cache for repeated
  evaluation. Leave them outside this lowering.
- Keep the JS environment unchanged. No special treatment of String.raw.

## Validation

Compare getters, frozen property descriptors, receiver, distinct sites and
invalid escapes with Node. Check that loops remain unsupported. Replay
tagged templates, template literals and String/raw on the parent and head.
Measure String/raw again in combination with the separate #8215 algorithm.
