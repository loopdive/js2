---
id: 7987
title: "Typed values in bodies: fields, locals and results lowered by proved type"
status: ready
created: 2026-12-15
updated: 2026-12-15
priority: high
horizon: l
feasibility: hard
task_type: performance
area: compiler
sprint: current
goal: performance
parent: 7682
related: [7985, 7986, 7988, 7989, 7991, 7994, 7998, 7981, 7983, 7984, 7996, 7144, 7354, 3521]
assignee: "ttraenkler/claude-perf"
reasoning_effort: max
---

# Typed values in bodies: fields, locals and results lowered by proved type

Acorn's source has no types, so the compiler treats every value as "could be anything" and asks at run time
what it is. The whole-program facts of #7985 will prove, for many expressions, that the value is always a
number, a string or a boolean. This issue builds the part of the front end that uses such a proof: an operator
on two proved numbers becomes the machine operation, a proved local is a machine number instead of a boxed
value, and a property access carries its proof to the back end. It changes no compiled output until a proof
source is plugged in. Before #7985 lands it is driven by hand-written proofs in tests, and each of them is
checked at run time. One cost it removes: Acorn's loop test `this.pos < this.input.length` is 510 lines of Wasm
text with 51 runtime calls today.

Three terms. A **carrier** is a value whose kind is not known at compile time (`this.pos`: an `anyref` that may
hold anything). **Narrowing** takes the typed value out of a carrier that is proved to hold one (one `unbox`).
An **abort body** is what the test262 entry makes of a function the front end cannot lower: a function that
aborts when called (`var n = 5; n.toString(16)` is one today). In production that compile fails.

All `file:line` are at main `c44cbb9c41` (2026-12-15). Evidence per claim, the answers to the child brief's
questions and the rejected alternatives are in `7987.notes.md`.

## Problem

`acorn.mjs:5522`, the loop of `skipSpace`: `while (this.pos < this.input.length)`. In the raw module of main
`c44cbb9c41` this condition is lines 453 to 962 of the printed function: 510 lines, 52 call instructions.

| Part of the condition | Call sites | Why |
| --- | --- | --- |
| A source-shape scanner in front | 1 | not this issue |
| Two reads, `this.pos` and `this.input` | 2 | Session B's layout reads |
| `.length` of a value not known to be a string | 20 | a kind chain, then a generic Get |
| ToPrimitive of each side of `<` | 16 | either side could be an object |
| The comparison | 13 | ToNumber of each side, and an arm for two strings |

Four causes, all in the front end:

1. **An operator picks its arm from the lowered operand types.** `lowerBinary` (`src/ir/from-ast.ts:14649`)
   takes the dynamic arms as soon as one operand is a carrier (`:14773-14798`). `this.pos` lowers to
   `dyn.member_get`, always a carrier. Nothing can tell the operator that the carrier holds a number.
2. **"Is this provably a number, a string or a boolean" is asked in four places with different sources**:
   `typedValueEvidence` (`:3539`), `proveAdditiveOperand` (`:14076`), `proveUnboxedNumberLocal` (`:14319`) and
   a lambda in `src/ir/program-source-units.ts:289-293`. They ask the TypeScript checker, which says `any` for
   JavaScript, or parameter facts. None can take a whole-program proof.
3. **A local assigned from a carrier is a carrier for life.** `sourceDynamicLocals`
   (`src/ir/source-dynamic-locals.ts:49`) widens a local when one later store is evidently dynamic, so
   `var j = 0; j = this.pos` boxes the `0` and every later number stored into `j`.
4. **Typed primitives are not total.** A number, boolean or string local compiles at fewer positions than a
   carrier does (Measurement, probe). Typing more values as things stand turns working functions into aborts.

## Measurement

