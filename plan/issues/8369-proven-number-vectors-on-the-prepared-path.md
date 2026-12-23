---
id: 8369
title: "Prepared path: lay a local array that provably only holds numbers out as a vector of unboxed numbers"
status: done
sprint: current
created: 2026-12-21
updated: 2026-12-23
completed: 2026-12-22
priority: high
horizon: m
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: performance
parent: 8366
depends_on: [8416]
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
   initialized once and read only afterwards. The function is no generator and not async: the frame such a function
   keeps its locals in has no slot for a vector.
2. **Every stored value is a number**, for the checker (from-ast types by it) and for the provenance of the dynamic value.
   Vectors that read each other, and the locals, function results and globals between them, are proven together, in one
   fixpoint with what carries the dynamic value (#8633): each question asks for what is no number.
   A local a pattern assigns is not one: it lives in the dynamic carrier. Neither is a local the checker types `any`,
   nor a class member's parameter, whatever its default: both are the dynamic value (`classMemberContract`).
3. **Every index is a number, and every stored one names an element** (`countedLoopProvesElementRead`,
   `staticIntegerRange`), at most 2^20: a store past the end fills the gap, which the realm's hash table does not.
4. **Every read is consumed as a number, or finds an element.** A missing element is `undefined`, the vector reads
   NaN: the same after ToNumber. A copy (`const x = a[i]`, `return a[0]`) needs a proof that the element exists: no store
   leaves a gap, and the index is below the least length the array has at that point. `b[i] = a[i]` applies ToNumber
   only while nothing uses the assignment's own value.
5. **A missing element inherits nothing**: the program leaves `Array.prototype` and `Object.prototype` alone.

Any other array keeps the realm's layout. The decision is made once, before a body is lowered; a claimed literal is never
withdrawn.

### Where a vector's number is typed

A number out of a realm array is the dynamic value, and so is every place it goes to. A typed one gives those places a
slot for numbers only, which would refuse `let n = a.length; n = n || "none"` or `if (p) return a.length; return "z"`.

So a number out of a vector (an element, `length`, the result of `push`) is typed only for a user known to take a number:

- an operator that applies ToNumber, a comparison, a condition;
- another vector, as its index or as the value stored;
- a local, a typed global or a function result that holds nothing but proven numbers;
- a parameter that is not dynamic, or an argument of the realm's own `Math`.

For every other user it is boxed where the expression is lowered, and the program lowers as it does with a realm array.
The list may miss a user: that costs a box (`vector-number-uses.ts`). A proof about such a value must not call it a typed
number, though: the mixed conditional (`n > 9 ? "many" : n`) asks this rule for its arms.

Whether a value may come out of a vector, and whether it is a number, is answered once per expression, variable and
function and remembered. Asked anew for each operand, a sum of 200 elements took 30 s to compile.

### A literal the next loop fills

`const a = []; for (let i = 0; i < n; i++) a[i] = …` (`allocatedFill`) is allocated in its final length when the
program states that length; the ordinary pipeline does so for any `n`, through a helper the Prepared lane does not have.
Any other such vector grows. The literal must be the last declarator of its statement: a later one could read the array
before the loop fills it, or be the bound itself.

### Target structure

| Module | Concern |
| --- | --- |
| `src/ir/dynamic/source-number-vectors.ts` (new) | the proof above: one question per use of a vector |
| `src/ir/dynamic/number-vector-elements.ts` (new) | which indexes name an element, and which surely find one |
| `src/ir/dynamic/proven-numbers.ts` (new) | which values, and which locals, are numbers and nothing else |
| `src/ir/dynamic/vector-number-uses.ts` (new) | which users of a vector's number take a number; the others get the dynamic value |
| `src/ir/arrays/array-length-proof.ts` (new) | the least length of a local array before a node |
| `src/ir/realm/pristine-prototypes.ts` (new) | the program-wide fact of point 5 |
| `src/ir/analysis/static-numeric-range.ts` | one reading of a counted `for` header, for the counter's range and the least iterations |
| `src/ir/dynamic/source-dynamic-provenance.ts` | asks the proof and the rule above: a vector's number is the dynamic value only for a user that may take any; one provenance proves the vectors, a second one, for which they are given, answers the program |
| `src/ir/dynamic/source-dynamic-contracts.ts` | hands from-ast the question of `vector-number-uses.ts` |
| `src/ir/analysis/carrier-expression.ts` | one list of the operators that yield an operand or a sum |
| `src/ir/prepared-program/program-source-units.ts`, `prepare-ordinary-object-access.ts` | hand from-ast the vector type of a proven literal, and leave its reads to the vector lowering |
| `src/ir/arrays/dense-array-plans.ts`, `array-element-lowering.ts` | `allocatedFill` and `emitVecToFill`, the allocation of a literal the next loop fills |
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
- `allocatedFill` (then `denseFillPlanForLiteral`) gave the literal its final length although a later declarator reads it
  (`const a = [], m = a.length; for (…) a[i] = i`).
- `n -= v` with a dynamic `v` was refused where `n = n - v` was not.
- An int32 proof was asked by name, not by variable (`computeI32PureNames`): #8416.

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

Two places are slower than they need to be, not refused: a filled literal whose length only the run knows grows instead of
being allocated once, and the result of a `Math` function does not count as a proven number, so a local that takes a
vector's number and such a result is boxed.

## Result (2026-12-22)

Thread CPU per call against the same function in V8 (Node 24.24.0, shared machine, so only the ratios are used):

| Benchmark | Main `3a2742efed` | This change |
| --- | --- | --- |
| `mixed/matrix-multiply` | 91× | 1.6 to 1.7× |
| `mixed/sieve` | 110× | 2.0 to 2.1× |

- Acorn: 23 of 23 exact ASTs and 2 of 2 API cases. The module is byte-identical to main's: no array of it is proven.
- Correctness: every program of the test file agrees with the JS engine. 4,088 small programs that mix a vector's numbers
  with strings, `null`, booleans and objects in locals, results and globals were compared with the JS engine and with main
  23f541439f. 3,014 are right, 110 more than on main, and none of them that main gets right is lost. 14 that main compiles
  and gets wrong are refused now; 30 are wrong on both. An earlier rule, which typed every place a vector feeds, did refuse
  some; reviews found them.
- Compile time: 600 reads in one loop body take 2.2 s of CPU time, 22 s on main. For long sums see below.
- One sum of elements reaches the depth of the compiler's stack earlier: `return a[0] + a[1] + …` compiles with 600 terms
  and not with 800, which main still compiles; with 1,000 terms that shape is refused on both (2026-12-23).
- Test262: the 220 sampled files on the IR path have the same verdicts as on main.
- Two expectations changed. `tests/issue-8049-…` compared slot types of a function that main replaces by an abort body
  (`d -= arr[0]` with a dynamic element); it now compiles, and the test asserts that too.
  `tests/issue-3518-vector-runtime-callable-admission.test.ts` asserted that no `f64` element store is admitted; it now
  pins that declaration and its provider.
- Two more test files of #3518 use the renamed helper. Five of their tests failed on main already: the first located gap
  had changed (#7554), and the canonical async plan had four exports more (#7886, #8137). They state today's values now.

## Second review (2026-12-23)

The programs of the first one held no class and no async function. A review of the state merged with main 4abe773296 found
five defects that the earlier rounds had missed:

| Finding | Cause | Now |
| --- | --- | --- |
| `class C { m(x = 1) { const a = []; a.push(7); return a[3] == x; } }` answers false for `null` | the provenance took a class member's parameter with a default for a number | the parameter contract knows class members |
| `a.push(x)`, `t += x` there are refused | the same | right |
| a vector in an async function is refused (JavaScript modules) | only generators were left out | `suspends` leaves out both |
| `const s = a[i] + 1` is refused where the checker types `s` `any` | the proof did not ask for the local's own type | the local holds the dynamic value, the array stays a vector |
| long sums compile slowly | the proof asked anew for each operand; the emission schedule walked the operand tree before it asked for a conflict | both ask once |

CPU time to compile one sum of elements that a local takes (perf script of the review, shared machine):

| Terms | Main 4abe773296 | Before | Now |
| --- | --- | --- | --- |
| 200 | 1.0 to 1.2 s | 1.8 s | 0.9 s |
| 400 | 2.3 to 2.7 s | 8.9 s | 2.5 s |
| 600 | 5.6 s | 28 s | 6.3 s |

The order of the two questions in the emission schedule (`lower-generic.ts`) changes no output: both must hold for a value to
be anchored.

The review of these fixes by an agent with fresh context found no wrong result and no crash that main does not have, over
1,284 generated and 647 directed programs. Its one finding is the limit of 800 terms above, which stays.
