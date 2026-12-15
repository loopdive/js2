---
id: 7991
title: "Kind facts in legalization: scoped, learned, and never worse than no fact"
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
related: [7985, 7987, 7988, 7992, 7981, 7983, 7984, 7960, 7777, 7756]
assignee: "ttraenkler/claude-perf"
reasoning_effort: max
---

# Kind facts in legalization: scoped, learned, and never worse than no fact

Acorn's source has no types, so the compiler asks at run time what each value is: a string, a number, an
object? One warm self-parse makes 4,190,981 such kind tests from Acorn's own functions. This issue removes about
1.86 million of them (an estimate from the call census) in two steps that need no new knowledge: a property write
and a number conversion test the likely kind first and keep everything else in one shared function. It then
builds the place where knowledge lives: what is known about each value at each point of a function, in a form
that can only shrink code.

Three terms. A **kind** is one of nine classes of value (string, number, boolean, undefined, null, bigint, symbol,
function, object). A **fact** is the set of kinds a value may hold, e.g. `{object, undefined}`; "no fact" is the
set of all kinds the program can create (the admitted set; Acorn's has eight, no symbol). **Legalization**
(`legalizeDynamicValues`) is the pass that turns an operation on an untyped value, such as `x.a = v`, into kind
tests and runtime calls. It runs only on the standalone WasmGC lane (`src/ir/source-dynamic-contracts.ts:1072`).

All `file:line` are at main `9eaea0239f`. Main moved to `c44cbb9c41` while this was written: `git diff --stat`
between the two shows no change under `src/ir`; `receiver-layout.ts` lines move by two.

## Problem

**A write.** For `this.pos = start`, `constantWrite` (`src/ir/program/dynamic-member-access.ts:432-477`) emits a
chain over every kind with the object arm last: is `this` a string, a number, a boolean, `undefined`, `null`, a
bigint, a function? Only then `js.object.set`. Every other arm carries its own code at every site: a `TypeError`
with the key in its message, or a prototype lookup and an abort. Six kind-test calls run before each
`js.object.set`; one site is 87.2 IR instructions, and the 889 sites are 30.9 % of all legalized IR (static
counts of an older commit, see Measurement).

**A number conversion.** For `code < 65`, `toNumber` (`dynamic-value-chains.ts:538-569`) tests "string or number
or boolean or undefined or null" with all five tests evaluated, then calls the unboxer. Every one of the 503,272
values unboxed in a warm parse was a number.

**A read has the good form, selected fragilely.** `constantRead` (`:275-384`) emits one test for "ordinary
object" and one shared cold function, which Session B's backend turns into one call or a call-free layout read.
The form is chosen by `kinds === b.admitted` (array identity, `:374`) and `kinds.length >= 3` (`:356`). A narrower
fact falls off it and gets a chain: a better fact makes code worse. This already happens: a sloppy function's
`this` and the result of `new` on a source function are known to be `{function, object}`
(`dynamic-function-operations.ts:72`, `:135`),
so their reads miss the shared form and everything Session B builds on it.

**Why.** The legalizer's knowledge is a flat map from value to kinds (`knownKinds`,
`dynamic-value-chains.ts:70-96`) filled from definitions (a boxed literal, an array literal). It learns nothing
from `if (x)` or from a completed `x.a`, and it could not: a fact that holds only inside one arm has no place in a
flat map.

## Measurement

One warm `parseSelf()`, raw module, main `9eaea0239f`, 2026-12-15, script `census-helpers/census.sh`, output
`perf-main-9eaea023/.tmp/census/census.json` and `census.keys.json`. "Probe" is
`plans/scratch/7991/shape-counts.mjs`, which reads that census and attributes calls to emitted shapes.

