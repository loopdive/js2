---
id: 8209
title: "Distinguish Iterator references from messages in Test262 assembly"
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
related: [6492, 8208]
assignee: "ttraenkler/codex"
---

# Provision Iterator only when the program can need it

A diagnostic like "Iterator was closed" causes the harness to insert
a constructor and read the intrinsic before the test body runs. On the
standalone path that read can trap at the unimplemented constructor accessor.
Do not change the test source, assertions, expected errors or verdict rules.

## Implementation

- Keep the existing cheap filter and the declaration guard shared by all
  harness assemblers. Parse remaining candidates with the project parser.
- Retain the preamble for identifiers, explicit string keys, eval, Function
  and syntax the parser cannot handle. Inspect template substitutions.
- Leave the real accessor support as a separate runtime task. A test using
  the intrinsic still requires its proper implementation.

## Validation

On main at 623f37c with only the harness change, 95 ES2015 cases pass.
Compare all changed non-staging files by path and edition with the same
compiler. On #8208, 97 of 102 ES2015 cases pass, up from zero. All 97 have
verified standalone IR execution. The other 37 cases across ES2018, ES2020
and ES2025 still fail. Two staging files were outside the runner selection.
