---
id: 11112
title: "Calls of functions that refused code never makes"
status: done
sprint: current
completed: 2027-01-02
created: 2027-01-02
updated: 2027-01-02
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: compiler
goal: npm-library-support
related: [9021, 9360, 11113]
---

# Calls of functions that refused code never makes

Code that js2 does not support throws where it is reached, and ends its statement list. A `const` behind it never gets its
function. Yet a function of the same scope called that `const` directly, by the function's own code, which the program
then lacks: the whole compile ended with "body … references missing body …". jest's build stopped there, at synckit. Code
behind a `break` or behind a `return` that the compiler folds did the same, with nothing refused at all.

## Implementation Plan

- Only the lowering of a whole unit shows which of its functions are made. So after it, `throughClosures`
  (`src/ir/functions/unmade-callees.ts`) turns each direct call of a constant function that the unit lacks into a call
  through the closure. The name was read before the call, so it throws a `ReferenceError`, as in JavaScript. There is no
  list of the ways in which code can end early.
- `constantTarget` tells which functions it names; units that make all of them are not touched.
- Offset for the layer's size: the inventory and the lowering share one choice of a nested function's kind
  (`nestedUnitKind`), three equal arms of the inventory's scan are one, and the two functions of `constant-callees.ts`
  share the type of what they get.
- Acceptance: the program compiles, and a later call of the function throws a `ReferenceError`.

## Result

Test: the cases "(#11112)" in `tests/issue-9021-unsupported-code-throws.test.ts`: behind a refused statement, a refused one
in a `case`, a folded `return` and a `break`. None of them compiled before.
