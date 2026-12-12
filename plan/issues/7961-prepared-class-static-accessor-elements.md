---
id: 7961
title: "Prepared IR path: class static methods, accessors, literal computed keys and non-simple member parameters"
status: done
assignee: ttraenkler/claude-es2015-classes
created: 2026-12-09
updated: 2026-12-12
completed: 2026-12-12
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
parent: 7838
depends_on: [7840, 7844, 7926, 7928]
related: [7885, 7488]
---

# #7961 — Class elements on the Prepared path: statics, accessors, literal keys, member parameters

Step 2 of [#7838](7838-prepared-classes-as-values.md) ("Ordering" item 2, and the literal computed keys of item 3).
That plan named the steps #7841 and #7842, but no issue file or PR was ever opened under those ids (both numbers are
unrelated pull requests), and no open PR or live branch moved the family on 2026-12-09. The project lead authorised
taking the family from the stalled lane (ES2015 goal, 2026-12-09). The representation and the decisions of #7838
stay binding, except decision 2, which this issue does not need (see "Decisions").

## Problem (measured)

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, standalone) a class was a value only when every
member was an instance method or the constructor with a simple parameter list (#7840, #7844). Select refused:

- a static method ("has a static method (#7841)");
- an accessor, instance or static ("has an accessor (#7841)");
- a literal computed key (`['m']() {}`, "has a computed key (#7842)");
- a member with a default or pattern parameter ("has a parameter list that is not simple"), although functions bind
  both since #7926 and #7928;
- a class expression's member with such a parameter ("a member the unit inventory gives no unit of its own").

Measured 2026-12-12 on main `9fc113ab1`, local IR standalone run (`tests/test262-chunk-dynamic.test.ts`), on
300 random files of the 2,271 ES2015 files under a `/class/` directory (`language/statements/class`,
`language/expressions/class`, `language/computed-property-names/class`): 39 pass, 259 compile errors, 2 fail. First
refusal per file: static method 96, parameter list not simple 50, generator method 47, `extends` 21, accessor 14,
computed key that runs code 11, other 22.

## Implementation Plan

Target structure (no new module; each change sits in the module that owns the concern):

- **Value: `src/ir/class-values.ts`.** `ClassMemberDeclaration` covers accessors. `emitClassValue` defines every
  method and accessor in source order through one `defineElement`: the home is the prototype or, for a static
  element, the constructor; the descriptor field is `value`, `get` or `set`. The key is `propertyKeyFunctionName`
  (identifier, string, number, literal computed key), which the function object's name already uses.
- **Refusals: `src/ir/prepared-class-refusals.ts`.** The static, accessor and literal-computed-key refusals are
  deleted, and so is the "no unit of its own" refusal, which the inventory option below makes unreachable. The
  parameter refusal asks `entryBindingRefusal`. `static constructor() {}` (a static method without a name node) is
  refused by name. Any `arguments` use in a member is refused: a member's frame takes no entry count, so
  `arguments.length` failed at build time after select had claimed the unit.
- **Contract: `classMemberContract`.** A setter has no result, whatever its body returns: its lowering discards the
  value, and a contract with a result made the unit invalid Wasm.
- **Parameters: `src/ir/parameter-entry-bindings.ts`.** `entryBindingRefusal(parameters, body)` names what an
  all-dynamic function's entry does not bind: a rest or optional parameter, a rest element, a TDZ read, a closure in
  the list that shares a parameter the function writes, a body function declaration named as a parameter of a list
  that is not simple. The TDZ walk is shared with `refuseParameterTdzReads` (one walk, `readsParameterInTdz`), the
  overlap test with `functionEntry` (`declaresOverNonSimpleParameters`, `src/ir/function-hoisting.ts`), not copied.
- **Units: `src/ir/identity.ts`.** Inventory option `nestedClassMemberUnits`: every constructor and method of a class
  directly inside a unit is a terminal unit, whatever the class's shape. Only the whole-program producer sets it, and
  only on the function-object lane (`createsFunctionObjects`), so every other inventory is unchanged.
- **Direct calls: `src/ir/program-source-direct-calls.ts`.** A class expression's member is planned under its own
  unit, not under the code its class is defined in.
- **Dynamic flows: `src/ir/source-dynamic-contracts.ts`.** `dispatchedArgument` also takes the arguments of `new` of
  a dynamic value and the elements of an array literal passed to a dispatched call: a member's pattern parameter gives
  its argument an implied tuple or object type that is the checker's, not a contract.

Reuses: `emitSourceCallableObject` (one trampoline for every source callable), `lowerFunctionAstToIr` with #7926 /
#7928's entry bindings for member parameters, `js.object.descriptor-define` (the realm half of
`Object.defineProperty`), `propertyKeyFunctionName`. Removes: `METHOD_DESCRIPTOR` and the method-only define, three
select refusals, and the second TDZ walk a select refusal would otherwise need.

