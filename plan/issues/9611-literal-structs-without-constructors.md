---
id: 9611
title: "Object literals are structs in programs without a constructor of their own"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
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

- `sealed-program.ts`: `mayHaveSealed` also says yes for a plain literal with properties in code that can run again, which is inside a
  function or a loop. `isPlainLiteral` of `sealed-layouts.ts` is the one rule for what a plain literal is.
- A build without optimizers (#9354) does not look for literals. It keeps looking for constructors as before.
- No other place changes: what may be a struct, and whether structs are worth it, is decided where it was.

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

Compile time, two runs each:

| File | before | after |
| --- | --: | --: |
| json5 2.2.3 | 10,042 / 10,232 | 10,061 / 10,435 |
| ufo 1.6.3 | 26,147 / 29,727 | 24,888 / 28,986 |
| baseline-browser-mapping 2.11.8 | 18,193 / 18,752 | 16,653 / 18,181 |
| nodes.js of @webassemblyjs/ast 1.14.1 | 2,941 / 3,239 | 2,932 / 3,066 |
| `literals.js` | 876 / 887 | 844 / 893 |
| `closures.js` | 920 / 1,011 | 1,042 / 1,046 |
| three fields read (5 lines, one run) | 839 | 1,112 |

A program of a few lines pays up to 0.3 s in a fresh process. A test262 file does not change: its harness has a constructor.
