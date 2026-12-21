---
id: 8295
title: "Distinguish literal keys and boxed elements from typed value transfers"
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
related: [7354, 7579, 8067]
assignee: "ttraenkler/codex"
---

# Separate literal keys and ordinary storage from typed boundaries

The contextual type of a property name is the expected type of its value.
Checking the name as a read can therefore reject an ordinary property even
when its initializer is a primitive constant. Check computed expressions and
all initializer subexpressions, while excluding the static name itself.

On the native standalone path, preparedRealmLiteral gives owned objects
and arrays ordinary JavaScript storage. Object properties go through
boundaryBox and elements through dynamicStoreOperand. Match the source
ownership check before treating these writes as carrier destinations.
Keep typed arguments, computed subexpressions and return boundaries checked.

## Verification

Compare ES5 object literals, ES2015 Array.from, and ES2015 files previously
blocked by contextual typing of property assignments and array elements.
Exercise computed keys, evaluation order, defaults and explicit undefined
against Node. Retain the existing typed-argument refusal test.

On 2026-12-21, 702ed062d0c6 and Test262 b363f29d3c43, the paired 112-file
selection retained 32/38 ES5 passes and improved ES2015 from 19 to 67/74.
All 48 new passes executed on verified IR. Of 99 total passes, 90 executed
on IR and nine were verified front-end negatives. Thirteen files still
failed, including three that reached runtime after earlier compile errors.
