---
id: 7668
title: "Prepared IR path: three typing tiers (proven, guessed with a guard, dynamic) instead of refusing"
status: ready
sprint: current
created: 2026-11-29
updated: 2026-11-29
priority: critical
horizon: xl
feasibility: hard
reasoning_effort: high
task_type: architecture
area: ir, compiler
goal: ir-full-coverage
depends_on: []
related: [7354, 7667, 7579, 7557]
---

# #7668 — Three typing tiers on the Prepared whole-program path

A plan, not code. Slices are named S1…S8 and T1…T4; each becomes its own issue and PR.

## Problem

The Prepared path (#7354) has static types where it can prove them and a dynamic value (an `externref` carrier)
for some of the rest. Where a static contract meets a value it cannot prove, it **refuses the whole program**.

Measured at main `4726d385` (CI run 46208006641, ES5 scope, standalone, IR required):

| pass | fail | compile error | timeout | total |
| ---: | ---: | ---: | ---: | ---: |
| 3,688 (40.8 %) | 1,107 | 4,198 | 36 | 9,029 |

Source of every count below: the CI reason tables of that run and a 38 % local sample of the same commit
(3,437 files, made 2026-11-29). Counts marked "~" are the sample scaled by 2.627. Nothing was re-measured for
this plan; no code-size figure below is measured (all are estimates from instruction encodings).

### The 30 largest first-stop groups, classified

They cover 4,259 of the 5,341 non-passing files (80 %).

| class | meaning | groups | files | share |
| --- | --- | ---: | ---: | ---: |
| **P — cannot prove** | a static contract met a value or binding that is not proven; a tier downgrade removes the stop | 4 | 433 | 10 % |
| **O — floor operation missing** | the value is already dynamic; the dynamic value has no arm for the operation (compile gap, run-time abort or trap) | 7 | 794 | 19 % |
| **N — name not provable** | the binding cannot be resolved statically (undeclared name, implicit global, `with`, the global object) | 6 | 638 | 15 % |
| **F — provider or feature missing** | no tier helps: RegExp, eval, Date, JSON, `Function` as a value, statement shapes | 13 | 2,394 | 56 % |

- P: empty array escapes (141), vec for array literal (137), `Function` not pristine (105), element type string (50).
- O: `__call_fn_method_N` trap (~221), `__js_value_unsupported_at` (~210), function member read needing
  `Function.prototype` (86 + 64), `arguments` beyond `length` (109), `findOwn` trap (~53), `Object.preventExtensions` (51).
- N: `globalThis` (286), user identifier not in scope (~137 + 56), `with` (75), undeclared assignment (~45), sloppy
  `this` of a direct call (~39).
- F: `Function` not in scope (931, of which 827 are `propertyHelper.js` line 31), RegExp (375 + 166 + 73), eval
  (232 + 151 + 91), Math (88), Date (66 + 59), JSON (64), nested `var` in module-init (63), tail statement (35).

**Behind the first stop.** 827 files stop at `propertyHelper.js` line 31 (class F, #7557 / #7560 in flight). With
that line stubbed, 583 of the 899 files were probed: 250 stop at "a dynamic value flows into `boolean | undefined`",
158 at "empty array escapes", 24 at "cannot register vec", 72 at "`Function` not pristine", 56 compile. Scaled to
899: **~666 more class-P stops** (~385 + ~244 + ~37) are hidden behind the harness.

**What this says.** Class P is ~433 first stops plus ~666 hidden ones: about 1,100 of 5,341 files (a fifth). It is
the largest *single rule* that fails, but not the majority. Classes O and N are the same owner decision seen from
the other side: the dynamic tier is incomplete. Class F is outside this plan. So "three tiers" is mostly "finish
tier 3", and the order of slices follows that.

## Decision

Project lead, 2026-11-29: **three tiers.** Where a type can be **proven**: static types. Where it can be
**guessed**: static types with a deopt guard. Where neither: **dynamic**. "Cannot prove" never refuses.

Reference looked at: NightMonkey (an optimised track that follows predicted types, a generic track as the
correctness floor, guards between them, one-way "fuses" for assumptions about built-ins). Its warnings apply here:
more multiversioning "did not converge well"; a hand-kept exception list was "a correctness boundary". We have no
engine underneath: the generic track is our own code.

## Design

### 1. Definitions

**The unit of tiering is the home**: one storage location or allocation site. Homes are: a script `var`, a
function-level local, a capture cell, a parameter, a function result, an allocation site (array or object literal),
and a built-in binding (`Math`, `Function`, a prototype method). An expression has no tier of its own; its type
follows from the homes it reads. A function has no tier; its signature is the homes of its parameters and result.

- Why: the representation is chosen per storage location, and the code that decides it today already works per
  home (`sourceDynamicProvenance`: `scriptVarHome`, `localCarries`, the parameter and result contracts).
- Rejected: **per function** (NightMonkey). One unprovable local would make every value of the function dynamic,
  or need a second body. **Per program region**: needs frame transfer at the region edge, which Wasm cannot do.

| tier | a home is in it when | representation | what a use may assume |
| --- | --- | --- | --- |
| 1 proven | every write the program can make is seen and typed (obligations below) | typed: `f64`, `i32`, native string | the type, with no check |
| 2 guessed | all *seen* writes agree on one primitive type, an *unseen* write route exists, and the guess pays | typed slot plus carrier slot (§3) | nothing without a split |
| 3 dynamic | anything else, and anything the analysis does not model | the carrier | only the admitted kinds |

**Tier 1 obligations, as they are today** (unchanged by this plan):

| home | proof | where |
| --- | --- | --- |
| script `var` | `number` or `boolean`; every read follows the initializer; no stored value may be dynamic; one startup source | `module-binding-script-var-home.ts` |
| local | typed by its first value or a syntactic annotation; no later store of another type | `source-dynamic-provenance.ts` (`localCarries`), from-ast |
| parameter | a syntactic TypeScript annotation; an untyped one is dynamic | `source-dynamic-contracts.ts` |
| result | annotated; or the body always returns and no returned value may be dynamic | `uncheckedResult` |
| direct call | the callee's binding is never rewritten | `preparedBindingRewritten` (H2 invariant) |
| built-in binding | no source declares or assigns the name, no global alias writes it, no sloppy `this` escapes | `builtin-global-binding.ts` (pristine) |
| allocation site | none on this lane: every literal is the realm's (object, and array after #7579) | `preparedRealmLiteral` |

**What counts as a guess (tier 2).** Evidence, in order of strength:

1. Every seen write of the home stores one primitive type, but an unseen route exists: the hoisted `undefined`
   before the initializer, or a write through the global object.
2. Every seen direct call passes one primitive type for a parameter, but the function is also a value.
3. Every `return` of an unannotated function agrees, but the body can run off its end.

Not evidence: the checker's type of a member read (`o.x`), of a call through a value, or of anything a lib
declaration types. JSDoc is not evidence either while #7667 holds (open question 3).

**A guess is not worth taking** when: the type is a string (a string is already its own carrier payload, so
tier 3 costs it nothing); the home has no typed consumer (it is only passed on, stored or used as a receiver); the
home is captured in a cell; or the value carries identity (an object, array or function: see invariant I5).

### 2. The dynamic floor first

Tier 3 must express every ES5 value and operation, or a downgrade only moves the refusal. Gaps found by reading
(counts are first stops at `4726d385`):

| # | gap | evidence in the source | files |
| --- | --- | --- | ---: |
| a | array literals and computed keys have no dynamic form on main | from-ast vec refusals; `dyn.member_get with a computed key` | 366 + 35 |
| b | no checked crossing from the carrier into a typed contract, except a number | `refuseImplicitDynamicFlows`; `gap("unbox of tag …")` | ~385 hidden |
| c | a method call on a receiver without a dispatcher arm **traps** | `unreachable` in `__call_fn_method_N` | ~221 |
| d | about 28 named run-time abort arms in the legalization | `abort(…)` in `program/dynamic-*.ts` | ~210 |
| e | a function's members reached through `Function.prototype` | `dynamic-member-access.ts` gap | 150 |
| f | `arguments[i]` beyond the passed count | from-ast abort | 109 |
| g | names: undeclared read, implicit global, `with`, `globalThis`, sloppy `this` | from-ast "not in scope" | ~638 |
| h | a built-in binding that is not proven pristine has no dynamic read | `literal-dynamic-code.ts` `NOT_PRISTINE` | 105 |
| i | `Object` statics not reachable (`preventExtensions`, `isExtensible`, `keys`, `isFrozen`, …) | "not reachable on this path yet" | ~208 |
| j | the realm's own-property query traps on an object it holds partially | `unreachable` in `findOwn` | ~53 |
| k | values the carrier cannot hold: a closure with a typed signature, a composite type holding the dynamic value, a thrown value outside the kinds | `coerce.to_externref of … closure`, `on a value of composite type` | ~25 |
| l | closures that still need annotations | "closure must have a return type annotation" | 22 |
| m | three operations refuse for a whole program that names `Symbol` | `namesSymbol` gaps | not counted |

Gaps c and j break the soundness rule today (a trap where JavaScript throws or answers). They are bugs, not gaps.

### 3. Guards and deopt in WasmGC without OSR

| option | what it is | cost | a failing guard mid-function |
| --- | --- | --- | --- |
| (a) write guard + global fuse | typed home; a one-way global flag set by any untyped write; uses check the flag | one mutable `i32` global per assumption; ~6 bytes per use plus the slow arm | needs a slow arm at every use anyway |
| (b) entry guard + generic twin | two bodies per guessed function | the whole body twice | only safe at entry; later it needs a continuation we cannot build |
| (c) guard at the use, inline slow arm | typed arm and floor arm in one body | ~12 bytes per guarded use (estimate), plus the floor call | nothing to transfer: the slow arm finishes the operation |

**Recommended default: (c), with the home held as a pair.** A guessed home is a typed slot, a carrier slot and a
discriminant. A write stores into one slot and sets the discriminant. A use is a split:

```
%r = guess.split %x                              ;; %x : guess<f64>
       proven  (%n : f64)     { f64.mul %n, 2 }  ;; typed arm, no allocation
       dynamic (%d : dynamic) { dyn.to_number %d ; f64.mul …, 2 }   ;; the tier-3 operation
```

```wasm
local.get $x_is_num
if (result f64)  local.get $x_num
else             local.get $x_dyn  call $to_number   ;; may run valueOf, may throw: JavaScript's answer
end
```

- **Why (c).** The fast arm keeps numbers unboxed, which is the real cost of tier 3 (a box allocates). No second
  body. No frame transfer. The slow arm is code tier 3 has to have anyway.
- **Continuing after a failed guard.** Nothing is re-materialised. No assumption is shared between values: each
  guessed value carries its own discriminant and is checked at its own use. The slow arm writes its result into the
  result home, which is typed where the operation's result type does not depend on the operand (`*`, `-`, `<`,
  `!`, `|`), and a pair or dynamic where it does (`+`, a member read, a call).
- **When (a) applies.** An assumption with no value at the use: a *folded* built-in (`Math.pow(a, b)` reads no
  binding; a `Function("…")` or `eval("…")` literal is compiled ahead). One fuse per built-in binding, set by the
  realm's write path for that key, which is one function in our own runtime. The folded site checks the fuse; its
  slow arm is the generic lookup and call, or a named abort where tier 3 has no such operation yet. The
  radix guard in `number-to-string-radix.ts` already has this shape.
- **When (b) applies.** Not in the first version. Later, at most ONE generic twin per function, and only for a
  parameter guess that feeds a loop, after a measurement. #7580 measured 197 KB and 50 s when identity ladders were
  inlined per site; duplication does not scale on this path.
- **Rejected as default: (b).** It doubles code, guards only what is known at entry, and is the multiversioning
  NightMonkey warns about. **Rejected: (a) for values.** A fuse says "some write was untyped"; the reader still
  needs two arms, so it is (c) plus a global.

### 4. Soundness

The rule stays: never a wrong value, never a trap where JavaScript throws catchably, never invalid Wasm, never an
exception out of `compile()`. Refusing or a named run-time abort stays acceptable.

- **I1 Monotone and fail-closed.** The tier decision only moves a home down (1 → 2 → 3). A construct the analysis
  does not model is dynamic. This is how `carries` already works.
- **I2 One source of proven types.** Lowering never derives a typed home from the checker itself; it asks the
  tier decision.
- **I3 A guess is a type, not a flag.** The IR has `guess<T>` next to `T`. No typed instruction accepts a
  `guess<T>` operand. The only consumers are `guess.split`, a move, and a store into a guessed or dynamic home. The
  IR verifier rejects anything else. Forgetting a guard is then a verifier error in the build, not a wrong value,
  and no list of "sites that must check" exists to go stale.
- **I4 One guard owner per assumption.** A value guess is owned by the split that consumes it. A fuse is owned by
  the realm's write path for its key; a folded site names its fuse in the instruction, and the build fails if a
  named fuse has no registered setter.
- **I5 Identity is never converted.** A crossing converts primitives by value (box, checked unbox). An object,
  array or function is never re-represented at a crossing; its allocation site is downgraded instead. So no
  composite home is ever tier 2.
- **I6 The floor does not trap.** An operation the floor lacks throws what the specification throws, or is a named
  abort (`js.value.unsupported_at`). Never a bare `unreachable`.

### 5. Cost

- **Tier 1 is untouched.** A program in which every home is proven today compiles to the same bytes. Each slice
  proves it with sha256 over a fixed set of provable programs, before and after.
- **Tier 2** may cost one extra slot and a discriminant per guessed home, and ~12 bytes per guarded use (estimate),
  with no allocation on the typed arm. A guess whose home has no typed consumer is not taken.
- **Tier 3** costs code where there was none. Each dynamic operation is a call into ONE shared body per program,
  never an inlined ladder per site. A number written to a dynamic home is boxed (one allocation).
- A slice states its prelude growth; the bar set by #7557 is ≤ +8 KB and ≤ +0.7 s for the harness prelude.

### 6. Where it lives

| layer | module | role |
| --- | --- | --- |
| selection | `src/ir/source-dynamic-provenance.ts` | **the one tier decision**: `tierOf(home)` answers proven / guessed / dynamic with the reason. It already owns homes, `carries`, and the parameter and result contracts |
| selection | `module-binding-script-var-home.ts`, `builtin-global-binding.ts`, `array-element-inference.ts` | proofs the decision calls; none of them refuses any more |
| lowering | `src/ir/value-crossing.ts` (new) | the one crossing: into the carrier, and checked out of it |
| lowering | `src/ir/from-ast.ts` | asks, never decides |
| program | `program/dynamic-value-kinds.ts`, `dynamic-value-legalization.ts` | the checked unbox as one more `Record` over `CarrierKind`; the floor's operations |
| core | `core/types.ts`, `core/nodes.ts`, the verifier | tier 2 only: `guess<T>`, `guess.split` |
| program | `program/guess-legalization.ts` (new, tier 2 only) | rewrites `guess<T>` to its pair before the backend |
| backend | none for tier 3; the realm's write path sets fuses for tier 2 | |

**Replaced.** `refuseImplicitDynamicFlows` (`source-dynamic-contracts.ts`) becomes the crossing plan: the same
walk, but its result is a checked unbox instead of a throw. `landsInCarrier` and `dispatchedArgument` become
questions to `tierOf`. The `NOT_PRISTINE` refusal becomes a downgrade of the built-in binding.

**What `from-ast.ts` loses** (17,058 lines on main; it must shrink in S2 and never grow): its eight boxing helpers
(`boxVecToDynamic`, `boxDynamicStoreOperand`, `boxForDynamicModuleStorage`, `boxMixedConditionalArm`,
`boxReaderOperand`, `boxConcreteToDynamic`, `boundaryBox`, `coerceReturnValue`) fold into `value-crossing.ts`. The
"different types" refusals of `?:` and `??` become a join through it.

**Code-quality criteria for every slice.** One decision point (no second predicate that answers "typed or
dynamic"); every per-kind rule is a row of an existing `Record` over `CarrierKind`; no new IR→runtime import edge;
`from-ast.ts` does not grow; no census rows, receipts or pins (#7380).

## Slices

Ordered by files unblocked. Deltas are **estimates** of first stops removed, not of passes: a file whose first stop
goes away may stop again later. Each slice: node agreement with a hand-made wrong twin, 0 wrong values, 0 invalid
Wasm, 0 exceptions out of `compile()`, ordinary pipeline byte-identical.

**Not slices of this plan (class F, in flight or elsewhere):** #7557 / #7560 (931), #7667 (~385 hidden), #7666
Math (88), RegExp (~614), eval (~474), Date (~125), JSON (~87).

| slice | what | first stops removed (estimate) | acceptance directory | needs tier 2 |
| --- | --- | ---: | --- | --- |
| S1 | **Tier-3 arrays.** An array literal is the realm's array; computed keys. Already built as #7579 (unmerged). No guard | 366 + 35, and ~281 hidden | `built-ins/Array` no-include files: no pass lost; the five array refusal texts reach 0 rows | no |
| S2 | **One tier decision, one crossing.** `tierOf`; `value-crossing.ts`; the checked unbox; closures without annotations get the all-dynamic contract (gaps b, k, l) | ~25 on ES5, and every TypeScript program that passes `any` into a typed contract | `language/expressions`, `language/statements`: no pass lost; `from-ast.ts` shrinks | no |
| S3 | **No trap in a method call.** A receiver without an arm goes through the realm's [[Get]] and Call, or throws TypeError (gap c). Starts by grouping the 221 rows by method name | ~221 | `built-ins/String/prototype`, `built-ins/Array/prototype` | no |
| S4 | **Dynamic names.** An unresolved read looks the name up on the global object and throws ReferenceError; a sloppy undeclared write creates the property; `globalThis` and script `this` as values (gap g, without `with`) | ~330 of 638 | `language/expressions/*assignment*`, `language/identifier-resolution`, `language/types/reference` | no |
| S5 | **Function objects complete.** Members through `Function.prototype`; `arguments[i]` beyond the count (gaps e, f) | 150 + 109 | `built-ins/Function`, `language/arguments-object` | no |
| S6 | **Abort arms.** The abort arms and the `findOwn` trap, by frequency (gaps d, j, m) | ~263 | `built-ins/Object`, `built-ins/Array/prototype` | no |
| S7 | **`Object` statics on a dynamic value** (gap i) | ~208 | `built-ins/Object/{freeze,isFrozen,keys,preventExtensions,…}` | no |
| S8 | **Built-in bindings that are not pristine.** A named call reads the binding and takes the identity ladder of #7557; a `Function` / `eval` literal site is the dynamic-code provider's (gap h) | 105 (72 in `fnGlobalObject.js`) | `annexB/language/eval-code`, files that include `fnGlobalObject.js` | no (a fuse is optional) |

S2 has the smallest count and is second on purpose: every later slice asks `tierOf` and crosses through the one
module. Without it S3 to S8 each add one more scattered check, which the quality rule forbids.

**Tier 2 slices** (performance only):

| slice | what | acceptance |
| --- | --- | --- |
| T1 | Measure first: three numeric kernels at tier 3; box allocations and time. Sets the bar a guess must beat | a number per kernel; no code merged |
| T2 | `guess<T>`, `guess.split`, the verifier rule (I3), `guess-legalization.ts`; no producer yet | a hand-built IR function with an unguarded use fails verification |
| T3 | Guessed numeric locals and script `var`s (evidence 1, then 2 and 3) | the T1 kernels; every tier-1 program byte-identical |
| T4 | Fuses for folded built-ins (option a) | a program that rewrites `Math.pow` mid-run agrees with node |

**Does 100 % ES5 need tier 2? No.** Correctness needs tiers 1 and 3 only; no slice S1 to S8 needs a guard.
**Recommendation: tier 2 waits until ES5 is at 100 % on this path.** Until then a guess adds a second
representation to every operation that is still being written, and a wrong guard is a wrong value. The one thing to
do now is to keep the door open: `tierOf` returns three outcomes from S2 on, with "guessed" never produced.

## Interactions with work in flight

| work | relation | what changes for it |
| --- | --- | --- |
| #7667 JSDoc is not a contract | Agrees with tier 1: a comment proves nothing. It parses the lane's sources without JSDoc, so the checker never sees a tag | Nothing. If JSDoc ever becomes tier-2 evidence, a separate syntactic reader supplies it; the checker stays blind to it |
| #7579 array literals | Its realm array **is** the tier-3 array, and S1 is that work. On this lane no tier-1 vec exists | Nothing to rebuild. Its `preparedRealmLiteral` (constant true on the lane) becomes the answer of `tierOf` for an allocation site in S2. A typed vec is a later tier-1 addition with an escape proof, never a guess (I5) |
| #7557 / #7560 built-ins through values, `bind`, `apply` | The identity ladder is option (c) applied to a built-in: test the identity, else the generic call. The pristine analysis is the tier-1 proof for a folded call; a fuse would be its tier-2 form | Nothing now. S8 reuses `heldBuiltinRungs` for a named call of a non-pristine binding; it must not add a second route |
| eval and `arguments` (other lane) | Dynamic code and a mapped `arguments` object are unseen write routes. The H2 invariant lists them and each refuses at its own site today | When that lane admits a route, it reports the reachable bindings to `tierOf` as a downgrade reason; it does not choose a representation itself. S4's global-object lookup is the environment record eval needs (open question 5) |
| #7380 no receipts or pins | Unchanged | Tier tests assert node agreement or "refuses" / "aborts", each with a wrong twin |

## Open questions for the owner

1. **Does tier 2 wait until ES5 is at 100 % on this path?** Recommended: **yes**. Only T1 (a measurement) may run
   earlier.
2. **A TypeScript annotation meets a dynamic value.** A: the annotation stays a contract; the crossing is checked
   and a mismatch is a named run-time abort. B: the annotation becomes a guess and the home is downgraded.
   Recommended: **A**. B makes every typed program slower the moment one `any` reaches it.
3. **May JSDoc become tier-2 evidence later?** Recommended: **yes, as evidence only**, read outside the checker,
   after T3. Never tier 1.
4. **Generic twin bodies (option b)?** Recommended: **no** in the first tier-2 version; revisit with T1's numbers,
   and then at most one twin per function.
5. **Who builds the global object as the dynamic environment (S4)?** A: this umbrella. B: the eval lane.
   Recommended: **A**, because 330 files need it without any `eval`, and eval then reuses it.
