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

- `src/runtime/contracts/regexp-bytecode.ts` holds the largest bound (`RE_MAX_REPEAT`, 10,000), in place of two constants
  that had to match.
- The length of the program is limited where an instruction is emitted. A literal's is 2^19 instructions
  (`compile.ts`): one Wasm function builds it, and that has at most 7.6 MB. A run-time pattern's is 2^22
  (`regexp-pattern-compiler/env.ts`), 48 MB.
- The optional iterations of `{n,m}` share one scratch slot for "this iteration consumed nothing" in place of one each,
  in both compilers. The matcher copies the slots at each save, so `/(?:x?){0,10000}y/` over 1000 characters took 25 s.

A counting instruction in the matcher would need no copies, but every quantifier's state would then have to be undone on
backtracking. No package needs it yet.

Acceptance: Node's answers at, below and above each bound, for literals and for patterns known only at run time; a
program that is too long is refused by name.

## Result

2026-12-25, on main db5b051cd4.

- `tests/issue-9409-regexp-long-repeats.test.ts` compares 8 patterns over 18 texts with Node, each as a literal and as a
  run-time pattern.
- A literal such as `/(?:(?:ab){1000}){1000}/` was invalid Wasm for the whole program and is now refused by name.
- A fresh-context review found the limit for literals too high, the one for run-time patterns too low, the slow optional
  iterations and tests that took `/a{1001}/` for a literal the engine refuses. All are fixed.
