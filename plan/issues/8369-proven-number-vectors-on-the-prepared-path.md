---
id: 8369
title: "Prepared path: lay a local array that provably only holds numbers out as a vector of unboxed numbers"
status: in-progress
sprint: current
created: 2026-12-21
updated: 2026-12-22
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
parent: 8366
related: [7992, 7668, 3734, 7122]
assignee: "ttraenkler/claude-ir-dependence"
---

# #8369 — proven number vectors on the Prepared path

## Problem

On the Prepared whole-program path every array is a realm array: a hash table from property key to descriptor,
because any code may define a getter on an index, freeze the array or change its prototype. Number loops pay a hash
lookup and a boxed number per element. The ordinary pipeline lays the same arrays out as typed vectors.

`src/benchmarks` suite `mixed`, thread CPU per call against the same function in V8 (Node 24.24.0, 2026-12-21, shared
machine, so only the ratios are used):

| Benchmark | Prepared, main `3a2742efed` | Ordinary pipeline |
| --- | --- | --- |
| `mixed/matrix-multiply` | 91× | 1.05× |
| `mixed/sieve` | 110× | 1.42× |

This is general JavaScript, not one library: a function that fills an array with numbers and reads it back.

## Implementation Plan

Rule of #7668: what is proven gets the static type, what is guessed gets a guard, the rest stays dynamic. This issue
is the proven part. #7992 (`$DenseArray`, a dense realm array with a guard) is the complement for arrays that
leave their function, and shares no file with this one.

### What is proven

A program may lay an empty array literal out as a vector when nothing in it could tell the difference:

1. **Every use is visible.** `EmptyArrayElementInference` (reused, unchanged) closes aliases and escapes. Each name is
   initialized once and read only afterwards.
2. **Every stored value is a number**, for the checker (from-ast types by it) and for the provenance of the dynamic value.
   Vectors that read each other, and the locals between them, are proven together: assumed, then each store checked.
   A local a pattern assigns is not one: it lives in the dynamic carrier.
3. **Every index is a number, and every stored one names an element** (`countedLoopProvesElementRead`,
   `staticIntegerRange`), at most 2^20: a store past the end fills the gap, which the realm's hash table does not.
4. **Every read is consumed as a number, or finds an element.** A missing element is `undefined`, the vector reads
   NaN: the same after ToNumber. A copy (`const x = a[i]`, `return a[0]`) needs a proof that the element exists: no store
   leaves a gap, and the index is below the least length the array has at that point. `b[i] = a[i]` applies ToNumber
   only while nothing uses the assignment's own value.
5. **A missing element inherits nothing**: the program leaves `Array.prototype` and `Object.prototype` alone.

Anything else keeps the realm array. The decision is made once, before a body is lowered; a claimed literal is never
withdrawn. A number read out of a vector gives its local a typed slot, so a local that later holds another type
(`let n = a.length; n = "0" + n`) now asks for the dynamic carrier itself (`source-dynamic-locals.ts`). That also admits
`let s = 1 + 1; s = "x"`, which was refused before.

An empty literal that the next loop fills (`denseFillPlanForLiteral`) is allocated in its final length without a helper
when the range of the loop's bound is known, as it is for every such vector.

### Target structure

| Module | Concern |
| --- | --- |
| `src/ir/dynamic/source-number-vectors.ts` (new) | the proof above: which values are numbers, and one question per use |
| `src/ir/dynamic/number-vector-elements.ts` (new) | which indexes name an element, and which surely find one |
| `src/ir/arrays/array-length-proof.ts` (new) | the least length of a local array before a node |
| `src/ir/realm/pristine-prototypes.ts` (new) | the program-wide fact of point 5 |
| `src/ir/analysis/static-numeric-range.ts` | one reading of a counted `for` header, for the counter's range and the least iterations |
| `src/ir/dynamic/source-dynamic-provenance.ts` | asks the proof: an element of a vector is not the dynamic value |
| `src/ir/dynamic/source-dynamic-locals.ts` | a local a store retypes takes the carrier |
| `src/ir/prepared-program/program-source-units.ts`, `prepare-ordinary-object-access.ts` | hand from-ast the vector type of a proven literal, and leave its reads to the vector lowering |
| `src/ir/arrays/array-element-lowering.ts` | `emitDenseFillVec`, the allocation of a filled literal |
| `src/ir/runtime/vector-callables.ts`, `native-vector-resources.ts`, `native-vectors.ts` | the element store becomes a family (`externref`, `f64`), one parameterised declaration instead of a second copy |
| `src/compiler/prepared-vector-census.ts` (new) | joins the selected element stores and vector types to the accepted physical plan, like the generator and formatter censuses |

Reused: the empty-array inference, the counted-loop proof, the static range, the vector lowering of from-ast and the
backend's grow-and-store helper. No new IR instruction.

### Defects found in the shared proofs

They are fixed here because this proof depends on them; the ordinary pipeline uses them too.

- `staticIntegerRange` gave a `var` counter its loop range after the loop (`for (var i = 0; i < 3; i++) {} a[i]`),
  in a function of the body that runs later, and when a function called by the body stores into it.
- `staticIntegerRange` and `forInitsIndexNonNegative` missed a store by another declarator of the header
  (`for (let i = 0, j = (i = -1); …)`).
- `forInitsIndexNonNegative` accepted a start of `0.5` as an in-bounds proof.
- `loopBodyMutatesIndexOrArray` missed a store through a pattern (`[i] = [7]`).

### Acceptance criteria

- Correctness: every program of `tests/issue-8369-number-vectors.test.ts` gives the JS engine's answer. One table pins
  what becomes a vector, the other what must stay a realm array, with one program per condition above.
- Acorn: 23 of 23 exact ASTs and 2 of 2 API cases, as on main.
- Performance: `matrix-multiply` and `sieve` below 2.5× V8 on the Prepared path.
- Code quality: one list of element kinds (`VECTOR_CALLABLE_ELEMENTS`) behind the declarations, providers and plans
  (the id catalogues of `contracts/manifest.ts` stay spelled out, like their siblings); the proof has no lowering
  knowledge; no module above 350 lines and no budget grant without a reason.

## Not covered

Each keeps the realm array today and is a possible extension:

- a computed read with a string or unknown key anywhere in the program (`dict[word]`): it may reach a prototype. A guard
  on missing reads would replace the program-wide proof;
- a store at an index past 2^20, also where a loop reaches it one by one;
- a counter another `for (var i …)` of the function declares again: from-ast holds it as the dynamic value;
- a store at an index without a static bound (`for (i < n) a[i] = v`, `a[n++] = v`), descending loops;
- `pop`, `map`, `filter`, `reduce`, `sort`, `slice`, `indexOf`, spread and `for-of`;
- a copy of an element without the proof of point 4, and an array a function returns or a closure captures.