| What | Figure | Source |
| --- | --- | --- |
| The loop condition above | 510 lines, 51 runtime call sites | `wasm-opt --print` of `perf-main-c44cbb9c/.tmp/acorn-perf/acorn.wasm` (raw, `c44cbb9c41`), printed 2026-12-15 |
| Function entries per warm self-parse | 21,797,346 | census `perf-main-c44cbb9c/.tmp/census/census.json`, 2026-12-15T17:25Z, `c44cbb9c41`, raw module, Node v22.23.5 |
| Kind tests called from Acorn's own functions | 4,190,981 | same census |
| `__unbox_number` / `__box_number` / `__box_boolean` entries | 503,272 / 345,355 / 485,194 | same census |
| `__unbox_number` by exit: small integer, boxed double, any other kind | 496,263 / 7,009 / 0 | same census, `helperExits` |
| `__is_truthy` / `__js_strict_eq` entries | 1,174,433 / 577,197 | same census |
| Relational operators: executions, share with two numbers | 1,736,478 at 166 sites, 100 % | run-time observation, `.tmp/acorn-plan/dynamic-facts/report.md`, 2026-12-15, head `28614f8312` |
| Arithmetic and bitwise; `+` and `+=` | 411,721; 158,850 (87.9 % int with int, 12.1 % string with string) | same report |
| Equality, four operators | 866,120 at 298 sites; one kind on both sides 94.8 % (int 49.5 %, object 34.1 %, string 11.0 %) | same report |
| `case` labels | 742,963 at 117 sites; int 81.6 %, object 15.6 %, string 2.9 % | same report |
| Micro-tokenizer: untyped source, same algorithm typed, V8 | 28.5 ms, 6.1 ms, 0.88 ms; entries per run 15,146,086 untyped, 3,478,654 typed | times: brief, main `28614f83`, 2026-12-15, Node 25.9.0, O4, median of 300. Entries: the plan of #7986 (`plans/7986-acorn-tracked-benchmark.md:68`), the same raw modules. Neither re-run |

The report's shares are observations of one run, not proofs: they bound what the consumers below can take.
**No static coverage figure exists**: the #7985 prototype runs on Acorn with no observation outside its facts,
but its coverage report is not written (`.tmp/acorn-plan/facts-proto/NOTES.md`, 2026-12-15 18:44). So the yield
on Acorn is open, not estimated. The 6.1 ms source uses number globals instead of fields
(`lexer-scalar.ts`), so it bounds "every value typed", not this issue alone.

Probe at `c44cbb9c41`, 2026-12-15 (`plans/scratch/7987/typed-use-probe.mjs`, `typed-slot-probe*.mjs`; a method
on a constructor function, compiled through the Prepared test entry): the same use with the local typed by its
initializer (`var n = 5`) and as a carrier (`var n = this.p`). Every carrier variant lowers. The typed one is an
abort body at seven positions:

| Position | Example | Refusal |
| --- | --- | --- |
| Member read | `n.constructor`, `b.constructor`, `s.constructor` | `from-ast.ts:6398-6401`, `:6216-6224` |
| Method call | `n.toString(16)`, `n.valueOf()`, `n.hasOwnProperty("x")`, `b.toString()` | `:9854` (text `:8538-8544`) |
| Element read | `n[0] === undefined`, `s[0]` | `:15434-15438`, `:7299-7303` |
| Member write, `delete`, call | `n.x = 1`, `delete n.x`, `n()` | `:10359-10363`, `:5338`, `:7767` |
| Compound right side | `n -= this.p`, `n *= this.p` | `:13180-13188` |

## Implementation Plan

### What changes

**1. One question, in the existing vocabulary.** Two optional resolver hooks, answered by one provider:

- `provedValue(expression)`: every value this expression evaluates to, in every run, is a primitive number,
  string or boolean (never `undefined`, `null` or a wrapper object);
