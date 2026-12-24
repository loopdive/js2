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
related: [8944, 8839, 8606]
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
of three on richards and deltablue. [8944](8944-object-flow-in-compiler.md) proves which constructors have fixed fields
and of which type (`sealedLayouts`).

## Implementation Plan

- `src/ir/classes/sealed-facts.ts`: what the analysis says about each `new` and each member access, for the constructors
  that can have a struct.
- `src/ir/classes/general-uses.ts`: the uses that `sealedLayouts` allows and a struct does not answer. Each opens only the
  constructors whose instances reach it.
- `src/ir/classes/sealed-shapes.ts`: the struct of a sealed constructor as an `IrClassShape`. A short header (the
  prototype) that all of them extend, then a slot for each field: `f64`, Boolean, string, a nullable reference to one
  sealed constructor, or the dynamic value.
- `src/ir/classes/sealed-instances.ts`: the operations at a site, `new`, [[Get]], [[Set]] and `instanceof`, made of the
  existing `class.new`, `class.get`, `class.set`, `class.instanceof` and conversions. No instruction is added.
- `src/ir/classes/sealed-program.ts`: the globals that keep each constructor's prototype and what never changes on it.
- `src/ir/prepared-program/program-sealed-classes.ts`: the struct types in the module. The ABI gets a class entry for
  each class a body names.
- Hooks: `lowerDynamicConstruct`, `lowerPropertyAccess`, the read and the store of an element with a literal key,
  `dynamicMember` with `memberReference`, `dynamicMemberRead`, `lowerDynamicInstanceOf`.
- **What the generic runtime sees:** an object that is no `$Object`. `typeof`, truthiness, `===` and `==` hold for any
  object. A property operation that the facts did not list traps, because it finds no property table.
- **Null and undefined:** a receiver that may be one is tested first and takes the generic operation, which throws the
  same TypeError as before.
- **A receiver that the facts exclude** ends the program in `__js_value_unsupported` and gives no wrong answer.
- **Two additions to the analysis**, both behind `isCompiled` of `knownTypes`: a compiled program has no callers for a
  function that it neither calls nor exports, and an export that is a function can be called and nothing else. Without
  the first, `BenchmarkSuite.RunSuites` hands out every object of an Octane module; without the second, an export hands
  out what the program puts on `Object.prototype`.
- **Quality criterion:** outside `sealed-*.ts` no code knows a sealed class; no module above 400 lines; programs without
  a sealed constructor keep their bytes.
- **When the analysis runs:** only for a program of one file that spells `new` and has no `import`.
- **Check:** programs against node with every kind of field, null receivers, `instanceof`, twin constructors of equal
  fields, dynamic use; `scripts/prepared-byte-identity.mts` for the others.

### What opens a constructor besides `sealedLayouts`

| Use | Why a struct does not answer it |
| --- | --- |
| `new.target` in the constructor | its body runs as a call |
| conversion to text or a number, as a key too | looks up `toString`, `valueOf`, `Symbol.toPrimitive` |
| `instanceof` with `Symbol.hasInstance`, a bound or an unknown function | runs code with the instance |
| object patterns, `for (… of p)`, spreads, `yield*`, `await`, a value in a promise | property reads without an access |
| `p[k]` with a key that is no literal, `p.__proto__` | the slot is not known, or it is no property |
| `Array.isArray`, `concat`, `new Map(p)`, `isPrototypeOf`, `valueOf` and `toString` of `Object.prototype` | the runtime looks into the object |
| `Reflect.construct`, a bound constructor, `new` on one of several functions, another object as the result | the object is not made at a `new` of its own |
| a getter or setter on a prototype, a prototype that is no object | it runs on the instance |
| an instance that is a prototype | the chain goes on in ordinary objects |
| a class, or a function that a helper makes once per call | not lowered yet, or one body for several structs |
