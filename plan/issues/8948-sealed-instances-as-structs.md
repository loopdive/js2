---
id: 8948
title: "Instances of sealed constructors are structs with typed fields"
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
- **When the analysis runs:** only for a program of one file that makes objects with a constructor of its own and imports
  nothing; the syntax tells, not the text. It gives up where three quarters of the constructors of a large program are
  refused already (`whileLayoutsArePossible`), and after 200 rounds.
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

## Result (2026-12-24, base d85e64513b)

CPU time of one run in µs, minimum / median, main and this branch alternating in Node 22 on a shared box under load
(richards and deltablue 4 rounds, the others 2). "O4" is after `wasm-opt -O4`.

| Program | Constructors with a struct | main | structs | main O4 | structs O4 |
| --- | --- | --- | --- | --- | --- |
| richards | 9 of 9 | 1308 / 1347 | 769 / 785 | 1158 / 1220 | 715 / 733 |
| deltablue | all but `Inheriter` (11) | 2247 / 3799 | 1834 / 1931 | 2360 / 2502 | 1855 / 2014 |
| crypto | 9 of 9 | 183417 / 203712 | 182383 / 217051 | 180401 / 190353 | 184988 / 236738 |
| splay | 4 of 4 | 1777 / 7513 | 1675 / 2160 | 1583 / 2702 | 1342 / 2536 |
| raytrace | 2 (`Benchmark`, `BenchmarkSuite`) | 52156 / 58920 | 53072 / 83663 | 47998 / 51456 | 48120 / 80009 |

- Only richards and deltablue are clear gains. A second run after merging main (781884879e, the same modules, 4 to 6
  rounds at a higher load) gave minima of 1371 to 798 and 3289 to 2787, after O4 1224 to 723 and 2663 to 2045.
- crypto, splay and raytrace show no gain beyond the noise: splay's minimum was 6 % lower in the first run and 3 %
  higher in the second.
- Each program passes its own check of the result.
- The 805 programs of `scripts/prepared-byte-identity.mts` keep their bytes. One of them spells `new` and none gets a
  struct, so this shows only that programs without a sealed constructor do not change.
- Acorn compiles to the same bytes as on main; its 23 syntax trees match.
- The analysis costs compile time in every program of one file with constructors: 0.1 to 0.9 s for the five programs. For
  the large ones it now gives up early (CPU time, 2026-12-24 16:20, load 6): earley-boyer 1.6 s instead of 4.9 s, box2d
  5.1 s instead of 14.0 s, typescript 6.1 s instead of 22.8 s. box2d loses its 2 structs (`Benchmark`,
  `BenchmarkSuite`), which it did not profit from.
- After the review and a merge of main (dca3f0518b, 5 alternating rounds, load 6): richards 1460 / 1630 to 846 / 997,
  deltablue 3069 / 3385 to 1884 / 2586, without `wasm-opt`.

### Not done

- raytrace: `Class.create` makes every constructor from one function text, which would need a body per struct.
- Classes; programs of several files or with an `import`.
- An integer field is an `f64`; a field of a number or nothing, or of several constructors, is dynamic.
- An array sorted with a comparator, `Map` and `Set`, a thrown instance and an instance read from `next().value` open
  their constructor.
- Method calls still go through `__call_fn_method_N` and box their arguments.

## Independent review (2026-12-24)

A reviewer with fresh context compared random programs with node and with main: 2,980 compiled programs, about 450 small
programs written by hand, and 4,300 random programs whose claims were checked while they ran (`checkStructs`).

| Finding | Smallest program | Outcome |
| --- | --- | --- |
| **The compiler never ends** where a constructor calls a method that a child overrides. Two calls in one round gave different first fields, and each replaced the other's. | `function A() {} A.prototype.m = function () { this.s = 1; }; function B() { this.m(); this.a = 1; } B.prototype = Object.create(A.prototype); B.prototype.m = function () { this.c = 1; }; new B();` | fixed: `startWith` keeps the fields of both, so they only get fewer; and no program gets more than 200 rounds |
| **A valid program traps**: the result of `instanceof` lost its Boolean type. | `var is = [] instanceof Array; p.x = "s"; is + p.x` next to a sealed `P` | fixed: `isInstanceOf` answers a Boolean |
| The analysis costs 6 to 30 s in large programs for nothing. Every round walks the whole program again, 20 to 34 times, although all constructors are refused after a few. | earley-boyer, box2d, typescript | fixed: it gives up early |
| A text scan decides: a comment with the word `import` switches the structs off, one with `new` starts the analysis. | `// import` | fixed: asks the syntax |
| "`array.constructor = P` traps" | `a.constructor = P; a.map(f).x` | does not happen: the analysis hands `P` out, so it gets no struct. Now tested, with `Symbol.species` and `Array.of.call(P)`. `new o.constructor()` makes a struct. |
| The claims check raised false alarms: two constructors of one name, NaN on a prototype, `super()` into a sealed function | | fixed in the test helper |
| Each test program was compiled twice; the file took 262 s | | one compile each, two files of 67 and 71 s (load 6), one shared helper, no case lost |

