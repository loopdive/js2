---
id: 7988
title: "Direct calls and typed function entries"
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
related: [7985, 7987, 7990, 7991, 7986, 7791, 7844]
depends_on: [7985]
assignee: "ttraenkler/claude-perf"
reasoning_effort: max
---

# Direct calls and typed function entries

When compiled Acorn calls one of its own methods, the call does not go to the method. The program first reads the
method from the object, then enters a small generated function that checks the method is the expected one, and only
then the method. `new`, `f.call(...)` and getters go through a general dispatcher instead. Every argument and result
is a boxed value. This issue makes a call a plain call wherever the compiler can prove which function runs: the
receiver (`this`) becomes an ordinary argument, the read and the check disappear, and arguments and results keep
their machine type where every caller is known. A call that is not proved compiles exactly as today.

## Problem

```js
pp$9.eat = function(type) {
  if (this.type === type) { this.next(); return true } else { return false }
};
```

For `this.next()` main `c44cbb9c41` emits (O4 text of `eat`, stub from the raw module; notes 1.1, 1.2):

1. An inline lookup of `next`: test the receiver's layout, load a slot; on a miss call a helper.
2. `call $__guarded_method_404_0(this, callee)`. This *guarded stub* tests the callee's struct type, compares its
   method tag with 404, casts it and calls the body with `(callee, undefined, this)`; `undefined` fills the
   parameter `next` declares and this call omits. On a mismatch the stub calls the dispatcher.
3. The body ignores its first parameter, the function object (310 of 313 closure bodies never read it).
4. `eat` answers one of two boxed booleans; its caller unboxes the answer with `__is_truthy`.

Three causes, each in the code:

- A function expression is one function behind its function object. Its signature is the function object plus
  carriers (a *carrier* is the boxed value that can hold any JavaScript value):
  `sourceDynamicClosureSignature`, `src/ir/source-dynamic-contracts.ts:268-303`. No IR instruction calls such a
  function directly: of the module's 149 direct call sites none targets a closure body.
- `this` is not an operand. The dispatcher stores the receiver in a global and the callee reads it at entry
  (`bindEntryThis`, `src/ir/this-binding.ts:41-47`); a backend pass later turns the global into a hidden parameter
  (`liftInvocationContext`). The IR cannot say who receives what, so a direct call of a function that reads `this`
  is refused (`src/ir/program-source-direct-calls.ts:139-148`). In a module the refused function is a trap.
- The callee is a guess by method name per file (`src/ir/analysis/prototype-method-targets.ts:34-78`), which the
  stub confirms at run time.

## Measurement

All on main `c44cbb9c41`, 2026-12-15. "census" is `perf-main-c44cbb9c/.tmp/census/census.json` (script
`census-helpers/census.sh`, raw module, one warm self-parse). Details and commands: `7988.notes.md` section 1.

| What | Per warm parse | Source |
| --- | ---: | --- |
| Function entries in Wasm, of which Acorn's own functions | 21,797,346 / 936,064 | census |
| Own entries from a guarded stub / through `call_ref` / by a direct call | 783,289 / 114,421 / 38,354 | census |
| Guarded stubs in the module / entered / fallbacks taken | 303 / 202 / 0 | census |
| Dispatcher entries | 117,622 | census, category `call` without `__closure_receiver` |
| of these: `f.call(...)` / `new` / getter reads / other | 53,148 / 41,132 / 18,583 / 4,759 | census `edges` |
| Tests "is a constructor" and "has a source closure layout" | 41,132 each, always true | census |
| Kind tests per `new Node(...)` | 16 (519,488 for 32,468) | `census/work/fragments/truth-kind.md` |
| `__box_boolean` entries (111 callers, `eat` alone 106,410) | 485,194 | census `edges` |
| Call sites in the module: guarded / dispatcher / direct | 1,151 / 503 / 149 | `scratch/7988/call-forms.out` |
| Guarded sites that omit an argument | 289 | same |
| CPU self time: stubs / dispatchers / `__value` entries | 1.79 % / 1.70 % / 0.40 % of 37,076 ms | O4 profile, `perf-main-c44cbb9c/.tmp/acorn-perf/prof/` |
| V8, same parse: function entries | 1,497,290 | brief section 1 |

