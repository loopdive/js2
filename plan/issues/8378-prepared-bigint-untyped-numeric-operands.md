---
id: 8378
title: "Prepared IR path: numeric operators on a BigInt the checker cannot see, and ToNumber's TypeError for a BigInt"
status: done
completed: 2026-12-23
pr: 8727
assignee: ttraenkler/claude-es2026-temporal
created: 2026-12-22
updated: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
depends_on: [8377, 8502, 8734]
related: [7526, 8349, 8363, 8377, 8444, 8471, 8473, 8474, 8487, 8532, 8609]
loc-budget-allow:
  - src/ir/from-ast.ts
  # 2026-12-23 (#8378): +8 lines, the named conversion of `lowerPreparedNumberCall` (ToNumeric for `Number(v)`, ToNumber
  # for `isNaN` / `isFinite`) and imports. The BigInt lowerings are in src/ir/dynamic/bigint-operators.ts and
  # src/ir/realm/realm-static-call.ts.
  - src/ir/modules/module-bindings.ts
  # 2026-12-22 (#8378): +3 lines, one more case of the condition that gives a binding the dynamic kind; the decision
  # itself is `storesCarry` in src/ir/dynamic/source-dynamic-provenance.ts.
---

# #8378 — numeric operators on a BigInt the checker types as `any`

## Problem (measured)

#8349 and #8377 give every numeric operator a BigInt arm, but the front end takes it only where the checker types
an operand with a BigInt member. An operand typed `any` (a parameter without annotation, a member of an untyped
object, a `var` redeclared with another type) keeps the Number lowering: ToNumber and an f64 operation. A BigInt
arriving there stops in the named run-time abort (`ToNumber of a BigInt, or a numeric operator the BigInt route does
not reach (#7526)`). `+` and the comparisons do not have this gap.

```js
function mul(a, b) {
  return a * b;
}
mul(2n, 3n); // aborts; node: 6n
var x = 0n;
var x = { y: 0n };
x.y++; // aborts; node: 1n
```

**Files it stops** (2026-12-22, branch `claude/8377-prepared-bigint-operators-rest`, census
`scripts/ir-census/prepared-census.mts --harness real --jobs 2` over the 192 files of the 336-file BigInt list that
do not pass there, with and without a prototype of the fix): **4 files** pass with the prototype and not without it,
`language/expressions/{postfix,prefix}-{increment,decrement}/bigint.js`. The count covers this list only.

## Implementation Plan

Decision (lead, 2026-12-22): take the BigInt route for a dynamic operand where the **program holds the realm's
BigInt family** (a BigInt literal or a use of `BigInt`), the resolver answer `holdsBigInts` that #8349 added for the
relational operators. A program without a BigInt keeps today's lowering and today's bytes.

Target structure: no new module, each change beside the code it extends.

1. **Route** (`src/ir/dynamic/bigint-operators.ts`): `takesBigIntRoute` answers yes for a carrying operator on the
   Prepared lane where an operand is typed BigInt **or** the program holds BigInts. The refusal for a typed operand
   without a route is unchanged. One predicate for every caller (`lowerBigIntCarryingBinary`, `…Prefix`, `…Update`).
   A binary numeric operator with an operand that is no carrier (a Number, a string) asks for typed operands only:
   a BigInt beside a Number throws, and the Number lowering's ToNumber (step 3) throws that TypeError. So `v * 2`
   keeps its Number lowering and its Number result in every program.
2. **What the program's types take for a number** (`src/ir/dynamic/source-dynamic-provenance.ts`): to the checker
   `a * b` of two untyped operands is a number, and so is every local, call, member and `let` that holds it. The
   provenance therefore answers a numeric operator from its operands' own provenance (`mayBeBigInt`), in place of the
   constant "a number": the carrier where both operands may be the dynamic value. Only a member or a call a library
   file declares `number` (`s.length`, `Number(v)`) ends the question, so `Number(p) * TA.BYTES_PER_ELEMENT` stays a
   Number. A top-level `let`/`const` typed as a number asks the same question for its home (`storesCarry`).
   Reuses the contract table `NUMERIC_OPERATORS` and the walk every other rule of that module asks.