- `provedBinding(declaration)`: the same for every value the variable holds (the variable cell of #7985).

The answer type is `PrimitiveProof` without `"unprovable"` (`src/ir/analysis/operand-admissibility.ts:69`). A
provider must be consistent: a read of a proved binding is proved with the same type. No provider means no
answer and today's output. One sibling module, `primitive-proofs.ts`, becomes the only place that asks. It keeps
two strengths apart: a **licence** keeps a value typed that already lowered typed (checker and parameter facts,
as today, with the program proof in front); a **narrowing proof** takes a value out of a carrier and accepts the
program proof only. A declared TypeScript type is not a proof on this lane (`source-dynamic-locals.ts:9-11`),
and `__unbox_number` answers a wrong kind silently.

**2. The narrowing is the existing `unbox` instruction.** Its documented meaning is a payload read of a proved
partition, proved by "a static refinement", without a re-check (`src/ir/builder.ts:599-603`). `emitUnbox`
declares the bare payload type today (`i32`, `f64` or `externref`, `:630-632`); it gets an optional result
type, so that a Boolean keeps its boolean brand and a String is an IR string. The verifier does not constrain
that type (`src/ir/runtime/verify.ts:863-935`). Legalization maps three partitions instead of one
(`src/ir/program/dynamic-value-legalization.ts:270-273`): number to `js.number.unbox`, boolean to
`js.boolean.unbox`, string to `js.value.as_string`. In a **checked build** the same arm emits a kind test first
and the run-time abort with its site on a miss (the builders `kindTest`, `branch` and `abort` of
`dynamic-value-chains.ts:166`, `:208`, `:251`; the typed result after an abort follows `:549-550`).

**3. A narrowed value remembers its carrier.** The boundary records, per function builder, narrowed value to
carrier. `boxConcreteToDynamic` (`from-ast.ts:15670`) boxes a typed operand at the store, argument and operand
edges (14 call sites, one of them the `boxConcrete` callback of the function-object host, `:7536`); it returns
the remembered carrier instead of boxing. An SSA value never changes, so the carrier still holds exactly that
value. So `var start = this.pos; this.start = start` compiles as today: no box, and the unused narrowing is a
pure intrinsic (`src/ir/analysis/effects.ts:117`) that dead-code removal drops.
Session B's copy recognition still sees the read's own result as the written value
(`src/ir/program/dynamic-own-data-groups.ts:33-37`).

**4. Consumers.** Narrowing is applied by the positions that have a total typed arm, not where expressions are
lowered: `lowerExpr`'s hint is advisory and the typed arms are partial (notes 12.1).

| Consumer | Edit, in place | Rule |
| --- | --- | --- |
| Operator pair | `lowerBinaryOperands`, `:14999-15000` | Narrow the carrier operands only if both sides then are typed and a typed arm lowers the pair: `binaryOperandsAdmissible(op, l, r) && !numericReaderOperandsBoxed(op, l, r)` (`operand-admissibility.ts:405`, `:429`) |
| `+` | `provenAdditiveOperands`, `:14105-14106` | The plan is made before the operands are lowered. A proof replaces "carrier" in it only if both sides are then proved and `additiveOperandsProvable` holds; otherwise the plan is today's. An operand is narrowed only if its proof is the plan's |
| String receiver | `lowerPropertyAccess`, `:6159` | Receiver proved string and `stringMemberReadLowerable(name)` (`src/ir/capability.ts:383`: `length`). #7989 widens that predicate for methods |
| Local declaration | `lowerVariableDeclaration`, `:4511-4513` | `provedLocal(d)`: the initializer is narrowed |
| Store into a slot | `storeIdentifierWrite`, `:13032` | A carrier stored into a proved local is narrowed, licensed by the binding's proof, not by the right side's |
| Compound into a slot | `lowerCompoundAssignment`, `:13178` | The pair rule over (slot, right side) |
| `switch` discriminant | `lowerSwitchStatement`, `:12751-12753` | Proof number with numeric tests, or string with string tests (`switchCaseTests`); `switch-dispatch.ts` is unchanged |

`this.pos < this.input.length` then is: two reads, one number narrowing, one string narrowing, `string.len`,
`f64.lt`.

**5. Typed primitives become total (needs no proof).** On the Prepared lane a number, boolean or string value
at a position where no typed arm claims it is put into the carrier and takes the dynamic arm, as the
raw-`externref` arm of `lowerPropertyAccess` already does (`:6394-6396`). A ToNumeric compound into a number slot
with a carrier right side takes the producer of the binary form (`lowerDynamicBinaryValues`, `:15703`):
`n = n - this.p` lowers today, `n -= this.p` does not. This closes the seven positions of the probe and is a
precondition of point 6.

**6. A local follows its binding's proof.** `provedLocal(declaration)` is true for a binding proved number or
boolean that has an initializer and is neither a hoisted `var` nor a cell shared with a closure (`isHoistedVar`,
`sharesCell`: `src/ir/function-hoisting.ts:196`, `:124`). The prediction (`source-dynamic-locals.ts`, `storage`
`:103` and `evident` `:108`, next to the annotation test) and the lowering ask this one function, so they cannot
disagree. A local written again becomes a typed slot; a carrier stored into it is narrowed once at the store. A
proved string stays a carrier (the lane has no typed slot for a re-stored string,
`source-dynamic-locals.ts:129-137`) and is narrowed where it is used.

**7. The field proof rides on the member access (last slice).** `dyn.member_get` and `dyn.member_set`
(`src/ir/core/dialect/js.ts:427-459`) get an optional attribute: owner unit id, canonical key, presence, value
type. Legalization ignores it, which is the reference lowering the contract with Session B asks for. A pass
that drops it loses an optimisation, not correctness. A second instruction kind is not planned: 16 modules
match these two kinds in a kind test or a `case` arm, among them own-data groups and fresh ordinary records, and
four files over the size threshold would grow (notes 12.2, 31). The `fnctor` family cannot serve: its ordinal is the
physical index of a legacy struct, its type is nominal over field types, and its only resolver is in the
ordinary pipeline (`src/ir/core/fnctor-shapes.ts:28-46`, `src/ir/integration.ts:8229`).

**Not in this issue.**

| Case | Where it goes |
| --- | --- |
| One carrier converted by one operation: truthiness, unary `+`/`-`, `++this.pos`, `this.pos += n` | Stays a dynamic operation; #7991 shortens it with the kind fact. Both give one call, so a narrowing gains nothing |
| "Number or `undefined`", "boolean or `undefined`" | No exact proof: the value stays a carrier and #7991 gets the kind set |
| "Instance of F", "instance or `null`", typed `this`, typed parameters and function results | #7988; no instance type is added here |
| String methods on a proved string | #7989, through the receiver rule above |
| An unboxed number in a field | Session B's slot, on the attribute of point 7 |

The title's "results" are operator results: they stay typed because their operands were narrowed.

### Where it lives

| File | Change |
| --- | --- |
| **new** `src/ir/primitive-proofs.ts` | The one place that answers "provably number, string or boolean" (program proof, checker, parameter facts; licence and narrowing strength; `provedLocal`). Receives `classifyPrimitiveProof`, `isProvablyBoolean`, `proveAdditiveOperand`, `proveUnboxedNumberLocal` from `from-ast.ts:14021-14092` and `:14250-14342` (about 165 lines) |
| **new** `src/ir/proved-value-lowering.ts` | The boundary between a carrier and its proved type: the only emission of a narrowing, the carrier memory, the consumer rules of point 4 |
| **new** `src/ir/program/dynamic-value-narrowing.ts` | Legalization of `unbox` on a carrier: the partition table and the checked form |
| `src/ir/from-ast.ts` | The in-place edits of points 3 to 6 and the two hook declarations (`:971`). The moved proofs pay for them: the file ends each slice no longer than it started |
| `src/ir/builder.ts` | `emitUnbox` (`:622-637`): optional result type, net zero lines. Slice 5: `emitDynMemberGet` (`:977`), `emitDynMemberSet` (`:1000`) take the optional proof |
| `src/ir/program/dynamic-value-legalization.ts`, `dynamic-value-kinds.ts` | The `unbox` arm (`:270-273`) becomes one call; `LegalizationProgram` (`:288`) gets the checked flag |
| `src/ir/source-dynamic-contracts.ts` | `DynamicSourceInput` (`:477`) gets the optional internal input (provider, checked flag); the resolver type (`:384`) and literal (`:674`) get the two hooks |
| `src/ir/source-dynamic-locals.ts`, `source-dynamic-provenance.ts` | `storage`, `evident`: annotation or proved local; `:123` passes the predicate |
| `src/ir/program-source-units.ts` | The `numericLocalScalarForDecl` lambda (`:289-293`) is deleted |
| `src/compiler.ts`, `src/test262/test262-prepared-entry.ts` | `runPreparedIrPipelinePresentation`'s second parameter (`:1158-1161`, `:1215`) becomes one internal record that also holds the abort-body policy, net zero lines. `present` (`:475-481`, `:608-609`) fills it and resolves the checked switch from the environment, as `resolveIrPreparationControlsFromEnv` does (`src/ir/program-middleend.ts:29-38`). A test hands its provider in through one more test seam on `compileMulti` (`:738-745`), like `elide` and `unlowerableBodies` on `compile` (`:721-730`) |
| `src/ir/analysis/operand-admissibility.ts` | `compoundWriteAdmissible` (`:629-649`): a number slot takes a carrier right side for a ToNumeric compound where `dynamicToNumber` is set, so only the native lane changes |
| `src/ir/core/dialect/js.ts`, `function-object-lowering.ts` (slice 5) | The optional field proof; `namedMemberRead` (`:726-729`) is deleted for `dynamicNamedPropertyRead` (`src/ir/dynamic-member-keys.ts:59-62`) |
| `scripts/compiler-boundaries.json` | Rows for the three files: the two siblings `unmigrated`, destination `frontend-ts`, like `dynamic-member-keys.ts`; the third `clean`, `ir-program` |

Reused, not rebuilt: the typed operator, string and switch arms; `binaryOperandsAdmissible`,
`additiveOperandsProvable`, `stringMemberReadLowerable`; `unbox`; the three unboxing intrinsics; the abort with
a site; `LatticeFactContext` (`src/ir/lattice-param-facts.ts:43`) as the pattern for a context a sibling takes.
Removed: three of the four askers of cause 2, the lambda that repeats the checker test of `:14324-14326`, the
typed-receiver refusal arms, `namedMemberRead`. Layering: the siblings are front-end lowering (they read syntax),
the third file is legalization, and no clean module imports an unmigrated one. `lower-generic.ts`,
`runtime/verify.ts` and `core/nodes.ts` are not touched.

### Soundness

| Hazard | Why it holds | Pinned by |
| --- | --- | --- |
| A wrong proof | Checked builds test the kind before every narrowing and abort with the site. Every test with a table and every corpus run of slice 4 is checked | A table that calls a string a number aborts at that site (`tests/issue-7987-narrowing.test.ts`) |
| `undefined`, `null`, a hole, an absent field, a getter's result, a wrapper object | The proof is about the value of the expression after the read; such a value has no exact proof | One checked test per shape, each with a lying table |
| `-0`, `NaN`, booleans | Unbox and box keep the bits; a narrowed boolean has the boolean brand, so it is never read as a number without ToNumber | `1 / x`, `x !== x`, `b + 1`, `b === 1` against Node |
| Evaluation order | A narrowing is pure and is emitted after both operands; ToPrimitive of a proved primitive is the identity, so no user code is skipped | Two getters that log, for each operator family |
| One proved operand beside an unproved one | Nothing is narrowed: the pair rule fails | The function's bytes with and without that single answer are equal |
| `+` between two plans | An operand is narrowed only if its proof is the plan's | number with string, string with number, number with unproved |
| A proof that holds only under a guard | The hook is asked for the node being lowered, never by name; the binding proof is the unguarded cell | `if (typeof x === "number") x + 1; x + 1` with an answer for the inner node only |
| Prediction and lowering disagree about a local | Both ask `provedLocal` | Abort-body differential (acceptance) |
| A typed value where only the carrier lowered | Point 5 | The probe's positions for number, boolean and string |
| The carrier memory | SSA values are immutable; a slot read is a new value and has no memory | `var s = this.p; this.q = s` unchanged; `var n = this.p; n++; this.q = n` boxes the new value |
| A closure, `arguments`, `eval`, `with` | Hoisted `var`s and shared cells are excluded; parameters are #7988's; the binding proof of #7985 already has no answer under `eval` or `with` | A captured local compiles to the same bytes with and without a table |
| The string narrowing traps on a wrong kind | It is the cast legalization already emits after a kind test; no pass moves an instruction above its guard | Checked run of the corpus |
| Session B's matchers | No member instruction changes; a carrier consumer gets the read's own result | `tests/issue-7983-compact-records.test.ts`, `tests/issue-7984-receiver-paths.test.ts` unchanged |
| The JS-environment lane | No provider there; points 5 and the compound rule are gated on the native lane | `scripts/byte-diff-corpus.mts --corpus sample` |

### Slices

Each slice is one PR and takes its own id from the allocator when dispatched; this file stays the plan.

| # | Content | Needs | Its measurable result |
| --- | --- | --- | --- |
| 1 | Points 1 to 3, the operator, `+` and string-receiver consumers, the checked form, the test seam. A test's provider is a function of the syntax node written in the test (it answers by the node's text: `this.pos` is a number). No provider in production | nothing | `--corpus sample` and `--corpus prepared` byte-identical. With a hand-written, run-time-checked table: the call sites of `while (this.pos < this.input.length)` (51 today; 4 by the lowering rules, an estimate the slice replaces by a count), and the micro-tokenizer's entries and time against 15,146,086 and 28.5 ms |
| 2 | Point 5: typed primitives total | nothing | The probe's 14 aborting shapes lower and agree with Node. Abort bodies with these refusal texts on a scoped ES5 sample of the IR path, before and after |
| 3 | Point 6 and the last three consumers | 1, 2 | Micro-tokenizer with a table, entries and time. Count of locals not typed because hoisted or shared. A proved local that is written again and only copied costs one narrowing per store and one box per carrier use: if the census shows a function getting worse, the rule is restricted to locals read by an operator |
| 4 | The production provider: the exact-type view of #7985's `factsAt`, next to the reader | 3, #7985 slices 1 and 2 | Acorn corpus and a scoped test262 sample in checked mode, zero aborts. Census on Acorn before and after: entries, kind tests, the five helpers above |
| 5 | Point 7 | 4, the lead's and Session B's answer | Inert until Session B reads it: byte-identical output |