- **The two additions to the analysis hold.** Tried against getters, setters, iterators, conversions, `toJSON`, `then`,
  callbacks of `sort`, `replace` and promises, `call.call`, uncurried `call`, `Function` and `eval`, exported instances,
  constructors and objects with functions, and exports called with missing, fractional and other arguments. A function
  with dynamic parameters or results is no Wasm function to the host, only an opaque value. A program that imports
  itself could do more with its exports, and gets no structs.
- **Found later, in the review of #9045, and fixed here:** a wrong result. `var s = 1; function P(x) { this.x = x; }
  globalThis.s = "q"; new P(s).x` in a script with an `export` gave NaN, because the `export` made the analysis take the
  file for a module, whose `var`s are no properties of the global object. The analysis now gets `isScript`, and each use
  of the global object opens the names it can reach. An exported variable is open too, since the host can store in it.
- **Rebutted:** `sealed-instances.ts` (343 lines) stays one module, since conversion, access and `new` share the slots;
  `read` and `write` walk the receivers alike, but one gives a value and the other none; `placesIn` and `generalUses`
  walk the source once each, 10 to 30 ms together and only after the analysis.
- **Verdict:** ready.

## Next: direct calls with typed parameters, `this` and results

- **Facts.** `SealedFacts`: a signature per function, from `flow.functions.activation(fn)` over all contexts, and the
  target of a call from `sealedLayouts(…).target(call)`. A receiver may still be null, so it is tested first.
- **Signatures.** `prepareSourceDirectCalls`, `callable-bindings.ts`, `program-source-signatures.ts`: `this`, parameters
  and results as `class`, nullable reference, `f64`, Boolean or string. `prepareIrProgramAbiEntries` and
  `physicalSignature` accept them; `sealedClasses` also counts the classes that only a signature names.
- **Bodies.** `lowerFunctionAstToIr` binds typed parameters, `this` and returns; `proveUnboxedNumberLocal` and the locals
  keep the type; `receivesObject` and `lowerUnitOnce` choose the typed body.
- **Sites.** `lowerDynamicMemberCall`, `nativeClosureCall`, `callFunctionObject` and `lowerDynamicConstruct` call the
  typed body. `provenInstance`, `fromSlot`, `intoSlot` and `valueType` pass a typed instance on without a cast.
- **Entry.** The function value keeps its dynamic entry, which casts once and calls the typed body.

## On top of PR 8393 (2026-12-24)

CPU time per run (thread time), 2026-12-24, node 22.24, box at load 11 to 18. The base is PR 8393 (`1ac3cbc587`) with main
`6e2e6a5932`. The variants alternate inside one process, 5 processes; "Ratio" is the median of the ratios of medians. The base
against a copy of itself gives 0.996 to 1.026.

| Bench | PR 8393, min / median ms | With the structs | Ratio | Ratio, O4 | Bytes |
|---|--:|--:|--:|--:|--:|
| richards | 1.08 / 1.79 | 0.58 / 1.01 | 0.562 | 0.591 | 324,747 → 301,758 |
| deltablue | 1.90 / 3.49 | 1.41 / 2.72 | 0.777 | 0.780 | 410,914 → 388,805 |
| crypto | 73.5 / 91.7 | 70.1 / 88.3 | 0.947 | | 365,145 → 367,573 |
| raytrace | 50.2 / 81.3 | 52.0 / 81.1 | 1.013 | 0.986 | 248,554 → 257,293 |

splay is too noisy to compare. Acorn keeps its bytes. With #9008 and #8878 as well: richards 0.544, deltablue 0.675,
raytrace 0.839.

`IrFromAstResolver` lives in `ast-lowering-plans.ts` since PR 8393, and `sealedSites` with it.

PR 8393 brought the audit of #9067 to `knownTypes`. Its assumptions are now one object, `{ proven, isCompiled, isScript,
audit }`, and `scripts/npm-globals/audit-source.mts` passes `{ audit }`.

The same fault came to main on 2026-12-24 with the proven types of #9065, without any constructor: in a script with an
`export`, `var g = 1; function test() { globalThis.g = "q"; return g; }` gave NaN. `provenTypes` now gets the goal of the
entry too. #9033 took each file with an `export` for strict code, so `(function () { this.g = "q"; })()` ended such a
script; a script goal now counts there as well.

## On top of #8635 (2026-12-25)

A library and a program on a compiled one get no structs: the other half can change what the analysis reads, and the
stored library holds no struct types, so the compiler stopped with "image lacks physical:sealed-class:header:0".
`prepareSealedProgram` asks `libraryRole`, and `tests/issue-8635-program-on-compiled-library.test.ts` has the case.

## On top of #9018 (2026-12-25)

Main now turns a TypeScript file into JavaScript and exports `f$host` as `f` by a specifier. Two constructors of the
tests lost their structs. `export { f as g }` gave `f` away while the statement runs; it now counts like `export function`,
from the end of the file on (`exportedSince`). And names were compared by their source text, where an added function has
the text of the one it stands for, so both counted as declared twice.

### Correction: the key of a member that is only written

`memberReference` converts a key once for a read and a write. #8948 also used it where a member is only written, so
`[o[key()]] = list` called the key's `toString` before the iterator's step; two test262 rows in
`language/expressions/assignment/destructuring` failed in the merge queue. `writeMember` is the store alone, and the
store converts the key. Test: the row "a computed key of a target" in
`tests/issue-8113-prepared-assignment-patterns.test.ts`.
