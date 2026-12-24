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
related: [8944, 8948, 8606, 9099]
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
  instance and stays (`keptKeys`); no spread, no optional chain. The function is
  anonymous, stands at the top level, takes plain parameters and does not spell `arguments`, `eval` or `new.target`.
  Its `this`, where it reads one, is an object in every call.
- **Several targets.** Where the receivers find different functions, the call tests the receiver's constructor, one arm
  for each target, and runs that body directly. All targets of a site must have a typed body.
- **Order.** Receiver, null test (the generic read then throws), arguments, call. An argument that is missing is
  undefined; one too many is evaluated and dropped.
- **null and undefined** are both possible in one reference: null is the null reference, undefined an instance without a
  prototype.
- **Tail calls.** In strict code a returned call gives up the frame, so its result keeps the dynamic form.
- **Analysis.** `isScript` of `knownTypes`: a file with an `export` that is compiled as a script has sloppy code, whose
  `this` may be the global object.
- **Quality criterion:** outside `sealed-*.ts` no code knows a sealed signature; no new module above 400 lines; a program
  without a sealed constructor keeps its bytes.

## Result

Measured 2026-12-24 at 887ebe994c against the branch point 474fe06ab9 and main dca3f0518b, alternating, CPU µs per run,
min / median, on a shared box under load (8 to 11), so differences below about 15 % say nothing:

| Program | Head | Branch point | Main |
| --- | --- | --- | --- |
| richards | 343 / 536 | 774 / 1066 | 1396 / 1981 |
| richards, O4 | 370 / 584 | 721 / 1088 | 1173 / 1708 |
| deltablue | 1506 / 2221 | 1857 / 2917 | 2386 / 3597 |
| deltablue, O4 | 1517 / 2341 | 2328 / 3129 | 2512 / 3803 |
| splay | 7647 / 11423 | 8026 / 11001 | 9166 / 11950 |
| splay, O4 | 7485 / 10046 | 7134 / 9907 | 8309 / 10760 |
| crypto | 202575 / 277348 | 202762 / 282648 | 213897 / 287141 |
| crypto, O4 | 222386 / 308414 | 213492 / 280488 | 200619 / 274009 |
| raytrace | 70210 / 92528 | 69351 / 81652 | 57525 / 84131 |
| raytrace, O4 | 61903 / 87844 | 59887 / 80875 | 67812 / 81569 |

- In richards every member call of the program itself is direct.
- The first 400 programs of `scripts/prepared-byte-identity.mts` are the same as at the branch point.

Second measurement, 2026-12-24, after the merge of 8948 (6282df60b4, which contains main 2d6da74dda), alternating, CPU µs
per run, min / median, load 10 to 12 on 4 cores:

| Program | 8b68f77943 | 8948 (6282df60b4) | Main (2d6da74dda) |
| --- | --- | --- | --- |
| richards | 353 / 490 | 769 / 1173 | 1399 / 1996 |
| deltablue | 1556 / 2461 | 1845 / 2957 | 2300 / 3559 |
| splay | 6736 / 8518 | 6189 / 7848 | 6175 / 9414 |
| crypto | 72907 / 96566 | 74958 / 98494 | 87809 / 106665 |
| raytrace | 57790 / 85115 | 55775 / 81834 | 54566 / 79715 |

splay spends 70 % of its time in the garbage collector, so its numbers scatter.

**Size.** The merged branch made crypto 590 and raytrace 480 kB, without a gain in speed. The cause is the choice of
`compact-record-sites.ts`, which asks whether at least half of the `new` places name a constructor it knows. The places
that make sealed instances were gone from its count, so in crypto the six that are left (all known) counted as most of
the program; in raytrace the facts gave `BenchmarkResult` a `this` that is an object, which made it the one constructor
with records. One such constructor gives every generic read and write of the program a cache. The choice now counts the
places that make sealed instances, and a program below the half gets no records.

| Bytes, plain | 8b68f77943 | Merged | 8948 | Main |
| --- | --- | --- | --- | --- |
| richards | 199793 | 278534 | 303756 | 326892 |
| deltablue | 231018 | 364292 | 390874 | 413288 |
| splay | 197001 | 277646 | 284004 | 284956 |
| crypto | 369802 | 590201 | 381266 | 378916 |
| raytrace | 254379 | 480282 | 258442 | 249639 |

Not done:

- The methods of deltablue's constraint classes stay generic: the `inheritsFrom` helper sets the prototypes, and the
  analysis does not treat the stores in a helper's body as certain, so `keptKeys` refuses them.
- Constructors and plain function calls have no typed form. Integer fields are f64: 9099.

## Independent review (2026-12-24)

A reviewer with fresh context wrote about 130 small programs and a generator of random ones (methods with typed
parameters, constants, script `var`s, null receivers, exceptions, recursion), and compared node, this branch and 8948.

| Finding | Smallest program | Outcome |
| --- | --- | --- |
| **Wrong result**, on 8948 too: a script's `var` is a property of the global object, and the analysis did not see a store there when the file has an `export`. | `var s = 1; function P(x) { this.x = x; } globalThis.s = "q"; new P(s).x` gave NaN | fixed: `isScript` now decides everything that asks whether the file is a script, and `Names.reachAsProperty` opens the names that a use of the global object can reach. It replaces three scans of the whole text (`sourceMayWriteGlobalObject`, `sourceMayWriteBindingUnseen`, the names of all members). |
| **Wrong result** with this branch alone: `s + p.x` was a sum of numbers. | the same with `s + new P(1).x` | fixed by the same change |
| **A valid program traps**: a string parameter that the method, or a closure in it, reassigns. | `C.prototype.m = function (p) { p = "x" + p; return p; }`, or `p = this.s` | fixed: such a parameter is a dynamic value |
| **A valid program traps**, also with this branch alone: a local that starts with a string field. | `var v = p.s; v = "x" + 1;` | fixed: `changesType` holds for it |
| The host can store any number in an exported variable, which counted as an int32. | `export var J = 5`, then `J.value = 2 ** 40` | fixed: an exported variable is open |
| `sealed-callables.ts` had its own walk for `this`. | | fixed: uses `bodyReferencesOwnThis` |
| "Acorn's module grows by 8 to 11 % without a gain" | Acorn in one file, compiled as a script | the growth is there, the missing gain is not: see below |

- **Not confirmed:** a method replaced, deleted, shadowed or redefined before or after the call, `call`, `apply`, `bind`,
  callbacks, `new p.m()`, missing and extra arguments, the order of null test, arguments and exception, a receiver that
  its arguments replace, recursion and re-entrancy, several targets with unlike results, a returned call in strict code.
- **Acorn.** Compiled as a script on main, its constructors are read as properties of the global object, so none of the
  `new` places counts for the records of `compact-record-sites.ts`. With the facts of 8948 they are plain globals, 53
  places count, and 186 closures get a copy with caches. That is the growth, and it makes Acorn faster. Compiled as a
  module, Acorn has these caches on main too, and is smaller here.

| Acorn in one file, bytes | Main (2d6da74dda) | 8948 (6282df60b4) | This branch |
| --- | --- | --- | --- |
| as a module | 1286988 | 1274793 | 1223198 |
| as a script | 1247561 | 1383749 | 1353080 |
| as a script, CPU µs per parse, min / median | 229 / 348 | 174 / 307 | 161 / 273 |

- **Rebutted:** `from-ast.ts` keeps `liftSealedBody` and `liftSealedEntry`, since they need its `LowerCtx`; the choice
  between the bodies is one line there.
- **Verdict:** ready.