Reading: the call path itself is at most 3.9 % of the self time in Wasm. The larger prize is what a direct call
permits: results that stay unboxed (485,194 boolean boxes, each tested again by the caller), a receiver the callee
can trust (#7987), and inlining.

What Binaryen 132 `-O4` does with a function that has three call sites (micro-probes
`scratch/7988/inline-probe*.wat`, 2026-12-15); a function with one call site is always merged into it:

| Callee | Inlined |
| --- | --- |
| one call whose operands are parameters and globals (a forwarder), also when its address is taken | yes |
| a leaf without a call | yes |
| a forwarder that unboxes an argument or boxes the result | no |
| a test and one call (the shape of `eat`) | no |

On Acorn's module: 160 of 160 single-site stubs are inlined, 0 of 143 multi-site stubs.

Estimates, and how they get measured: slice 4 can remove up to 783,289 stub entries and 112,863 dispatcher
entries (all but "other"). How many depends on what #7985 proves, which is not known today (brief 3.1 gives the
best case from a run-time census: 660 of 660 method sites have one callee). Slice 4 re-runs the census. Slices
1 to 3 move no Acorn counter: Acorn's hot calls need facts (its constructors are function expressions held in a
`var`; its one hot `this`-reading declaration, `finishNodeAt`, is only reached through `.call`).

## Implementation Plan

### What changes

Two terms. The *body unit* of a function is its code as a plain function `(this, parameters…) → result`, with no
function object parameter (and `this` only if the code reads it). The *value entry* is the function its function
object points at: `(self, carriers…) → carrier`; it reads the receiver the dispatcher installed and calls the
body unit. Example: for `function Point(x, y) {…}` read as a value the module already has both, `$Point` and
`$Point__value` (`liftTrampoline`, `src/ir/function-declaration-values.ts:426-439`); only `this` is missing from
`$Point`'s contract. The child brief's "no second entry" does not survive `this` as an IR parameter: a function
object needs a function with the closure convention. The value entry is that function, a unit of its own with
one signature, so no "one signature per unit" check is touched (notes 1.4 and 4).

1. **The receiver is the first parameter of a body unit.** The contract flag is `leadingThis`, the sibling of
   `leadingNewTarget` (#7844: `new.target` as a leading parameter, `src/ir/ast-lowering-plans.ts:84-92`). The
   caller passes the receiver the call supplies; a call without one passes `undefined`. The callee binds it, as
   the specification has it: strict code uses the parameter as `this`; sloppy code runs today's conversion
   (global object for a missing receiver, wrapper for a primitive) on the parameter, through one *front-end
   helper* (a `call` of a symbol with no function behind it, which legalization expands; `__ir_dynamic_in` for
   the `in` operator is one) that expands to the code `dynamicCurrentThis` already has. That keeps the fact "a
   sloppy `this` is an object" inside the body. The value entry passes the raw installed receiver,
   `dyn.current_this(true)`. The IR instruction set, the verifier and the old pipeline do not change.
2. **A direct call is an ordinary IR `call` of the body unit.** One planner (`prepareSourceDirectCalls`) decides
   per site and one lowering emits every site form:

   | Site | Receiver passed | Proof needed |
   | --- | --- | --- |
   | `f(args)` | `undefined` | `f` is one function (today: a name whose binding nothing rewrites) |
   | `recv.m(args)` | `recv` | callee fact; `recv` not `null`/`undefined`; reading `recv.m` has no effect |
   | `f.call(r, args)` | `r` | callee fact for `f`; `Function.prototype.call` is the built-in one |
   | `new F(args)` | the new object | callee fact for `F`; the body returns no value |
   | `obj.p` read of a getter | `obj` | the read runs one known getter |

   A planned site evaluates the receiver and the arguments in source order and does not read the callee. A site
   without proof is not planned and compiles as today; nothing is planned and later withdrawn.
3. **`new` with a proved constructor** is three IR steps: a second front-end helper call that creates the object
   from the constructor value (it reads `prototype` once, as today), the direct call with the new object as
   receiver, and the new object as the result. The helper is expanded by the code `constructChain` already has
   (`src/ir/program/dynamic-function-operations.ts:181-204`). The creation step is the seam for Session B's direct
   own fields.
4. **A function expression gets a body unit only on demand**: when the planner names it as a direct target and it
   needs no function object of its own (no captured local, no use of its own name, no `new.target`, no
   `arguments`, a regular function). Its value entry is built by the declaration code (`liftTrampoline`,
   `emitSourceCallableObject`). Every other function expression is lowered as today.
5. **Typed entries.** The body unit's contract takes a machine type for a parameter, `this` or the result when
   #7985's entry fact for it is one exact kind over every entry of the function, calls through a value included.
   The value entry stays all-carrier and converts in IR: `intoCarrier` for the result
   (`function-declaration-values.ts:455-459`) and #7987's conversions for arguments (this path can unbox only a
   number today, `src/ir/program/dynamic-value-legalization.ts:270-273`). A parameter some call omits holds
   `undefined` too and stays a carrier (`directCallArityPlan`, `src/ir/direct-call-arity.ts:49`).
