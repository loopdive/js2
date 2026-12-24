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

- `src/ir/objects/source-plain-objects.ts`: `takenStringMethods` answers the String methods an object pattern takes off
  a value typed as a string; the survey notes them as it notes a member read.
- Only a value typed as a string counts. `function f({ match, depth })` is a common option object, and treating it as a
  read of `String.prototype.match` took a 28 kB program to 133 kB.
- `takenKey` comes out of `takesConversion` and `destructuring` out of `iteratedOperand`, so each shape of a pattern is
  read in one place.

Acceptance: Node's answers for a declaration, a renamed element, a string key and an assignment; option objects keep
their size. Quality: no second reader of a pattern's keys or of its value in this file.

## Result

- html-escaper: 2 of 2 sample calls are Node's (none before).
- `tests/issue-9085-destructured-string-methods.test.ts`.
- `scripts/prepared-byte-identity.mts`: BYTES

## Left out

A pattern on a value of unknown type that is a string at run time (`function f(s) { const { slice } = s; }`), one nested
in another pattern or in a parameter, and a Number method (`const { toFixed } = 1`) still stop by name.
