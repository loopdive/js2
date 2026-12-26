---
id: 9611
title: "Object literals are structs in programs without a constructor of their own"
status: done
created: 2026-12-25
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
complexity: S
feasibility: easy
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [9433, 9354, 9445]
assignee: "ttraenkler/claude-porffor"
---

# Object literals as structs without a constructor

## Problem

#9433 makes structs of plain object literals, but only in a program that runs `new` on a constructor of its own. Without one the
program is not analysed, because the analysis costs about as much as checking types. A program in the style of small functions and
literals, `function mk(i) { return { a: i, b: i + 1 }; }`, so keeps ordinary objects with property tables.

Adding one `function Z(x) { this.x = x; } new Z(1)` to such a program made it 3.4 times as fast (1,345 → 398 ms for 8.2 million
literals with four fields, `js2 --prefer fast`, `c3e50126fd`, 2026-12-25).

## Implementation Plan

- `sealed-program.ts`: `mayHaveSealed` also says yes for a plain literal in code that is no start-up code. `isPlainLiteral` of
  `sealed-layouts.ts` is the one rule for what a plain literal is, `runsOnce` of `contexts.ts` the one for start-up code.
- A build without optimizers (#9354) does not look for literals. It keeps looking for constructors as before.
- What may be a struct, and whether structs are worth it, is decided where it was.

Acceptance: a program without constructors gets the structs of the same program with one, answers stay those of node, and compiling
real files does not take longer beyond the noise. Quality: one condition in one function, no second rule for literals.

## Result (2026-12-25)

The `js2` executable built from `c3e50126fd` and with this change, 4-core box, one to four runs each, milliseconds:

| Program | before | after |
| --- | --: | --: |
| 8.2 million literals with four fields | 1,281 | 323 |
| three fields read from objects of one shape | 405 | 281 |
| two fields read from objects of four shapes | 540 | 265 |
| `literals.js` of the Porffor comparison | 338 | 58 |

Compile time, two runs each. None of the files runs a constructor of its own, so none was analysed before:

| File | before | after |
| --- | --: | --: |
| json5 2.2.3 | 10,042 / 10,232 | 10,061 / 10,435 |
| ufo 1.6.3 | 26,147 / 29,727 | 24,888 / 28,986 |
| baseline-browser-mapping 2.11.8 | 18,193 / 18,752 | 16,653 / 18,181 |
| nodes.js of @webassemblyjs/ast 1.14.1 | 2,941 / 3,239 | 2,932 / 3,066 |
| `literals.js` | 876 / 887 | 844 / 893 |
| `closures.js` | 920 / 1,011 | 1,042 / 1,046 |
| three fields read (5 lines, one run) | 839 | 1,112 |

A program of a few lines pays up to 0.3 s in a fresh process. A test262 file with the usual harness was analysed before too, for the
constructor `Test262Error`. The runs of one file differ by up to 14 %, so a smaller cost would not show.

**Found on the way:** an object with its own `then` that a promise gets without an `await` (`return mk()` in an async function, the
argument of `resolve`, a `yield` of an async generator) became a struct, and settling looked `then` up in it and ended in the run-time
abort. #9433 has the fault too, beside a constructor. `thenables` in `program-flow.ts` counts it as a general use, as `iterators` does.

**Iterators (2026-12-26):** the analysis took `Object.getPrototypeOf(g()).next` for undefined, and did not see that a method of an
iterator runs, or looks into, the object it is called on. A literal there became a struct that the method could not answer. Now
`parentOf` in `built-ins.ts` is the one rule for what a built-in object inherits from, iterators have a prototype that holds `next`,
and `#step` runs the iterators that a method is called on: `g().next.call(h())` gives what `h` yields.

**Independent review** (agent with fresh context, 252 programs of its own): found that abort, a second copy of the rule for start-up
code and the condition on empty literals; all three are fixed. 263 random programs with literals (all nine sampled ones got
structs) answer as in node. An assignment pattern `({ a } = p)` counts as a literal for the question whether to analyse; that costs
compile time only.

**Second review** (fresh context, 2026-12-26, about 40 programs, on the join with PRs 9315 and 9356): the merges lost nothing.
`next` lent to another generator ended the program; that is `#step` above, with seven tests. The two rules for parents are one now.

## Calls of known closures do not publish their argument count (2026-12-26)

Main's #9173 (PR 9444) makes calls whose every callee is known. `lowerClosureCall` published the argument count for them as well when
any function of the program reads `arguments`, though no such callee does. The publication made the call context count as shared, so
the direct entries of method names with several implementations (#8878) were left out. Now only other calls publish it. The row "each
call enters one function per set of candidates" of `tests/issue-8878-polymorphic-method-calls.test.ts` gives its six methods a use of
`this`: without one they are known closures by now, and are called directly.