3. **ToNumber of a BigInt is a TypeError** (`src/ir/program/dynamic-value-kinds.ts`, `dynamic-value-chains.ts`): with
   step 1 no operator that should compute reaches ToNumber's BigInt arm, so the arm throws what §7.1.4 asks for
   instead of aborting. It joins the Symbol arm (`type-error`); the `abort` role and `BIGINT_ABORT.toNumber` are
   removed, not kept beside it. Where the compiler itself, not the source, turns a carrier into an f64 (an argument
   or a result with a numeric ABI), a BigInt is a named run-time abort (`numberRepresentation`): the TypeError there
   would be a wrong answer a program can catch. Unary `+` of a BigInt-typed operand is no longer refused on the Prepared lane
   (`refuseBigIntToNumber`).
4. **`Number(v)` reads ToNumeric** (§21.1.1.1): `realmToNumber` takes whether the call is `Number(v)` (`isNaN` and
   `isFinite` read ToNumber and throw) and, in a program that holds BigInts, lowers a carrier through one helper,
   `numberOfNumeric` (`src/ir/program/dynamic-numeric-operators.ts`, beside the other ToNumeric expansions):
   ToPrimitive with hint number, then a BigInt's decimal digits read as a Number, which is the correctly rounded
   value; anything else is ToNumber. `new Number(v)` and `Number` as a function value
   (`dynamic-wrapper-constructors.ts`) call the same function. No new realm row.
