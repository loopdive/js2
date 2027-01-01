---
id: 10431
title: "Respect conversion and write order for strict addition to a function name"
status: in-review
sprint: Backlog
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bug
area: ir
goal: correctness
parent: 10339
related: [6651, 8466, 10428]
assignee: "ttraenkler/codex"
---

# Respect conversion and write order for strict addition to a function name

## Problem

The existing strict assignment case in `tests/issue-6651-a8-gen-residuals.test.ts`
returns 8 on main. The harness returns 7 for a TypeError. In a separate comparison
with Node, executing `t += 1` inside the named function expression `t` throws an
unsupported-operation error before evaluating the right operand. The same blanket
refusal also hides an exception thrown by the operand or a conversion hook.

## Implementation Plan

Keep the normal order of GetValue, RHS evaluation, addition and SetMutableBinding.
Distinguish a strict, immutable function name from a sloppy write or a value whose
source spelling can escape. Exercise JavaScript and TypeScript, preserve the
explicit refusals in the existing immutable-binding tests, and compare throwing
operands and hooks against Node. Keep the original assertion for TypeError.
The generator prototype check in the same file now passes. Promote it with
its existing expectation as the last of the 25 unexpected passes in the CI report.

## Verification

Both affected files passed all 27 tests. This includes the original TypeScript
case, the independent generator prototype check, the existing explicit refusals
for sloppy code and a function-valued constant, and a Node comparison that records
RHS evaluation, the default hint, conversion order and exceptions. The comparison
also runs with a deliberately incorrect expected value to check its sensitivity.

The caller shares its oracle selection with the two empty-array inference sites.
An explicitly supplied oracle takes precedence. Checker-only contexts still use
the existing adapter, keeping the refusal checks active without adding a runtime
import to the immutable-binding helper. Only a strict write to the expression’s own name bypasses the static
function-text refusal. The ordinary compound operation still runs before the write
throws. No second compiler path or exception shortcut was added.

Two empty-array inference tests also passed. All 29 tests passed in one run,
including both explicit refusal controls. The import cycle check passed with
no increase to its allowances.
