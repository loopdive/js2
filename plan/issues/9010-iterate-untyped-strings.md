---
id: 9010
title: "A string the checker does not type as one iterates (`[...s]`, `for (const c of s)`, `Array.from(s)`)"
status: done
created: 2026-12-24
updated: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: easy
reasoning_effort: medium
task_type: feature
area: ir
language_feature: iterators
goal: npm-library-support
sprint: current
horizon: s
es_edition: ES2015
related: [8129, 8906, 9023, 9122]
assignee: "ttraenkler/npm-corpus"
origin: "npm corpus (#8906): `color` and `path-to-regexp` stop at `array spread over a string`"
---

# #9010 — Iterating an untyped string

## Problem

JavaScript libraries carry no types, so a parameter that is a string is `any` to the checker. #8129 holds String
iterators only where the checker types the iterated value as a string. Every other iteration ended the program:
`ABORT array spread over a string`.

## Implementation Plan

- **One question, asked of the type.** `programObjects` asks the lane's `iteratesAsString` (`stringLane`,
  `src/ir/dynamic/source-dynamic-contracts.ts`): an iterated value may be a string by its type, or because the checker
  gives it none (`any`, `unknown`). The run-time path needs no change: it already runs String iterators where the program
  holds them.
- **A binding pattern is asked by its own type**, which is that of the value it takes apart. That covers a parameter's
  and a nested pattern, and replaces the special cases for a catch binding and a for-in's key. The type of a parameter
  that nothing annotates or gives a contextual type is made up from the pattern itself, so it counts as none.
- `stringTyped` stays strict for its other reader, a String method taken by an object pattern (#9085).

### Rejected: an array of the code points instead of the family

An earlier version walked a fresh array of the code points where the program cannot reach `String.prototype`'s
iterator. It was 44 % smaller on a small program then, and added a shared function, a second iterable in every consumer
and a rule for who can observe the difference. Since #9023 and #9122 share the iteration code, holding the family costs
less.

### Cost

Unoptimized bytes of a program that iterates an untyped value, 2026-12-25 on `360a414d6`:

| program | before | after |
| --- | ---: | ---: |
| one `for (const c of v)` | 71,171 | 85,021 |
| one `Math.max(...v)` | 112,001 | 118,464 |
| pattern, spreads and a Map | 110,924 | 114,558 |

Programs whose iterated values are typed do not change.

### Acceptance

- Each iterating form agrees with node on pairs, lone surrogates and the empty string.
- Quality: no new run-time path; `iteratesStringAt` loses the walk to a pattern's owner.

## Not covered

- An array pattern nested in an assignment (`[[a]] = v`), and `for ([a] of v)` where `v` is no array literal, keep the
  run-time abort: they have no type of their own to ask.
- A value the checker types as an array only because of its first value: `function f(v = [])` called with a string,
  `let x = [1]; x = "ab"`, a member set to `[]` and later to a string.
- A collection whose argument is not spelled at a `new Set(…)`: a subclass (`class S extends Set {}`), a constructor
  held in a variable; and `Array.from` called through a variable.
