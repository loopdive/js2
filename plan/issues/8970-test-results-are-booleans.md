---
id: 8970
title: "The result of `x === undefined`, `typeof x === \"string\"` or `instanceof` can be kept in an object"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: operators
goal: npm-library-support
sprint: current
horizon: s
es_edition: ES5
related: [4503, 8906, 8966]
assignee: "ttraenkler/npm-corpus"
origin: "#8906's cause table: js-yaml"
---

# #8970 — Test results are booleans

## Problem

`const a = o.x === undefined; return { a };` aborts on the Prepared path: "ordinary descriptor value has no exact boxing
contract". The same with `=== null`, `typeof x === "string"` and `x instanceof F`, and in an array literal. The value is a
0 or 1 without the boolean brand (#4503), so a reader that has to tell `true` from `1` refuses it. js-yaml's tag
definitions keep such a value.

## Implementation Plan

The builder brands the result where the instruction is made: `emitRefIsNull`, `emitTagTest`, `emitDynTruthy`,
`emitStringEq` and `emitDynInstanceOfFunction` (`src/ir/builder.ts`) answer `irBool()`, as `dyn.strict_eq` does. No reader
changes. The brand is not part of type equality, so no join and no signature changes.

Acceptance: `tests/issue-8970-test-results-are-booleans.test.ts` agrees with Node; the 805 programs of
`scripts/prepared-byte-identity.mts` are identical.

## Result

805 of 805 identical before and after (2026-12-24, on top of #8955, together with #8966). js-yaml's `load` answers as in Node; `dump` stops at
another cause.