Slices 1 and 2 can start today and are independent of each other.

### Acceptance criteria

Correctness:

- New tests: `tests/issue-7987-narrowing.test.ts` (form, checked abort, memory), `-proved-operands` (operator
  by proof pair, against Node), `-typed-primitives-total` (position by type, no abort body), `-proved-locals`.
- Abort-body differential: over the test programs, the micro-tokenizer and Acorn, no function is an abort body
  with an answer table that is not one without it (`requiredPreparedAbortBodies`,
  `src/test262/test262-prepared-entry.ts:350`).
- `tests/dogfood/acorn-prepared-standalone-corpus.mjs`: 23 of 23 exact ASTs and 2 of 2 public APIs, in normal
  and in checked mode.
- test262 ES5 on the IR path: no pass becomes a not-pass (queue gate).
- JS-environment output byte-identical: `scripts/byte-diff-corpus.mts --corpus sample`. Prepared output
  (`--corpus prepared`) identical for slices 1, 3 and 5; for slice 2 it differs only where a function was an
  abort body.

Performance:

- Slice 1: the printed loop condition calls no `__typeof_*`, no `__to_primitive_*` and no
  `__js_string_compare`; the micro-tokenizer's entries per run fall and no helper's count rises.
- Slice 4: on Acorn's census no tracked counter rises and entries per parse fall. The amount is reported with
  the coverage of the facts, not promised: no coverage figure exists yet.

