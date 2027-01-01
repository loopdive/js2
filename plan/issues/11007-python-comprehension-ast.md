---
id: 11007
title: "Python AOT: build CPython AST nodes for comprehensions and generator expressions"
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: frontend
language_feature: python
goal: npm-library-support
related: [11003, 11005]
---

## Problem

The original test_unpack_ex reaches traceback's use of ast.parse and stops
at a comprehension. The evaluator knows the expression, but the AST visitor
cannot represent it.

## Implementation Plan

- Compare CPython 3.14.6 ast.dump and source positions for all four forms,
  unpacked targets, nested clauses, conditions and async comprehensions.
- Build the ASDL nodes in standard/ast.ts from the existing parsed clauses.
  Preserve the store context of targets and the load context of iterables.
- Capture missing source spans in expressions.ts, including generators
  that share a call's parentheses. Separate parsing from execution checks.
- Run differential programs on both Wasm targets and ARM64 -O3 and rerun
  the unmodified upstream suites alongside the pending Python changes.

## Implementation notes

Check asynchronous scopes after parsing, when generator bodies can be
distinguished from their first iterable. Preserve the same context in
formatted fields. The original SyntaxErrorTestCase also exercises argument
ordering after mapping unpacking. Use the first violation and report its
range using the complete argument list.

## Acceptance

Match CPython AST shapes, UTF-8 locations and generator syntax errors.
Keep the existing execution path and ordinary syntax checks.
