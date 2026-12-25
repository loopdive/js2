---
id: 9627
title: "Code that asks for the tag of a literal finds only the objects that have it"
status: done
created: 2026-12-25
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
complexity: S
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [9433, 9508, 8948]
assignee: "ttraenkler/claude-octane"
---

# Literals with a tag

## Problem

Parsers and interpreters make their nodes with literals such as `{ type: "Num", value: 5 }` and `{ type: "Call", callee, args }`, and ask
`switch (node.type)`. All kinds of nodes get to that `switch`, so the analysis (`analysis/object-flow/`) finds all of them at `node.value` in
`case "Num":` too. The fields of one kind are then mixed with those of the others, and most kinds are no structs (#9433).

### Measured (2026-12-25, on 7655b5aab9)

The parser of the comparison with Rust (one tokenizer class, 18 literals that make nodes): 8 of the literals are structs.

## Implementation Plan

1. An abstract object keeps the text of the literal that **all** stores of a property have in common (`objects.ts`, `constantOf`). It counts only
   where every such object has the property from the start, no code outside the file has it, all its keys are spelled, and it is not fixed or an
   accessor. A second value, `delete`, `defineProperty`, a spread or an unspelled key therefore end it.
2. `tag-tests.ts` (new) reads from a condition or a `switch` what is known in the code behind it: `===` and `!==` with a string or number literal,
   `&&`, `||`, `!`, `?:`, and for each clause its own label and the clauses that run into it.
3. `Place` holds what is known of the names there, so the functions that the code makes get it too. A name counts only if it holds one value
   while the code and these functions run (`Names.keepsValueIn`). Function declarations do not get it: another clause can call them.

- **Correctness:** each point above is a case that answers as node does, beside what the analysis finds there; random programs with objects
  whose tag changes in several ways.
- **Quality:** what a test means stands in one module of pure functions; the walk uses `Place`, which is there already.

## Result

All 18 kinds of nodes of the parser are structs. wasm-opt O4, node 22, ms CPU per run, minimum / median of 48 samples in 4 processes, alternating,
shared box: 11.5 / 16.3 before, 5.9 / 7.0 here (V8 1.7 / 2.0). Octane's richards, deltablue, raytrace, crypto, navier-stokes and splay keep their bytes, and so does the
interpreter of the same comparison: its nodes leave the program's sight elsewhere.

### Checks

- `tests/issue-9627-tagged-literals.test.ts`: 34 cases. About 320 more random programs (`tests/helpers/random-tag-program.ts`) answered as node does.

### Refactored

The object literal's two ways to define a property are one call; `if`, `?:`, `&&` and `||` share one way to walk code that runs under a condition.

### Left out

- Tags from a table (`T.Num`), `==`, `in`, `instanceof` and `typeof` as questions.
- `this.type`, and an object in a property (`node.left.type`): only names keep their value.
- The compare itself is still one of texts.
