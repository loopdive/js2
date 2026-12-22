---
id: 8496
title: "match and search with a RegExp literal hold the run-time pattern compiler (Prepared)"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
feasibility: medium
reasoning_effort: medium
horizon: s
sprint: Current
task_type: performance
area: ir
goal: ir-full-coverage
related: [7715, 8411, 8500]
---

# #8496 -- match and search with a RegExp literal hold the run-time pattern compiler (Prepared)

## Problem

`s.match(p)` and `s.search(p)` make a RegExp of `p` where `p` is none, which needs the compiler of patterns at run
time. The Prepared path builds that arm in every program that calls either method, also where each `p` is a literal.
On main b8631823f1 (unoptimised standalone modules):

| Program | main |
| --- | ---: |
| `/q/.test("q")` | 70,253 bytes |
| `"xay".search(/a/)` | 124,290 bytes |
| `"aa".match(/a/g)` | 126,612 bytes |

## Implementation Plan

- One question in one new module, `src/ir/regexp/regexp-pattern-operands.ts`: does the program reach the two methods
  only as calls whose first argument is a RegExp the source spells, a literal or a `const` that holds one? A read of
  the `const` before its literal throws, so no other value reaches the call. The question is asked of the source and of
  the whole program, because one other pattern anywhere brings the compiler back.
- `programObjects` stores the answer as `ProgramObjects.onlyRegExpPatterns`. The names of the two methods move from
  the scan into the new module, which replaces the comparison the scan had.
- `regexpMatchOrSearch` then puts an abort with a name in place of the arm that makes a RegExp. The run-time test for
  the RegExp's prototype stays.
- Quality criterion: no second copy of the match algorithm, no walk over IR definitions, one new state in the scan's
  answer.
- Correctness: same answers as node for the probe programs, no census file loses its pass, programs without the two
  names keep their bytes.

`matchAll` is not on main yet. It asks the same question and joins once #8411 is there.

## Result

Measured 2026-12-22 against main b8631823f1.

| Program | main | now |
| --- | ---: | ---: |
| `"xay".search(/a/)` | 124,290 | 84,950 |
| `"aa".match(/a/g)` | 126,612 | 87,218 |
| `const re = /a/; "xay".search(re)` | 124,319 | 84,979 |
| `const re = /a/; function f(s) { return s.search(re); }` | not measured | 89,746 |

- 126 test262 files whose source calls `.match(` or `.search(`, real harness: 85 pass, 24 fail, 17 compile errors on
  both sides, no file changes.
- 25 other small programs keep their bytes (compared by hash); of the compared ones only those that call the two
  methods with a literal change.
- `tests/issue-8496.test.ts`: 20 cases pass.

A RegExp whose prototype the program replaces stops by name. No program reaches that today: the realm runs neither
`Object.setPrototypeOf` nor `Reflect.setPrototypeOf` on it, on main as here.

### What does not gain

- `new RegExp("a")` as the operand: the constructor call itself needs the compiler.
- A parameter, a `let` or a `var`: its value may be another one at the call.
- A program that also reads one of the names as a value, or spells it as a string: the call cannot be seen.
