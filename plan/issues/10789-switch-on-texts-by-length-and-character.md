---
id: 10789
title: "A switch on texts compares every case"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: easy
reasoning_effort: medium
task_type: performance
area: ir
goal: performance
related: [2952, 7354, 9502, 10779]
---

# A `switch` on texts selects by length and one character

## Problem

`switch (node.type) { case "Literal": … }` compared a string with the text of every `case`, also after the one that
matched. A dynamic value stopped at the match, but went through strict equality of any two values each time. Interpreters, tokenizers and tree walks
ask such a `switch` once per node. Measured 2026-12-31 (native, clang 18, Linux x64) with twelve cases: 8.5 ns for a
literal, 10.0 ns for a value of unknown type; Node 25 takes 1.9 and 15.3 ns, Bun 1.5 AOT 1.7 and 1.8 ns.

## Implementation Plan

- `src/ir/control-flow/switch-on-texts.ts` (new): the clause of a switch whose tests are all texts. A jump by the length,
  then, where at least three texts share that length, a jump by the character at the position where they differ most, then
  comparisons of the texts that are left, the first match ending them. Both jumps are the existing `switch` instruction.
- A dynamic value is tested once for being a string, and compared as a string from there on.
- It replaces `stringDispatch` of `switch-dispatch.ts`. `clauseMatch`, the slot with the index of the clause, serves the
  dispatch over dynamic values too.
- The loop in `lowerSwitchStatement` that worked out the ladder's tests moves to where the discriminant is decided.

Nothing observable changes: the tests are literals and the value is a string by then, so no comparison has an effect.

Acceptance: the same answers as Node on both backends for texts that share lengths and characters, for units outside
ASCII, for repeated tests, fallthrough, a `default` in the middle, and values that are no strings; no loss in Octane and
Acorn. Quality criterion: one mechanism for text switches, no growth of the middle layer.

## Result

Native, smallest of three to four runs in turn, 2026-12-31, against main with #10779:

| Program | Before | After | Node 25 | Bun 1.5 AOT |
| --- | --- | --- | --- | --- |
| `switch`, twelve cases, literals | 8.5 ns | 5.1 ns | 1.9 ns | 1.7 ns |
| the same, texts cut out of a source | 12.3 ns | 7.2 ns | 1.8 ns | 1.7 ns |
| the same, value of unknown type | 10.0 ns | 5.5 ns | 15.3 ns | 1.8 ns |
| Small parser | 2.07 ms | 1.60 ms | | |

The same modules in V8 (Node 25):

| Program | WasmGC before | after | Linear before | after |
| --- | --- | --- | --- | --- |
| literals | 11.6 ns | 6.6 ns | 8.3 ns | 4.4 ns |
| cut texts | 16.0 ns | 10.3 ns | 14.4 ns | 7.6 ns |
| unknown type | 11.1 ns | 8.0 ns | 9.4 ns | 8.0 ns |

These modules grow by 0.2 to 0.5 %, a small program with many cases by up to 4 %. The speed guard shows no change in Octane and Acorn.

**Offset for the layer budget.** The two new files are larger than the dispatch they replace. Dead code pays for them:
`lowerImplicitConstructorAstToIr`, `jsTagToStaticType`, and `proveMixedPrimitiveConditional` with the guard
`requireMixedPrimitiveConditionalProof`, whose test hook no test set.

**Review.** A reviewer with fresh context found no wrong answer in about 40 more programs on both backends (generators,
async functions, eval, `with`, 400 cases, texts of 70,000 units). Fixed after it: a wrong and a stale comment, the place
of `clauseMatch`, a function called once, the test of nested and suspended switches, and the wording of this file.

**Tried and left out.** A small function in front of `__str_equals` that answers for the same reference and for different
lengths, so that callers can copy it: 5.0 to 4.1 ns for literals, but the parser gets slower (1.60 to 1.67 ms), and it
adds a second function to every program.

**Left.** The text that remains is still compared in a call, also where the length and one character already leave a single
candidate. Interned literals would answer most of these by reference.
