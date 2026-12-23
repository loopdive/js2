---
id: 8283
title: "Share the Annex B binding of duplicate functions in a sloppy block"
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
related: [7372, 1805]
assignee: "ttraenkler/codex"
---

# Duplicate functions in a block or switch

A sloppy Script permits repeated plain function declarations in a single block or CaseBlock. BlockDeclarationInstantiation initializes the shared name in source order. The last function is visible before the first declaration executes. Evaluating a declaration copies the current binding, which may have changed since initialization, to the eligible outer var.

## Implementation

Preserve declaration ordinals and route reads and copies to one storage location per scope and name. Declarations with the same spelling in sibling blocks stay independent. Keep strict and non-ordinary declaration checks. In Script diagnostics, distinguish an actual Annex B var copy from a switch lexical name that has no outer binding.

## Validation

Compare the 159 ES5 and ES2015 Annex B function-code cases and 50 switch cases on identical Test262 revisions. On 346804e9cb99b, 2026-12-21, ES5 stays at 158/168 and ES2015 goes from 11 to 13 of 41. Both new passes run the standalone IR. Check reassignment, a skipped switch clause, sibling blocks, strict duplicates, generators and wrong-result twins. The old default-parameter refusal also fails on the unmodified base, so exercise its actual default and explicit arguments.