5. **ToPrimitive's hint** (`dynamic-value-chains.ts`): the numeric and relational operators of #8349 and #8377 asked an
   object's `[Symbol.toPrimitive]` with hint "default"; §7.1.3 and §7.2.13 ask with "number". `primitivesOf` takes the
   hint. (Moved to #8349 and #8377 on 2026-12-22; see "Review of PR 8469".)
6. **The int32 fast path** (`src/ir/numeric/i32-pure-bitwise.ts`, `from-ast.ts`; found by #8377's review): the
   question whether a bitwise operand may be a BigInt is the provenance's `mayBeBigInt` instead of the checker's type,
   so an untyped operand counts. The cache is keyed by predicate.
7. **A carrier operand of a nested bitwise operator** (`lowerBitwiseOperands`): `(id(5) & id(5)) | 0` stopped at
   "Phase 1 requires matching operand types for '&'", with Numbers too. On the Prepared path a carrier operand is now
   read by ToNumber after both operands have their values. A pair that may be BigInts never gets there (6).

### Acceptance criteria

- The 4 files pass; no file of the 336-file and 640-file lists that passed at the base stops passing.
- A program that holds no BigInt and compiled at the base compiles to the same bytes (measured, not argued).
- Ordinary Number code beside a `1n` keeps compiling and keeps its answers.
- The byte cost in programs that hold a BigInt is measured and stated.
- No program answers differently from node: a shape that is not reached stops by name (measured with a differential
  probe, below).
- Code quality: no new module, no second route predicate, no arm kept beside the one that replaces it
  (`abort` role removed), `from-ast.ts` grows only by call-site lines.

## Result

2026-12-22, base 94521f010d (#8377), this branch's final source. Census: `scripts/ir-census/prepared-census.mts
--harness real --jobs 2`, one run over both lists.

| Set               | Base                  | This branch           |
| ----------------- | --------------------- | --------------------- |
| 336 BigInt files  | 144 pass              | **153 pass**          |
| 640 control files | 402 pass, 238 skipped | 402 pass, 238 skipped |

No file lost. The nine gained: the four `{postfix,prefix}-{increment,decrement}/bigint.js`,
`unary-plus/bigint-throws.js`, `BigInt/prototype/toString/a-z.js`, `Number/bigint-conversion.js`,
`toFixed-tonumber-throws-typeerror-bigint.js`, `touint16-tonumber-throws-bigint.js`.

Bytes: see "Measured after the fixes"; the first version's numbers are superseded.

Differential probe against node (about 190 programs over operators, nesting, calls, locals, members, conversions and
hints): no program with a wrong answer that this branch introduces. Two wrong answers also occur at the base:
`BigInt64Array.BYTES_PER_ELEMENT` (the constructor is not held; the BigInt64Array slice) and `let i = 0; i = a > b`.

## Not done

- Compile time of long operator chains grows faster than linearly from about 400 terms, for `a + a + …` without a
  BigInt too and at the base as here (same times to within 3 %): #8444.
- `let i = 0; i = a > b; return i` over untyped operands does not answer the Boolean, at the base as here, without a BigInt
- `(a * b).toString()` on a Number whose type the checker does not know stops at the named gap "member read 'toString'
  of a number needs Number.prototype's properties", at the base as here.
- **JSON follow-up:** the serializer is #8363 (PR 8436). Once it is on main, SerializeJSONProperty still needs its BigInt
  steps: `toJSON` is looked up on a BigInt too, and a BigInt that remains is a TypeError.

## Review of PR 8469 (2026-12-22, at b534cb286e): plan of the fixes

1. **Number code beside a BigInt stopped compiling** (`h = -a`, `s += sq(i)`, a `let` at top level, ...): the operator
   answered the carrier, but the question that widens a local (`in-function`) returned before the prefix rule and never
   asked a call's result or a top-level binding. The same walk now decides both: `prefixCarries` runs for both
   questions, and in a program that holds BigInts `in-function` asks a call's result, a postfix operand and a top-level
   binding's home as the operators do. The locals' solver is re-entrant for it (a store's call asks another function's locals).
2. **`Number.isInteger` and its siblings** of a carrier: a tag test, then the test of the Number
   (`dynamicNumberTest`, `src/ir/static-predicates/lowering.ts`). The legalization's `tag.test` takes the number tag
   (`PROBED_KINDS`).
3. **Cost.** An operator site whose operands do not decide between Number and BigInt holds the operation of two Numbers
   and otherwise calls the operator's one function (`sharedOperatorHelper`), lifted by the mechanism that shares
   ToPrimitive (#7777). The site's answer is known to be a Number or a BigInt, so the next operator needs no ToPrimitive.
4. **Hint.** The change of bytes for two untyped relational operands without a BigInt is #8349's now; the relational
   operators had the wrong hint on main, the numeric ones since #8349.
5. A top-level number's home asks `storesCarry` with its own question of a value, so an unknown write list counts as a store.

### Measured after the fixes

2026-12-22, base 8321e6b40a (#8377 with the hint fix) for the bytes, 94521f010d for the reviewer's programs.

|                                                                                | Base                 | b534cb286e            | Now                                      |
| ------------------------------------------------------------------------------ | -------------------- | --------------------- | ---------------------------------------- |
| The reviewer's 27 Number programs beside a `1n` that match node                | 24                   | 6                     | 26 (the 27th is refused at the base too) |
| 28 further Number programs beside a `1n` (recursion, classes, closures, loops) | 22                   | not run               | 23, none lost                            |
| Module of one `a * b` beside a `1n`                                            | 65,208               | 71,373                | 71,455 bytes                             |
| 200 statement pairs in one function                                            | 155,449 bytes, 2.4 s | 655,216 bytes, 10.9 s | 295,750 bytes, 2.8 s                     |
| 200 chained functions                                                          | 201,458 bytes, 3.4 s | 492,559 bytes, 9.0 s  | 222,269 bytes, 3.8 s                     |
| Mandelbrot on Numbers                                                          | 5.8 ms               | 24.9 ms               | 11.6 ms                                  |
| Dot product                                                                    | 12.3 ms              | 18.2 ms               | 13.2 ms                                  |
| Bitwise loop                                                                   | 6.4 ms               | 12.6 ms               | 12.9 ms                                  |

The first two columns of sizes and times are the reviewer's, the last is this branch's on a loaded machine. **What remains:**
in a program that holds a BigInt a Number out of an operator over two untyped operands is boxed, about a factor of two in
arithmetic loops; and the first operator of a module brings 6 KB (its one function and the BigInt kernel). Both need a
walk that proves which values only Numbers reach, which is not built here.

Bytes over 159 test262 files: 99 of 99 without a BigInt are identical to 8321e6b40a; the 60 with one change by -9,357 to
+3,262 bytes, +1,107 together (0.01 %).

Census as above, both lists, this branch: 336 BigInt files **153 pass**, 148 fail, 35 compile_error; 640-file list 402
pass and 238 skipped; no verdict changed from or to a pass against b534cb286e.

## Re-check of PR 8469 (2026-12-22, at da22864425): what an operator answers and where it is stored

The re-check found programs in which an operator answered the carrier while its storage had stayed an f64, or the other
way round. Two solvers decided the two questions, each reading the other's unfinished answer.

### Plan of the fixes

1. **One least fixpoint for both questions** (#8471's `leastFixpoint`, `src/ir/analysis/least-fixpoint.ts`): "may this
   declaration carry the dynamic value" is asked for a result ("may-carry") and for a local ("in-function") by one
   instance with one interned key per question and declaration (`leastFixpointOfQuestions`). An unsettled key reads
   "no", every question is monotone, and nothing derived from an unsettled key is kept.
2. The locals' analysis (`source-dynamic-locals.ts`) takes that solver as a parameter in place of its own.
3. The int32 path, `Number(v)`, the comparisons and the host's static calls ask the same `mayBeBigInt` instead of
   `holdsBigInts`, so a site takes the BigInt route exactly where its operands may be BigInts.

### Results (2026-12-22, on #8377 at e6f9c89dba with #8471)

- Matrix of storages, operands and operators against node: Numbers beside a BigInt 234 of 234; BigInts 192 of 208.
  Two solver instances instead of one fail 6 of 37 programs.
- Mutually recursive functions and fields, asked from each member first: 36 of 36 (two instances: 32 of 36).
- **The 16 are refused by name**, at the base too, and none answers silently: a top-level `let` that starts as a BigInt
  and takes the result of an untyped operand (`let s = 0n; s = p - q`, `s = f(9n, 2n)`): "module binding s has no
  exact typed storage: unsupported".
- Census, both lists: 153 pass, 148 fail, 35 compile_error; 402 pass and 238 skipped. Gained 0, lost 0.
- Cost beside a BigInt, on Numbers, 8321e6b40a against now: Mandelbrot 5.4 to 10.9 ms, a bitwise loop 5.2 to 11.4 ms; 200
  functions with loops 203 to 341 KB and 5.05 to 7.5 s of compile time; 200 statement pairs 155 to 296 KB and 2.3 to 2.4 s; 200
  chained functions 201 to 222 KB. The dot product varies too much on this machine to state (11.7 against 11.4 to 15.9 ms).
  What remains is the packing of each intermediate Number: #8487.
- `+` keeps its own site here; #8474 gives it the same shape on main, whose `numbersOrShared` replaces the one of
  `dynamic-numeric-operators.ts` on merging.
- A BigInt that only arrives at run time (`f(BigInt(3))` into `s ^ v` with a Number `s`) is a TypeError the program can
  catch, for `^ & | << >> >>> - * / %` on either side; #8471 alone ends at the run-time abort. The message is ToNumber's
  ("Cannot convert a BigInt value to a number") where node says "Cannot mix BigInt and other types".
- `programDynamicContracts` passed its size limit when the two branches met: `propagatedResult` is a function of its own.

## Second re-check of PR 8469 (2026-12-22, at 1c4abe4938): compound assignments

`function f(a, b) { let s = 6; s -= a * b; return s; }` beside a `1n` aborted ("compound assign RHS has no numeric carrier"),
though `s = s - a * b` worked: `a * b` had become the dynamic value, and only the plain form converted one. The earlier matrix
used `+=` as its one compound form, which hid it. The limit stated for `s -= v` had the same cause.

### Plan of the fixes

1. **One rule** (`compoundWriteAdmissible`, `src/ir/analysis/operand-admissibility.ts`): a Number slot takes a dynamic
   right side for every operator but `+=`, whose result may be a string. The lowering's existing ToNumber
   (`numericReaderOperandToF64`) converts it after both sides are read, for the plain and the compound form.
2. **`**`** converts its operands itself (`emitExactNumericExponentiation`), so `s ** (a * b)` and `s **= a * b` agree. Where
   the checker does not prove a number (`s **= v`), the named refusal stays: #8473.
3. **A local takes what a function value answers** (`dispatcherResult`, `source-dynamic-provenance.ts`): a call of a
   nested function or a closure answers the dynamic value in its own function's view, so `let r = 0; r += g()` widens `r`
   as a method call does. Found by the async lane; refused on main and with #8471, also without a BigInt.
4. **What a library file declares `number`** ends the question no more for a member of `Number` (`c.valueOf()` of a BigInt is
   the BigInt), a member of a built-in object the program may have replaced (`Math.abs = …`; `foldsBuiltinMember`), or a
   global function it may have replaced. Nor for a member of a receiver that may be the dynamic value: in
   `function f(s = "") { return s.length * s.length; }` only the default makes `s` a string, and `f({ length: 2n })` is `4n`.

### Results

- Every compound operator, over eight kinds of storage (local, as a value, captured, property, element, class field,
  top-level `let` and `var`), answers as node with Numbers beside a BigInt, except `s **= v` and `v **= 2` with an untyped
  `v`, which stay named aborts (#8473); `**=` on a member has no dynamic form, at the base neither (#8473).
- `let r = 7; r op= g()` with a nested function or an arrow `g`, and `r = r + g()`, answer as node for all twelve
  operators without a BigInt.
- `s -= v` with an untyped `v` works, in programs without a BigInt too. A BigInt that arrives there is the catchable
  TypeError, after the slot and the right side are read; the slot keeps its value.
- Two tests asserted what now works and are adapted: in `issue-8049` the function with `d -= arr[0]; p *= arr[1]` was one
  abort (the slot `p` it found belonged to a number formatter), and in `issue-8433-prepared-lexical-cycles` a refused `a ** 2`
  was the proof that `a` is dynamic; the type of the binding's global is now.
- Census (2026-12-22, main bb1f46a320): 153 of the 336 BigInt files pass, 402 of the 640 control files (238 skipped), 0 lost.
- `c.valueOf()` on a Number whose type the checker inferred stops at the run-time abort, at the base too.
- `s -= { valueOf() { … } }` with the object literal itself, or a `const` that holds it, stays a named run-time abort ("compound
  assign RHS has no numeric carrier (got externref)"); `s = s - { … }` and the same object through a parameter work.

## Third re-check of PR 8469 (2026-12-22, at 7d3f9bee53): a called function's own result contract

Point 3 above took every callee but a top-level function of the same file as dynamic. An annotated nested function lowers
its result as f64 or i32, so `function g(x: number): number …; let r = 0; r = g(n); return r;` aborted where the base answered,
and an imported function that computes a number cost the local its f64 slot (20 to 37 ms for 5 million rounds).

### Plan of the fixes

1. **One question** (`resultCarries`, `source-dynamic-provenance.ts`), asked for a call in both views; it replaces
   `callCarries` and the second copy of its rule in `dispatcherResult`. A top-level function answers by its result contract
   (`mayCarry`, a key of the one fixpoint), a closure by its all-dynamic signature (`allDynamicClosure`): annotated is typed.
2. **`sourceFunctionCallee` follows an import** to the declaration of the other file. The result contract and the parameter
   contract of an imported function are then those of a function of the same file.
3. A callee no source declares (`g.bind(…)`, `Array(3)`) stays dynamic, except the conversions lowered to a primitive.
4. Code quality: no second predicate for calls; the views of a call differ in nothing but the member rule.

Agreed with the lane of #8532, whose PR needs the same question: this version stays, and its spread rules are added to it.
#8609 (an unannotated closure's result) is solved here.

### Results

Measured 2026-12-22 at 3b809860a3 (8431 at e6f9c89dba, 8397 at 5f0a7cdceb, 8471 at 2ff4bf7382, main 7220feebbe) against the merge
of those predecessors alone.

- The 26 TypeScript programs of the check: every one answers as before this PR, or answers where it aborted (three).
- `r = g(n)`, `r = g(r)` and `let a = g(3)` with an imported `g` that computes a number aborted before this PR ("a dynamic value flows
  into number"). They answer now, with f64 slots, as an import under another name and a namespace member do.
- The sum over an imported `g` compiles to the same module as before this PR, byte for byte.
- Not solved: a function called where it is written, with a typed result around it (`let r = 0; r = (() => 3)(); return r;` in a
  function annotated `: number`), aborts as before this PR.
- Bytes: 805 of 805 fixture programs and 99 of 99 test262 files without a BigInt are identical.
- `issue-7354-f0-dead-top-level-bindings` pinned the run-time abort of `+globalThis`, which main 7220feebbe answers (NaN): the row now
  asserts the answer.

## Anew on main (2026-12-23)

The PR's history held #8471, which another PR now continues. Two branches that share a history undo each other's files without
a conflict as soon as one of them drops the shared part. So the change stands anew, as commits on top of #8734 (main 3d4df07838).

### Plan

- **The walk** (`source-dynamic-provenance.ts`): main's `leastFixpointOfQuestions` (#8633) is the one solver; `mayBeBigInt`, `mayAnswerBigInt`
  and `resultCarries` stand in main's walk. `sourceFunctionCallee` follows an import only where the caller asks for it.
- **The shared operators**: main's `numbersOrShared` (#8474) replaces the site of its own that `dynamic-numeric-operators.ts` had; `sharesOperators`
  is the one condition, for `+` too, and `sharedOperatorHelper` the one rule for a shared function's name.
- **Dropped**, because main has it: the solver and its tests, a dynamic right side of a compound assignment (#8633), general `**`
  (#8473).
- **`lowerBitwiseOperands`** is the text of #8433's PR 8699, unchanged: a dynamic operand of a bitwise operator is converted after
  both have their values. Needed here, since more operands are dynamic: `let s = 7; s &= -(-q)` beside a BigInt would abort.
- Not used: the storage rule of #8433 and the spread rules of #8532.
- Quality criterion: no second predicate beside main's, no new module, `src/` grows by less than 350 lines.

### Results (2026-12-23, against #8734 at 32c8cf1e0d)

- A top-level `let` that starts as a BigInt takes the result of an untyped operand now (main's #8633); the 16 rows that pinned the
  refusal are ordinary rows of the matrix. `**=` on a member works too and is no longer left out.
- A function value that no source declares (`g.bind(…)`, `mk()()`) answers the dynamic value, except a built-in or an annotated callee.
- One test had left `Math.abs` replaced in the test worker, where the compiler then used it; it runs in a realm of its own.

### Review of 5e8f0e1814 (2026-12-23): two losses, fixed

- **A top-level `let` that a function writes was taken for an int32.** The proof reads the module's initialization, which does not hold
  the function declarations beside it, so `let h = 0; function f(x, y) { h = x * y; } f(6, 3); h | 0` narrowed the carrier as an f64 and
  `compile()` threw. Without a BigInt the same gap gave a wrong answer on main: `h = 4294967297` in the function made `h | 0`
  2147483647 instead of 1. `writtenInTopLevelFunction` takes such a name out of the proof; a name whose home is dynamic is out too,
  which a function with a literal direct `eval` also makes it (`compile()` threw there
  without a BigInt; the `eval` call itself is a named abort now, as in a program without such a read).
- **A replaced String or Array method was trusted to answer a number.** `libraryNumber` believes a method call of a receiver other than a
  built-in global only in a program that cannot replace such a method (`keepsMethods`).
