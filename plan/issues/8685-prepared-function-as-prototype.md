---
id: 8685
title: "A function as the [[Prototype]] of an ordinary object on the Prepared path"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: prototype-chain
goal: ir-full-coverage
sprint: current
related: [8130, 8167, 7692, 7354]
assignee: "ttraenkler/claude-es5"
---

# A function as the [[Prototype]] of an ordinary object

`function F() {} F.prototype = Function.prototype; new F()` and `Object.create(fn)` stop at the run-time abort: an
`$Object`'s link field holds only another `$Object`, and a function is a closure. 8 ES5 files fail this way
(`combo` run of 2026-12-22, all `unreachable [in __js_value_unsupported_at()]`):
`built-ins/Function/prototype/apply/S15.3.4.3_A1_T{1,2}`, `bind/15.3.4.5-2-1`, `call/S15.3.4.4_A1_T{1,2}`,
`language/statements/function/S13.2.2_{A1_T1,A1_T2,A2}`.

## Implementation Plan

**Mechanism.** #8130 solved the one built-in case (%GeneratorFunction.prototype%, whose parent is
%Function.prototype%) by comparing an object with each such global object on every parent step. That cannot name an
object the program creates. It is replaced by one representation for both:

- `src/runtime/wasmgc/values/function-prototype-link.ts` (new): the link field points to a `$FunctionPrototypeLink`, a
  subtype of `$Object` (a row of `ORDINARY_SLOT_SUBTYPES`, as #8167's derived constructor bag) with the function in
  its private slot. It has no properties, carries the identity-only mark, so the fast paths that take a parent for an
  ordinary object turn it away, and never leaves the kernel. The module has two functions: make a link, and read an
  object's [[Prototype]] through it.
- The kernel's parent step and `js.object.inherits` read through it, so get, has, set, for-in, `isPrototypeOf`,
  `instanceof` and `getPrototypeOf` follow. `entryLinkedObjects`, `entryLink` and `unresolvedLink` go.
- `js.object.create-with-function-prototype` (new contract, beside `create-with-prototype`).
- `src/backend/wasmgc/resources/native-source-object-creation.ts` (new): the creation rows and their operands move out
  of `native-source-objects.ts`, which is at its size budget; `heldSlotSubtypes` (`native-realm.ts`) replaces one flag
  and one ternary per slot subtype.
- IR (`src/ir/program/function-prototype-chain.ts`, new): `ordinaryConstruct` and `Object.create` ask one helper which creation a prototype of a kind takes.
- Members of `Function.prototype` the realm does not hold (`toString`, `constructor`) and V8's own `arguments` would be
  answered from further up the chain. Reads by a constant key ask `js.object.unheld` (#7692), as computed keys do.

**Who pays.** A `ProgramObjects` fact: the source assigns a function to a `.prototype` or passes one to
`Object.create`, by the checker's type. Elsewhere the contract, the type and the tests are not emitted and the abort
stays, so a wrong fact costs an answer, never correctness.

**Not in scope:** a literal's `__proto__: fn`, a class heritage whose `prototype` is a function, a generator's.

**Acceptance**

- Correctness: every program agrees with node or stops at a named abort; the 8 files pass; no pass is lost among at
  least 200 neighbours; programs without such an object and without generators compile to the same bytes.
- Code quality: one representation for built-in and program objects, one helper for both creation sites, no second walk.

## Results

Scoped standalone IR run (`TEST262_COMPILER_PATH=ir`, `TEST262_TARGET=standalone`, quickjs evaluator,
`COMPILER_POOL_SIZE=2`) of 460 files, 2026-12-23, on the change over `4d55a254a3`:

| Set | Before | This change |
|---|---|---|
| The 8 files of this issue | 0 pass (`combo` run, 2026-12-22) | **8 pass** |
| 420 neighbours that passed in the full IR run of 2026-12-21 | 420 pass | **420 pass** |
| The other 32 files of the clusters C-fnproto and C-protofn (other causes) | 0 pass | 0 pass |

108 programs against node: 87 agree, 19 stop at a run-time abort, 2 are refused at compile time for an unrelated
construct, none answers wrong.

Bytes, change against `4d55a254a3`: the 805 lines `scripts/prepared-byte-identity.mts` prints for the proving programs
are identical, so a program without such an object pays nothing. The ordinary standalone pipeline's
output is identical on 98 files (these programs, the playground examples and the emit-identity corpus). The JS-host lane
left main with 8057, so there is none to compare.

Stops at a named abort where node answers: `arguments` read or written on an object below a function;
`constructor`, `toString` and their conversions where the realm does not hold Function.prototype's; a class whose
heritage's `prototype` is a function.

PR 8597 (issue 8596) links an object to a Proxy with a carrier of its own, and touches the same `Object.create` arm.
Main's 8547 gave a realm object a null [[Prototype]] in `realmFamilyAllocation`, which this change rewrites: the merge
conflicts there and must keep both (a null prototype stays the known-null link).
