---
id: 8185
title: "Evaluate computed ordinary object keys once in Prepared IR"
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
related: [8159, 7354]
assignee: "ttraenkler/codex"
---

# Computed object properties in Prepared IR

On dd3c7898, 122 selected ES2015 files with an ordinary descriptor key
diagnostic in CI yielded 112 compilation errors and 10 failures locally.
An evaluated key may have side effects and may itself be a symbol.

## Implementation Plan

- Share the computed class key conversion with ordinary object literals
  in `src/ir/objects/element-key.ts`. Preserve static folding, convert the
  remaining keys once before the initializer and keep the symbol identity.
- Use the existing anonymous function definition predicate and thread the
  name from the evaluated key through closure and class initialization.
  Keep explicit names, accessor prefixes and non-computed prototype setters
  distinct. No second expression evaluation or syntax-based symbol guess.
- In `dynamic-member-access.ts` let an own descriptor shadow a missing root
  accessor on a mixed read. Keep statically refused receivers and writes
  refused and retain the runtime abort on a miss.
- Check ordering, abrupt exit, symbol keys, class and function names,
  descriptor merging and prototype identity against Node. Rerun affected
  ES2015 files and previously green controls. Keep one key conversion and
  one function-object naming path with no application-specific branches.

## Results and limits

The rerun gained 80 verified passes from 122 previously red ES2015 files.
All 661 previously green object controls remained green. 29 runtime failures
and 13 compile errors remain in the targeted set. Direct symbol keys work.
The shared conversion still refuses an object that converts to a symbol.
The literal descriptor builders now live in `src/ir/objects/literal-descriptors.ts`.