| What | Per warm parse | Source |
| --- | ---: | --- |
| Function entries, all | 22,111,720 | census `totals` |
| Kind tests called from Acorn's functions | 4,190,981 | census `categories` |
| `js.object.set` calls | 175,954 | census; 173,644 have a constant key other than `arguments` (1,790) and `length` (15); 505 have a computed key |
| Kind-test calls before each such write | 6.0 | probe, 16 functions whose only kind tests are writes |
| Executions of the five-way number test | 330,638 at 942 sites | probe |
| Values unboxed that were numbers | 503,272 of 503,272 | census `helperExits`: 496,263 small integers, 7,009 doubles |
| `__is_truthy` | 1,174,433 | census; operand: boolean 744,048, `undefined` 199,046, object or function 109,618, `null` 103,040 |
| `__js_strict_eq` | 577,197 | census |

Static, older commit (`b/ir-site-census.md`, main `68cde243`, 2026-12-14): 250,853 legalized IR instructions; 889
constant-key writes at 87.2 each; 458 `dyn.to_number` at 35.0 each; the receiver is unknown at 3,860 of 3,904
member reads; the operand is unknown at all 697 truthiness tests and all 458 number conversions.

**Estimates** (arithmetic on the counts above; each slice re-runs the census and reports the measured value):

| After | Function entries | Kind tests from Acorn's functions | How derived |
| --- | ---: | ---: | --- |
| Slice 1 | 21,243,515 (-3.9 %) | 3,322,776 | 173,641 writes: six test calls become one guard call |
| Slice 2 | 20,251,601 (-8.4 %) | 2,330,862 (-44 %) | 330,638 conversions: four test calls become one |

These count calls in the raw module. Binaryen inlines small tests, so the wall-time effect is smaller than the
call counts suggest; it is measured separately with `tests/dogfood/acorn-prepared-paired.mjs`.

