---
id: 8886
title: "Prepared path: typed arrays, number tables and number parameters of a module as plain numbers"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: l
complexity: L
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
language_feature: typed-arrays
es_edition: multi
goal: performance
related: [8369, 8381, 8382, 8530]
depends_on: [8369]
assignee: "ttraenkler/claude-wasm-fyi"
origin: "Project lead, 2026-12-23: bring js2 on linear memory to V8's speed on the six js2 programs of the wasm.fyi benchmark"
loc-budget-allow:
  # 2026-12-23 (#8886): two instruction kinds more in the one list of node kinds, their two builder methods, and a line
  # each in the tables of instruction kinds.
  - src/ir/core/nodes.ts
  - src/ir/builder.ts
  - src/ir/lower-generic.ts
  - src/ir/prepared-program/prepared-component-dependencies.ts
  - src/ir/runtime/verify.ts
  # The five places that lower an element, a `length` or a declaration ask for a number buffer first; what they then do
  # is in number-buffer-lowering.ts.
  - src/ir/from-ast.ts
func-budget-allow:
  # Four lines: the dispatch of the two instruction kinds.
  - src/ir/lower-generic.ts::lowerIrFunctionBody
---

# #8886 — Numbers of a module as plain memory

## Problem

The six programs (`btree-index`, `expr-eval`, `lz77-codec`, `nbody-sim`, `raytracer`, `sha256-merkle`) are the kind of
code an engine compiles to a few machine instructions per operation. Compiled for linear memory they took 26 to 209 times
as long as in V8 (2026-12-23, main at a6fa855dc, Node 22.24.0, a shared 4-core cloud machine). A profile shows no time in
the program: it goes into boxing numbers and into looking up elements.

Three kinds of values cause it, because each may be anything as far as the compiler knows:

1. **an unannotated parameter**, though every call of `mul32(a, b)` passes a number;
2. **an array literal with elements** (`const x = [1.5, 2]`): #8369 only takes empty ones;
3. **a typed array or number table of the module**, a realm object with a generic lookup for each element.

## Implementation Plan

Everything is decided in the shared front half, so both backends gain. Three proofs, each closed over uses it models.

| Part | Module | What it reuses |
|---|---|---|
| number parameters | `src/ir/functions/number-parameters.ts`, `src/checker/declared-numbers.ts` | the fixpoint of questions, the write lists of bindings |
| literals with elements | `array-element-inference.ts`, `array-length-proof.ts`, `source-number-vectors.ts` | #8369's vectors; only the start of the length proof changes |
| number buffers: proof | `src/ir/dynamic/source-number-buffers.ts` | the fixpoint and `isNumber` of #8369 |
| number buffers: lowering | `src/ir/arrays/number-buffer-lowering.ts` | `lowerElementIndex`, the int32 operand paths of the bitwise operators |
| number buffers: IR | `src/ir/core/number-buffers.ts`, `buffer.get` / `buffer.set` | neutral `sequence.*` operations |
| number buffers: memory | `src/ir/prepared-program/program-number-buffers.ts` | constant arrays, which linear memory already lays out at compile time |

**Number parameters.** A module's own function that is only ever called by its name has its callers in sight. If each
passes a number, the parameter is declared `number` before the program is prepared, so nothing after that has a special
case.

**Number buffers.** `const X = new Int32Array(4096)` is no value of the program if every use of `X` is `X[i]`,
`X[i] = v` or `X.length`. The two instructions name the buffer; it has no reference, no header a program can see, and in
linear memory its address is a constant. A read past the end answers what its user makes of `undefined`: NaN for
arithmetic, 0 for a bitwise operator, `undefined` itself for `=== undefined` or an argument.

**What this removes:** the rule who takes a missing element as NaN was part of `source-number-vectors.ts` and is now
one module both arrays use (`number-consumers.ts`), so number vectors also gain a copy into a local that is only used as
a number.

### Acceptance

- The six programs give the same results as in V8, on both backends.
- `tests/issue-8886-number-buffers.test.ts`: every element type, wrap-around, indexes out of range, and the programs that
  must keep the realm array.
- Code quality: no copy of a #8369 rule, no typed-array special case after lowering, new modules under 300 lines.

## Not here

Whole numbers still go through f64 between operations; that is most of what is left in `sha256-merkle` and `lz77-codec`.
Objects of a fixed shape (`expr-eval`) are not touched either. Both follow in issues of their own.

## Result

Time per program relative to V8 on the same machine (2026-12-23, linear memory, Node 22.24.0, shared 4-core cloud
machine, median of 1.5 seconds after a warm-up; before is main at a6fa855dc, after is main at 4fab5242a with this
change). The results of all programs match V8's.

| Program | Before | After |
|---|---|---|
| raytracer | 42-49x | 0.5x |
| nbody-sim | 153-209x | 3.4x |
| btree-index | 61-72x | 2.6x |
| lz77-codec | 195-207x | 12.5x |
| sha256-merkle | 76-132x | 16.6x |
| expr-eval | 26-29x | 31.8x, not touched |

`btree-index` was measured with `| 0` behind one read of its table of children, which V8 does not need.

- **Independent review, two rounds** by an agent that had not seen the work, about 420 programs of its own against Node.
  Round one: five kinds of wrong results at the edges (a missing element in an integer sum, a missing element copied into
  a vector, a bare `return`, patched prototypes, rest parameters), new refusals, and the zeros of large arrays in the
  linear module. Round two: no wrong result; swapped number parameters and three rarer forms ended the program. All are
  fixed, each wrong result with a test. Every program that still differs from Node behaves the same on main.
- **Long integer sums** compile faster than before: 400 terms under `| 0` took 2.6 s on main and take 0.9 s (single runs), because the
  terms are now asked about once instead of once per level.
- **Zeros are left out** of every linear module's data, not only of these arrays.
- **Simplified on the way:** one module says who takes a missing element as NaN; `proven-numbers.ts` asks one question
  about a read instead of three; one helper each for `delete` operands and for the value of a number literal.
