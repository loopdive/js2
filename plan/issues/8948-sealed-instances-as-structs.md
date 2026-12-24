---
id: 8948
title: "Instances of sealed constructors are structs with typed fields"
status: in-progress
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
related: [8940, 8839, 8606]
assignee: "ttraenkler/claude-octane"
# 2026-12-24: the hooks into the lowering of `new`, member access and `this`; the logic is in `src/ir/classes/sealed-*.ts`.
loc-budget-allow:
  - src/ir/from-ast.ts
  - src/ir/prepared-program/program-source.ts
  - src/ir/prepared-program/program-consumer.ts
  - src/ir/prepared-program/program-physical-plan.ts
  - src/ir/runtime/verify.ts
  - src/ir/program/abi.ts
  - src/ir/lower-generic.ts
# 2026-12-24: one call and its two inputs in the function that prepares the program.
func-budget-allow:
  - src/ir/prepared-program/program-source.ts::prepareIrProgramSources
---

# Structs for sealed objects

## Problem

An object that `new F()` makes keeps its fields in slots of any type. A number read from one is unboxed, a number
written is boxed, and each access looks for the key's place. The experiment of 2026-12-23 put typed fields at a factor
of three on richards and deltablue. [8940](8940-sealed-layouts.md) proves which constructors are sealed: every object
has the same fields, each of one type, and nothing in the program looks at the object in another way.

## Implementation Plan

- `src/ir/classes/sealed-shapes.ts`: the struct of a sealed constructor as an `IrClassShape`. A short header (the
  prototype) that all of them extend, then a slot for each field: `f64`, Boolean, string, a nullable reference to one
  sealed constructor, or the dynamic value.
- `src/ir/classes/sealed-instances.ts`: the operations at a site, `new`, [[Get]], [[Set]] and `instanceof`, made of the
  existing `class.new`, `class.get`, `class.set`, `class.instanceof` and conversions. No instruction is added.
- `src/ir/classes/sealed-program.ts`: the program's sites and the globals that keep each constructor's prototype.
- `src/ir/prepared-program/program-sealed-classes.ts`: the struct types in the module. The ABI gets a class entry for
  each class a body names.
- Hooks: `lowerDynamicConstruct`, `lowerPropertyAccess`, `dynamicMember` with `memberReference`, `dynamicMemberRead`,
  `lowerDynamicInstanceOf`.
- **What the generic runtime sees:** an object that is no `$Object`. `typeof`, truthiness, `===` and `==` hold for any
  object. A property operation that the facts did not list traps, because it finds no property table.
- **Null and undefined:** a receiver that may be one is tested first and takes the generic operation, which throws the
  same TypeError as before.
- **Quality criterion:** outside `sealed-*.ts` no code knows a sealed class; no module above 400 lines; programs without
  a sealed constructor keep their bytes.
- **When the proof runs:** `sealedLayoutsOf` of [8940](8940-sealed-layouts.md) takes about as long as checking the types,
  so only a program that spells `new` runs it.
- **Check:** programs against node with every kind of field, null receivers, `instanceof`, twin constructors of equal
  fields, dynamic use; `scripts/prepared-byte-identity.mts` for the others.

## Result

CPU time of one run on 2026-12-24, best of many, on a busy machine, against main of the same day; `wasm-opt` not used:

| Program   | main     | typed fields | Bytes             |
| --------- | -------- | ------------ | ----------------- |
| richards  | 2,775 us | 1,180 us     | 210,859 → 203,855 |
| deltablue | 4,880 us | 2,360 us     | 243,559 → 235,262 |

Not done: a program that spells `new.target`, `hasInstance` or `getPrototypeOf` makes no structs; an `int32` field is stored as `f64`; class constructors are open in 8940; a method call goes through
`__call_fn_method_N` with its function kept in a global; a local that is assigned twice boxes a field's number.

## Typed calls (the next step)

An instance's IR type is already `class`. A parameter or `this` whose `SealedSignature` names one constructor can have
that type, or the nullable reference, in the unit's signature. `instanceOf` in `sealed-instances.ts` then returns the
value itself instead of the cast. The function value keeps its dynamic entry, which casts once and calls the typed body.