**What learning inside one function buys on Acorn: little.** After slices 1 to 3 a fact about a receiver changes
neither hot path: a read stays one fused call or a layout read, and a write keeps one test because a primitive
receiver is still possible. The operands of truthiness, equality and number conversion come from elsewhere
(probe: of 1,090,655 truthiness tests in Acorn's functions, 577,572 test a property read, 219,265 a parameter,
about 220,000 a call result; none tests a boolean the function itself just boxed). Their kinds are whole-program
knowledge (#7985). Slices 4 to 6 are the sound way to deliver that knowledge, and the only way to turn a
partial answer such as `{object, undefined}` into `{object}` inside `if (x)`. Their yield is unknown until #7985
reports its coverage; slice 4 measures its own static effect.

## Implementation Plan

### What changes

**1. The form follows the set, and a fact never costs more than no fact.** One pure function per operation maps
a kind set `S` to a form. "Eligible" means the key has no per-kind special case for any kind in `S`.

| Operation | Set `S` | Form |
| --- | --- | --- |
| Constant-key read | one kind | that kind's arm (as today) |
| | `object ∈ S`, eligible | guard, shared cold base, `js.object.get`: today's shape, kept exactly |
| | `object ∉ S`, eligible | shared cold base, then `js.object.get` |
| | not eligible | today's per-kind chain |
| Constant-key write | one kind | that kind's arm (as today; `putValue` for an object or a function) |
| | `object ∈ S`, eligible | guard; hit: `putValue`; miss: one call of the shared cold write |
| | `object ∉ S`, eligible | the shared cold write |
| | not eligible (`arguments`, `length`, an accessor key) | today's per-kind chain |
| ToNumber | every kind unboxes; or one kind | the unboxer; that kind's arm (both as today) |
| | `number ∈ S` | one number test; hit: the unboxer; miss: one call of the shared conversion |
| | otherwise | the shared conversion |

Forms are ranked: one arm, shared call, guarded, per-kind chain. A subset never ranks above its superset,
because eligibility is `S.every(...)`. A shared cold function is built for the admitted set, so it is correct
for every subset; a value of a kind outside `S` never reaches it. The identity test (`:374`) and the size test
(`:356`) go; "the shared read base can be built" becomes a statement about the program (every admitted primitive
kind has a prototype base), not about the site. The guard (`js.object.is-ordinary-carrier`, a `ref.test`) needs
only "a value that passes is an object", which the read already relies on. An object that fails it reaches the
cold function's last arm, which is today's object arm.

Two costs against today's code, stated once. A ToNumber operand that is not a number (`+"12"`) and a write
whose receiver is a function not known to be one (`f.x = 1` on a parameter) each make two more calls: the first
test and the shared call. The census does not count function receivers of writes; slice 1 reports the guard's
misses. Where a program has no place for shared functions (`sharedHelpers` unset: a test that calls the legalizer
directly), write and ToNumber keep today's form and a read writes its cold base in place, as at `:375-376`.

**2. Shared cold functions use the lift that ToPrimitive already uses (#7777).** A site calls a helper symbol;
after all units are lowered the program lifts one function per symbol that was called, and legalization writes
its body (`src/ir/to-primitive-helpers.ts:19-39`, `dynamic-value-legalization.ts:365-367`). Acorn's module
already holds five such functions. The cold write is `(receiver, key, value) -> value`, one for strict and one
for sloppy code; the cold conversion is `(value) -> f64`. Nothing is reserved up front, and
`src/ir/program-source.ts` changes only by a renamed import and call, so there is no collision with #7985 there.

The cold write is the same chain as today, moved: `constantWrite`'s arms become one definition used twice, with
the key's name either a compile-time string (sites that stay on the chain) or text read from the key at run time
(the shared function; a constant key is always a string, `:197-222`). Messages stay character-identical.

**3. Facts get a scope, as an analysis over the input IR.** This differs from the brief's "environment threaded
through the walk", for three reasons seen in the code. The legalizer lowers nested buffers in field order, not
execution order (a do-while's condition before its body, `core/nodes.ts:2235-2240`). B's group selectors look
ahead across instructions. B's miss arms re-lower original instructions elsewhere. An analysis that walks in
execution order and keys its result by input instruction is immune to all three.

- Two tiers. *Invariant* facts are true wherever the value exists (today's map and its 13 `learn` callers).
  *Path* facts are true only after a test or a completed operation.
- SSA values never change, so a path fact, once true, stays true on that path. One forward pass, no fixpoint: a
  loop's head starts from the state before the loop; a join keeps what all incoming paths know; an arm that
  leaves (return, throw, break) takes no part in the join, which is how `if (!x) return;` teaches the rest.
- The result maps an input instruction to the facts of its own operands at its entry. `kindsOf(v)` answers with
  the path fact of the instruction being lowered, else the invariant fact, and never with an empty set. Code
  that asks outside an expansion (B's selectors) gets facts valid at the enclosing instruction's entry, which
  hold throughout it. B's file does not change.
- Blocks: the front end splits a function at an early return (`from-ast.ts:2694`, `:2880`, `:2917`) into a tree
  of blocks. A block with one predecessor starts from that block's end state plus the edge fact; any other block
  starts empty (`dominanceOf`, `analysis/dominance.ts`).
- `try`, `switch` and `for-of` bodies start from the state before the instruction and keep what they learn to
  themselves. Functions with an async or generator plan get no path facts (as `slotSsaOf`, `slot-ssa.ts:60`).

**4. Teaching rules, each a statement about JavaScript, in one table.**

| After | Known |
| --- | --- |
| `dyn.member_get` or `dyn.member_set` completes | receiver is not `undefined` or `null` |
| `tag.test` for `undefined` or `null` | true edge: that kind; false edge: not that kind |
| `dyn.truthy(v)` | true edge: not `undefined`, `null`; false edge: not object, function, symbol |
| `typeof v` compared with a literal (`typeofComparisons`, `KINDS_OF_TYPEOF`) | true edge: the literal's kinds (`"object"` includes `null`); false edge: not those |
| `dyn.eq`, strict | true edge: each side holds a kind the other may hold; false edge against `undefined` or `null` alone: not that kind |
| `dyn.eq`, loose, against `undefined` or `null` | true edge: `undefined` or `null`; false edge: neither |
| a negated condition; a condition `a && b` | edges swap; the true edge teaches both |
| `dyn.undefined`; `new` on a built-in constructor; a value `if` | invariant: `undefined`; object or function (a source `new` has this today); the union of its arms |

Not adopted from the brief: "after a strict write the receiver is a function or an object". JavaScript does not
say that (a setter on `Number.prototype` lets `(5).x = 1` complete in strict code); it holds here only because
that case aborts (`dynamic-member-access.ts:467-468`).

**5. Consumers (slice 5) and seeds (slice 6).** Truthiness of a set of only objects and functions is `true`, of
only `undefined` and `null` is `false`, of a boolean an unbox. Strict equality of two sets with no kind in common
is `false`; of two strings a string comparison; where neither side can be a number, a string or a bigint a
reference comparison, which needs one new intrinsic because the IR has none
(`core/intrinsic-vocabulary.ts:98-110`). A number the input IR boxed is read from the box's operand at every
unbox, not only in comparisons (`numberOf`, generalizing `boxedNumber`, `dynamic-value-legalization.ts:170-179`):
72,422 unbox calls per parse (probe), nearly all numeric computed keys. Seeds from #7985 enter as invariant
facts through `learn`.

### Where it lives

| Module | Change | Reuses / removes |
| --- | --- | --- |
| **new** `src/ir/program/dynamic-operation-forms.ts` | the three form functions of the table above; pure | removes the inline conditions at `dynamic-member-access.ts:354-365`, `:374` and `dynamic-value-chains.ts:546-568` |
| **new** `src/ir/program/dynamic-property-write-cold.ts` | helper symbols; the site's call | mirrors `dynamic-property-read-base.ts` |
| `src/ir/program/dynamic-member-access.ts` | `constantWrite` (`:432`) and `constantRead` (`:275`) ask the form function; `constantWrite`'s arms become `writeAccess(b, instr, keyName)`; new `ordinaryFirst(b, recv, hot, cold, result)` emits the guard for read and write; `ThrowTypeError` (`:148`) also takes a message built at run time (`typeErrorOf`, `dynamic-realm-calls.ts:269`; `framed`, `dynamic-value-chains.ts:233-236`) | one write-arm definition; one guard emitter; the second `js.object.set` per write site leaves the site |
| `src/ir/program/dynamic-value-chains.ts` | `toNumber` (`:538`) becomes the site form; today's body becomes `toNumberBody` | same split as `toPrimitive` / `toPrimitiveBody` (`:453`, `:382`) |
| `src/ir/to-primitive-helpers.ts`, `program/to-primitive-variants.ts`, `lifted-helper-function.ts` | `liftToPrimitiveHelpers` lifts any registered family (name, parameters, result type) | one lift for three families; `sharedToPrimitive` (`dynamic-value-kinds.ts:308`) is renamed `sharedHelpers` |
| `src/ir/program/dynamic-value-legalization.ts` | two helper-body arms next to `:365-367`; in slice 4 `lower` (`:403`) runs inside `kinds.at(instr, ...)` | `legalizeDynamicValues` is 270 lines today, about 280 after; the limit is 300 |
| `src/ir/source-dynamic-contracts.ts` | the read base is built from the sites' program record (`legalizationProgram()`, `:651`), not from a rebuilt one (`:745`) | one definition of the admitted set |
| **new** `src/ir/analysis/structured-flow.ts` | the walk over nested buffers in execution order with fork, join, loop and label exits, for any state | extracted from `slot-ssa.ts:78-135`; `slotSsaOf` is re-expressed on it, so there is no second copy |
| **new** `src/ir/program/kind-facts.ts` | the teaching table and the block-tree driver | reuses `typeofComparisons`, `KINDS_OF_TYPEOF`, `dominanceOf` |
| **new** `src/ir/program/kind-environment.ts` | `{ kindsOf, invariantKindsOf, learn, at }`; `knownKinds` moves here | the one owner of facts; in slice 5 `numberOf` replaces `boxedNumber` |

Layering: `analysis/` knows no kinds; `program/` holds the kind rules; the backend is untouched. No file of
Session B changes.

### Soundness

| Hazard | Handling | Test that pins it |
| --- | --- | --- |
| A narrower fact gives more code | the form table; one function per operation | every subset of the nine kinds: its form never ranks above a superset's; with two or more kinds its emitted IR for a read, a write and a ToNumber is no larger than with no fact; with one kind it is that kind's arm and holds no kind test |
| A fact used outside its region | facts keyed by input instruction, computed in execution order | arm fact not visible after an `if` whose arms both complete; visible when the other arm leaves; body fact not after a zero-iteration loop; `try` fact not in the handler; `switch` fall-through; do-while with `continue` |
| A fact turns a run-time abort into a compile-time refusal (`memberAccess`, `:242-244`: all kinds refused means `gap`) | refusals decide on `invariantKindsOf`; a path fact only removes arms. Audit: the 10 `gap` calls in the 7 files that also query kinds | a read the realm refuses for a number but serves for an object, under `typeof x === "number"`, still compiles and aborts only when run |
| An instruction lowered away from its input position sees later facts | today only `string.const`, `const` and a box of a literal move (`dynamic-fresh-ordinary-record.ts:83-88`, `dynamic-own-data-groups.ts:167`); they have no dynamic operand, and facts exist only for dynamic values | fresh-record and group output identical with and without the analysis |
| B's miss arm re-lowers the original writes | each keeps the facts of its own input position; they run in the original order | group miss with a `null` receiver throws the same `TypeError` |
| A wrong teaching rule | one counter-example per row | sloppy `x.a = 1` on `5`, then `typeof x`; `typeof x === "object"` with `null`; `x !== undefined` with `null`; `if (!x)` with `0`, `""`, `false`, `NaN`; `x === x` with `NaN` |
| Contradictory facts (empty set) | answer the invariant set | a `typeof` test on a literal of another kind |
| The cold write differs from the chain | the same arm definition, used twice | every kind of receiver, strict and sloppy, against V8 with messages: frozen object, read-only property, setter on the chain, function, String object, array, compact record; a setter that counts runs exactly once |
| The cold conversion differs, or a refusal moves into it | the same body as today; the site still makes `toPrimitive`'s refusal for a program that names `Symbol` (`dynamic-value-chains.ts:454-455`) whenever `S` holds a function or an object | `+x` for every kind; `valueOf`, `Symbol.toPrimitive`, Date; bigint abort (already a shared reason, `:550`); the refusal names the converting function as today |
| B's matchers lose a shape | read shape unchanged; the write keeps `recv, key, value, recv, call set`, which `smallConstructor` reads at any depth (`compact-record-sites.ts:41-74`); the number matcher accepts one test (`fused-property-numbers.ts:57-119`) | static counts in Acorn's raw module not lower: fused reads 1,720, layout reads 1,965; compact records per parse 41,095 |

### Slices

| # | Content | Result it must show | Needs |
| --- | --- | --- | --- |
| 1 | Object-first constant-key write; the lift generalized to families; `ordinaryFirst` | kind tests from Acorn's functions 4,190,981 to about 3.32 million; legalized IR per strict write from 87.2 to about 11 (estimate) | nothing: startable today |
| 2 | Number-first ToNumber with the shared conversion | a further 0.99 million kind tests; 728 inline conversion chains become one | nothing |
| 3 | Read form by set; the form functions and their rank test | `{function, object}` (a sloppy `this`, a `new` result) and "not nullish" take the guarded form; Acorn's fused and layout read counts not lower | nothing |
| 4a | `structured-flow.ts` extracted; `slotSsaOf` on it | no output change: `tests/issue-7683.test.ts` unchanged, Acorn module byte-identical | nothing |
| 4b | `kind-facts.ts`, `kind-environment.ts`, the refusal rule | static census: operands with a fact narrower than the admitted set, before and after; no function's legalized IR larger than on the base | 3, 4a |
| 5 | Consumers: truthiness, strict equality, `numberOf` | 72,422 unbox calls per parse gone (probe); static count of tests that took a shorter form | 4b |
| 6 | Seeds from #7985 through `learn` | counted against #7985's coverage report | 5, #7985, questions 3 and 5 |

One PR per slice; a slice that is its own concern takes its own id from the allocator when it starts. 4a is
opened with 4b ready, so the shared walk never has a single user.

### Acceptance criteria

Correctness, every slice:
- `tests/dogfood/acorn-prepared-standalone-corpus.mjs`: 23 of 23 exact ASTs and 2 of 2 public APIs.
- test262 ES5 edition on the IR path: no test changes verdict (merge-queue gate).
- JS-environment output byte-identical: legalization does not run there; slice 4a is the only change to shared
  code and passes `node scripts/equivalence-gate.mjs`.
- Existing pins unchanged: `tests/issue-7756-prepared-shared-property-read-base.test.ts` (one read base; no
  helper for a proven object; `+value.field` still fused, `:240-261`), `tests/issue-7777-shared-to-primitive.test.ts`,
  `tests/issue-7981-prepared-receiver-layout.test.ts`, `tests/issue-7983-compact-records.test.ts`, and the five
  test files and one helper that call `legalizeDynamicValues` directly (its signature does not change).
- One pin changes: `tests/issue-7693-string-members.test.ts:229` expects the abort reason with the key
  (`member write '5' of a string ...`); from the shared function the reason has no key (question 2).
- New: `tests/issue-7991-write-object-first.test.ts`, `-to-number-first.test.ts`, `-form-rank.test.ts`,
  `-kind-facts.test.ts`, `-fact-consumers.test.ts`, holding the tests of the soundness table.

Performance: the counters of the Slices table, from `census-helpers/census.sh` on the slice's head and on its
base, both reported with commit and date; raw and O4 module bytes for slices 1 and 2.

Code quality:
- No file over 1,500 lines and no function over 300, without a grant (`dynamic-member-access.ts` is 848,
  `dynamic-value-chains.ts` 701, `legalizeDynamicValues` 270 today).
- One definition of the write arms, one guard emitter, one lift, one structured walk.
- Deleted: the identity test `:374`, the size test `:356`, the second `js.object.set` arm per write site, the
  private walk in `slot-ssa.ts`; in slice 5 `boxedNumber` and, if the receiver value proves to be the same,
  `receiverKinds` (`dynamic-builtin-methods.ts:82-83`).
- Legalization modules ask `kindsOf` only; no module but `kind-facts.ts` states a rule about control flow.

## Open questions

1. **Lead:** slice 2 (ToNumber) is not in the child brief. It follows the same rule and is worth 0.99 million
   calls. Keep it here or give it its own issue?
2. **Lead:** may the abort reason of a shared cold function drop the key and the source site (`member write of a
   string whose prototype chain holds the key`)? The alternative passes an abort id from each site, one more
   argument and instruction at every write site, and its reason then drops the kind instead.
3. **Session B:** when a seed narrows a method's `this` to exactly `{object}`, the read becomes a bare
   `js.object.get`, which `collectMethod` (`receiver-layout.ts:53-61`) does not collect: the layout read is lost.
   Will the planner accept that shape, or will direct own fields (#7987) replace those reads first? Until then
   slice 6 widens such a seed to `{function, object}`, which keeps the guarded form.
4. **Session B:** is every value of kind object an instance of `layouts.object`? This plan does not need it; if
   yes, the object test in the remaining chains could stop being the complement of seven tests.
5. **Lead, with #7985:** how does the lowering hand a fact about a syntax node to legalization: a map from SSA
   value beside the lowered function, or an instruction that restates the value with its kinds? The second
   survives rewrites between lowering and legalization. Slice 6 needs the answer; slices 1 to 5 do not.
