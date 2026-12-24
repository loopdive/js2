---
id: 8925
title: "Prepared IR path: a function names a class that its block declares further down"
status: done
completed: 2026-12-24
assignee: ttraenkler/claude-node-path
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: implementation
area: ir
language_feature: classes
goal: node-compatibility
sprint: current
parent: 8802
related: [7842, 8477, 8825, 8895]
---

# #8925 — a class read before its declaration

## Problem

```js
(function () {
  function make() { return new A(); }   // refused: class A is read before its definition may have run (its TDZ: #7842)
  class A {}
  return make();
})();
```

Cause 3 of [#8802](8802-node-lib-census-and-loader.md): Node's lib files are function bodies, and seven of the files
in that table stop here (`SystemError`, `FastBuffer`, `Timeout`, …).

## Implementation Plan

[#8477](8477-ir-lexicals-of-an-enclosing-block.md) made a block's `let` and `const` that code names earlier into cells
at the block's entry, with a second cell that says whether the binding is initialized. A class statement is the third
lexical declaration (§14.2.3 step 3) and takes the same cells.

1. `src/ir/functions/entry-lexicals.ts`: `LexicalDeclaration` and `lexicalNames` include a class statement. A read inside
   the class itself is of the class's own inner binding (§15.7.14 step 3) and asks for no cell.
2. `src/ir/classes/class-values.ts`: a nested class statement initializes the entry's binding where there is one, and
   defines the class in a scope of its own, as a named class expression does.
3. `src/ir/classes/prepared-class-refusals.ts`: for a nested statement only reads inside the class are still refused.
4. `src/ir/functions/entry-lexical-cells.ts`: the cell that says "initialized" holds a boolean, as captured booleans do.
   The program shares one type per kind of cell, and #8477 put a plain integer next to them: a program with both was refused
   ("ref-cell field brands with one physical key…").

Acceptance: the same answers as Node for functions, classes that name each other, static members, derived classes,
loops and `switch`; no test262 file lost; the rows of `scripts/prepared-byte-identity.mts` unchanged. Quality: no new
mechanism and no new host function; the class statement is one more kind in #8477's lists.

## Result

Main 685d94bc6 against this branch, 2026-12-24, Prepared path, standalone:

- 193 test262 files (drawn from those with an indented class statement and those that bind a built-in's name),
  `prepared-census.mts --harness real`: the same verdict for each, 145 pass.
- `scripts/prepared-byte-identity.mts`: the 805 rows are the same.
- A review with fresh context ran 130 programs: 108 answer as Node does, 22 are refused or stop by name, none answers
  wrongly. Its five remarks on structure and comments are fixed.

Some programs that were refused at select now stop at run time instead: a default inside a parameter pattern
(`function f({ x = A }) {} class A {}`) does not capture an outer local yet, for a `const` as for a class.

The rows of `tests/issue-8329-prepared-block-classes.test.ts` and `tests/issue-7840-prepared-class-values.test.ts`
that expected this refusal are gone; the new test has the same programs with their answers.
`tests/issue-8825-prepared-classes-across-modules.test.ts` still expected the refusal that [#8895](8895-super-passes-new-target.md)
took away; its row now compares the answer with Node.
