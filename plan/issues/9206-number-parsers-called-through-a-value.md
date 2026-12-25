---
id: 9206
title: "parseInt and parseFloat called through a value stop the program"
status: done
sprint: current
created: 2026-12-25
completed: 2026-12-25
priority: medium
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: globals
goal: ir-full-coverage
related: [8213, 8572, 8826, 9038, 9162]
test: tests/issue-9206-number-parsers-as-values.test.ts
---

# #9206 — parseInt and parseFloat called through a value

## Problem

`["1", "2"].map(parseFloat)` and `const f = parseInt; f("12", 10)` end the
program: the realm holds both functions as values (#8213) but has no algorithm
for a call through one. Node's own library reads every built-in that way
(`primordials.NumberParseInt`), so `node:path` alone does not load.

## Implementation Plan

- The catalog rows of both become native (`native-realm-catalog.ts`).
- `heldNumberParser` in `builtin-method-algorithms.ts`, beside
  `heldStringFunction` (#8572): ToString of the first argument, ToInt32 of the
  radix, then the contract that a direct call uses.
- The rungs stand with the other global functions' (`dynamic-prototype-methods.ts`).
- Acceptance: the results, the order of the conversions and the errors are Node's; no
  second copy of a conversion that a sibling arm has.
- Quality: the two names become one list, `NUMBER_STRING_FUNCTION_NAMES`, from
  which the type and the list of all string functions derive.

`Number.parseInt` read as a value (not called) stays refused where the program
does not list Number's keys; it is the same function as the global one.

## Result

The new test agrees with Node on each kind of text and radix, on the order of
the conversions and on their errors.

A direct `parseInt` has the same three differences from Node, all older: the last
digit of texts over 20 digits, `Error` instead of `TypeError` for
`Object.create(null)`, and `String(parseInt)` without the name.