6. **Unproved sites keep the guarded stub and the dispatcher.** The stub's target becomes the value entry, which
   has the all-carrier signature the stub requires. An untyped body unit of a function expression keeps the
   carrier result, so its value entry is a forwarder and after `-O4` the stub calls the body unit directly (table
   above). A typed one costs one more call at each unproved site; slice 5 types a function only where the census
   shows few entries through its value entry.

What the backend lift keeps doing: it carries the receiver from the dispatcher into value entries and into
functions that keep today's form, carries the argument count, and builds the guarded stubs. It no longer has to
reach a body unit. Its two structural checks: a body unit's type is a plain final function type, so check 1
(`invocation-context-plan.ts:13-20`) is untouched. Check 2 (`invocation-context.ts:46-56`) gives up when a type
family it extends becomes equal to another type. It extends the families of address-taken functions; a body unit
is never address-taken and takes no function object parameter, so its type is outside the closure families and
can only meet an address-taken all-carrier family, as a top-level declaration's type can today. The acceptance
test counts the stubs. Correctness never depends on the lift: if it gives up, value entries read the global, as
today.

### Where it lives

Lines are at `c44cbb9c41` (the worktree the task names; the brief's `9eaea0239f` is older).

| File | Change |
| --- | --- |
| new `src/ir/direct-call-lowering.ts` | One concern: emit one planned direct call (receiver, arguments converted to the callee's contract, padding, the call, the result). The direct arm of `lowerCall` (`src/ir/from-ast.ts:7770-7882`) moves here unchanged in behaviour; all site forms call it. |
| new `src/shared/contracts/direct-invocation-helpers.ts` | The symbols of the two front-end helpers (bind a sloppy `this`; create the object of a `new`), in the pattern of `in-operator-helper.ts`. |
| new `src/ir/function-body-units.ts` (slice 3) | Which function expressions have a body unit: one predicate, asked by the planner and by the lowering. |
| `src/ir/ast-lowering-plans.ts` | `IrDirectCallSignature` `:84-92` gains `leadingThis`; `IrDirectCallLoweringPlan` `:95-100` gains the site form. |
| `src/ir/this-binding.ts` | `newTargetContract` `:75-77`, `leadingNewTarget` `:83-90` and `callArgs` `:115-121` become one rule for both leading parameters: contract, scope entry, call arguments. |
| `src/ir/program-source-direct-calls.ts` | `sourceCallSignature` `:30-52` adds the contract. `prepareSourceDirectCalls` `:63-150` plans call, `new` and property-read nodes, from names and (slice 4) from `factsAt`. |
| `src/ir/function-declaration-values.ts` | `liftTrampoline` `:426-439` passes the receiver; `UnitContract` `:251`; `SourceCallableUnit` `:239-248` admits a function expression (slice 3). |
| `src/ir/class-values.ts` | `classMemberContract` `:58-64` takes the same rule (only its trampoline calls a member unit). |
| `src/ir/from-ast.ts` | `lowerFunctionAstToIr` `:2037`, `:2226`: `this` from the parameter. The plan is asked in `lowerCall` `:7761` (name form, where it is today), `lowerMethodCallWithSourcePlan` `:8997` (member forms; statement calls enter there), `lowerNewExpression` `:8111`, `lowerPropertyAccess` `:6093`. `lowerClosureExpressionWithSignature` `:16114`, `liftClosureBody` `:16389` (slice 3). The file is over the size ceiling: every slice leaves it no longer than it found it; the move above pays. |
| `src/ir/program/dynamic-function-operations.ts` | The sloppy half of `dynamicCurrentThis` `:68-99` and the creation step of `constructChain` `:181-192` each become one function over a given value, used by the existing arm and by its helper's expansion. |
| `src/ir/program/dynamic-value-legalization.ts` | `case "call"` `:348-385`: one routing line per helper. |
| `src/ir/source-dynamic-contracts.ts` | The wiring of `staticFunctionValue` `:704-707` loses its program-wide exclusion (slice 3). |
| `src/ir/program-source.ts` | `:1509-1518` hands the facts to the planner (slice 4); no growth, the file is over the ceiling. |

Reused: the `leadingNewTarget` rule and its trampoline; `liftFunction` (`src/ir/lifted-helper-function.ts`);
`directCallArityPlan` and `publishDirectArguments`; `analyseClosureCaptures` (`src/ir/closure-captures.ts:230`),
which must answer "no capture" for a body unit, checked like the exact capture plan there; the front-end helper
pattern (`IR_DYNAMIC_IN` and its siblings); the guarded stubs.

Removed:

| Special case | Where | Slice |
| --- | --- | --- |
| "a declaration that reads `this` is called through the dispatcher" | `program-source-direct-calls.ts:83` | 1 |
| "a direct call … installs no receiver" refusal | `program-source-direct-calls.ts:139-148` | 1 |
| "called by name and reads `this` → needs a function object" | `function-declaration-values.ts:175` | 1 |
| one function expression that reads `this` sends every call of a closure value to the dispatcher | `source-dynamic-contracts.ts:706`, `from-ast.ts:7719-7721` | 3 |

Not changed: the IR instruction set (`src/ir/core/nodes.ts`), the verifier, `src/ir/integration.ts`,
`src/ir/analysis/prototype-method-targets.ts`, the runtime's closure and dispatcher bodies, and every file under
`src/backend/wasmgc/program/` (other lanes; requests are under Open questions).

### Soundness

| A program that breaks a naive version | What this plan does | Test |
| --- | --- | --- |
| A borrowed method: `m.call(other)`, or `other.m = o.m` | The body unit runs with the receiver the site passes and assumes nothing about it. `this` is typed only by a fact over every entry | `tests/issue-7791-guarded-prototype-method.test.ts` modes 4, 6; `tests/issue-7557-function-call.test.ts` |
| A method read as a value, then called | The value is the function object; the call enters the value entry through the dispatcher | `tests/issue-7354-p1-method-values.test.ts`, `tests/issue-7354-c2-this.test.ts` |
| A method replaced or deleted after start-up | No callee fact, so the site keeps the stub, whose identity test fails over to the dispatcher | modes 1, 5 |
| A getter or a non-callable own property on the instance | The fact must cover the read; without it the stub path stays | modes 2, 3, 9 |
| `Object.create(P.prototype)`, `Object.setPrototypeOf` | The proof is about the callee, not about who made the receiver. Both change what the facts can prove; a site they do not prove keeps the stub | new cases in `tests/issue-7988-direct-calls.test.ts` |
| A `null` or `undefined` receiver | Planned only with the receiver proved present; else the generic read throws before the arguments are evaluated | new case; mode 8 for the order |
| An argument expression that replaces the method | The callee is fixed before the arguments in both forms | mode 7 |
| Fewer or more arguments; `arguments.length` | Padding and dropping by `publishDirectArguments`. The new site forms are not planned for a callee that reads `arguments`: publishing the count is a write the lift treats as "not private" (`invocation-context-plan.ts:85`). A call by name keeps today's behaviour | modes 10, 11; `tests/issue-7562-prepared-arguments.test.ts` |
| Sloppy `this`: global object, wrapper of a primitive | The callee binds with the same conversion as today, now on its parameter | `tests/issue-7354-c2-this.test.ts`, `tests/issue-7737-prepared-function-this.test.ts`, new cases |
| `new`: `prototype` replaced or not an object, an object returned, `new.target` | The helper is the existing creation code; a body that returns a value is not planned; a unit that leads with `new.target` gets the constructor value | `tests/issue-7354-c2-constructors.test.ts`, `tests/issue-7844-prepared-new-target.test.ts` |
| A call that throws | A direct call installs nothing, so nothing has to be restored | `tests/prepared-invocation-context.test.ts:245` |
| A typed parameter and a caller the facts missed | Typed only on a fact over every entry, value entries included; the facts are sound or off. An untyped parameter accepts every kind | slice 5 test: a value of every kind through a value entry |
| The lift gives up (a type collision) | Speed only. The acceptance test counts the stubs | `tests/prepared-invocation-context.test.ts:144`, Acorn stub count |

### Slices

1. **`this` as a parameter of declaration units; direct calls by name with a receiver.** No facts needed;
   startable today. Move the direct arm out of `from-ast.ts`; add `leadingThis` for every terminal unit that binds
   its own `this` (function declarations and class members, the function kinds `leadingNewTarget` covers); the
   trampoline passes the receiver; a call by name passes `undefined`; the sloppy binding helper; delete the first
   three special cases. Check in this slice: the literal-`eval` caller unit (`src/ir/program-source-units.ts:178-190`)
   is a third producer of a unit call; it passes its own `this` or its unit keeps the ambient read. If a call from
   a dynamic source still needs the declaration's function object, the third special case stays and the PR says so.
   Measures: a module with `function who() { return this === undefined ? 1 : 2 }` and `who()` answers 1 (today it
   traps: probe `scratch/7988/probe-bareThis.out`); a Script's call of such a declaration is one `call` instead of
   a dispatcher entry and a value entry; Acorn's census is unchanged (a regression check, not a gain).
2. **Direct `new` of a declaration proved by name.** The creation helper, the three-step lowering, `new.target`
   as an argument. Measures on `function Point(x, y) {…}; new Point(1, 2)`: today the site calls the constructor test,
   the `prototype` read, five kind tests on its value, the dispatcher and six kind tests on the result
   (`scratch/7988/probe-newDecl.run.wat`); after it calls the `prototype` read, its kind tests and `$Point`.
   The test262 harness constructs `Test262Error` this way in every file, so the ES5 edition on the IR path is the
   regression test.
3. **Body units for function expressions.** The predicate, the split lowering, direct calls of a static function
   value (a top-level `var f = function…` nothing rewrites, called from top-level code). Removes the fourth
   special case. Measures: the test programs; on Acorn the stub count (303) and the census are unchanged.
4. **Sites proved by facts** (needs #7985): method calls, `f.call`, `new` of a constructor held in a variable,
   getter reads. Measures on the census: stub entries (783,289) and dispatcher entries (117,622) fall by the
   proved share; the two constructor tests (41,132 each) fall to the unproved `new` sites.
5. **Typed entries** (needs #7985 and #7987's conversions between a carrier and a typed value). Measures:
   `__box_boolean` (485,194) and `__is_truthy` on call results; the count of entries through typed value
   entries, which must stay small.
6. **Inlining: measure, then decide.** Count the direct calls Binaryen leaves to bodies under about ten
   instructions. Only if that count is large, open `src/ir/passes/inline-small.ts` (its gates: one block, ten
   instructions, no closure function `:430`, no nested buffer in the caller `:219-223`) as its own issue.

### Acceptance criteria

Correctness, every slice:

- `tests/issue-7988-direct-calls.test.ts` (Prepared path, options of the #7791 test): one case per row of the
  Soundness table that has no existing test, and per site form a check of the module text: the site contains a
  `call` of the body unit and no dispatcher call.
- Unchanged and green: the tests named in the Soundness table, `tests/issue-7354-f2-calls-through-values.test.ts`,
  `tests/issue-7354-o2-accessors.test.ts`, `tests/issue-7840-prepared-class-values.test.ts`,
  `tests/issue-7926-prepared-parameter-defaults.test.ts`.
- `tests/dogfood/acorn-prepared-standalone-corpus.mjs`: 23 exact ASTs and both public APIs, no abort body.
- test262 ES5 edition on the IR path: no test leaves pass (the merge queue's gate).
- JS-environment output byte-identical: `node scripts/equivalence-gate.mjs`; slice 1's move is behaviour-neutral
  for the old pipeline, and `leadingThis` is set only on the Prepared lane, as `newTargetParameter` is.

Performance, measured with `census-helpers/census.sh` before and after on the same main, and the paired timing of
#7986:

| Slice | Counter | Target |
| --- | --- | --- |
| 1 to 3 | all Acorn counters; stubs in the module | unchanged; 303 |
| 4 | stub entries; dispatcher entries; constructor tests | minus the entries of every site #7985 proves; reported per site form |
| 5 | `__box_boolean`; entries through typed value entries | minus the boxes of typed results; reported |
| any | Acorn warm parse | not slower than the base in the paired run |

Code quality:

- No file over 1,500 lines grows (`from-ast.ts`, `program-source.ts`, `core/nodes.ts`, `builder.ts`,
  `runtime/verify.ts`); no function over 300 lines; no `loc-budget-allow` or `func-budget-allow` grant.
- One lowering for all five site forms; one rule for both leading parameters; one sloppy binding and one
  creation step, each shared with the generic arm.
- The four special cases in the table above are gone, each in its slice.
- No new IR instruction, no new backend pass, no name of a program, function or method in the code.
- The adversarial review of each PR gets this plan and the diff.

## Open questions

| Question | Who answers |
| --- | --- |
| Does `factsAt` give, per site: the callee of a method call together with "the read has no effect"; the getter a property read runs; that `Function.prototype.call` is the built-in and the callee has no own `call`; that a receiver is not `null`/`undefined`; per function: exact kinds over every entry, value entries included? | owner of #7985 |
| #7985's table says `prototype-method-targets.ts` is replaced here. This plan keeps it: a program with no facts must compile as today, and the guess is confirmed at run time. Delete it only when the facts cover every program? | lead |
| May a function-expression unit be lowered as a plain function, without a closure shape? The checks read allow it (`src/ir/program/validation.ts:363-389`, `src/ir/program-native-invocation.ts:100-117, 229`); no compile has shown it. Fallback: the body unit is a derived unit of the expression's unit. | slice 3, first day |
| Request, Session B: is "helper creates the object from the constructor value, then a direct call whose target names the constructor unit" the seam you want for direct own fields? | Session B |
| Request, owner of `invocation-context*.ts`: report when the lift gives the module back unlifted (`invocation-context.ts:46-56`); today that is silent and costs every stub. | lead names the owner |
| Request, owner of `guarded-prototype-methods.ts`, only if slice 5 measures the extra call: let a stub call a body unit whose contract is typed. | lead names the owner |
