---
id: 10869
title: "Python: match in typed code"
status: done
created: 2027-01-01
updated: 2027-01-01
completed: 2027-01-01
priority: medium
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: python
goal: ir-full-coverage
sprint: current
related: [9349, 9651, 10716, 10775, 10834]
---

# Python: `match` in typed code

## Problem

The parser and the evaluator know `match`, the typed frontend refuses it.

## Implementation Plan

- **`matches.ts`** (new) replaces `match` before types are known by the tests and assignments that it stands for. Each case is a block that the code leaves where a test fails; the block around all cases is left behind the body of the one that fits. So each case stands in the program once, and what a failed test tells about a type holds for the next case.
- **`match-captures.ts`** (new): a name that only the cases use that capture it is another variable in each, because it can have another type there.
- **`lower-statement.ts`** gets two statements that no program can write, `block` and `leave`. They use the labels that `for … else` uses already, so there is no new kind of instruction.
- **`narrowing.ts`** and **`body.ts`**: a comparison with a member of an enum tells which members are left, so a `match` or an `if` chain over all of them needs no last `return`.
- **`classes.ts`**: `matched`, the fields that the arguments of a pattern stand for (`__match_args__`, or those of a dataclass).
- Reuse: `isinstance`, `==`, `in`, indexes, slices and comprehensions do the tests, with the rules they have.

Acceptance: the same output as CPython 3.13 on both backends and with CPython's objects, or a refusal with the line. One way to test each kind of pattern, no case translated twice.

## Result

- `tests/fixtures/python/matches.py` has the same output as CPython on both backends and with CPython's objects (`tests/issue-9491-python-frontend.test.ts`); `tests/issue-10869-python-match.test.ts` has the refusals.
- 140 random programs with nested patterns, guards and captures, and about 190 written by hand, show no difference to CPython but the one in the README (a property that raises AttributeError).
- The copies of the syntax tree with changed parts go through one function now, `changedParts` in `names.ts`.
- `len(t) == 2` for a tuple `t` is decided at compile time everywhere, no longer only in functions made for a call, and only if `len` is the built-in one.
