---
id: 7774
title: "Initialize function values in their declaring leaf Module"
status: done
created: 2026-12-04
updated: 2026-12-04
completed: 2026-12-04
priority: high
feasibility: medium
reasoning_effort: high
horizon: s
sprint: current
task_type: implementation
area: ir, compiler
goal: ir-full-coverage
parent: 7684
related: [7349, 7354, 7685, 7773]
---

# Function values in leaf Modules

On main 53b8df2169, the Required Prepared compiler refuses a two-file
program that places its dependency's top-level function in a local object.
The same source shape occurs in Acorn 8.16.0 when the parser puts
`getLineInfo` in its public table. A single-source declaration already had
a dynamic home. The planner discarded all candidates when a program had two
or more startup sources.

## Implementation Plan

- Extend the existing function-declaration-value planner to scan Module
  imports and local reads using the checker's binding identity. Share
  the existing leaf-module predicate with the module-variable planner.
- A newly admitted declaration belongs to a dependency-free Module with an
  existing initializer, an ordinary synchronous body, and parameters the
  existing function-value trampoline can receive. Keep unsupported consumers
  on their existing body or source refusal.
- Use the declaring source's identity and declaration span to select the
  initializer's home. Use the same value symbol for shorthand properties
  and imported aliases during planning and lowering. Preserve the existing
  declaration-object and direct-call producers.
- Test distinct same-name, equal-span declarations across files, receiver
  binding, mutation visible through imports, cyclic modules, and typed exports
  adjacent to an unavailable function-value read. Preserve the code-size
  budgets and compare emitted bytes on unrelated compiler paths.

## Result

Six focused controls and 68 existing Script declaration-value tests passed.
A two-dependency module obtains two distinct function objects and a consumer
of a mutable export observes the replacement while an earlier reference remains
callable. Typed direct-only imports still use the original calling convention.
Across 144 official Test262 files, 69 passed compared with 68 on the
baseline. The sole verdict or diagnostic change was the named default
function binding test, which now passes. Anonymous default functions retain
their existing refusal.

In a private composition of current main with the published storage, RegExp
and iterator changes, enabling leaf declaration homes moved the unmodified
Acorn ES2025 corpus entry from the `getLineInfo` compilation refusal to an
emitted 5,246,929-byte Wasm module with zero imports. That build stopped during
module initialization at Acorn's `lineBreak.source` read, with zero of the
23 ASTs returned. Adding the getter from PR #7791 in the same private build advances
initialization to the regular-expression replacement in Acorn's `wordsRegexp`.
