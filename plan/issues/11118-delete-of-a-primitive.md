---
id: 11118
title: "`delete value[key]` of a boolean, a number or a string"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: medium
horizon: s
complexity: S
feasibility: easy
task_type: bug
area: objects
goal: npm-library-support
sprint: current
related: [7471, 7579, 9215]
assignee: "ttraenkler/claude-own-tests"
layer-budget-allow-middle:
  count: 1
  reason: "2027-01-02: the question whether a string owns a key takes the type of its answer, as writes and deletes share it now."
layer-budget-allow-built-ins:
  count: 13
  reason: "2027-01-02: a delete that js2 refused is written for the first time. It reuses the key's conversion and the question of a string's own keys."
---

# `delete value[key]` of a boolean, a number or a string

## Problem

```js
const pop = (from, key) => { const value = from[key]; delete from[key]; return value; };
pop(true, "$defs");
```

js2 stops with "Not supported by js2: member delete with a computed key of a boolean". JavaScript answers `undefined`.
One of 175 tests of the Claude SDK's helpers gives its schema converter `items: true`, which goes through that function.
`delete value.name`, with a fixed name, has worked since #7471.

## Implementation Plan

- `src/ir/program/dynamic-member-access.ts`: `primitiveDelete` is one function for fixed and computed keys. A computed
  key is converted first, as that can run code of the program. Then the answer is `true`, except for what a string owns: its
  `length` and its indices, which sloppy code keeps with `false` and strict code with a TypeError.
- Reuse: `stringKeyWrite` and `stringIndexWrite` ask the question that a delete has, too. They become `whereStringOwns` and
  `whereStringOwnsIndex`, with the type of the answer as an argument, and `stringConstantDelete` uses the latter in place of
  its own copy.

## Acceptance criteria

- [x] Six primitives, an object, `null` and `undefined` with 19 keys, in sloppy and in strict code, answers as in the JS engine:
      `tests/issue-11118-delete-of-a-primitive.test.ts`.
- [x] The tests of deletes and of strings' own keys pass.

## Result

Done as planned.
