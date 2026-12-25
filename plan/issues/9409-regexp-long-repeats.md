---
id: 9409
title: "RegExp: repetitions over 1000 (`/^[\\s\\S]{1025}/u`)"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: bugfix
area: regexp
language_feature: regexp
goal: npm-library-support
sprint: current
parent: 7354
related: [7409, 8969, 6677]
---

# `/^[\s\S]{1025}/u`

```js
/^[\s\S]{1025}/u.test(key); // node: whether the key is too long, standalone: ends the program by name
```

js-yaml asks this for each key it writes, so `dump` never answered. Both pattern compilers expand `{n,m}` into copies and
refused a bound over 1000. That limit did not keep programs small: `(?:(?:a{1000}){1000}){1000}` passed it and ran the
compiler out of memory.

## Implementation Plan

- `src/runtime/contracts/regexp-bytecode.ts` holds the limits both compilers share, in place of two constants that had to
  match: a bound of 10,000 (`RE_MAX_REPEAT`) and a program of 2^20 instructions (`RE_MAX_PROGRAM_LENGTH`), a little more
  than the 1,000 x 1,000 copies that passed before.
- The program limit is checked where an instruction is emitted: `compile.ts` and `regexp-pattern-compiler/core.ts`.

A counting instruction in the matcher would need no copies, but every quantifier's state would then have to be undone on
backtracking. No package needs it yet.

Acceptance: Node's answers at, below and above each bound, for literals and for patterns known only at run time; a
program that is too long is refused by name.

## Result

2026-12-25, on main db5b051cd4. `tests/issue-9409-regexp-long-repeats.test.ts` compares 6 patterns over 18 texts with
Node, each as a literal and as a run-time pattern.
