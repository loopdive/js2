---
id: 8051
title: "Prepared: string-builder invariant crash on a `s += a[i]` loop in a typed function"
status: done
completed: 2026-12-16
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bug
area: compiler
sprint: current
goal: ir-full-coverage
parent: 8046
---

# The compiler throws instead of refusing or compiling

## Problem (measured)

Measured 2026-12-16 on main `6d7ca8d0`. The program is
`compileMulti({ "acorn.mjs": <acorn 8.16.0 dist>, "__npm-compat-benchmark.ts": driver }, …)`,
`wholeProgram: prepared-program-required`, target `standalone`. The driver:

```ts
import { parse } from "./acorn.mjs";
export function __npmCompatBenchmark(iterations: number, runtimeSeed: number): number {
  const chunks = ["var a = 1; ", "function f(x) { return x + a; }"];
  let input = "";
  for (let c = 0; c < chunks.length; c++) input += chunks[c];
  // … parse(input + …) in a loop, return a number
}
```

The compile **throws** `PreparedIrProgramInvariantError: …__npm-compat-benchmark.ts:root:top-level-function:0:
string-builder slot 0 has a write that is neither "" nor an owned append of itself` (reported twice). An invariant
error is a compiler bug: the unit must either compile or be refused at select.

Replacing the loop with `const input = chunks.join("")` compiles, and the program runs correctly.

## Implementation Plan

Reduced repro (no Acorn, one TS entry, no JS sibling needed), measured on main `8705b0ba`:

```ts
export function run(n: number): number {
  const chunks = ["var a = 1; ", "function f(x) { return x + a; }"];
  let input = "";
  for (let c = 0; c < chunks.length; c++) input += chunks[c];
  return input === "var a = 1; function f(x) { return x + a; }" ? n : -1;
}
```

`compileMulti({ "entry.ts": … }, "entry.ts", { target: "standalone", wholeProgram: prepared-program-required })`
throws the invariant (twice: both writes of slot 0 fail the check).

Root cause: on the Prepared lane `chunks[c]` reads the realm array, so `input` is in `cx.dynamicStringLocals` and
`lowerVariableDeclaration` widens it to the dynamic carrier (`widenDynamic`). Its slot then stores `externref`, its
initializer is `coerce.to_externref("")`, and `input += …` takes the dynamic compound arm (`dynamicCompoundStep`).
`bindLocalName` still asked `stringBuilderRole`, which reads only the checker-level owned-append proof
(`collectOwnedStringAppendSymbols`), so the slot was declared a `stringBuilder` (#7291) whose writes are neither `""`
nor an owned `string.concat`; `verifyStringBuilderSlots` then threw.

Fix (module `src/ir/from-ast.ts`, the slot-role decision itself):

- `bindLocalName` asks `stringBuilderRole` only when the slot's logical type (`representation.asType`, what
  identifier reads see) is `string`. A dynamic-widened binding stays an ordinary carrier slot. Nothing is claimed and
  withdrawn; no new helper; the presize bound is not lowered for a non-builder; `from-ast.ts` stays at its LOC
  budget (the doc comment of `stringBuilderRole` states the contract).

Acceptance:

- The reduced repro compiles and returns the JS value (regression test
  `tests/issue-8051-prepared-dynamic-string-builder.test.ts`; throws on base, passes on the branch).
- #7291 / #3744 builder tests unchanged; `check:prepared-bytes` identical; no test262 IR-path regression on a sample.
- Code quality: one guard at the role decision, no duplicate predicate, no change to the verifier.

## Result

- Regression test passes (fails on base with `PreparedIrProgramInvariantError`).
- `tests/issue-7291-ir-string-builder-locals.test.ts`, `tests/issue-3744-ir-owned-append-string-builder.test.ts`:
  28/28 pass.
- `npm run -s check:prepared-bytes`: 805 programs, output identical to base (diff empty).
- Suite probe (`benchmarks/suites`, standalone): 3/24 before and after, same rows (the suite has no dynamic-widened
  builder).
- test262 IR path, standalone, ES5 sample (compound assignment, addition, `String.prototype.concat/charAt/substring`,
  `Array.prototype.join`, `for` statements; 289 files): base 267 pass, branch 267 pass, no per-test verdict change
  (two `compile_timeout`s in the first branch run under load 16 passed on a rerun).
