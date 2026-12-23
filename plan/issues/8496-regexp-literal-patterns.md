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

- One question in one new module, `src/ir/regexp/regexp-pattern-operands.ts`, asked of the whole program as a positive
  list: every occurrence of the two names (an identifier, a string, a template) is the name of a variable the source
  declares or the callee of `s.match(re)` or
  `s["match"](re)`, and `re` is a RegExp literal or a `const` that holds one. A read of the `const` before its literal
  throws, so no other value reaches the call. Any other occurrence brings the compiler back.
- The methods can also be reached without their names. A `with` statement, `eval`, `Function`, `Reflect` and the
  readers of descriptors therefore bring the compiler back, and so does a read by a key that may be one of the names.
  The key values come from the evaluator that `realm-member-writes.ts` has for its own rule; there is no second one.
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

Measured 2026-12-22 on this branch with main e5731fa4c2 merged, against that main.

| Program | main | now |
| --- | ---: | ---: |
| `"xay".search(/a/)` | 123,771 | 84,430 |
| `"aa".match(/a/g)` | 125,549 | 86,149 |
| `const re = /a/; "xay".search(re)` | 123,800 | 84,459 |
| `const re = /a/; function f(s) { return s.search(re); }` | 129,284 | 89,223 |
| `const match = "aa".match(/a/)` | 130,071 | 90,401 |

- No test262 figure speaks for the small path: the harness holds `eval` and `Function`, so every file of test262 keeps
  the compiler.
- 78 small programs that hold one of the names, each run on main and here and compared with node: every one gives the
  same answer as on main. 34 need no compiler any more: 27 agree with node, 6 stop at a limit main has too, 1 compiles
  on neither side. The 44 others keep their bytes, as do 26 programs without the names.
- `tests/issue-8496.test.ts`: 67 cases, among them each form that keeps the compiler and one that reads the text of the
  module: `__realm_regexp_construct` is in it for a string pattern and absent for a literal.

The scan is no proof: `Object.defineProperty(String.prototype, "sea" + "rch", { enumerable: true })` followed by
`Object.values(String.prototype)` hands out the method unseen. A value that reaches the call that way stops by name; it
is never read as a wrong pattern.

### What does not gain

- `new RegExp("a")` as the operand: the constructor call itself needs the compiler.
- A parameter, a `let` or a `var`: its value may be another one at the call.
- A program that has one of the names in any other place: a property key such as `{ match }`, a string, a
  name the source does not declare. A variable of that name is no such place.
- A program that reads by a key whose values the source does not show, such as `o[k]` for a parameter `k`.
- A program with `with`, `eval`, `Function`, `Reflect`, `getOwnPropertyDescriptor`, or `constructor` other than in a
  comparison or for its `name`, spelled or as a possible computed key. The test262 harness holds two of
  them, so no test262 file takes the small path; the tests of this issue do.
