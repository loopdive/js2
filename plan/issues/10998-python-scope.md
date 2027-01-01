---
id: 10998
title: "Python AOT: validate star imports by lexical scope and locate import aliases"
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
related: [10996, 10994]
---

## Problem

The AOT compiler accepted a function with a star import in compile(),
which failed ScopeTests.testUnoptimizedNamespaces in test_scope. CPython reports a SyntaxError on the star in functions and
classes, including nested and unreachable suites. An AST-only parse
must still return the import and its source locations.

## Implementation Plan

Use StatementParser.importedNames and checkDirectives to validate the
lexical scope of each wildcard. Share token ends with syntaxTree in
staged/standard/ast.ts. Check dynamic-source.ts diagnostics against
the original WASI guest, including identifiers with multibyte characters.

## Acceptance

- Distinguish a module suite from a new lexical scope. Preserve the
  ordering of declaration errors and future feature checks.
- Compare alias names, locations and error ranges with CPython 3.14.6.
- Run the original test_scope including CPython-only methods on both
  Wasm backends and ARM64 at -O3.

## Results

All 41 original test_scope cases passed with identical IDs on linear
Wasm, WasmGC and native ARM64 -O3. The focused tests compare diagnostics
and AST locations against output recorded from CPython 3.14.6.
