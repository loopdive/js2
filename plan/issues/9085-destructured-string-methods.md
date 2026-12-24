---
id: 9085
title: "Prepared path: a String method taken off a string by an object pattern"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: easy
task_type: feature
area: ir
language_feature: destructuring
goal: npm-library-support
sprint: current
related: [8129, 8347, 8600]
---

# `const { replace } = ""` holds what `"".replace` holds

## Problem

`programObjects` surveys which built-ins a program needs from the members it reads. It counts `value.replace` but not
the same read by an object pattern. The npm package html-escaper starts with `const {replace} = '';` and calls
`replace.call(text, /[&<>'"]/g, name)`: "String.prototype.replace with a function replacement" (main 3aa693d774,
2026-12-24). In a program without another String method the declaration itself stops: `const { trim } = ""`.

## Implementation Plan

- `src/ir/objects/source-plain-objects.ts`: `takenStringMethod` answers the String method an element of an object pattern
  takes off a value that may be a string by its type; the survey notes it as it notes a member read.
- A value of unknown type does not count. `function f({ match, depth })` is a common option object, and treating it as a
  read of `String.prototype.match` took a 28 kB program to 133 kB.
- `src/ir/bindings/destructuring-pattern-shape.ts` gets the two syntax readers this needs: `takenPropertyName`, which
  replaces three copies (`takesConversion`, `renamed-builtin-names.ts`, `realm-library/demand.ts`), and `destructuring`,
  out of `iteratedOperand`.

Acceptance: Node's answers for a declaration, a renamed element, a string key and an assignment; option objects keep
their size. Quality: one reader of the name a pattern's element takes.

## Result

- html-escaper: 2 of 2 sample calls are Node's (none before).
- `tests/issue-9085-destructured-string-methods.test.ts`.
- `scripts/prepared-byte-identity.mts`: all 805 outcomes are those of main (afad3265d0, 2026-12-24).

- Cost: a pattern on a union such as `"none" | { match }` now holds what `value.match` holds (45,852 to 125,600 bytes
  in the review's program, 125,432 written as a member read on main).

## Left out

These still stop at run time, as on main: a pattern on a value of unknown type that is a string (`function f(s) { const
{ slice } = s; }`), one nested in a binding pattern, in a parameter, a for-of head or a catch clause, and a Number method
(`const { toFixed } = 1`).