Code quality:

- `from-ast.ts` (16,786 lines) does not grow in any slice. `lowerBinary` (300 lines) and `lowerPropertyAccess`
  (310) get replacements only. No `loc-budget-allow` or `func-budget-allow` grant.
- After slice 1, `grep -rn "provedValue\|provedBinding" src/ir` finds the hook declarations, their one filling
  and the two siblings, and no consumer.
- Each new module has one concern and stays under 250 lines. The duplicates named above are deleted in the
  slice that makes them redundant.
- The adversarial review's verdict is recorded in each PR.

## Open questions

1. **Attribute or instruction for the field proof?** The agreed wording is "its own IR operation". This plan
   carries the same content as an attribute on the two member instructions. Requests to Session B: accept the
   attribute and say at which stage you read it; add the typed-result read with your slot lowering; confirm that
   no matcher of yours depends on the kind chain of `.length` or of a relational operator. Who: lead and
   Session B.
2. **Does `factsAt` answer for a binding?** Slice 4 needs the variable cell through a declaration, the same
   type for every read of a proved binding, and a defined answer for an expression that never completes. Who:
   owner of #7985.
3. **Who lands the checked build?** #7991 needs the same switch, and its open question 5 asks how lowering
   hands a fact to legalization. Proposed: slice 1 lands the flag and the environment switch, #7991 reuses
   them. Who: lead.
4. **Is slice 2 its own issue?** It fixes abort bodies that exist today and needs no fact. Who: lead.
5. **Checked runs and the equivalence suite.** #7985's plan lists the equivalence suite among the checked
   runs, but that suite does not compile through the Prepared front door (`scripts/equivalence-gate.mjs` has
   no `wholeProgram`). Proposed: the Acorn corpus and the test262 sample are the checked runs. Who: owner of
   #7985.
