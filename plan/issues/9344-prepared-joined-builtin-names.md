---
id: 9344
title: "Prepared IR path: a method name joined from pieces holds the method"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [9149]
assignee: "ttraenkler/npm-corpus"
---

# `date["set" + unit]()` ended the program

A program holds only the built-in methods its text spells. dayjs, like moment, joins the names of the Date methods:
`"set" + (utc ? "UTC" : "") + "Month"`. The program then ended with `native-realm:builtins:unmodelled:%Date.prototype%`.

## Implementation Plan

- `src/ir/objects/renamed-builtin-names.ts`: `joinedBuiltinNames` finds the methods that begin with a text that more
  text is joined to, and whose end is a text of the program. `unspelledBuiltinNames` gathers it with the two ways to
  reach a method that were there (#8805, #8976).
- `src/ir/objects/source-plain-objects.ts` asks that one function.

A name joined in another way still ends the program by name, never with a wrong answer.

Acceptance: `tests/issue-9344-joined-builtin-names.test.ts` agrees with Node, and dayjs passes both of its sample calls.
Code quality: the survey calls one function in place of two and a table.
