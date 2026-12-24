---
id: 9045
title: "Direct calls with typed this, parameters and results on sealed instances"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: m
feasibility: hard
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8837
related: [8944, 8948, 8606]
assignee: "ttraenkler/claude-octane"
# 2026-12-24: hooks only (the body and entry of a typed function, the slot of a typed local, a proven sum); the logic is
# in `src/ir/classes/sealed-*.ts`.
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/ir/builder.ts
  - src/ir/prepared-program/program-source.ts
  - src/ir/prepared-program/program-consumer.ts
  - src/ir/prepared-program/program-physical-plan.ts
  - src/ir/dynamic/source-dynamic-contracts.ts
  - src/ir/lower-generic.ts
  - src/ir/core/nodes.ts
  - src/ir/runtime/verify.ts
  - src/ir/functions/function-object-lowering.ts
  - src/compiler/ir-program-presentation.ts
# 2026-12-24: one arm each for a typed local, a proven sum and a typed body.
func-budget-allow:
  - src/ir/from-ast.ts::lowerVarDecl
  - src/ir/from-ast.ts::lowerBinary
  - src/ir/prepared-program/program-source.ts::prepareIrProgramSources
---

# Direct calls on sealed instances

## Problem

[8948](8948-sealed-instances-as-structs.md) made the instances of sealed constructors structs with typed fields. What is
left in richards and deltablue (profile after `wasm-opt -O4`, 474fe06ab9, 2026-12-24):

- A method call goes through `__call_fn_method_N`: it boxes `this` and the arguments, looks at the callable, and the
  callee casts `this` again at each access.
- Every script `var` of richards (`STATE_HELD`, `ID_IDLE`, …) was a property of the global object: a sloppy method's
  `this` counted as the global object that escapes. `isHeldOrSuspended`, two bit tests, took 20 % of the time.
- A local that a loop reassigns holds a dynamic value, so each access through it casts again.

## Implementation Plan

- `src/ir/classes/sealed-callables.ts`, facts: the functions with one typed signature over all their calls, and the
  calls that run one of them for certain.
- `src/ir/classes/sealed-calls.ts`, lowering: the types of such a body, the call of it, and the entry that the function
  object keeps.
- `src/ir/classes/sealed-values.ts`: the two forms of a value, moved out of `sealed-instances.ts`: a site's value and the
  content of a slot, a parameter, a result or a local. A dynamic value made of a reference keeps it, so no cast follows.
- `src/ir/classes/sealed-locals.ts`: the slot of a reassigned local or parameter in the type of the facts.
- Hooks in `from-ast.ts`: `lowerClosureExpressionWithSignature` lowers the typed body and its entry; the slot binding
  carries its `content`; `lowerDynamicMemberCall` asks `sealedSites.calls` first; a `+` of two proven numbers is
  `f64.add`.
- **Body and entry.** The body has the source function's unit id. The entry is derived from it and has the dynamic
  contract, so `call`, `apply`, `bind`, a callback and any call that is not proven run it as before.
- **What a direct call needs:** the method is found on the prototypes of every receiver, was there before the first
  instance and stays (`keptKeys`); one function is the only target; no spread, no optional chain. The function is
  anonymous, stands at the top level, takes plain parameters and does not spell `arguments`, `eval` or `new.target`.
  Its `this`, where it reads one, is an object in every call.
- **Order.** Receiver, null test (the generic read then throws), arguments, call. An argument that is missing is
  undefined; one too many is evaluated and dropped.
- **null and undefined** are both possible in one reference: null is the null reference, undefined an instance without a
  prototype.
- **Tail calls.** In strict code a returned call gives up the frame, so its result keeps the dynamic form.
- **Analysis.** `isScript` of `knownTypes`: a file with an `export` that is compiled as a script has sloppy code, whose
  `this` may be the global object.
- **Quality criterion:** outside `sealed-*.ts` no code knows a sealed signature; no new module above 400 lines; a program
  without a sealed constructor keeps its bytes.