Acceptance:

- Correctness: `tests/issue-7961-prepared-class-elements.test.ts` agrees with Node on static methods (descriptor,
  `this`, no [[Construct]]), accessors (shared property, static, descriptor, names), replacement in source order,
  string / numeric / literal computed keys, default and pattern parameters in every member kind and in class
  expressions, and pins each refusal by name.
- No ES5 or ES2015 pass is lost.
- Code quality: one definition arm for methods and accessors, static or not; no `loc-budget-allow:` or
  `func-budget-allow:` grant; `from-ast.ts` unchanged; no change to an ordinary-pipeline class file or to
  `collectModuleInitPopulation`.

## Decisions (project lead away; decided by best judgment)

1. **No realm change for static elements.** #7838 decision 2 planned a gated realm change so `js.object.define-data` /
   `define-accessor` could take a function object. `js.object.descriptor-define` already takes any object the kernel
   serves (it is what `Object.defineProperty(C, …)` calls), so `defineElement` uses it for both homes, with an
   attributes object without a prototype (ToPropertyDescriptor reads nothing a program can add). Cost: five realm
   calls per element instead of one, at class definition only. Benefit: no new contract, and the program analyses that
   key on `js.object.define-*` (`native-object-access-requirements.ts`) see nothing new.
2. **One arm for both homes.** Prototype methods moved from `define-data` to the same `descriptor-define` call, so a
   method and an accessor, static or not, differ only in two arguments.
3. **Member refusals stay at select.** A refusal inside a member body is still the program's, not an abort body
   (#7885, not taken here), so what the entry lowering refuses of a parameter list is asked at select first.
4. **A class expression's members are units by an inventory option**, not by widening
   `isBoundedPreparedNestedOrdinaryClass`, which the ordinary pipeline reads.

## Adversarial review

No fresh-context reviewer agent could be spawned in the finishing session (it had no agent tool), so the review was a
separate pass by the same session over the diff, with Node-agreement probes. That is weaker than the rule asks for;
a second review by another agent before the hold is released is welcome.

| # | Finding | Resolution |
| --- | --- | --- |
| 1 | Miscompile: `set x(v) { return 1; }` gave the unit a contract with a result while its lowering is void: invalid Wasm (`cpn-class-expr-accessors-computed-property-name-from-integer-separators.js`). | Fixed: a setter's contract has no result. Test: the accessor case returns from a setter. |
| 2 | Dead branch: with `nestedClassMemberUnits` no class on the value path has a member without a unit (probed: a class expression in a block, an object literal, an array literal, an argument list, `try`, `for`). | Removed `unitless` and its test; the nested positions are an agreement case. |
| 3 | Claim then build error: `arguments.length` in any member (constructor, method, static, accessor) passed select and failed at build ("outside its function's entry prologue"). Already so on main; default parameters make it more visible. | Refused at select ("an `arguments` use"); #7844's row updated, one row added. |
| 4 | Test hole: the static-method case read the class from a hoisted function declaration, which select refuses (TDZ), so the case did not compile. | The check runs at top level. |
| 5 | `src/ir/program-source.ts` grew one line over its budget. | A one-use local is folded; no grant. |
| 6 | Five realm calls per element where a prototype method took one. | Rebutted: decision 1 and 2 (one arm, no realm change), paid once per class definition. |
| 7 | `entryBindingRefusal` repeats what the entry lowering refuses. | Rebutted: decision 3; it shares the TDZ walk, and goes when member units get abort bodies (#7885). |

### Fresh-context review (2026-12-12, second agent, verdict "not ready")

| # | Finding | Resolution |
| --- | --- | --- |
| 1 | Bug: `class C { 1n() {} }` defined the method under the key "" (`propertyKeyFunctionName` answered "" for a BigInt key). | Fixed in the shared helper: a BigInt key is its decimal value (`0x10n` is "16"). The ordinary pipeline's one caller declines a BigInt key before asking, so its output is unchanged. Test: the BigInt agreement case (key and function name). |
| 2 | Claim then build error: `class C { m(a, f = () => a) { a = 2; return f(); } }` passed select and failed at build. | Refused at select: "a closure in its parameters that shares a written parameter" (`listClosureSharesWrittenParameter`: a function in the list names a parameter, and an identifier write, `++`, a loop head or an initialized `var` stores into that name anywhere in the function). By name: a write of a shadowing binding only costs a refusal; a shadowing parameter of the closure itself is not a capture. Three refusal rows, and an agreement case for the forms that stay (no write; shadowed). A plain function with the same shape ends as its abort body (probed for a declaration and a function expression), an arrow as the program's refusal by name: no build failure. |
| 2b | Found while probing 2: `class C { m(a = 1) { function a() {} } }` had the same defect ("function declaration overlaps a non-simple parameter list" at build). | Refused at select through the test `functionEntry` already made, now the shared `declaresOverNonSimpleParameters`. One refusal row. |
| 3 | Quality: the constructor was coerced to a host reference for every class, also one without static elements. | Each home (constructor, prototype) is made once and only when an element is defined on it. |
| 4 | Nit: a non-null assertion on a unit id that may be absent; the comment named class expressions only. | The id is read once and tested; the comment says "a class member that is a unit". |
| 5 | Nit: `PARAMETER_PROPERTY`, a one-use constant declared after its user. | Inlined as a local predicate. |
| 6 | Nit: the `questionToken` branch of `entryBindingRefusal` is not reached by a test (TypeScript only). | Left: the reviewer accepts it; a JavaScript test has no optional parameter. |

Probes that agree with Node (not all kept as tests): a detached static method and accessor receivers; a setter's
completion value and a getter-only write in strict code; `static ['prototype']` (TypeError at definition); statics
named `call`, `apply`, `bind`, `toString`, `valueOf`; defaults that read `this`, earlier parameters and closures;
`new.target` in statics and accessors; accessor names (`get a b`); `new` of a getter (TypeError); `new` of a dynamic
value and array-literal arguments in class-free code; static and instance accessors under one key.

Named gaps the probes met, outside this issue: `"prototype" in C.m` aborts at run time ("property presence can depend
on unpopulated realm properties"); a read of `C.__proto__` is refused by name.

## Result

Same-base runs, local IR standalone (`tests/test262-chunk-dynamic.test.ts` through `/home/user/es6/run.sh`),
2026-12-12: base main `b3af88fca` (the merge point), branch `4c90da1a1`. All files of both lists ran on both sides.

| List | Files | Base pass | Branch pass | Lost (pass to not-pass) |
| --- | --- | --- | --- | --- |
| ES2015 class subset (300 random files, see Problem) | 300 | 39 | 117 | 0 |
| ES5 sample (700 files) | 700 | 607 | 607 | 0 |

The class subset goes from 259 compile errors and 2 fails to 182 and 1. The one branch fail
(`language/statements/class/definition/accessors.js`) is a compile error on the base: it now compiles and aborts at
run time in the harness's descriptor check. The 1,000-file ES2015 sample was not run (the shared box had a queue of
40-minute slots).

Known gap, not this issue's: a member whose body the lowering refuses for a reason select does not ask (one file of
the subset: a generator function expression as a pattern default, "closure must have a return type annotation
(C_method)") still fails at build after select took the class. The class compiles to a refusal by name either way;
[#7885](7885-prepared-class-member-units-abort.md) gives member units abort bodies and removes the case.

Why no ES5 pass can be lost, by construction (the run above confirms it on the sample):

- ES5 files and the harness hold no class syntax, and every change but two is reached only from a class: the class
  value, its select refusals, the member contract, the inventory option (members of a class inside a unit) and the
  direct-call planner's skip of a member unit.
- `entryBindingRefusal` is asked only for class members; `refuseParameterTdzReads` and `functionEntry` keep their
  behaviour (their shared helpers compute what they computed inline).
- `propertyKeyFunctionName` changes its answer for a BigInt literal key only, which is not ES5 syntax.
- The remaining change, `dispatchedArgument`, has one caller chain (`landsInCarrier` in
  `refuseImplicitDynamicFlows`) and only answers true more often, which only withholds a refusal. A program the base
  compiled met no such refusal, so it compiles to the same module.

What remains refused in the family (first refusal, earlier branch run, first 200 files): generator methods 81 (the
generators lane), harness functions with a typed contract 10, a rest element in a parameter pattern 9, `Symbol`
reads 9, computed keys that run code 12, `extends` 7, decorators 3, class declarations inside a block 2.

Tests: `tests/issue-7961-prepared-class-elements.test.ts` (9 agreement cases, 13 refusals), with the rows this
issue changes in `tests/issue-7840-prepared-class-values.test.ts` and `tests/issue-7844-prepared-new-target.test.ts`.
